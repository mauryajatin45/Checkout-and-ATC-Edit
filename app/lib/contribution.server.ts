import prisma from "../db.server";
import { parseJsonArray } from "./postPurchase.shared";
import { visitorsSince } from "./splitCheck.server";
import { mean, quantile, requiredN, srmPValue, twoPropP, variance, welch } from "./stats";

/*
 * Net contribution report for an A/B test (Zoyava experimentation playbook).
 *
 *   contribution(order) = net revenue (after discounts and post-purchase additions, before tax)
 *                         - refunds (net of tax) - chargebacks - chargeback fee
 *                         - COGS (kids bags, adult bags) - ship + 3PL (per order + per extra bag)
 *                         - payment fees (% of the charged total + fixed fee per charge, each upsell is a charge)
 *
 * Discounts (first-order 50%, upsell prices, the survey's 5% code when used) are already out of net revenue.
 * Per buyer: the first order + renewals of the buyer's subscription within the window (day 0 / 30 / 90 / 180),
 * only over buyers old enough for that window. The first arm (position 0) is the control.
 * Means are compared with Welch's test; the top 1% of buyers (pooled 99th percentile) is capped.
 */

export const WINDOWS = [0, 30, 90, 180] as const;
const DAY = 86400000;

export interface Costs {
  kidsBagCogs: number;
  adultBagCogs: number;
  shipPerOrder: number;
  shipPerExtraBag: number;
  feePercent: number;
  feeFixed: number;
  chargebackFee: number;
  pickFirst?: number;
  pickExtra?: number;
  insertPerOrder?: number;
  postageTiers?: string | null;
  installmentsPercent?: number;
  subFeePercent?: number;
  subFeeFixed?: number;
}

const NO_COSTS: Costs = { kidsBagCogs: 0, adultBagCogs: 0, shipPerOrder: 0, shipPerExtraBag: 0, feePercent: 0, feeFixed: 0, chargebackFee: 0 };

/** "1:4.40, 3:5.71, 5:5.82" -> [[1,4.40],[3,5.71],[5,5.82]] (up to N bags costs P; more than the last tier uses the last). */
export function parseTiers(raw?: string | null): Array<[number, number]> {
  return String(raw || "")
    .split(/[,\n]/)
    .map((p) => p.split(":").map((x) => Number(String(x).replace(/[$\s]/g, ""))))
    .filter((t) => t.length === 2 && t[0] > 0 && t[1] >= 0)
    .map((t) => [t[0], t[1]] as [number, number])
    .sort((a, b) => a[0] - b[0]);
}

export function postageFor(bags: number, tiers: Array<[number, number]>) {
  if (!tiers.length || bags <= 0) return 0;
  return (tiers.find((t) => bags <= t[0]) || tiers[tiers.length - 1])[1];
}

/** Ship + 3PL for an order: ShipFusion style (pick/pack per item + insert + postage tier), else per order + per extra bag. */
export function shipCost(bags: number, c: Costs) {
  if (bags <= 0) return 0;
  const tiers = parseTiers(c.postageTiers);
  if (tiers.length || c.pickFirst) {
    return (c.pickFirst || 0) + Math.max(0, bags - 1) * (c.pickExtra || 0) + (c.insertPerOrder || 0) + postageFor(bags, tiers);
  }
  return c.shipPerOrder + Math.max(0, bags - 1) * c.shipPerExtraBag;
}

export async function getCosts(shop: string) {
  return prisma.experimentCosts.findUnique({ where: { shop } });
}

export function costsConfigured(c: Costs | null | undefined) {
  return !!c && (c.kidsBagCogs > 0 || c.shipPerOrder > 0 || !!c.pickFirst || c.feePercent > 0);
}

type OrderRow = Awaited<ReturnType<typeof prisma.experimentOrder.findMany>>[number];

export function orderContribution(o: OrderRow, c: Costs) {
  const shipped = !o.cancelled;
  const bags = o.kidsBags + o.adultBags;
  const cogs = shipped ? o.kidsBags * c.kidsBagCogs + o.adultBags * c.adultBagCogs : 0;
  const ship = shipped ? shipCost(bags, c) : 0;
  const pct = (o as any).installments && c.installmentsPercent ? c.installmentsPercent : c.feePercent;
  const processor = (o.total * pct) / 100 + c.feeFixed * Math.max(1, o.charges);
  const subApp = (o as any).subscription ? (o.total * (c.subFeePercent || 0)) / 100 + (c.subFeeFixed || 0) : 0;
  const fees = processor + subApp;
  const taxShare = o.total > 0 ? o.netRevenue / o.total : 1;
  const refunds = o.refunded * taxShare;
  // Chargebacks reverse the disputed revenue in full, plus the fee for each dispute (won disputes drop out).
  const cb = o.chargeback > 0 ? o.chargeback + c.chargebackFee * Math.max(1, (o as any).chargebackCount || 0) : 0;
  return {
    revenue: o.netRevenue,
    refunds,
    chargebacks: cb,
    cogs,
    ship,
    fees,
    processor,
    subApp,
    contribution: o.netRevenue - refunds - cb - cogs - ship - fees,
  };
}

const r2 = (x: number) => Math.round(x * 100) / 100;

/** Report filters: a period (by order / visit date) and one segment ("device:mobile", "lang:es", "returning:new", "campaign:x"). */
export interface ReportFilters {
  period?: "all" | "24h" | "7d" | "30d";
  segment?: string | null;
}
const PERIOD_HOURS: Record<string, number> = { "24h": 24, "7d": 168, "30d": 720 };

/**
 * Visitors of a test, counted by the database: a busy test has hundreds of thousands, and loading them one by one
 * used up the server's memory.
 */
async function visitorCounts(experimentId: string, from?: Date) {
  const rows = await prisma.experimentVisitor.groupBy({
    by: ["variant", "device", "returning", "campaign", "page"],
    where: { experimentId, ...(from ? { createdAt: { gte: from } } : {}) },
    _count: { _all: true, atcAt: true },
  });
  return rows.map((v) => ({ variant: v.variant, device: v.device, returning: v.returning, campaign: v.campaign, page: v.page, n: v._count._all, atc: v._count.atcAt }));
}

/** The visitors behind these orders only. */
async function visitorsOfOrders(experimentId: string, orders: Array<{ visitorId: string | null }>) {
  const ids = [...new Set(orders.map((o) => o.visitorId).filter((x): x is string => !!x))];
  const out: Array<{ visitorId: string; variant: string; device: string | null; returning: boolean | null; campaign: string | null; page: string | null }> = [];
  for (let i = 0; i < ids.length; i += 5000) {
    out.push(
      ...(await prisma.experimentVisitor.findMany({
        where: { experimentId, visitorId: { in: ids.slice(i, i + 5000) } },
        select: { visitorId: true, variant: true, device: true, returning: true, campaign: true, page: true },
      })),
    );
  }
  return out;
}

export async function contributionReport(shop: string, experimentId: string, filters: ReportFilters = {}) {
  const filtered = (!!filters.period && filters.period !== "all" && !!PERIOD_HOURS[filters.period]) || !!filters.segment;
  const exp = await prisma.experiment.findFirst({ where: { id: experimentId, shop }, include: { variants: { orderBy: { position: "asc" } } } });
  if (!exp) return null;
  const costsRow = await getCosts(shop);
  const costs: Costs = costsRow || NO_COSTS;
  const arms = exp.variants.map((v) => v.key);
  const control = arms[0];
  const now = Date.now();

  const testStart = exp.startedAt || exp.createdAt;
  const periodFrom =
    filters.period && PERIOD_HOURS[filters.period] ? new Date(Math.max(testStart.getTime(), now - PERIOD_HOURS[filters.period] * 3600000)) : testStart;
  const [ordersAll, periodVisitors, subs, checkouts, surveys] = await Promise.all([
    prisma.experimentOrder.findMany({ where: { experimentId: exp.id } }),
    visitorCounts(exp.id, periodFrom),
    prisma.experimentSub.findMany({ where: { experimentId: exp.id, tagStatus: "tagged" } }),
    prisma.experimentCheckout.findMany({ where: { shop, ab: { contains: `${exp.key}:` }, createdAt: { gte: periodFrom } }, select: { ab: true } }),
    prisma.surveyResponse.findMany({ where: { shop, ab: { contains: `${exp.key}:` }, createdAt: { gte: periodFrom } }, select: { ab: true } }),
  ]);
  // Filters: period on order / visit dates, segment on the visitor (device, new/returning, campaign) or the order (language).
  const [segDim, ...segRest] = String(filters.segment || "").split(":");
  const segVal = segRest.join(":");
  const visitorOf = new Map((await visitorsOfOrders(exp.id, ordersAll.filter((o) => o.kind === "first"))).map((v) => [v.visitorId, v]));
  const visitorSeg = (v: { device: string | null; returning: boolean | null; campaign: string | null; page: string | null } | undefined, lang?: string | null) => {
    if (!filters.segment) return true;
    if (segDim === "lang") return (lang ?? (/gomitas|ninos|niños/i.test(v?.page || "") ? "es" : "en")) === segVal;
    if (!v) return false;
    if (segDim === "device") return (v.device || "unknown") === segVal;
    if (segDim === "returning") return (v.returning === true ? "returning" : v.returning === false ? "new" : "unknown") === segVal;
    if (segDim === "campaign") return (v.campaign || "(none)") === segVal;
    return true;
  };
  const visitors = periodVisitors.filter((v) => visitorSeg(v));
  const firstIds = new Set(
    ordersAll
      .filter((o) => o.kind === "first" && o.createdAt >= periodFrom && visitorSeg(visitorOf.get(o.visitorId || ""), o.lang === "es" ? "es" : "en"))
      .map((o) => o.orderId),
  );
  const orders = ordersAll.filter((o) => (o.kind === "first" ? firstIds.has(o.orderId) : !!o.parentOrderId && firstIds.has(o.parentOrderId)));

  const firsts = orders.filter((o) => o.kind === "first" && !o.excluded);
  const renewalsByParent = new Map<string, OrderRow[]>();
  for (const o of orders) {
    if (o.kind !== "renewal" || o.excluded || !o.parentOrderId) continue;
    const list = renewalsByParent.get(o.parentOrderId) || [];
    list.push(o);
    renewalsByParent.set(o.parentOrderId, list);
  }

  // Thank-you page add-on orders (3-month box bought on a new checkout): part of the buyer's first purchase.
  const addonsByParent = new Map<string, OrderRow[]>();
  for (const o of orders) {
    if (o.kind !== "addon" || o.excluded || !o.parentOrderId) continue;
    const list = addonsByParent.get(o.parentOrderId) || [];
    list.push(o);
    addonsByParent.set(o.parentOrderId, list);
  }

  // Contribution per buyer per window.
  const buyerValue = (o: OrderRow, w: number) => {
    let v = orderContribution(o, costs).contribution;
    for (const a of addonsByParent.get(o.orderId) || []) v += orderContribution(a, costs).contribution;
    if (w > 0) {
      for (const r of renewalsByParent.get(o.orderId) || []) {
        if (r.createdAt.getTime() <= o.createdAt.getTime() + w * DAY) v += orderContribution(r, costs).contribution;
      }
    }
    return v;
  };
  const valuesByWindow: Record<number, Record<string, number[]>> = {};
  for (const w of WINDOWS) {
    const raw: Record<string, number[]> = Object.fromEntries(arms.map((a) => [a, []]));
    for (const o of firsts) {
      if (!raw[o.variant]) continue;
      if (w > 0 && now - o.createdAt.getTime() < w * DAY) continue; // not old enough for this window
      raw[o.variant].push(buyerValue(o, w));
    }
    const cap = quantile(Object.values(raw).flat(), 0.99);
    valuesByWindow[w] = Object.fromEntries(Object.entries(raw).map(([a, xs]) => [a, xs.map((x) => Math.min(x, cap))]));
  }

  const visitorsByArm = Object.fromEntries(arms.map((a) => [a, visitors.reduce((x, v) => x + (v.variant === a ? v.n : 0), 0)]));
  const buyersByArm = Object.fromEntries(arms.map((a) => [a, firsts.filter((o) => o.variant === a).length]));

  const scorecard = arms.map((a) => {
    const row: any = { arm: a, name: exp.variants.find((v) => v.key === a)?.name || a, visitors: visitorsByArm[a], buyers: buyersByArm[a], windows: {} };
    for (const w of WINDOWS) {
      const xs = valuesByWindow[w][a];
      const cmp = a === control ? null : welch(xs, valuesByWindow[w][control]);
      const base = mean(valuesByWindow[w][control]);
      row.windows[w] = {
        n: xs.length,
        perBuyer: r2(mean(xs)),
        diff: cmp ? r2(cmp.diff) : null,
        low: cmp ? r2(cmp.low) : null,
        high: cmp ? r2(cmp.high) : null,
        lift: cmp && base ? Math.round((cmp.diff / Math.abs(base)) * 1000) / 10 : null,
        pBeat: cmp ? Math.round(cmp.pBeat * 1000) / 10 : null,
      };
    }
    // Per visitor (check): day-0 contribution of all buyers / visitors.
    const d0 = valuesByWindow[0][a];
    row.perVisitor = visitorsByArm[a] ? r2(d0.reduce((x, y) => x + y, 0) / visitorsByArm[a]) : null;
    return row;
  });

  // Sample size per arm. Pre-registered N (brief: ~3,200) is the floor; once there's data, live variance of contribution
  // per buyer (10% change vs control) can raise it, up to 1.5x (brief: up to ~4,800). No brief: the estimate alone.
  const d0All = Object.values(valuesByWindow[0]).flat();
  const estimatedN = d0All.length >= 200 ? requiredN(variance(d0All), Math.abs(mean(valuesByWindow[0][control] || [])) * 0.1) : null;
  const pre = exp.sampleSizePerArm || null;
  const targetN = pre ? Math.min(Math.round(pre * 1.5), Math.max(pre, estimatedN || pre)) : estimatedN;
  const minBuyers = Math.min(...arms.map((a) => buyersByArm[a]));
  const daysRun = exp.startedAt ? Math.floor(((exp.endedAt?.getTime() || now) - exp.startedAt.getTime()) / DAY) : 0;

  // Post-purchase steps by arm (step 1 / step 2 by offer position), counted per order reaching the page.
  const funnelArm = new Map<string, string>();
  const funnelIds: string[] = [];
  for (const v of exp.variants) {
    for (const id of parseJsonArray<string>(v.funnelIds)) {
      funnelArm.set(id, v.key);
      funnelIds.push(id);
    }
  }
  const offers = funnelIds.length
    ? await prisma.postPurchaseOffer.findMany({ where: { funnelId: { in: funnelIds } }, select: { id: true, funnelId: true, position: true, renewalSwitch: true } })
    : [];
  const stepOf = new Map<string, number>();
  for (const o of offers) {
    const before = offers.filter((x) => x.funnelId === o.funnelId && x.position < o.position).length;
    stepOf.set(o.id, before + 1);
  }
  const events = funnelIds.length
    ? await prisma.postPurchaseEvent.groupBy({
        by: ["funnelId", "offerId", "type"],
        where: { funnelId: { in: funnelIds }, createdAt: { gte: periodFrom } },
        _count: { _all: true },
      })
    : [];
  const stepCount = (a: string, step: number, type: string) =>
    events
      .filter((e) => funnelArm.get(e.funnelId) === a && e.type === type && e.offerId && stepOf.get(e.offerId) === step)
      .reduce((x, e) => x + e._count._all, 0);

  const subsByOrder = new Map<string, typeof subs>();
  for (const s of subs) {
    const list = subsByOrder.get(s.orderId) || [];
    list.push(s);
    subsByOrder.set(s.orderId, list);
  }
  const activeAt = (o: OrderRow, d: number) => {
    const list = subsByOrder.get(o.orderId) || [];
    if (!list.length) return null;
    const t = o.createdAt.getTime() + d * DAY;
    return list.some((s) => !s.cancelledAt || s.cancelledAt.getTime() > t);
  };

  const funnel = arms.map((a) => {
    const vs = visitors.filter((v) => v.variant === a);
    const os = firsts.filter((o) => o.variant === a);
    const matured84 = os.filter((o) => now - o.createdAt.getTime() >= 84 * DAY);
    return {
      arm: a,
      steps: [
        { step: "Visitors", count: vs.reduce((x, v) => x + v.n, 0) },
        { step: "Added to cart", count: vs.reduce((x, v) => x + v.atc, 0) },
        { step: "Checkouts", count: checkouts.filter((c) => c.ab.split("|").includes(`${exp.key}:${a}`)).length },
        { step: "Orders", count: os.length },
        { step: "Post-purchase page loaded (exposure)", count: stepCount(a, 1, "view") },
        { step: "First offer accepted", count: stepCount(a, 1, "accept") },
        { step: "Second offer shown", count: stepCount(a, 2, "view") },
        { step: "Second offer accepted", count: stepCount(a, 2, "accept") },
        { step: "Survey answered", count: surveys.filter((s) => String(s.ab || "").split("|").includes(`${exp.key}:${a}`)).length },
        { step: "Refunded or cancelled", count: os.filter((o) => o.refunded > 0 || o.cancelled).length },
        { step: "Subscription active at day 84", count: matured84.filter((o) => activeAt(o, 84)).length, of: matured84.filter((o) => activeAt(o, 84) !== null).length },
      ],
    };
  });

  // Retention by arm: share of buyers (with a tagged subscription, old enough) still subscribed at each day.
  const retention = arms.map((a) => {
    const os = firsts.filter((o) => o.variant === a && (subsByOrder.get(o.orderId) || []).length);
    const row: any = { arm: a, subscribers: os.length, days: {} };
    for (const d of [28, 56, 84, 112, 180]) {
      const m = os.filter((o) => now - o.createdAt.getTime() >= d * DAY);
      const act = m.filter((o) => activeAt(o, d)).length;
      const renewed = m.filter((o) => (renewalsByParent.get(o.orderId) || []).some((r) => r.createdAt.getTime() <= o.createdAt.getTime() + d * DAY)).length;
      row.days[d] = { n: m.length, active: m.length ? Math.round((act / m.length) * 1000) / 10 : null, renewed: m.length ? Math.round((renewed / m.length) * 1000) / 10 : null };
    }
    return row;
  });

  // Guardrails (treatment vs control). Thresholds from the playbook.
  const rate = (x: number, n: number) => (n ? x / n : 0);
  const pts = (x: number) => Math.round(x * 1000) / 10;
  const armRates = Object.fromEntries(
    arms.map((a) => {
      const os = firsts.filter((o) => o.variant === a);
      const upsellCharges = os.reduce((x, o) => x + Math.max(0, o.charges - 1) + o.upsellDeclines, 0);
      const subsArm = os.filter((o) => (subsByOrder.get(o.orderId) || []).length);
      const cancelBefore = subsArm.filter((o) => {
        const list = subsByOrder.get(o.orderId) || [];
        const firstRenewal = (renewalsByParent.get(o.orderId) || []).map((r) => r.createdAt.getTime()).sort()[0];
        return list.every((s) => s.cancelledAt && (!firstRenewal || s.cancelledAt.getTime() < firstRenewal));
      }).length;
      return [
        a,
        {
          refundCancel: rate(os.filter((o) => o.refunded > 0 || o.cancelled).length, os.length),
          chargeback: rate(os.filter((o) => o.chargeback > 0).length, os.length),
          decline: rate(os.reduce((x, o) => x + o.upsellDeclines, 0), upsellCharges),
          cancelBeforeRenewal: rate(cancelBefore, subsArm.length),
          conversion: rate(os.length, visitorsByArm[a]),
        },
      ];
    }),
  );
  const weights = exp.variants.map((v) => v.weight);
  const fmtP = (p: number | null) => (p === null ? "–" : `p = ${p < 0.001 ? p.toExponential(1) : p.toFixed(3)}`);
  // Exposure (brief v2) = the post-purchase page loading, in every arm: step 1 is shown on every load (control's step 1
  // is offer 2, A/B's is the 3-month offer), so step-1 views per arm are page loads.
  const exposures = arms.map((a) => stepCount(a, 1, "view"));
  const srmExposure = exp.type === "post_purchase" ? srmPValue(exposures, weights) : null;
  // After a change of shares only newer visitors can show whether the split works.
  const splitVisitors = exp.splitChangedAt ? await visitorsSince(exp.id, arms, exp.splitChangedAt) : arms.map((a) => visitorsByArm[a]);
  const srm = srmPValue(splitVisitors, weights);
  const guardrails = [
    ...(exp.type === "post_purchase"
      ? [{ name: "Sample ratio (post-purchase page loads vs planned split)", value: `${exposures.join(" / ")} · ${fmtP(srmExposure)}`, breach: srmExposure !== null && srmExposure < 0.001, arms: null as any }]
      : []),
    { name: "Sample ratio (visitors vs planned split)", value: `${splitVisitors.join(" / ")} · ${fmtP(srm)}`, breach: srm !== null && srm < 0.001, arms: null as any },
    ...arms
      .filter((a) => a !== control)
      .flatMap((a) => {
        const t = armRates[a];
        const c = armRates[control];
        const convP = twoPropP(buyersByArm[a], visitorsByArm[a], buyersByArm[control], visitorsByArm[control]);
        return [
          { name: `${a}: front-end conversion vs control`, value: `${pts(t.conversion)}% vs ${pts(c.conversion)}%${convP !== null ? ` (p = ${convP.toFixed(3)})` : ""}`, breach: exp.type === "post_purchase" && convP !== null && convP < 0.01, arms: a },
          { name: `${a}: refund + cancel rate`, value: `${pts(t.refundCancel)}% vs ${pts(c.refundCancel)}%`, breach: t.refundCancel - c.refundCancel >= 0.01, arms: a },
          { name: `${a}: chargeback rate`, value: `${pts(t.chargeback)}% vs ${pts(c.chargeback)}%`, breach: t.chargeback - c.chargeback >= 0.002, arms: a },
          { name: `${a}: upsell charge decline rate`, value: `${pts(t.decline)}% vs ${pts(c.decline)}%`, breach: t.decline - c.decline >= 0.03, arms: a },
          { name: `${a}: cancel before first renewal`, value: `${pts(t.cancelBeforeRenewal)}% vs ${pts(c.cancelBeforeRenewal)}%`, breach: t.cancelBeforeRenewal - c.cancelBeforeRenewal >= 0.03, arms: a },
        ];
      }),
  ];

  // Cuts (learning only): day-0 contribution per buyer and buyers, by dimension.
  const visitorById = visitorOf;
  const dims: Record<string, (o: OrderRow) => string> = {
    Language: (o) => (o.lang === "es" ? "Spanish" : "English"),
    Device: (o) => visitorById.get(o.visitorId || "")?.device || "unknown",
    "New vs returning": (o) => {
      const r = visitorById.get(o.visitorId || "")?.returning;
      return r === true ? "returning" : r === false ? "new" : "unknown";
    },
    Kids: (o) => String(o.kids || "–"),
    Path: (o) => (o.hasAdults ? "Adults at checkout" : "No adults"),
    Campaign: (o) => visitorById.get(o.visitorId || "")?.campaign || "(none)",
  };
  const cuts = Object.entries(dims).map(([dim, fn]) => {
    const values = new Map<string, Record<string, number[]>>();
    for (const o of firsts) {
      const k = fn(o);
      const row = values.get(k) || Object.fromEntries(arms.map((a) => [a, [] as number[]]));
      if (row[o.variant]) row[o.variant].push(orderContribution(o, costs).contribution);
      values.set(k, row);
    }
    const rows = [...values.entries()]
      .map(([value, byArm]) => ({
        value,
        total: Object.values(byArm).reduce((x, xs) => x + xs.length, 0),
        arms: Object.fromEntries(arms.map((a) => [a, { n: byArm[a].length, perBuyer: r2(mean(byArm[a])) }])),
      }))
      .sort((x, y) => y.total - x.total)
      .slice(0, 8);
    return { dim, rows };
  });

  // Decision (brief v2), on Stage 1 = 30-day contribution per buyer. Looks at 33% / 66% / 100% of N only: before full N
  // an arm stops only for a clear win (P >= 99.5%) or a breach; at full N (and the minimum days) ship at P >= 95%.
  const reached = targetN ? minBuyers / targetN : 0;
  const fullN = reached >= 1 && daysRun >= exp.minDays;
  const stage = fullN ? "Full sample" : reached >= 0.66 ? "Look 2 (66%)" : reached >= 0.33 ? "Look 1 (33%)" : "Before the first look";
  const shipBar = fullN ? 95 : 99.5;
  const breachedArms = new Set(guardrails.filter((g) => g.breach && g.arms).map((g) => g.arms));
  const anySplitBreach = guardrails.some((g) => g.breach && !g.arms);
  const stage1 = scorecard.map((r: any) => ({ arm: r.arm, ...r.windows[30] }));
  const decisionArms = stage1
    .filter((r) => r.arm !== control)
    .map((r) => {
      let status = "Keep running";
      if (anySplitBreach) status = "Stop: split check failed";
      else if (breachedArms.has(r.arm)) status = "Stop: guardrail breach";
      else if (r.pBeat !== null && 100 - r.pBeat >= 90 && stage !== "Before the first look") status = "Kill: ≥ 90% worse than control";
      else if (r.pBeat !== null && r.pBeat >= shipBar && stage !== "Before the first look") status = `Winner candidate (P ${r.pBeat}% ≥ ${shipBar}%)`;
      else if (fullN) status = "Flat at full sample";
      return { arm: r.arm, status, pBeat: r.pBeat, perBuyer: r.perBuyer };
    });
  const winners = decisionArms.filter((d) => d.status.startsWith("Winner"));
  let pick: string | null = null;
  let pickWhy = "";
  if (winners.length === 1) {
    pick = winners[0].arm;
    pickWhy = "Only arm past the bar.";
  } else if (winners.length > 1) {
    // Both beat control: higher contribution per buyer, unless too close to call -> the first test arm (A, less discount).
    const first = arms.filter((a) => a !== control)[0];
    const best = [...winners].sort((x, y) => y.perBuyer - x.perBuyer)[0];
    const h2h = best.arm === first ? null : welch(valuesByWindow[30][best.arm], valuesByWindow[30][first]);
    if (best.arm === first || (h2h && h2h.pBeat >= 0.95)) {
      pick = best.arm;
      pickWhy = "Higher contribution per buyer.";
    } else {
      pick = first;
      pickWhy = `Too close to call (P ${h2h ? Math.round(h2h.pBeat * 1000) / 10 : "–"}%), so ${first}: less discount locked in.`;
    }
  } else if (fullN && decisionArms.every((d) => d.status === "Flat at full sample")) {
    pick = control;
    pickWhy = "Flat at full sample: keep control and log the learning.";
  }
  const decision = { stage, shipBar, window: 30, arms: decisionArms, pick, pickWhy };

  // P&L by arm, to date: every non-excluded order (first orders + renewals), money in the shop currency.
  const acceptRevenue = new Map<string, number>(); // referenceId (checkout token) -> accepted upsell revenue
  if (funnelIds.length) {
    const acc = await prisma.postPurchaseEvent.findMany({
      where: { funnelId: { in: funnelIds }, type: "accept", createdAt: { gte: periodFrom } },
      select: { referenceId: true, revenue: true },
    });
    for (const e of acc) if (e.referenceId) acceptRevenue.set(e.referenceId, (acceptRevenue.get(e.referenceId) || 0) + (e.revenue || 0));
  }
  const pnl = arms.map((a) => {
    const os = orders.filter((o) => o.variant === a && !o.excluded);
    const fs = os.filter((o) => o.kind === "first");
    const rs = os.filter((o) => o.kind === "renewal");
    const sum = (f: (o: OrderRow) => number, list = os) => r2(list.reduce((x, o) => x + f(o), 0));
    const parts = os.map((o) => orderContribution(o, costs));
    const tot = (k: keyof ReturnType<typeof orderContribution>) => r2(parts.reduce((x, p) => x + (p[k] as number), 0));
    const contribution = tot("contribution");
    const upsell = r2(fs.reduce((x, o) => x + (o.checkoutToken ? acceptRevenue.get(o.checkoutToken) || 0 : 0), 0));
    return {
      arm: a,
      buyers: fs.length,
      renewals: rs.length,
      grossSales: sum((o) => (o as any).grossSales || 0),
      discounts: sum((o) => (o as any).discounts || 0),
      shippingCharged: sum((o) => (o as any).shippingCharged || 0),
      tax: sum((o) => (o as any).tax || 0),
      totalCharged: sum((o) => o.total),
      netRevenue: tot("revenue"),
      upsellRevenue: upsell,
      renewalRevenue: sum((o) => o.netRevenue, rs),
      refunds: tot("refunds"),
      chargebacks: tot("chargebacks"),
      cogs: tot("cogs"),
      fulfilment: tot("ship"),
      paymentFees: tot("processor"),
      subscriptionAppFees: tot("subApp"),
      contribution,
      contributionPerBuyer: fs.length ? r2(contribution / fs.length) : 0,
      aov: fs.length ? r2(fs.reduce((x, o) => x + o.netRevenue, 0) / fs.length) : 0,
      marginPct: tot("revenue") ? Math.round((contribution / tot("revenue")) * 1000) / 10 : null,
      cancelled: fs.filter((o) => o.cancelled).length,
    };
  });

  // Orders in this test (newest first): group, what the post-purchase page offered and took, and the subscription that renews.
  const recentFirsts = [...firsts].sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime()).slice(0, 150);
  const tokens = recentFirsts.map((o) => o.checkoutToken).filter(Boolean) as string[];
  const [ppEvents, offerRows] = await Promise.all([
    tokens.length && funnelIds.length
      ? prisma.postPurchaseEvent.findMany({
          where: { funnelId: { in: funnelIds }, referenceId: { in: tokens }, type: { in: ["view", "accept", "decline"] } },
          select: { referenceId: true, offerId: true, type: true, revenue: true },
        })
      : Promise.resolve([] as Array<{ referenceId: string | null; offerId: string | null; type: string; revenue: number | null }>),
    funnelIds.length
      ? prisma.postPurchaseOffer.findMany({ where: { funnelId: { in: funnelIds } }, select: { id: true, productTitle: true, variantTitle: true } })
      : Promise.resolve([] as Array<{ id: string; productTitle: string; variantTitle: string | null }>),
  ]);
  const offerName = new Map(offerRows.map((o) => [o.id, o.productTitle]));
  const orderList = recentFirsts.map((o) => {
    const ev = ppEvents.filter((e) => e.referenceId === o.checkoutToken);
    const shown = [...new Set(ev.filter((e) => e.type === "view" && e.offerId).map((e) => offerName.get(e.offerId!) || "offer"))];
    const taken = ev.filter((e) => e.type === "accept");
    const sub = (subsByOrder.get(o.orderId) || [])[0] as any;
    return {
      orderId: o.orderId,
      name: o.orderName,
      createdAt: o.createdAt.toISOString(),
      arm: o.variant,
      lang: o.lang,
      kids: o.kids,
      charged: o.total,
      cancelled: o.cancelled,
      refunded: o.refunded,
      offerShown: shown,
      offerTaken: taken.map((e) => ({ name: offerName.get(e.offerId || "") || "offer", revenue: e.revenue || 0 })),
      sub: sub
        ? { variant: sub.variantTitle, quantity: sub.quantity, price: sub.price, everyDays: sub.intervalDays, nextCharge: sub.nextChargeAt, status: sub.status }
        : null,
    };
  });

  // The ship / kill call and the sample always use the whole test (pre-registered), never a filtered slice.
  const full: any = filtered ? await contributionReport(shop, experimentId) : null;
  const everyone = filtered ? await visitorCounts(exp.id) : periodVisitors;
  const segments = {
    device: [...new Set(everyone.map((v) => v.device || "unknown"))],
    returning: ["new", "returning"],
    lang: ["en", "es"],
    campaign: [...new Set(everyone.map((v) => v.campaign || "(none)"))].slice(0, 20),
  };
  return {
    filters: { period: filters.period || "all", segment: filters.segment || null, from: periodFrom.toISOString(), applied: filtered },
    segments,
    arms,
    control,
    decision: full ? full.decision : decision,
    pnl,
    orders: orderList,
    exposures: Object.fromEntries(arms.map((a, i) => [a, exposures[i]])),
    costsReady: costsConfigured(costsRow),
    scorecard,
    sample: full ? full.sample : { targetN, preRegistered: !!exp.sampleSizePerArm, minBuyers, reachedPct: targetN ? Math.min(100, Math.round((minBuyers / targetN) * 1000) / 10) : null, daysRun, minDays: exp.minDays },
    funnel,
    retention,
    guardrails,
    cuts,
    excludedOrders: orders.filter((o) => o.excluded).length,
  };
}

/** Event-level CSV: one row per order (first orders and renewals), with the contribution parts. */
export async function contributionCsv(shop: string, experimentId: string, filters: ReportFilters = {}) {
  const exp = await prisma.experiment.findFirst({ where: { id: experimentId, shop } });
  if (!exp) return "";
  const costsRow = await getCosts(shop);
  const costs: Costs = costsRow || NO_COSTS;
  const orders = await prisma.experimentOrder.findMany({ where: { experimentId: exp.id }, orderBy: { createdAt: "asc" } });
  const visitors = await visitorsOfOrders(exp.id, orders);
  // Same filters as the report: keep the first orders (and their renewals) in the period / segment.
  if ((filters.period && PERIOD_HOURS[filters.period]) || filters.segment) {
    const r: any = await contributionReport(shop, experimentId, filters);
    const from = new Date(r?.filters?.from || 0);
    const [d, ...rest] = String(filters.segment || "").split(":");
    const val = rest.join(":");
    const vm = new Map(visitors.map((v) => [v.visitorId, v]));
    const keep = (o: (typeof orders)[number]) => {
      const v = vm.get(o.visitorId || "");
      if (o.createdAt < from) return false;
      if (!filters.segment) return true;
      if (d === "lang") return (o.lang === "es" ? "es" : "en") === val;
      if (!v) return false;
      if (d === "device") return (v.device || "unknown") === val;
      if (d === "returning") return (v.returning === true ? "returning" : v.returning === false ? "new" : "unknown") === val;
      if (d === "campaign") return (v.campaign || "(none)") === val;
      return true;
    };
    const ids = new Set(orders.filter((o) => o.kind === "first" && keep(o)).map((o) => o.orderId));
    orders.splice(0, orders.length, ...orders.filter((o) => (o.kind === "first" ? ids.has(o.orderId) : !!o.parentOrderId && ids.has(o.parentOrderId))));
  }
  const vmap = new Map(visitors.map((v) => [v.visitorId, v]));
  const funnelIdsCsv = (await prisma.experimentVariant.findMany({ where: { experimentId: exp.id }, select: { funnelIds: true } })).flatMap((v) =>
    parseJsonArray<string>(v.funnelIds),
  );
  const upsellByToken = new Map<string, number>();
  if (funnelIdsCsv.length) {
    const acc = await prisma.postPurchaseEvent.findMany({
      where: { funnelId: { in: funnelIdsCsv }, type: "accept" },
      select: { referenceId: true, revenue: true },
    });
    for (const e of acc) if (e.referenceId) upsellByToken.set(e.referenceId, (upsellByToken.get(e.referenceId) || 0) + (e.revenue || 0));
  }
  const head = [
    "test", "arm", "kind", "order", "order_id", "parent_order_id", "created_at", "visitor_id", "device", "returning", "campaign",
    "lang", "kids", "adults_in_order", "kids_bags", "adult_bags", "total_charged", "net_revenue", "refunds", "chargebacks", "cogs",
    "ship_3pl", "payment_fees", "charges", "upsell_declines", "cancelled", "excluded", "contribution",
    "gross_sales", "discounts", "discount_codes", "shipping_charged", "tax", "upsell_revenue", "processor_fees", "subscription_app_fees",
    "subscription", "installments", "gateway", "country", "region", "chargeback_count",
  ];
  const esc = (v: any) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [head.join(",")];
  for (const o of orders) {
    const c = orderContribution(o, costs);
    const v = o.visitorId ? vmap.get(o.visitorId) : undefined;
    lines.push(
      [
        exp.code || exp.key, o.variant, o.kind, o.orderName, o.orderId, o.parentOrderId, o.createdAt.toISOString(), o.visitorId, v?.device, v?.returning,
        v?.campaign, o.lang, o.kids, o.hasAdults, o.kidsBags, o.adultBags, o.total, o.netRevenue, r2(c.refunds), r2(c.chargebacks), r2(c.cogs),
        r2(c.ship), r2(c.fees), o.charges, o.upsellDeclines, o.cancelled, o.excluded, r2(c.contribution),
        (o as any).grossSales, (o as any).discounts, (o as any).discountCodes, (o as any).shippingCharged, (o as any).tax,
        o.checkoutToken ? r2(upsellByToken.get(o.checkoutToken) || 0) : 0, r2(c.processor), r2(c.subApp),
        (o as any).subscription, (o as any).installments, (o as any).gateway, (o as any).country, (o as any).region, (o as any).chargebackCount,
      ]
        .map(esc)
        .join(","),
    );
  }
  return lines.join("\n");
}
