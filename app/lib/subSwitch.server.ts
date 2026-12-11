import prisma from "../db.server";
import { kidsInTitle, parseJsonArray } from "./postPurchase.shared";
import {
  RechargeError,
  customerSubscriptions,
  findCustomerByShopifyId,
  getSubscriptionFull,
  latestChargeOrderId,
  rechargeConfigured,
  setNextChargeDate,
  updateSubscription,
} from "./recharge.server";

/*
 * Post-purchase "3-month box": when the buyer accepts an offer with "switch subscription" on, their new Recharge
 * subscription (created by Recharge from this order) is changed to
 *   renewalUnitsPerKid x kids of renewalVariantId, at renewalUnitPrice each, every renewalIntervalDays,
 *   next charge renewalIntervalDays after the order (months 2 and 3 shipped with the first order).
 * The subscription as it was is saved (snapshot) so the switch can be undone when the upsell's charge is declined,
 * the upsell is refunded or the order is cancelled.
 *
 * Status: signed (page shown, not accepted yet) -> pending (accepted) -> done
 *         done -> reverting -> reverted;  signed/pending -> reverted (undone before it happened)
 *         or skipped / failed (see detail)
 */

const MINUTE = 60_000;
const RETRY_FOR_MS = 24 * 60 * MINUTE;
const numId = (v: string | number | null | undefined) => String(v ?? "").split("/").pop()!.split("?")[0];
const ymd = (d: Date) => d.toISOString().slice(0, 10);

type Row = Awaited<ReturnType<typeof prisma.subSwitchRequest.findFirstOrThrow>>;

interface Snapshot {
  subscriptionId: number;
  productId?: string;
  variantId: string;
  variantTitle?: string | null;
  quantity: number;
  price: string;
  intervalUnit: string;
  intervalFrequency: number;
  nextChargeDate: string | null;
}

async function update(id: string, data: Record<string, unknown>) {
  await prisma.subSwitchRequest.update({ where: { id }, data });
}

function backoff(attempts: number) {
  return Math.min(60, 5 * 2 ** Math.min(attempts, 4)) * MINUTE;
}

async function retryOrFail(row: Row, detail: string) {
  if (Date.now() - row.createdAt.getTime() > RETRY_FOR_MS) {
    return update(row.id, { status: "failed", detail, attempts: row.attempts + 1 });
  }
  return update(row.id, { detail, attempts: row.attempts + 1, nextAttemptAt: new Date(Date.now() + backoff(row.attempts)) });
}

async function handlePending(row: Row) {
  if (!row.customerId) return update(row.id, { status: "skipped", detail: "No customer on the order" });
  const offer = await prisma.postPurchaseOffer.findUnique({ where: { id: row.offerId } });
  if (!offer) return update(row.id, { status: "skipped", detail: "Offer was deleted" });

  const customer = await findCustomerByShopifyId(numId(row.customerId));
  if (!customer) return retryOrFail(row, "Customer not in Recharge yet");
  const subs = await customerSubscriptions(customer.id);
  // The kids product the subscriber is on can be the offer's product or another one the funnel triggers on
  // (e.g. the "(old)" kids product): match any of them, and move the subscription to the offer's product.
  const funnel = await prisma.postPurchaseFunnel.findUnique({ where: { id: offer.funnelId }, select: { triggerProducts: true } });
  const products = new Set([numId(offer.productId), ...parseJsonArray<{ id: string }>(funnel?.triggerProducts).map((p) => numId(p.id))]);
  const since = row.createdAt.getTime() - 3 * 86400000;
  // The subscription this order started: one of those products, created around the order. Newest first.
  const sub = subs
    .filter((s) => products.has(numId(s.external_product_id?.ecommerce)) && new Date(s.created_at).getTime() >= since)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0];
  if (!sub) return retryOrFail(row, "Recharge hasn't created the subscription for this order yet");

  const kidsFromSub = kidsInTitle(sub.variant_title) * (Number(sub.quantity) || 1);
  const kids = kidsFromSub || row.kids || 1;
  const units = row.renewalUnitsPerKid * kids;
  const snapshot: Snapshot = {
    subscriptionId: sub.id,
    productId: numId(sub.external_product_id?.ecommerce),
    variantId: numId(sub.external_variant_id?.ecommerce),
    variantTitle: sub.variant_title || null,
    quantity: Number(sub.quantity) || 1,
    price: String(sub.price),
    intervalUnit: String(sub.order_interval_unit || "day"),
    intervalFrequency: Number(sub.order_interval_frequency) || 28,
    nextChargeDate: sub.next_charge_scheduled_at ? String(sub.next_charge_scheduled_at).slice(0, 10) : null,
  };
  // Save the "before" first: if the update half-fails, a revert still knows what to go back to.
  await update(row.id, { snapshot: JSON.stringify(snapshot), rechargeCustomerId: String(customer.id), rechargeSubscriptionId: String(sub.id), kids });

  const offerProduct = numId(offer.productId);
  await updateSubscription(sub.id, {
    ...(snapshot.productId !== offerProduct ? { productId: offerProduct } : {}),
    variantId: row.renewalVariantId,
    quantity: units,
    price: row.renewalUnitPrice,
    intervalUnit: "day",
    intervalFrequency: row.renewalIntervalDays,
  });
  const next = ymd(new Date(row.createdAt.getTime() + row.renewalIntervalDays * 86400000));
  await setNextChargeDate(sub.id, next);
  let orderId: string | null = row.orderId;
  try {
    orderId = orderId || (await latestChargeOrderId(customer.id));
  } catch {
    /* only used to match refunds / cancellations; the customer id covers it too */
  }
  return update(row.id, {
    status: "done",
    orderId,
    attempts: row.attempts + 1,
    detail: `Subscription ${sub.id}: ${units} x variant ${row.renewalVariantId} at ${row.renewalUnitPrice} every ${row.renewalIntervalDays} days, next charge ${next} (was ${snapshot.quantity} x ${snapshot.variantTitle || snapshot.variantId} at ${snapshot.price} every ${snapshot.intervalFrequency} ${snapshot.intervalUnit})`,
  });
}

async function handleReverting(row: Row) {
  const snap: Snapshot | null = row.snapshot ? JSON.parse(row.snapshot) : null;
  if (!snap) return update(row.id, { status: "reverted", detail: "Nothing to undo (no snapshot)" });
  const sub = await getSubscriptionFull(snap.subscriptionId).catch(() => null);
  if (!sub || sub.status !== "active") {
    return update(row.id, { status: "reverted", detail: `Subscription ${sub?.status || "missing"}: nothing to undo` });
  }
  await updateSubscription(snap.subscriptionId, {
    ...(snap.productId ? { productId: snap.productId } : {}),
    variantId: snap.variantId,
    variantTitle: snap.variantTitle,
    quantity: snap.quantity,
    price: snap.price,
    intervalUnit: snap.intervalUnit,
    intervalFrequency: snap.intervalFrequency,
  });
  const tomorrow = ymd(new Date(Date.now() + 86400000));
  const next = snap.nextChargeDate && snap.nextChargeDate >= tomorrow ? snap.nextChargeDate : tomorrow;
  await setNextChargeDate(snap.subscriptionId, next);
  return update(row.id, {
    status: "reverted",
    attempts: row.attempts + 1,
    detail: `Back to ${snap.quantity} x ${snap.variantTitle || snap.variantId} at ${snap.price} every ${snap.intervalFrequency} ${snap.intervalUnit}, next charge ${next}`,
  });
}

/**
 * Undo the switch for an order (upsell charge declined, upsell refunded, order cancelled). Matches by order id,
 * or by customer for requests made around the order's time when the order id isn't known yet.
 */
export async function requestSubSwitchRevert(
  shop: string,
  m: { orderId?: string | null; customerId?: string | null; orderCreatedAt?: Date | null },
  reason: string,
) {
  const or: any[] = [];
  if (m.orderId) or.push({ orderId: numId(m.orderId) });
  if (m.customerId) {
    const at = m.orderCreatedAt ? m.orderCreatedAt.getTime() : Date.now();
    or.push({
      customerId: numId(m.customerId),
      createdAt: { gte: new Date(at - 2 * 3600000), lte: new Date(at + 6 * 3600000) },
    });
  }
  if (!or.length) return 0;
  const rows = await prisma.subSwitchRequest.findMany({
    where: { shop, status: { in: ["signed", "pending", "done", "failed"] }, OR: or },
  });
  for (const r of rows) {
    if (r.status === "done") {
      await update(r.id, { status: "reverting", revertReason: reason, nextAttemptAt: new Date(), orderId: r.orderId || (m.orderId ? numId(m.orderId) : null) });
    } else {
      await update(r.id, { status: "reverted", revertReason: reason, detail: `Not switched (${reason})` });
    }
  }
  return rows.length;
}

export async function processSubSwitchRequests(limit = 20) {
  const due = await prisma.subSwitchRequest.findMany({
    where: { status: { in: ["pending", "reverting"] }, nextAttemptAt: { lte: new Date() } },
    orderBy: { nextAttemptAt: "asc" },
    take: limit,
  });
  if (!due.length) return 0;
  if (!rechargeConfigured()) {
    await prisma.subSwitchRequest.updateMany({
      where: { id: { in: due.map((r) => r.id) } },
      data: { nextAttemptAt: new Date(Date.now() + 15 * MINUTE), detail: "Waiting for RECHARGE_API_TOKEN to be set" },
    });
    return 0;
  }
  let done = 0;
  for (const row of due) {
    const claimed = await prisma.subSwitchRequest.updateMany({
      where: { id: row.id, nextAttemptAt: row.nextAttemptAt, status: row.status },
      data: { nextAttemptAt: new Date(Date.now() + 10 * MINUTE) },
    });
    if (claimed.count !== 1) continue;
    try {
      if (row.status === "pending") await handlePending(row);
      else await handleReverting(row);
      done++;
    } catch (err) {
      const msg = err instanceof RechargeError ? err.message : String((err as Error)?.message || err);
      console.error("[SubSwitch]", row.id, msg);
      if (err instanceof RechargeError && (err.status === 401 || err.status === 403)) {
        await update(row.id, { detail: msg, nextAttemptAt: new Date(Date.now() + 60 * MINUTE) });
      } else {
        await retryOrFail(row, msg);
      }
    }
  }
  return done;
}

export async function subSwitchSummary(shop: string) {
  const since = new Date(Date.now() - 30 * 86400000);
  const [groups, byGroup, recent] = await Promise.all([
    prisma.subSwitchRequest.groupBy({ by: ["status"], where: { shop, createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.subSwitchRequest.groupBy({
      by: ["experimentKey", "variant", "status"],
      where: { shop, createdAt: { gte: since }, status: { not: "signed" } },
      _count: { _all: true },
    }),
    prisma.subSwitchRequest.findMany({ where: { shop, status: { not: "signed" } }, orderBy: { createdAt: "desc" }, take: 25 }),
  ]);
  // Accepted "3-month box" offers per test group: accepted = every buyer who clicked yes.
  const perGroup = new Map<string, Record<string, number>>();
  for (const g of byGroup) {
    const key = g.experimentKey ? `${g.experimentKey}:${g.variant}` : "no test";
    const c = perGroup.get(key) || { accepted: 0 };
    c.accepted += g._count._all;
    c[g.status] = (c[g.status] || 0) + g._count._all;
    perGroup.set(key, c);
  }
  return {
    counts: Object.fromEntries(groups.map((g) => [g.status, g._count._all])) as Record<string, number>,
    byGroup: [...perGroup.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([group, c]) => ({ group, ...c })),
    recent: recent.map((r) => ({
      id: r.id,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      group: r.experimentKey ? `${r.experimentKey}:${r.variant}` : null,
      customerId: r.customerId,
      orderId: r.orderId,
      kids: r.kids,
      detail: r.detail,
      revertReason: r.revertReason,
      rechargeSubscriptionId: r.rechargeSubscriptionId,
      updatedAt: r.updatedAt.toISOString(),
    })),
  };
}
