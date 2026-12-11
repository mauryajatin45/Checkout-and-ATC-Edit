import prisma from "../db.server";
import {
  allCustomerSubscriptions,
  findCustomerByShopifyId,
  getSubscriptionFull,
  rechargeConfigured,
  setSubscriptionProperty,
} from "./recharge.server";
import { SUB_PROPERTY } from "./experimentOrders.server";

/*
 * Arm tags on Recharge subscriptions (every arm, not only buyers who accepted an upsell).
 * Each subscription a test order started gets the line property `_zv_test` = "testKey:ARM", so every renewal order
 * carries the arm. Status (active / cancelled) is refreshed daily for retention by arm.
 */

const MAX_ATTEMPTS = 8;
const backoff = (attempt: number) => Math.min(60, 5 * 2 ** Math.max(0, attempt - 1)) * 60000;

async function tagPending(row: { id: string; orderId: string; customerId: string | null; experimentId: string; variant: string; attempts: number; createdAt: Date }) {
  const exp = await prisma.experiment.findUnique({ where: { id: row.experimentId }, select: { key: true } });
  if (!exp || !row.customerId) {
    await prisma.experimentSub.update({ where: { id: row.id }, data: { tagStatus: "failed" } });
    return;
  }
  const customer = await findCustomerByShopifyId(row.customerId);
  const since = row.createdAt.getTime() - 2 * 86400000;
  const until = row.createdAt.getTime() + 2 * 86400000;
  const subs = customer
    ? (await allCustomerSubscriptions(customer.id)).filter((s) => {
        const t = new Date(s.created_at).getTime();
        return t >= since && t <= until;
      })
    : [];
  if (!subs.length) {
    const attempts = row.attempts + 1;
    await prisma.experimentSub.update({
      where: { id: row.id },
      data: {
        attempts,
        tagStatus: attempts >= MAX_ATTEMPTS ? "failed" : "pending",
        nextAttemptAt: new Date(Date.now() + backoff(attempts)),
      },
    });
    return;
  }
  const value = `${exp.key}:${row.variant}`;
  let first = true;
  for (const s of subs) {
    if (!(s.properties || []).some((p) => p.name === SUB_PROPERTY && p.value === value)) {
      await setSubscriptionProperty(s, SUB_PROPERTY, value);
    }
    const data = {
      subscriptionId: String(s.id),
      tagStatus: "tagged",
      status: s.status,
      cancelledAt: s.cancelled_at ? new Date(s.cancelled_at) : null,
      checkedAt: new Date(),
      ...snapshotOf(s),
    };
    if (first) {
      await prisma.experimentSub.update({ where: { id: row.id }, data });
      first = false;
    } else {
      await prisma.experimentSub
        .create({
          data: {
            shop: (await prisma.experimentSub.findUnique({ where: { id: row.id }, select: { shop: true } }))!.shop,
            experimentId: row.experimentId,
            variant: row.variant,
            orderId: row.orderId,
            customerId: row.customerId,
            ...data,
          },
        })
        .catch(() => null);
    }
  }
}

function snapshotOf(s: any) {
  const unit = String(s?.order_interval_unit || "day");
  const freq = Number(s?.order_interval_frequency) || null;
  return {
    nextChargeAt: s?.next_charge_scheduled_at ? String(s.next_charge_scheduled_at).slice(0, 10) : null,
    price: Number.isFinite(Number(s?.price)) ? Number(s.price) : null,
    quantity: Number(s?.quantity) || null,
    variantTitle: s?.variant_title ? String(s.variant_title).slice(0, 190) : null,
    intervalDays: freq ? (unit.startsWith("week") ? freq * 7 : unit.startsWith("month") ? freq * 30 : freq) : null,
  };
}

/** Minute tick: tag new subscriptions, then refresh a few statuses (each tagged sub about once a day). */
export async function processSubTags(limit = 10) {
  if (!rechargeConfigured()) return;
  const due = await prisma.experimentSub.findMany({
    where: { tagStatus: "pending", nextAttemptAt: { lte: new Date() } },
    orderBy: { nextAttemptAt: "asc" },
    take: limit,
  });
  for (const row of due) {
    try {
      await tagPending(row);
    } catch (err) {
      console.error(`[SubTag] order ${row.orderId} failed:`, err);
      const attempts = row.attempts + 1;
      await prisma.experimentSub.update({
        where: { id: row.id },
        data: { attempts, tagStatus: attempts >= MAX_ATTEMPTS ? "failed" : "pending", nextAttemptAt: new Date(Date.now() + backoff(attempts)) },
      });
    }
  }

  const stale = await prisma.experimentSub.findMany({
    where: {
      tagStatus: "tagged",
      subscriptionId: { not: null },
      status: { not: "cancelled" },
      OR: [{ checkedAt: null }, { nextChargeAt: null }, { checkedAt: { lt: new Date(Date.now() - 6 * 3600000) } }],
    },
    orderBy: { checkedAt: "asc" },
    take: limit,
  });
  for (const row of stale) {
    try {
      const s = await getSubscriptionFull(row.subscriptionId!);
      await prisma.experimentSub.update({
        where: { id: row.id },
        data: { status: s?.status || row.status, cancelledAt: s?.cancelled_at ? new Date(s.cancelled_at) : null, checkedAt: new Date(), ...(s ? snapshotOf(s) : {}) },
      });
    } catch (err) {
      await prisma.experimentSub.update({ where: { id: row.id }, data: { checkedAt: new Date() } });
    }
  }
}
