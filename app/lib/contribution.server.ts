import prisma from "../db.server";
import { parseJsonArray } from "./postPurchase.shared";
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
    contribution: o.netRevenue - refunds - cb - cogs - ship - fees,
  };
}

const r2 = (x: number) => Math.round(x * 100) / 100;

export async function contributionReport(shop: string, experimentId: string) {
  const exp = await prisma.experiment.findFirst({ where: { id: experimentId, shop }, include: { variants: { orderBy: { position: "asc" } } } });
  if (!exp) return null;
  const costsRow = await getCosts(shop);
  const costs: Costs = costsRow || NO_COSTS;
  const arms = exp.variants.map((v) => v.key);
  const control = arms[0];
  const now = Date.now();

  const [orders, visitors, subs, checkouts, surveys] = await Promise.all([
    prisma.experimentOrder.findMany({ where: { experimentId: exp.id } }),
    prisma.experimentVisitor.findMany({
      where: { experimentId: exp.id },
      select: { visitorId: true, variant: true, device: true, returning: true, campaign: true, atcAt: true },
    }),
    prisma.experimentSub.findMany({ where: { experimentId: exp.id, tagStatus: "tagged" } }),
    prisma.experimentCheckout.findMany({ where: { shop, ab: { contains: `${exp.key}:` }, createdAt: { gte: exp.startedAt || exp.createdAt } }, select: { ab: true } }),
    prisma.surveyResponse.findMany({ where: { shop, ab: { contains: `${exp.key}:` } }, select: { ab: true } }),
  ]);

  const firsts = orders.filter((o) => o.kind === "first" && !o.excluded);
  const renewalsByParent = new Map<string, OrderRow[]>();
  for (const o of orders) {
    if (o.kind !== "renewal" || o.excluded || !o.parentOrderId) continue;
    const list = renewalsByParent.get(o.parentOrderId) || [];
    list.push(o);
    renewalsByParent.set(o.parentOrderId, list);
  }

  // Contribution per buyer per window.
  const buyerValue = (o: OrderRow, w: number) => {
    let v = orderContribution(o, costs).contribution;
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

  const visitorsByArm = Object.fromEntries(arms.map((a) => [a, visitors.filter((v) => v.variant === a).length]));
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

  // Sample size: pre-registered, or estimated for a 10% change in day-0 contribution per buyer vs control.
  const d0All = Object.values(valuesByWindow[0]).flat();
  const estimatedN = requiredN(variance(d0All), Math.abs(mean(valuesByWindow[0][control] || [])) * 0.1);
  const targetN = exp.sampleSizePerArm || estimatedN;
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
        where: { funnelId: { in: funnelIds }, createdAt: { gte: exp.startedAt || exp.createdAt } },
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
        { step: "Visitors", count: vs.length },
        { step: "Added to cart", count: vs.filter((v) => v.atcAt).length },
        { step: "Checkouts", count: checkouts.filter((c) => c.ab.split("|").includes(`${exp.key}:${a}`)).length },
        { step: "Orders", count: os.length },
        { step: "Offer 1 shown", count: stepCount(a, 1, "view") },
        { step: "Offer 1 accepted", count: stepCount(a, 1, "accept") },
        { step: "Offer 2 shown", count: stepCount(a, 2, "view") },
        { step: "Offer 2 accepted", count: stepCount(a, 2, "accept") },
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
  const srm = srmPValue(arms.map((a) => visitorsByArm[a]), weights);
  const guardrails = [
    { name: "Sample ratio (visitors vs planned split)", value: srm === null ? "–" : `p = ${srm < 0.001 ? srm.toExponential(1) : srm.toFixed(3)}`, breach: srm !== null && srm < 0.001, arms: null as any },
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
  const visitorById = new Map(visitors.map((v) => [v.visitorId, v]));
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

  return {
    arms,
    control,
    costsReady: costsConfigured(costsRow),
    scorecard,
    sample: { targetN, preRegistered: !!exp.sampleSizePerArm, minBuyers, reachedPct: targetN ? Math.min(100, Math.round((minBuyers / targetN) * 1000) / 10) : null, daysRun, minDays: exp.minDays },
    funnel,
    retention,
    guardrails,
    cuts,
    excludedOrders: orders.filter((o) => o.excluded).length,
  };
}

/** Event-level CSV: one row per order (first orders and renewals), with the contribution parts. */
export async function contributionCsv(shop: string, experimentId: string) {
  const exp = await prisma.experiment.findFirst({ where: { id: experimentId, shop } });
  if (!exp) return "";
  const costsRow = await getCosts(shop);
  const costs: Costs = costsRow || NO_COSTS;
  const [orders, visitors] = await Promise.all([
    prisma.experimentOrder.findMany({ where: { experimentId: exp.id }, orderBy: { createdAt: "asc" } }),
    prisma.experimentVisitor.findMany({ where: { experimentId: exp.id } }),
  ]);
  const vmap = new Map(visitors.map((v) => [v.visitorId, v]));
  const head = [
    "test", "arm", "kind", "order", "order_id", "parent_order_id", "created_at", "visitor_id", "device", "returning", "campaign",
    "lang", "kids", "adults_in_order", "kids_bags", "adult_bags", "total_charged", "net_revenue", "refunds", "chargebacks", "cogs",
    "ship_3pl", "payment_fees", "charges", "upsell_declines", "cancelled", "excluded", "contribution",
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
      ]
        .map(esc)
        .join(","),
    );
  }
  return lines.join("\n");
}
