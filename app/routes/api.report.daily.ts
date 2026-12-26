import type { LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { timingSafeEqual } from "node:crypto";
import prisma from "../db.server";
import { dailyReport } from "../lib/dailyReport.server";

/**
 * GET /api/report/daily?shop=<x>.myshopify.com&key=<report key>[&hours=24][&format=text]
 * The daily A/B update (Slack text + numbers). Key: A/B Tests → Costs → "Daily report key".
 */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);
  const shop = String(url.searchParams.get("shop") || "");
  const key = String(url.searchParams.get("key") || "");
  const row = shop ? await prisma.experimentCosts.findUnique({ where: { shop }, select: { reportKey: true } }) : null;
  const ok =
    !!row?.reportKey && key.length === row.reportKey.length && timingSafeEqual(Buffer.from(key), Buffer.from(row.reportKey));
  if (!ok) return json({ error: "not found" }, { status: 404 });
  if (url.searchParams.get("detail") === "funnels") {
    const store = await prisma.store.findUnique({ where: { shopDomain: shop } });
    const funnels = store
      ? await prisma.postPurchaseFunnel.findMany({ where: { storeId: store.id }, include: { steps: { orderBy: { position: "asc" } } }, orderBy: { priority: "desc" } })
      : [];
    const tests = (await prisma.experiment.findMany({ where: { shop }, include: { variants: true } })).map((t) => ({ ...t, shareToken: undefined }));
    return json({ funnels, tests }, { headers: { "Cache-Control": "no-store" } });
  }
  if (url.searchParams.get("detail") === "health") return json(await healthDetail(shop), { headers: { "Cache-Control": "no-store" } });
  const report = await dailyReport(shop, { hours: Number(url.searchParams.get("hours")) || 24 });
  if (url.searchParams.get("format") === "text") {
    return new Response(report.text, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }
  return json(report, { headers: { "Cache-Control": "no-store" } });
};

/** The orders behind the "cancel before first renewal" and "upsell charge declined" health checks of running tests. */
async function healthDetail(shop: string) {
  const tests = await prisma.experiment.findMany({ where: { shop, status: "running" }, select: { id: true, key: true, code: true } });
  const out = [];
  for (const t of tests) {
    const [orders, subs] = await Promise.all([
      prisma.experimentOrder.findMany({ where: { experimentId: t.id, excluded: false }, orderBy: { createdAt: "asc" } }),
      prisma.experimentSub.findMany({ where: { experimentId: t.id } }),
    ]);
    const renewals = orders.filter((o) => o.kind === "renewal");
    const firsts = orders.filter((o) => o.kind === "first");
    const subsBy = new Map<string, typeof subs>();
    for (const s of subs) subsBy.set(s.orderId, [...(subsBy.get(s.orderId) || []), s]);
    const cancelledEarly = firsts
      .filter((o) => {
        const list = subsBy.get(o.orderId) || [];
        if (!list.length) return false;
        const firstRenewal = renewals.filter((r) => r.parentOrderId === o.orderId).map((r) => r.createdAt.getTime()).sort()[0];
        return list.every((s) => s.cancelledAt && (!firstRenewal || s.cancelledAt.getTime() < firstRenewal));
      })
      .map((o) => {
        const list = subsBy.get(o.orderId) || [];
        const at = Math.max(...list.map((s) => s.cancelledAt!.getTime()));
        return {
          group: o.variant,
          order: o.orderName || o.orderId,
          orderId: o.orderId,
          placed: o.createdAt,
          cancelledAfterHours: Math.round((at - o.createdAt.getTime()) / 3600000),
          refunded: o.refunded,
          orderCancelled: o.cancelled,
          postPurchaseCharges: o.charges - 1,
          upsellDeclines: o.upsellDeclines,
          subscriptions: list.map((s) => ({ id: s.subscriptionId, status: s.status, variant: s.variantTitle, quantity: s.quantity, everyDays: s.intervalDays })),
        };
      });
    const declined = firsts
      .filter((o) => o.upsellDeclines > 0)
      .map((o) => ({ group: o.variant, order: o.orderName || o.orderId, placed: o.createdAt, declines: o.upsellDeclines, paidUpsells: o.charges - 1, gateway: o.gateway }));
    const subscribers = (g: string) => firsts.filter((o) => o.variant === g && (subsBy.get(o.orderId) || []).length).length;
    out.push({
      test: t.code || t.key,
      subscribersByGroup: Object.fromEntries([...new Set(firsts.map((o) => o.variant))].map((g) => [g, subscribers(g)])),
      cancelledEarly,
      declined,
    });
  }
  return { tests: out };
}
