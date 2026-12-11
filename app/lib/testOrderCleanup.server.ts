import prisma from "../db.server";
import { unauthenticated } from "../shopify.server";
import {
  allCustomerSubscriptions,
  cancelSubscription,
  findCustomerByEmail,
  findCustomerByShopifyId,
  rechargeConfigured,
  subscriptionIdsForShopifyOrder,
} from "./recharge.server";

/*
 * Internal test orders (emails listed under A/B Tests → Costs → "Auto-cancel orders from") are cancelled
 * automatically after a delay, so post-purchase / thank-you / survey can still be tested first:
 *   1. the Shopify order: cancelled, refunded to the original payment, restocked, no customer email
 *      (skipped if anything is already fulfilled, so a shipped parcel is never "cancelled" silently)
 *   2. the Recharge subscriptions that order started (or that renewed into it): cancelled, no email.
 * Retries for up to a day (Recharge links the charge to the order a little after checkout).
 */

const MINUTE = 60_000;
const MAX_ATTEMPTS = 12;
const REASON = "Internal test order (auto-cancelled)";
const numId = (v: unknown) => String(v ?? "").split("/").pop()!;
const list = (v?: string | null) =>
  String(v || "")
    .split(/[,\n]/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);

async function settings(shop: string) {
  return prisma.experimentCosts.findUnique({ where: { shop }, select: { autoCancelEmails: true, autoCancelDelayMin: true } });
}

function matches(emails: string[], email: string) {
  return !!email && emails.some((e) => e === email || (e.startsWith("@") && email.endsWith(e)));
}

/** orders/create: queue the order when its email is on the auto-cancel list. */
export async function queueTestOrderCleanup(shop: string, payload: any) {
  const s = await settings(shop);
  const emails = list(s?.autoCancelEmails);
  const email = String(payload?.email || payload?.customer?.email || "").toLowerCase();
  if (!payload?.id || !matches(emails, email)) return false;
  const delay = Math.max(0, s?.autoCancelDelayMin ?? 30);
  const created = payload.created_at ? new Date(payload.created_at) : new Date();
  await prisma.testOrderCleanup.upsert({
    where: { shop_orderId: { shop, orderId: String(payload.id) } },
    create: {
      shop,
      orderId: String(payload.id),
      orderName: payload.name || null,
      email,
      customerId: payload.customer?.id ? String(payload.customer.id) : null,
      orderCreatedAt: created,
      cancelAfter: new Date(created.getTime() + delay * MINUTE),
    },
    update: {},
  });
  console.log(`[TestCleanup] queued ${shop} ${payload.name || payload.id} (${email}) in ${delay} min`);
  return true;
}

/** Settings save: queue open orders from the listed emails placed in the last `days` days. */
export async function backfillTestOrderCleanup(shop: string, days = 7) {
  const s = await settings(shop);
  const emails = list(s?.autoCancelEmails).filter((e) => !e.startsWith("@"));
  if (!emails.length) return 0;
  const { admin } = await unauthenticated.admin(shop);
  const since = new Date(Date.now() - days * 86400000).toISOString();
  let n = 0;
  for (const email of emails) {
    const res = await admin.graphql(
      `#graphql
      query($q: String!) { orders(first: 50, query: $q) { nodes { id name email createdAt } } }`,
      { variables: { q: `email:${email} AND created_at:>=${since} AND -status:cancelled` } },
    );
    const json: any = await res.json();
    for (const o of json?.data?.orders?.nodes || []) {
      if (String(o.email || "").toLowerCase() !== email) continue;
      const ok = await queueTestOrderCleanup(shop, {
        id: numId(o.id),
        name: o.name,
        email: o.email,
        created_at: o.createdAt, // already older than the delay: cancelled on the next tick
        customer: null, // Order.customer needs read_customers; subscriptions are found by the order id
      });
      if (ok) n++;
    }
  }
  return n;
}

type Row = Awaited<ReturnType<typeof prisma.testOrderCleanup.findFirstOrThrow>>;

async function cancelShopifyOrder(row: Row): Promise<{ done: boolean; skipped?: string; detail?: string }> {
  const { admin } = await unauthenticated.admin(row.shop);
  const gid = `gid://shopify/Order/${row.orderId}`;
  const res = await admin.graphql(
    `#graphql
    query($id: ID!) { order(id: $id) { name cancelledAt displayFulfillmentStatus totalReceivedSet { shopMoney { amount } } } }`,
    { variables: { id: gid } },
  );
  const o: any = (await res.json())?.data?.order;
  if (!o) return { done: false, detail: "order not found" };
  if (o.cancelledAt) return { done: true, detail: "already cancelled" };
  if (o.displayFulfillmentStatus && !["UNFULFILLED", "SCHEDULED", "ON_HOLD"].includes(o.displayFulfillmentStatus))
    return { done: false, skipped: `not cancelled: fulfillment status ${o.displayFulfillmentStatus}` };
  const paid = Number(o.totalReceivedSet?.shopMoney?.amount || 0) > 0;
  const m = await admin.graphql(
    `#graphql
    mutation($id: ID!, $refund: Boolean!) {
      orderCancel(orderId: $id, reason: OTHER, refund: $refund, restock: true, notifyCustomer: false, staffNote: "${REASON}") {
        job { id }
        orderCancelUserErrors { field message code }
      }
    }`,
    { variables: { id: gid, refund: paid } },
  );
  const r: any = (await m.json())?.data?.orderCancel;
  const errs = r?.orderCancelUserErrors || [];
  if (errs.length) return { done: false, detail: errs.map((e: any) => e.message).join("; ") };
  await admin
    .graphql(`#graphql
      mutation($id: ID!) { tagsAdd(id: $id, tags: ["internal-test", "auto-cancelled"]) { userErrors { message } } }`, {
      variables: { id: gid },
    })
    .catch(() => null);
  return { done: true, detail: paid ? "cancelled + refunded" : "cancelled" };
}

async function cancelRechargeSubs(row: Row): Promise<{ done: boolean; ids: string[]; detail?: string }> {
  if (!rechargeConfigured()) return { done: true, ids: [], detail: "Recharge not configured" };
  let ids = (await subscriptionIdsForShopifyOrder(row.orderId)).map(String);
  if (!ids.length && (row.customerId || row.email)) {
    // Fallback: subscriptions this customer started within 30 minutes of the order.
    const customer = row.customerId ? await findCustomerByShopifyId(row.customerId) : await findCustomerByEmail(row.email!);
    if (customer) {
      const t0 = row.orderCreatedAt.getTime();
      ids = (await allCustomerSubscriptions(customer.id))
        .filter((s) => Math.abs(new Date(s.created_at).getTime() - t0) <= 30 * MINUTE)
        .map((s) => String(s.id));
    }
  }
  if (!ids.length) return { done: false, ids };
  for (const id of ids) {
    try {
      await cancelSubscription(id, REASON);
    } catch (err: any) {
      if (!/cancel/i.test(String(err?.message))) throw err; // already cancelled is fine
    }
  }
  return { done: true, ids };
}

/** Minute tick. */
export async function processTestOrderCleanups(limit = 10) {
  // Only the server with the Recharge token runs cleanups: another app copy sharing this database would
  // cancel the Shopify order but skip the Recharge subscription.
  if (!rechargeConfigured()) return;
  const rows = await prisma.testOrderCleanup.findMany({
    where: { status: "pending", cancelAfter: { lte: new Date() } },
    orderBy: { cancelAfter: "asc" },
    take: limit,
  });
  for (const row of rows) {
    const notes: string[] = [];
    let orderDone = row.orderCancelled;
    let subsDone = !!row.subsCancelled;
    let subsIds = row.subsCancelled;
    let skipped: string | undefined;
    try {
      if (!orderDone) {
        const r = await cancelShopifyOrder(row);
        orderDone = r.done;
        skipped = r.skipped;
        if (r.detail) notes.push(`order: ${r.detail}`);
      }
    } catch (err: any) {
      notes.push(`order error: ${String(err?.message || err).slice(0, 300)}`);
    }
    try {
      if (!subsDone) {
        const r = await cancelRechargeSubs(row);
        subsDone = r.done;
        if (r.done) subsIds = r.ids.join(",") || "none";
        else notes.push("subscription not found yet");
        if (r.detail) notes.push(`recharge: ${r.detail}`);
      }
    } catch (err: any) {
      notes.push(`recharge error: ${String(err?.message || err).slice(0, 300)}`);
    }
    const attempts = row.attempts + 1;
    const finished = (orderDone || !!skipped) && subsDone;
    // A one-time order never gets a subscription: after a few tries, finish without one.
    const giveUpSubs = !subsDone && orderDone && attempts >= 4;
    const status = skipped ? "skipped" : finished || giveUpSubs ? "done" : attempts >= MAX_ATTEMPTS ? "failed" : "pending";
    await prisma.testOrderCleanup.update({
      where: { id: row.id },
      data: {
        attempts,
        status,
        orderCancelled: orderDone,
        subsCancelled: subsIds ?? (giveUpSubs ? "none" : null),
        detail: [skipped, ...notes].filter(Boolean).join(" | ").slice(0, 2000) || null,
        cancelAfter: status === "pending" ? new Date(Date.now() + Math.min(120, 5 * 2 ** (attempts - 1)) * MINUTE) : row.cancelAfter,
      },
    });
    console.log(`[TestCleanup] ${row.shop} ${row.orderName || row.orderId}: ${status} ${notes.join(" | ")}`);
  }
  return rows.length;
}

export async function recentTestOrderCleanups(shop: string) {
  return prisma.testOrderCleanup.findMany({ where: { shop }, orderBy: { createdAt: "desc" }, take: 10 });
}
