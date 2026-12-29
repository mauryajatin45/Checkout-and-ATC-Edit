import prisma from "../db.server";
import { publishConfig } from "../models/experiments.server";
import { offerAlert } from "./offerMath";
import { spendPerOrder } from "./offerReport.server";

/*
 * Guard rails for a running page test, checked every minute:
 * - orderCap: when a test offer reaches this many orders the test ends, so everyone sees the current offer again.
 * - alertPercent: when a test offer converts, or costs per order, this much worse than the current offer (after
 *   MIN_ALERT_ORDERS orders), a warning is saved and sent. It never stops the test: people decide that.
 */

/** Slack incoming webhook (optional). The warning is always on the test and results pages too. */
async function notify(text: string) {
  const url = process.env.AB_ALERT_WEBHOOK_URL;
  if (!url) return;
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`webhook answered ${res.status}`);
}
const tell = (text: string) => notify(text).catch((err) => console.error("[OfferGuard] notify failed:", err?.message || err));

export const MIN_ALERT_ORDERS = 100;

let busy = false;

export async function processOfferGuards(now = Date.now()) {
  if (busy) return;
  busy = true;
  try {
    const tests = await prisma.experiment.findMany({
      where: { type: "pdp", status: "running", OR: [{ orderCap: { not: null } }, { alertPercent: { not: null } }] },
      include: { variants: { orderBy: { position: "asc" } } },
    });
    for (const t of tests) {
      try {
        await check(t, now);
      } catch (err) {
        console.error("[OfferGuard]", t.key, err);
      }
    }
    // The storefront keeps splitting visitors until it gets the new config, so this is retried until it's written.
    const unpublished = await prisma.experiment.findMany({ where: { capReachedAt: { not: null }, capPublishedAt: null }, select: { id: true, shop: true, key: true } });
    for (const t of unpublished) {
      const r = await publishConfig(t.shop);
      if (r.ok) await prisma.experiment.update({ where: { id: t.id }, data: { capPublishedAt: new Date(now) } });
      else console.error(`[OfferGuard] ${t.key}: storefront not updated yet: ${r.error}`);
    }
  } finally {
    busy = false;
  }
}

type Test = NonNullable<Awaited<ReturnType<typeof prisma.experiment.findFirst>>> & { variants: Array<{ key: string; name: string }> };

async function check(t: Test, now: number) {
  const [control, ...others] = t.variants;
  if (!control || !others.length) return;
  const counts = await prisma.experimentOrder.groupBy({
    by: ["variant"],
    where: { experimentId: t.id, kind: "first", excluded: false, cancelled: false },
    _count: { _all: true },
  });
  const orders = (k: string) => counts.find((c) => c.variant === k)?._count._all || 0;

  const full = t.orderCap ? others.find((v) => orders(v.key) >= t.orderCap!) : null;
  if (full) {
    // "running" in the filter: a second process, or someone ending it by hand, can't end it twice.
    const done = await prisma.experiment.updateMany({
      where: { id: t.id, status: "running" },
      data: { status: "ended", endedAt: new Date(now), capReachedAt: new Date(now), capPublishedAt: null },
    });
    if (done.count) await tell(`${t.name}: "${full.name}" reached its cap of ${t.orderCap} orders. The test has ended and everyone sees "${control.name}" again.`);
    return;
  }

  if (!t.alertPercent || t.alertAt) return;
  const ready = others.filter((v) => orders(v.key) >= MIN_ALERT_ORDERS);
  if (!ready.length) return;
  const visitorRows = await prisma.experimentVisitor.groupBy({ by: ["variant"], where: { experimentId: t.id }, _count: { _all: true } });
  const visitors = (k: string) => visitorRows.find((c) => c.variant === k)?._count._all || 0;
  const cpa = await spendPerOrder(t.id);
  for (const v of ready) {
    const text = offerAlert({
      limit: t.alertPercent / 100,
      test: { name: v.name, orders: orders(v.key), visitors: visitors(v.key), cpa: cpa[v.key] ?? null },
      control: { name: control.name, orders: orders(control.key), visitors: visitors(control.key), cpa: cpa[control.key] ?? null },
    });
    if (!text) continue;
    const saved = await prisma.experiment.updateMany({ where: { id: t.id, alertAt: null }, data: { alertAt: new Date(now), alertText: text } });
    if (saved.count) await tell(`${t.name}: ${text} Nothing has been turned off.`);
    return;
  }
}

