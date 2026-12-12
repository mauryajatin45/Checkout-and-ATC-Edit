import { randomBytes } from "node:crypto";
import prisma from "../db.server";
import { unauthenticated } from "../shopify.server";
import { matchFunnel, type OrderLine } from "../models/postPurchase.server";
import { kidsInTitle } from "./postPurchase.shared";

/*
 * Thank-you page "3-month box" (ZOY-PP-001 groups A and B).
 *
 * Shopify never shows the post-purchase page to buyers who pay with Apple Pay, Google Pay, PayPal, Klarna & co.
 * (about a third of Zoyava's kids-page orders). For them, the same offer is shown on the Thank you page: the button
 * opens a NEW checkout with the next 2 bags per kid at the group's per-bag price (one-time code for this order only),
 * and when that order comes in, the buyer's subscription is switched to the 3-month box exactly like a post-purchase
 * accept (SubSwitchRequest).
 *
 * Shown only when: the order is in a running test group whose funnel has a "3-month box" step, the buyer is a
 * subscriber, and the post-purchase page was NOT shown for this checkout (no view, no accept). Control never sees it.
 */

export const THREE_MONTH_ATTRIBUTE = "_zv_3mo";
const CODE_DAYS = 7;
const numId = (v: unknown) => String(v ?? "").split("/").pop()!.split("?")[0];
const money = (n: number) => Math.round(n * 100) / 100;

type Admin = { graphql: (q: string, o?: any) => Promise<Response> };

async function orderLines(admin: Admin, orderId: string) {
  const res = await admin.graphql(
    `#graphql
    query O($id: ID!) { order(id: $id) { id name totalPriceSet { shopMoney { amount } }
      lineItems(first: 50) { nodes { quantity variantTitle variant { id } product { id } sellingPlan { sellingPlanId } } } } }`,
    { variables: { id: `gid://shopify/Order/${numId(orderId)}` } },
  );
  return (await res.json())?.data?.order || null;
}

function freeTestIds(raw: string | null | undefined) {
  return String(raw || "")
    .split(/[,\s]+/)
    .map((x) => x.replace(/\D/g, ""))
    .filter(Boolean);
}

async function createCode(
  admin: Admin,
  o: { orderName: string; group: string; variantId: string; offPerItem: number; free: boolean },
) {
  const endsAt = new Date(Date.now() + CODE_DAYS * 86400000).toISOString();
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = `3MO-${randomBytes(4).toString("hex").toUpperCase().slice(0, 7)}`;
    const res = await admin.graphql(
      `#graphql
      mutation C($d: DiscountCodeBasicInput!) { discountCodeBasicCreate(basicCodeDiscount: $d) { codeDiscountNode { id } userErrors { field message } } }`,
      {
        variables: {
          d: {
            title: `3-month box (thank-you) ${o.group} ${o.orderName}`.trim(),
            code,
            startsAt: new Date().toISOString(),
            endsAt,
            // One use, random code shown only on this buyer's Thank you page (the app can't read customers).
            customerSelection: { all: true }, // API 2025-01 (the app's version) has no "context" yet
            customerGets: {
              value: o.free ? { percentage: 1 } : { discountAmount: { amount: o.offPerItem.toFixed(2), appliesOnEachItem: true } },
              items: { products: { productVariantsToAdd: [`gid://shopify/ProductVariant/${o.variantId}`] } },
            },
            appliesOncePerCustomer: true,
            usageLimit: 1,
            combinesWith: { shippingDiscounts: true, orderDiscounts: false, productDiscounts: false },
          },
        },
      },
    );
    const body: any = await res.json();
    const r = body?.data?.discountCodeBasicCreate;
    if (r?.codeDiscountNode?.id) return { code, id: String(r.codeDiscountNode.id) };
    const errs = (r?.userErrors || body?.errors || []).map((e: any) => e.message).join("; ");
    if (!/taken|unique|already/i.test(errs)) throw new Error(`Discount code not created: ${errs || "unknown error"}`);
  }
  throw new Error("Discount code not created: no free code after 3 tries");
}

export interface ThreeMonthCard {
  token: string;
  group: string;
  kids: number;
  quantity: number;
  unitPrice: number;
  regularPrice: number;
  total: number;
  regularTotal: number;
  variantId: string;
  code: string;
}

/** The card to draw on this order's Thank you page, `{ retry: true }` while the order isn't readable yet, or null. */
export async function threeMonthForOrder(
  shop: string,
  input: { orderId: string; checkoutToken?: string | null },
): Promise<{ card: ThreeMonthCard | null; retry?: boolean; reason?: string }> {
  const orderId = numId(input.orderId);
  if (!/^\d{6,20}$/.test(orderId)) return { card: null, reason: "no order id" };

  const existing = await prisma.threeMonthThankYou.findUnique({ where: { shop_orderId: { shop, orderId } } });
  if (existing) {
    if (existing.status === "ordered") return { card: null, reason: "already ordered" };
    return { card: toCard(existing) };
  }

  const { admin } = await unauthenticated.admin(shop);
  const order = await orderLines(admin, orderId);
  if (!order) return { card: null, retry: true, reason: "order not readable yet" };

  const lines: OrderLine[] = (order.lineItems?.nodes || []).map((l: any) => ({
    productId: numId(l.product?.id),
    variantId: numId(l.variant?.id),
    quantity: Number(l.quantity) || 1,
    sellingPlanId: l.sellingPlan?.sellingPlanId ? numId(l.sellingPlan.sellingPlanId) : null,
  }));
  if (!lines.some((l) => l.sellingPlanId)) return { card: null, reason: "not a subscription order" };

  const token = input.checkoutToken ? String(input.checkoutToken) : "";
  // The customer comes from our orders/create record (the app has no customer read access).
  const recorded = await prisma.experimentOrder.findFirst({ where: { shop, orderId, kind: "first" }, select: { customerId: true } });
  const customerId = recorded?.customerId ? numId(recorded.customerId) : null;
  const funnel = await matchFunnel(shop, lines, {
    referenceId: token,
    customerId,
    total: Number(order.totalPriceSet?.shopMoney?.amount),
    variantIds: lines.map((l) => String(l.variantId)),
  });
  const ab = funnel && (funnel as any).ab;
  if (!funnel || !ab) return { card: null, reason: "not in a running test" };
  // Only when we know the buyer's group from their own checkout (never a guessed group).
  if (ab.source === "fallback") return { card: null, reason: "group unknown" };
  const step = funnel.steps.find((s) => s.renewalSwitch && s.renewalVariantId && Number(s.renewalUnitPrice) > 0);
  if (!step) return { card: null, reason: `group ${ab.group} has no 3-month offer` };

  // Saw the post-purchase page (or took the offer there): no second ask.
  if (token) {
    const [seen, switched] = await Promise.all([
      prisma.postPurchaseEvent.count({ where: { referenceId: token, type: { in: ["view", "accept"] } } }),
      prisma.subSwitchRequest.count({ where: { referenceId: token, status: { in: ["pending", "done"] } } }),
    ]);
    if (seen || switched) return { card: null, reason: "post-purchase page was shown" };
  }

  const kidsLines = (order.lineItems?.nodes || []).reduce(
    (n: number, l: any) => n + kidsInTitle(l.variantTitle) * (Number(l.quantity) || 1),
    0,
  );
  const kids = Math.min(5, Math.max(1, kidsLines || 1));
  const quantity = Math.max(1, (step.quantityPerKid || 2) * kids);
  const unit = Number(step.renewalUnitPrice);
  const base = Number(step.variantPrice) || unit;
  const byKids = String(step.compareAtByKids || "")
    .split(",")
    .map((x) => Number(x))
    .filter((x) => x > 0);
  const regular = byKids[kids - 1] || Number(step.compareAtPrice) || base;
  const variantId = numId(step.variantId);

  const costs = await prisma.experimentCosts.findUnique({ where: { shop }, select: { freeTestCustomerIds: true } });
  const free = !!customerId && freeTestIds(costs?.freeTestCustomerIds).includes(customerId);
  const created = await createCode(admin, {
    orderName: String(order.name || ""),
    group: `${ab.testKey}:${ab.group}`,
    variantId,
    offPerItem: money(Math.max(0, base - unit)),
    free,
  });

  const row = await prisma.threeMonthThankYou
    .create({
      data: {
        shop,
        orderId,
        orderName: order.name ? String(order.name) : null,
        checkoutToken: token || null,
        customerId,
        experimentKey: ab.testKey,
        variant: ab.group,
        funnelId: funnel.id,
        offerId: step.id,
        kids,
        quantity,
        unitPrice: unit.toFixed(2),
        regularPrice: regular.toFixed(2),
        variantId,
        code: created.code,
        discountId: created.id,
      },
    })
    // Two page loads at once: keep the first row.
    .catch(() => prisma.threeMonthThankYou.findUnique({ where: { shop_orderId: { shop, orderId } } }));
  return { card: row ? toCard(row) : null };
}

function toCard(r: { id: string; variant: string; kids: number; quantity: number; unitPrice: string; regularPrice: string | null; variantId: string; code: string }): ThreeMonthCard {
  const unit = Number(r.unitPrice);
  const regular = Number(r.regularPrice) || unit;
  return {
    token: r.id,
    group: r.variant,
    kids: r.kids,
    quantity: r.quantity,
    unitPrice: unit,
    regularPrice: regular,
    total: money(unit * r.quantity),
    regularTotal: money(regular * r.quantity),
    variantId: r.variantId,
    code: r.code,
  };
}

export async function threeMonthClicked(shop: string, token: string) {
  await prisma.threeMonthThankYou.updateMany({ where: { shop, id: token, status: "shown" }, data: { status: "clicked" } });
}

/**
 * orders/create for the add-on order (it carries `_zv_3mo` = row id): queue the subscription switch on the
 * ORIGINAL order's subscription and record the add-on in the test's P&L. Returns true when handled.
 */
export async function recordThreeMonthAddon(shop: string, payload: any, tokenValue: string, excluded: boolean) {
  const row = await prisma.threeMonthThankYou.findFirst({ where: { shop, id: String(tokenValue) } });
  if (!row) return false;
  const addonOrderId = String(payload.id);
  if (row.addonOrderId === addonOrderId) return true;
  const offer = await prisma.postPurchaseOffer.findUnique({ where: { id: row.offerId } });
  if (!offer || !offer.renewalVariantId || !offer.renewalUnitPrice) return true;

  await prisma.threeMonthThankYou.update({ where: { id: row.id }, data: { status: "ordered", addonOrderId } });

  const referenceId = row.checkoutToken || `ty-${row.orderId}`;
  const customerId = row.customerId || (payload.customer?.id ? String(payload.customer.id) : null);
  const data = {
    shop,
    funnelId: row.funnelId,
    offerId: row.offerId,
    referenceId,
    customerId,
    orderId: addonOrderId,
    experimentKey: row.experimentKey,
    variant: row.variant,
    quantity: row.quantity,
    kids: row.kids,
    renewalVariantId: numId(offer.renewalVariantId),
    renewalUnitPrice: offer.renewalUnitPrice,
    renewalUnitsPerKid: offer.renewalUnitsPerKid,
    renewalIntervalDays: offer.renewalIntervalDays,
    status: "pending",
    // The subscription already exists (it came with the first order): switch it in a minute.
    nextAttemptAt: new Date(Date.now() + 60000),
    detail: "From the Thank you page (3-month box order)",
  };
  await prisma.subSwitchRequest.upsert({
    where: { referenceId_offerId: { referenceId, offerId: row.offerId } },
    update: { ...data, attempts: 0 },
    create: data,
  });

  // The add-on counts toward the buyer's first order in the test (same arm), as an "addon" order.
  const exp = await prisma.experiment.findFirst({ where: { shop, key: row.experimentKey }, select: { id: true } });
  if (exp) {
    const parent = await prisma.experimentOrder.findFirst({ where: { experimentId: exp.id, orderId: row.orderId, kind: "first" } });
    const { snapshot } = await import("./experimentOrders.server");
    await prisma.experimentOrder
      .create({
        data: {
          shop,
          orderId: addonOrderId,
          orderName: payload.name ? String(payload.name) : null,
          customerId,
          experimentId: exp.id,
          variant: row.variant,
          kind: "addon",
          parentOrderId: row.orderId,
          excluded: excluded || !!parent?.excluded,
          ...snapshot(payload),
        },
      })
      .catch(() => null);
  }
  return true;
}

export async function threeMonthSummary(shop: string, days = 30) {
  const since = new Date(Date.now() - days * 86400000);
  const rows = await prisma.threeMonthThankYou.groupBy({ by: ["variant", "status"], where: { shop, createdAt: { gte: since } }, _count: { _all: true } });
  return rows.map((r) => ({ group: r.variant, status: r.status, n: r._count._all }));
}
