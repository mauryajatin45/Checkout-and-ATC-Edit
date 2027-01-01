import prisma from "../db.server";
import { unpaidRemoved } from "./declinedUpsells";
import { AB_ATTRIBUTE, parseAb } from "./experiments.shared";

/*
 * Orders in A/B tests, kept as snapshots for contribution reporting.
 *
 * - First orders carry the `_zv_ab` cart attribute (and `_zv_vid`, the visitor). They are tagged in Shopify with the
 *   test code + arm (e.g. "ZOY-PP-001:A") and every subscription they start is queued for an arm tag in Recharge.
 * - Renewal orders carry the subscription's `_zv_test` line property ("testKey:ARM"), so they are attributed to the
 *   buyer's first order and arm whenever they happen.
 * - orders/updated keeps the snapshot current (post-purchase additions, removals, refunds).
 */

export const VISITOR_ATTRIBUTE = "_zv_vid";
export const SUB_PROPERTY = "_zv_test";

type Admin = { graphql: (q: string, o?: any) => Promise<Response> };

const num = (v: any) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const firstInt = (re: RegExp, s: string) => {
  const m = s.match(re);
  return m ? parseInt(m[1], 10) : 0;
};

/** Kids bags, adult bags and kids in an order, read from product + variant titles (EN and ES). */
export function countItems(lineItems: any[]) {
  let kidsBags = 0;
  let adultBags = 0;
  let kids = 0;
  let es = false;
  for (const li of lineItems || []) {
    const qty = li.current_quantity ?? li.fulfillable_quantity ?? li.quantity ?? 0;
    if (!qty) continue;
    const product = String(li.title || li.name || "");
    const variant = String(li.variant_title || "");
    const both = `${product} ${variant}`;
    if (/niñ|ninos|gomitas|bolsa|adulto/i.test(both)) es = true;
    const isAdult = /adult/i.test(product);
    const isKids = !isAdult && /kid|niñ|nino/i.test(product);
    if (!isAdult && !isKids) continue;
    const vKids = firstInt(/(\d+)\s*(?:kids?|niñ[oa]s?|ninos?)\b/i, variant);
    const vBags = firstInt(/(\d+)\s*(?:bags?|bolsas?)\b/i, variant);
    const vAdults = firstInt(/(\d+)\s*adult/i, variant);
    if (isAdult) {
      adultBags += (vAdults || 1) * qty;
      kidsBags += vKids * qty; // "Family (2 Adults + 1 Kid)"
    } else {
      kidsBags += (vBags || vKids || 1) * qty;
      kids = Math.max(kids, vKids || 0);
    }
  }
  return { kidsBags, adultBags, kids: Math.min(Math.max(kids, kidsBags ? 1 : 0), 5), hasAdults: adultBags > 0, lang: es ? "es" : "en" };
}

/** Refunded amount (successful refund transactions) in an order payload. */
export function refundedAmount(payload: any) {
  let total = 0;
  for (const r of payload?.refunds || []) {
    for (const t of r.transactions || []) {
      if (String(t.kind) === "refund" && String(t.status) === "success") total += num(t.amount);
    }
  }
  return Math.round(total * 100) / 100;
}

export function snapshot(payload: any) {
  const items = countItems(payload?.line_items || []);
  const tags = String(payload?.tags || "");
  const gateways = (payload?.payment_gateway_names || []).join(" ");
  const refunded = refundedAmount(payload);
  // A declined post-purchase charge stays in total_price: it was never paid, so it isn't revenue.
  const unpaid = unpaidRemoved(payload?.total_price, payload?.current_total_price, refunded);
  const total = Math.round((num(payload?.total_price) - unpaid) * 100) / 100;
  return {
    subscription:
      /subscription/i.test(tags) ||
      (payload?.line_items || []).some((li: any) => (li.properties || []).some((p: any) => /shipping_interval|_zv_test/i.test(String(p?.name || "")))),
    installments: /installment/i.test(gateways),
    total,
    netRevenue: Math.max(0, Math.round((total - num(payload?.total_tax)) * 100) / 100),
    refunded,
    currency: payload?.currency || null,
    grossSales: Math.max(0, Math.round((num(payload?.total_line_items_price) - unpaid) * 100) / 100),
    discounts: num(payload?.total_discounts),
    shippingCharged: Math.round(
      ((payload?.shipping_lines || []) as any[]).reduce((x, l) => x + num(l?.discounted_price ?? l?.price), 0) * 100,
    ) / 100,
    tax: num(payload?.total_tax),
    gateway: gateways || null,
    discountCodes: ((payload?.discount_codes || []) as any[]).map((d) => d?.code).filter(Boolean).join(", ").slice(0, 500) || null,
    country: payload?.shipping_address?.country_code || null,
    region: payload?.shipping_address?.province_code || null,
    snapVersion: 3,
    ...items,
  };
}

async function costsFor(shop: string) {
  return prisma.experimentCosts.findUnique({ where: { shop } });
}

const list = (s?: string | null) =>
  String(s || "")
    .split(/[,\n]/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);

/** Internal or test order: Shopify test order, or an email / tag listed in the cost settings. */
export async function isInternalOrder(shop: string, payload: any) {
  if (payload?.test) return true;
  const c = await costsFor(shop);
  const emails = list(c?.internalEmails);
  const tags = list(c?.internalTags);
  const email = String(payload?.email || payload?.customer?.email || "").toLowerCase();
  const orderTags = String(payload?.tags || "")
    .split(",")
    .map((t: string) => t.trim().toLowerCase());
  if (email && emails.some((e) => e === email || (e.startsWith("@") && email.endsWith(e)))) return true;
  // "internal-test" is what we tag our own test orders with, so it always counts, whatever the settings say.
  return orderTags.some((t) => t === "internal-test" || tags.includes(t));
}

function attr(payload: any, name: string) {
  const attrs: Array<{ name: string; value: string }> = payload?.note_attributes || [];
  return attrs.find((a) => a && a.name === name)?.value;
}

/** "testKey:ARM" from a renewal order's line properties. */
function renewalTag(payload: any): { key: string; variant: string } | null {
  for (const li of payload?.line_items || []) {
    for (const p of li.properties || []) {
      if (p && p.name === SUB_PROPERTY && typeof p.value === "string") {
        const [key, variant] = p.value.split(":");
        if (key && variant) return { key, variant: variant.toUpperCase() };
      }
    }
  }
  return null;
}

async function tagOrder(admin: Admin | undefined, orderId: string, tags: string[]) {
  if (!admin || !tags.length) return;
  try {
    const res = await admin.graphql(
      `mutation T($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { message } } }`,
      { variables: { id: `gid://shopify/Order/${orderId}`, tags } },
    );
    const json: any = await res.json();
    const errs = json?.data?.tagsAdd?.userErrors;
    if (errs?.length) console.warn(`[AB] tag order ${orderId}:`, errs);
  } catch (err) {
    console.warn(`[AB] tag order ${orderId} failed:`, err);
  }
}

/** orders/create: first orders in a test, and renewals of test buyers. Returns rows written. */
export async function recordTestOrder(shop: string, payload: any, admin?: Admin) {
  if (!payload?.id) return 0;
  const orderId = String(payload.id);
  const snap = snapshot(payload);
  const excluded = await isInternalOrder(shop, payload);
  const customerId = payload.customer?.id ? String(payload.customer.id) : null;
  let n = 0;

  // Thank-you page "3-month box" order: switch the first order's subscription, count it as an add-on.
  const threeMonth = attr(payload, "_zv_3mo");
  if (threeMonth) {
    const { recordThreeMonthAddon } = await import("./threeMonthThankYou.server");
    if (await recordThreeMonthAddon(shop, payload, threeMonth, excluded)) {
      const row = await prisma.threeMonthThankYou.findFirst({ where: { shop, id: threeMonth } });
      const exp = row ? await prisma.experiment.findFirst({ where: { shop, key: row.experimentKey } }) : null;
      if (row) await tagOrder(admin, orderId, [`${exp?.code || row.experimentKey}:${row.variant}`, "3mo-thankyou"]);
      return 1;
    }
  }

  // Renewal of a tagged subscription.
  const rt = renewalTag(payload);
  if (rt) {
    const exp = await prisma.experiment.findFirst({ where: { shop, key: rt.key } });
    if (exp) {
      const parent = customerId
        ? await prisma.experimentOrder.findFirst({
            where: { experimentId: exp.id, customerId, kind: "first" },
            orderBy: { createdAt: "asc" },
          })
        : null;
      // The subscription holds one label, but a buyer can be in several tests at once (page offer + after-checkout
      // offer). The renewal counts for every test the first order was in.
      const firsts = parent ? await prisma.experimentOrder.findMany({ where: { shop, orderId: parent.orderId, kind: "first" } }) : [];
      const targets = firsts.length
        ? firsts.map((f) => ({ experimentId: f.experimentId, variant: f.variant, excluded: f.excluded }))
        : [{ experimentId: exp.id, variant: rt.variant, excluded: false }];
      for (const t of targets) {
        const row = await prisma.experimentOrder
          .create({
            data: {
              shop,
              orderId,
              orderName: payload.name ? String(payload.name) : null,
              customerId,
              experimentId: t.experimentId,
              variant: t.variant,
              kind: "renewal",
              parentOrderId: parent?.orderId || null,
              excluded: excluded || t.excluded,
              ...snap,
            },
          })
          .catch(() => null);
        if (row) n++;
      }
    }
    return n;
  }

  const groups = parseAb(attr(payload, AB_ATTRIBUTE));
  if (!Object.keys(groups).length) return 0;
  const exps = await prisma.experiment.findMany({ where: { shop, key: { in: Object.keys(groups) } }, include: { variants: true } });
  const visitorId = attr(payload, VISITOR_ATTRIBUTE) || null;
  const tags: string[] = [];
  for (const e of exps) {
    const v = groups[e.key];
    if (!e.variants.some((x) => x.key === v)) continue;
    const created = await prisma.experimentOrder
      .create({
        data: {
          shop,
          orderId,
          orderName: payload.name ? String(payload.name) : null,
          customerId,
          experimentId: e.id,
          variant: v,
          kind: "first",
          visitorId: visitorId && /^[a-z0-9]{8,40}$/i.test(visitorId) ? visitorId : null,
          checkoutToken: payload.checkout_token ? String(payload.checkout_token) : null,
          excluded,
          ...snap,
        },
      })
      .catch(() => null);
    if (!created) continue;
    n++;
    tags.push(`${e.code || e.key}:${v}`);
    const queued = await prisma.experimentSub.findFirst({ where: { orderId, experimentId: e.id }, select: { id: true } });
    // Queued for every buyer: one-time orders simply find no subscription and stop after a few tries.
    if (!queued && !excluded && customerId) {
      await prisma.experimentSub
        .create({
          data: { shop, experimentId: e.id, variant: v, orderId, customerId, nextAttemptAt: new Date(Date.now() + 5 * 60000) },
        })
        .catch(() => null);
    }
  }
  await tagOrder(admin, orderId, tags);
  return n;
}

/** orders/updated: refresh the snapshot (post-purchase additions, removals, refunds). */
export async function refreshTestOrder(shop: string, payload: any) {
  if (!payload?.id) return 0;
  const rows = await prisma.experimentOrder.findMany({ where: { shop, orderId: String(payload.id) }, select: { id: true } });
  if (!rows.length) return 0;
  const snap = snapshot(payload);
  // Tagged as internal / test after the fact (e.g. "test"): leave it out of every number from now on.
  const internal = await isInternalOrder(shop, payload);
  await prisma.experimentOrder.updateMany({
    where: { shop, orderId: String(payload.id) },
    data: { ...snap, cancelled: !!payload.cancelled_at, ...(internal ? { excluded: true } : {}) },
  });
  if (internal) {
    // Its 3-month switch / renewal tracking shouldn't count either.
    await prisma.experimentOrder.updateMany({ where: { shop, parentOrderId: String(payload.id) }, data: { excluded: true } });
  }
  return rows.length;
}

/** order_transactions/create: count paid charges (each upsell is its own charge) and declined upsell charges. */
export async function recordTestTransaction(shop: string, payload: any) {
  const orderId = payload?.order_id ? String(payload.order_id) : "";
  if (!orderId) return;
  const kind = String(payload?.kind || "").toLowerCase();
  const status = String(payload?.status || "").toLowerCase();
  const row = await prisma.experimentOrder.findFirst({ where: { shop, orderId }, select: { createdAt: true } });
  if (!row) return;
  // The first payment is already counted (charges defaults to 1); later sales are post-purchase upsells.
  const isLater = Date.now() - row.createdAt.getTime() > 20000;
  if ((kind === "sale" || kind === "capture") && status === "success" && isLater) {
    await prisma.experimentOrder.updateMany({ where: { shop, orderId }, data: { charges: { increment: 1 } } });
  }
  if (kind === "sale" && status === "failure" && isLater) {
    await prisma.experimentOrder.updateMany({ where: { shop, orderId }, data: { upsellDeclines: { increment: 1 } } });
  }
}

/**
 * disputes/create + disputes/update: chargebacks against the order's arm. Each dispute is kept by id (webhook retries
 * and updates don't double count); a dispute the store wins drops out (amount and fee). The disputed amount comes off
 * the order's contribution in full, plus the chargeback fee per dispute.
 */
export async function recordTestDispute(shop: string, payload: any) {
  const orderId = payload?.order_id ? String(payload.order_id) : "";
  const disputeId = payload?.id ? String(payload.id) : "";
  if (!orderId || !disputeId) return;
  const rows = await prisma.experimentOrder.findMany({ where: { shop, orderId }, select: { id: true, disputes: true } });
  for (const row of rows) {
    let map: Record<string, { amount: number; status: string; type?: string }> = {};
    try {
      map = row.disputes ? JSON.parse(row.disputes) : {};
    } catch {
      map = {};
    }
    map[disputeId] = {
      amount: num(payload?.amount),
      status: String(payload?.status || "open").toLowerCase(),
      type: payload?.type ? String(payload.type) : undefined,
    };
    // Inquiries aren't chargebacks; won disputes are reversed.
    const counted = Object.values(map).filter((d) => d.status !== "won" && d.type !== "inquiry");
    await prisma.experimentOrder.update({
      where: { id: row.id },
      data: {
        disputes: JSON.stringify(map),
        chargeback: Math.round(counted.reduce((x, d) => x + d.amount, 0) * 100) / 100,
        chargebackCount: counted.length,
      },
    });
  }
}

/**
 * Minute tick: fill the P&L detail on test orders recorded before it existed (snapVersion 0), and take declined
 * post-purchase charges out of orders saved before that was handled (snapVersion 2 with a decline), from Shopify.
 */
export async function backfillOrderPnl(limit = 20) {
  const rows = await prisma.experimentOrder.findMany({ where: { OR: [{ snapVersion: 0 }, { snapVersion: 2, upsellDeclines: { gt: 0 } }] }, take: limit, orderBy: { createdAt: "desc" } });
  if (!rows.length) return 0;
  const { unauthenticated } = await import("../shopify.server");
  let n = 0;
  for (const r of rows) {
    try {
      const { admin } = await unauthenticated.admin(r.shop);
      const res = await admin.graphql(
        `#graphql
        query($id: ID!) { order(id: $id) {
          totalPriceSet { shopMoney { amount } }
          currentTotalPriceSet { shopMoney { amount } }
          totalRefundedSet { shopMoney { amount } }
          totalDiscountsSet { shopMoney { amount } }
          totalShippingPriceSet { shopMoney { amount } }
          totalTaxSet { shopMoney { amount } }
          paymentGatewayNames
          discountCodes
          shippingAddress { countryCodeV2 provinceCode }
          lineItems(first: 50) { nodes { originalTotalSet { shopMoney { amount } } } }
        } }`,
        { variables: { id: `gid://shopify/Order/${r.orderId}` } },
      );
      const o = (await res.json())?.data?.order;
      const unpaid = o
        ? unpaidRemoved(o.totalPriceSet?.shopMoney?.amount, o.currentTotalPriceSet?.shopMoney?.amount, num(o.totalRefundedSet?.shopMoney?.amount))
        : 0;
      const total = Math.round((num(o?.totalPriceSet?.shopMoney?.amount) - unpaid) * 100) / 100;
      const data = o
        ? {
            ...(unpaid ? { total, netRevenue: Math.max(0, Math.round((total - num(o.totalTaxSet?.shopMoney?.amount)) * 100) / 100) } : {}),
            grossSales: Math.max(0, Math.round(((o.lineItems?.nodes || []).reduce((x: number, l: any) => x + num(l.originalTotalSet?.shopMoney?.amount), 0) - unpaid) * 100) / 100),
            discounts: num(o.totalDiscountsSet?.shopMoney?.amount),
            shippingCharged: num(o.totalShippingPriceSet?.shopMoney?.amount),
            tax: num(o.totalTaxSet?.shopMoney?.amount),
            gateway: (o.paymentGatewayNames || []).join(" ") || null,
            discountCodes: (o.discountCodes || []).join(", ").slice(0, 500) || null,
            country: o.shippingAddress?.countryCodeV2 || null,
            region: o.shippingAddress?.provinceCode || null,
            snapVersion: 3,
          }
        : { snapVersion: 3 };
      await prisma.experimentOrder.update({ where: { id: r.id }, data });
      n++;
    } catch (err) {
      console.error("[AB] P&L backfill", r.orderId, err);
      await prisma.experimentOrder.update({ where: { id: r.id }, data: { snapVersion: 1 } }).catch(() => null);
    }
  }
  return n;
}
