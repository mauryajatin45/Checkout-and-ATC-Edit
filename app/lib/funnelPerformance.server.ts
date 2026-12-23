import prisma from "../db.server";
import { getCosts } from "./contribution.server";
import { parseJsonArray } from "./postPurchase.shared";

/*
 * Post-purchase funnel performance, per funnel and per offer, for any period:
 * pages shown, offer views, accepts, declines, accept rate, upsell revenue, revenue per page,
 * estimated upsell contribution (revenue − product cost − extra pick/pack − card fees; ships in the same box),
 * charge errors, "next box" and "3-month box" outcomes, plus a daily trend.
 */

export type Period = "24h" | "7d" | "30d" | "90d" | "all";
const HOURS: Record<string, number> = { "24h": 24, "7d": 168, "30d": 720, "90d": 2160 };
const r2 = (x: number) => Math.round(x * 100) / 100;

function bagsPerUnit(variantTitle?: string | null) {
  const m = String(variantTitle || "").match(/(\d+)\s*(bags?|bolsas?|pouch(es)?)/i);
  return m ? Math.max(1, Number(m[1])) : 1;
}

/** One unit price of an offer: its variant's price after the discount. */
const unitPrice = (s: { variantPrice: string | null; discountPercent: number }) => {
  const v = Number(s.variantPrice);
  return Number.isFinite(v) && v > 0 ? r2(v * (1 - (s.discountPercent || 0) / 100)) : null;
};

export type TakeSummary = { saw: number; took: number; revenue: number };

/** Customers who saw an offer page, customers who took at least one offer, and the extra revenue. Light enough for the home page. */
export async function takeSummary(storeId: string, from: Date, to: Date = new Date()): Promise<TakeSummary> {
  const events = await prisma.postPurchaseEvent.findMany({
    where: { storeId, createdAt: { gte: from, lt: to }, type: { in: ["view", "accept"] } },
    select: { id: true, type: true, referenceId: true, revenue: true },
  });
  const saw = new Set<string>();
  const took = new Set<string>();
  let revenue = 0;
  for (const e of events) {
    (e.type === "view" ? saw : took).add(e.referenceId || e.id);
    if (e.type === "accept") revenue += e.revenue || 0;
  }
  return { saw: saw.size, took: took.size, revenue: r2(revenue) };
}

export async function funnelPerformance(shopDomain: string, period: Period = "30d") {
  const store = await prisma.store.findUnique({ where: { shopDomain } });
  if (!store) return null;
  const since = HOURS[period] ? new Date(Date.now() - HOURS[period] * 3600000) : new Date(0);
  const [funnels, events, costsRow, nextBox, switches, running] = await Promise.all([
    prisma.postPurchaseFunnel.findMany({ where: { storeId: store.id }, include: { steps: { orderBy: { position: "asc" } } }, orderBy: [{ enabled: "desc" }, { priority: "desc" }] }),
    prisma.postPurchaseEvent.findMany({
      where: { storeId: store.id, createdAt: { gte: since } },
      select: { id: true, funnelId: true, offerId: true, type: true, referenceId: true, quantity: true, revenue: true, createdAt: true },
    }),
    getCosts(shopDomain),
    prisma.nextBoxRequest.groupBy({ by: ["offerId", "status"], where: { shop: shopDomain, createdAt: { gte: since }, status: { not: "signed" } }, _count: { _all: true } }),
    prisma.subSwitchRequest.groupBy({ by: ["offerId", "status"], where: { shop: shopDomain, createdAt: { gte: since }, status: { not: "signed" } }, _count: { _all: true } }),
    prisma.experiment.findMany({ where: { shop: shopDomain, status: "running" }, select: { variants: { select: { funnelIds: true } } } }),
  ]);
  // Test funnels stay switched off: the running A/B test decides who sees them. They're in use, not paused.
  const inTest = new Set(running.flatMap((e) => e.variants.flatMap((v) => parseJsonArray<string>(v.funnelIds))));
  const c = costsRow || ({} as any);
  const blank = () => ({ pages: 0, views: 0, accepts: 0, declines: 0, errors: 0, revenue: 0, contribution: 0, units: 0 });
  type S = ReturnType<typeof blank>;
  const offerInfo = new Map(funnels.flatMap((f) => f.steps.map((s) => [s.id, { funnelId: f.id, step: s }] as const)));

  const byOffer = new Map<string, S>();
  const byFunnel = new Map<string, S & { pageRefs: Set<string>; takerRefs: Set<string> }>();
  const days = new Map<string, Map<string, { views: number; accepts: number; revenue: number }>>(); // funnel -> day -> numbers
  for (const e of events) {
    const f = byFunnel.get(e.funnelId) || Object.assign(blank(), { pageRefs: new Set<string>(), takerRefs: new Set<string>() });
    byFunnel.set(e.funnelId, f);
    const o = e.offerId ? byOffer.get(e.offerId) || blank() : null;
    if (o && e.offerId) byOffer.set(e.offerId, o);
    const day = e.createdAt.toISOString().slice(0, 10);
    const dm = days.get(e.funnelId) || new Map();
    days.set(e.funnelId, dm);
    const d = dm.get(day) || { views: 0, accepts: 0, revenue: 0 };
    dm.set(day, d);
    if (e.type === "view") {
      f.views++;
      if (o) o.views++;
      d.views++;
      if (e.referenceId) f.pageRefs.add(e.referenceId);
    } else if (e.type === "accept") {
      f.takerRefs.add(e.referenceId || e.id);
      const rev = e.revenue || 0;
      const step = e.offerId ? offerInfo.get(e.offerId)?.step : undefined;
      const bags = (e.quantity || 1) * bagsPerUnit(step?.variantTitle);
      const adult = /adult|adulto/i.test(`${step?.productTitle || ""} ${step?.variantTitle || ""}`);
      const cogs = step?.offerType === "next_box" ? 0 : bags * (adult ? c.adultBagCogs || 0 : c.kidsBagCogs || 0);
      const pick = step?.offerType === "next_box" ? 0 : bags * (c.pickExtra || 0);
      const fees = rev > 0 ? (rev * (c.feePercent || 0)) / 100 + (c.feeFixed || 0) : 0;
      const contrib = rev - cogs - pick - fees;
      for (const s of [f, o].filter(Boolean) as S[]) {
        s.accepts++;
        s.revenue += rev;
        s.contribution += contrib;
        s.units += bags;
      }
      d.accepts++;
      d.revenue += rev;
    } else if (e.type === "decline") {
      f.declines++;
      if (o) o.declines++;
    } else if (e.type === "error") {
      f.errors++;
      if (o) o.errors++;
    }
  }
  const outcome = (rows: Array<{ offerId: string; status: string; _count: { _all: number } }>, offerId: string) =>
    Object.fromEntries(rows.filter((r) => r.offerId === offerId).map((r) => [r.status, r._count._all]));
  const finish = (s: S, pages: number) => ({
    pages,
    views: s.views,
    accepts: s.accepts,
    declines: s.declines,
    errors: s.errors,
    acceptRate: s.views ? Math.round((s.accepts / s.views) * 1000) / 10 : 0,
    revenue: r2(s.revenue),
    revenuePerPage: pages ? r2(s.revenue / pages) : 0,
    contribution: r2(s.contribution),
    units: s.units,
  });
  const rows = funnels.map((f) => {
    const s = byFunnel.get(f.id);
    const pages = s ? s.pageRefs.size || s.views : 0;
    const takers = s ? s.takerRefs.size : 0;
    return {
      id: f.id,
      name: f.name,
      enabled: f.enabled,
      inTest: inTest.has(f.id),
      takers,
      takeRate: pages ? Math.round((takers / pages) * 1000) / 10 : 0,
      ...finish(s || blank(), pages),
      offers: f.steps.map((st, i) => ({
        id: st.id,
        step: i + 1,
        product: st.productTitle,
        variant: st.variantTitle,
        type: st.offerType,
        image: st.imageUrl,
        price: unitPrice(st),
        perKid: st.quantityPerKid,
        fixedQuantity: st.fixedQuantity,
        threeMonth: st.renewalSwitch,
        ...finish(byOffer.get(st.id) || blank(), byOffer.get(st.id)?.views || 0),
        nextBox: st.offerType === "next_box" ? outcome(nextBox as any, st.id) : null,
        boxSwitch: st.renewalSwitch ? outcome(switches as any, st.id) : null,
      })),
      daily: [...(days.get(f.id) || new Map()).entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, v]) => ({ day, ...v, revenue: r2(v.revenue) })),
    };
  });
  const total = rows.reduce(
    (t, r) => ({ pages: t.pages + r.pages, takers: t.takers + r.takers, views: t.views + r.views, accepts: t.accepts + r.accepts, revenue: r2(t.revenue + r.revenue), contribution: r2(t.contribution + r.contribution) }),
    { pages: 0, takers: 0, views: 0, accepts: 0, revenue: 0, contribution: 0 },
  );
  // The same length of time just before, for "up / down vs the previous 7 days".
  const previous = HOURS[period] ? await takeSummary(store.id, new Date(since.getTime() - HOURS[period] * 3600000), since) : null;
  return { period, since: since.toISOString(), costsReady: !!costsRow, total, previous, funnels: rows };
}

/** Event-level CSV (one row per page view / accept / decline / error) with funnel and offer names. */
export async function funnelEventsCsv(shopDomain: string, period: Period = "30d") {
  const store = await prisma.store.findUnique({ where: { shopDomain } });
  if (!store) return "";
  const since = HOURS[period] ? new Date(Date.now() - HOURS[period] * 3600000) : new Date(0);
  const [funnels, events] = await Promise.all([
    prisma.postPurchaseFunnel.findMany({ where: { storeId: store.id }, include: { steps: { orderBy: { position: "asc" } } } }),
    prisma.postPurchaseEvent.findMany({ where: { storeId: store.id, createdAt: { gte: since } }, orderBy: { createdAt: "asc" } }),
  ]);
  const fName = new Map(funnels.map((f) => [f.id, f.name]));
  const oInfo = new Map(funnels.flatMap((f) => f.steps.map((s, i) => [s.id, { step: i + 1, product: s.productTitle, variant: s.variantTitle || "", type: s.offerType }] as const)));
  const esc = (v: any) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [["created_at", "funnel", "funnel_id", "offer_step", "offer_product", "offer_variant", "offer_type", "event", "checkout_token", "quantity", "revenue", "currency", "detail"].join(",")];
  for (const e of events) {
    const o = e.offerId ? oInfo.get(e.offerId) : undefined;
    lines.push(
      [e.createdAt.toISOString(), fName.get(e.funnelId) || "", e.funnelId, o?.step, o?.product, o?.variant, o?.type, e.type, e.referenceId, e.quantity, e.revenue, e.currency, e.detail]
        .map(esc)
        .join(","),
    );
  }
  return lines.join("\n");
}
