import type { Prisma } from "@prisma/client";
import prisma from "../db.server";
import { type Costs, costsConfigured, getCosts, orderContribution } from "./contribution.server";
import { parseAccountIds } from "./metaSpend.server";
import { allocateSpend, breakEvenRate, compare, offerVerdict, perVisitor, type SpendRow, type VisitRow } from "./offerMath";
import { retention } from "./retention";
import { visitorsSince } from "./splitCheck.server";
import { quantile, srmPValue, twoPropP } from "./stats";

/*
 * Numbers behind the shared results page (/r/<token>): one page test, offer against offer.
 *
 * - Visitors and add to carts come from the test's own beacon, orders from Shopify's order webhooks, ad spend from Meta.
 * - Days are the ad account's days, so a day here is the same day as in Ads Manager.
 * - Ad spend per offer: see allocateSpend (each campaign's spend, split by where its visitors landed).
 * - Profit = net revenue - refunds - chargebacks - product, shipping and fees (A/B Tests -> Costs). Ad spend is taken off
 *   separately, because both offers get their visitors from the same ads.
 */

const DAY = 86400000;
const MIN = 60000;
/** Renewals are every 4 weeks; a week of slack covers retries on failed cards. */
const RENEWAL_WINDOW = 35 * DAY;
const MIN_RENEWALS_DUE = 50;

export type Period = "all" | "today" | "yesterday" | "7d";
export type PageFilter = "all" | "en" | "es";
export const PERIODS: Period[] = ["all", "7d", "yesterday", "today"];

const r2 = (x: number) => Math.round(x * 100) / 100;
const div = (a: number, b: number) => (b ? a / b : null);

export function tzOffset(ms: number, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, Number(p.value)]),
  );
  return Math.round((Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(ms / 1000) * 1000) / MIN);
}

export const isEs = (page?: string | null) => /gomitas|ninos|niños/i.test(page || "");

const cache = new Map<string, { at: number; data: any }>();
const CACHE_MS = 60000;

export async function offerReport(token: string, filters: { period: Period; page: PageFilter }) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const exp = await prisma.experiment.findUnique({ where: { shareToken: token }, include: { variants: { orderBy: { position: "asc" } } } });
  if (!exp || exp.type !== "pdp") return null;
  const key = `${exp.id}|${exp.updatedAt.getTime()}|${filters.period}|${filters.page}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data as OfferReport;
  const data = await build(exp, filters);
  if (cache.size > 200) cache.clear();
  cache.set(key, { at: Date.now(), data });
  return data;
}

/** Ad spend per order for each group over the whole test; empty until ad spend is connected. */
export async function spendPerOrder(experimentId: string): Promise<Record<string, number | null>> {
  const exp = await prisma.experiment.findUnique({ where: { id: experimentId }, include: { variants: { orderBy: { position: "asc" } } } });
  if (!exp || !(await prisma.adSpendDay.count({ where: { shop: exp.shop } }))) return {};
  const r = await build(exp, { period: "all", page: "all" });
  return Object.fromEntries(r.offers.map((o) => [o.key, o.cpa]));
}

/** Each offer's share of the visitors, in % with one decimal. */
const shares = (list: number[]) => {
  const all = list.reduce((x, y) => x + y, 0);
  return list.map((n) => (all ? Math.round((n / all) * 1000) / 10 : null));
};

type Exp = Prisma.ExperimentGetPayload<{ include: { variants: true } }>;
export type OfferReport = Awaited<ReturnType<typeof build>>;

async function build(exp: Exp, filters: { period: Period; page: PageFilter }) {
  const now = Date.now();
  const costsRow = await getCosts(exp.shop);
  const costs = (costsRow || { kidsBagCogs: 0, adultBagCogs: 0, shipPerOrder: 0, shipPerExtraBag: 0, feePercent: 0, feeFixed: 0, chargebackFee: 0 }) as Costs;
  const timeZone = costsRow?.metaTimezone || "America/New_York";
  const offset = tzOffset(now, timeZone); // one offset for the whole test: a clock change moves the days before it by an hour
  const dayOf = (ms: number) => new Date(ms + offset * MIN).toISOString().slice(0, 10);
  const dayStart = (day: string) => Date.parse(`${day}T00:00:00Z`) - offset * MIN;

  const arms = exp.variants.map((v) => v.key);
  const control = arms[0];
  const weights = Object.fromEntries(exp.variants.map((v) => [v.key, v.weight]));
  const started = exp.startedAt?.getTime() ?? null;
  const testFrom = started ?? now;
  const testTo = exp.endedAt?.getTime() ?? now;
  const today = dayOf(testTo);
  const from = Math.max(
    testFrom,
    filters.period === "today" ? dayStart(today) : filters.period === "yesterday" ? dayStart(today) - DAY : filters.period === "7d" ? dayStart(today) - 6 * DAY : testFrom,
  );
  const to = filters.period === "yesterday" ? Math.max(from, dayStart(today)) : testTo + 1;

  // Visitors per offer, page, day and campaign (counted in SQL: a busy test has hundreds of thousands).
  const visitRows = await prisma.$queryRaw<Array<{ variant: string; es: number | bigint; day: string; campaign: string | null; n: bigint; atc: bigint }>>`
    SELECT variant,
           (COALESCE(page, '') LIKE '%gomitas%' OR COALESCE(page, '') LIKE '%ninos%') AS es,
           DATE_FORMAT(DATE_ADD(createdAt, INTERVAL ${offset} MINUTE), '%Y-%m-%d') AS day,
           COALESCE(entryCampaign, campaign) AS campaign,
           COUNT(*) AS n,
           SUM(atcAt IS NOT NULL) AS atc
    FROM ExperimentVisitor
    WHERE experimentId = ${exp.id}
    GROUP BY 1, 2, 3, 4`;
  const visits = visitRows
    .map((v) => ({ arm: v.variant, lang: Number(v.es) ? "es" : "en", day: String(v.day), campaign: v.campaign, n: Number(v.n), atc: Number(v.atc) }))
    .filter((v) => arms.includes(v.arm));

  const [orders, orderVisitors, subs, spendRows] = await Promise.all([
    prisma.experimentOrder.findMany({ where: { experimentId: exp.id, excluded: false } }),
    prisma.$queryRaw<Array<{ orderId: string; page: string | null; campaign: string | null }>>`
      SELECT o.orderId, v.page, COALESCE(v.entryCampaign, v.campaign) AS campaign
      FROM ExperimentOrder o
      JOIN ExperimentVisitor v ON v.experimentId = o.experimentId AND v.visitorId = o.visitorId
      WHERE o.experimentId = ${exp.id} AND o.kind = 'first'`,
    prisma.experimentSub.findMany({ where: { experimentId: exp.id, tagStatus: "tagged" }, select: { orderId: true, cancelledAt: true, intervalDays: true } }),
    started
      ? prisma.adSpendDay.findMany({ where: { shop: exp.shop, date: { gte: dayOf(testFrom), lte: dayOf(testTo) } } })
      : Promise.resolve([]),
  ]);

  // Ad spend, split over offer x page. The first and last day only count for the hours the test ran.
  const cells = arms.flatMap((a) => [`${a}|en`, `${a}|es`]);
  const langShare = (l: string) => {
    const all = visits.reduce((x, v) => x + v.n, 0);
    return all ? visits.reduce((x, v) => x + (v.lang === l ? v.n : 0), 0) / all : 0.5;
  };
  const cellWeights = Object.fromEntries(cells.map((c) => [c, (weights[c.split("|")[0]] || 0) * langShare(c.split("|")[1])]));
  const dayShare = (date: string) => {
    const a = dayStart(date);
    const b = Math.min(a + DAY, now);
    const inTest = Math.min(b, testTo) - Math.max(a, testFrom);
    return b > a ? (Math.max(0, inTest) / (b - a)) * (exp.trafficPercent / 100) : 0;
  };
  const inPeriod = (day: string) => day >= dayOf(from) && day <= dayOf(Math.max(from, to - 1));
  const spendList: SpendRow[] = spendRows.map((s) => ({ date: s.date, campaignId: s.campaignId, campaignName: s.campaignName, spend: s.spend, landingViews: s.landingViews }));
  const visitList: VisitRow[] = visits.map((v) => ({ day: v.day, arm: `${v.arm}|${v.lang}`, campaign: v.campaign, n: v.n }));
  const spend = allocateSpend({
    arms: cells,
    weights: cellWeights,
    spend: spendList.filter((s) => inPeriod(s.date)),
    visits: visitList.filter((v) => inPeriod(v.day)),
    dayShare,
  });
  const cellIn = (c: string, a: string) => c.startsWith(`${a}|`) && (filters.page === "all" || c.endsWith(`|${filters.page}`));
  const pickArm = (row: Record<string, number> | undefined, a: string) => cells.reduce((x, c) => x + (cellIn(c, a) ? row?.[c] || 0 : 0), 0);
  const spendReady = spendRows.length > 0;

  // Orders: first orders in the period, with everything that hangs off them.
  const visitorOf = new Map(orderVisitors.map((v) => [v.orderId, v]));
  const langOf = (o: (typeof orders)[number]) => {
    const v = visitorOf.get(o.orderId);
    return v?.page ? (isEs(v.page) ? "es" : "en") : o.lang === "es" ? "es" : "en";
  };
  const pageOk = (l: string) => filters.page === "all" || filters.page === l;
  const allFirsts = orders.filter((o) => o.kind === "first" && arms.includes(o.variant) && pageOk(langOf(o)));
  const firsts = allFirsts.filter((o) => o.createdAt.getTime() >= from && o.createdAt.getTime() < to);
  const children = new Map<string, typeof orders>();
  for (const o of orders) {
    if (o.kind === "first" || !o.parentOrderId) continue;
    const list = children.get(o.parentOrderId) || [];
    list.push(o);
    children.set(o.parentOrderId, list);
  }
  const kids = (o: (typeof orders)[number], kind: string) => (children.get(o.orderId) || []).filter((c) => c.kind === kind);
  const profitOf = (o: (typeof orders)[number]) => orderContribution(o, costs).contribution;
  const firstValue = (o: (typeof orders)[number]) => profitOf(o) + kids(o, "addon").reduce((x, a) => x + profitOf(a), 0);
  const withRenewal = (o: (typeof orders)[number]) =>
    firstValue(o) + kids(o, "renewal").reduce((x, r) => x + (r.createdAt.getTime() - o.createdAt.getTime() <= RENEWAL_WINDOW ? profitOf(r) : 0), 0);
  const subsOf = new Map<string, typeof subs>();
  for (const s of subs) subsOf.set(s.orderId, [...(subsOf.get(s.orderId) || []), s]);

  const visitorsOf = (a: string, ok: (day: string) => boolean) => visits.reduce((x, v) => x + (v.arm === a && pageOk(v.lang) && ok(v.day) ? v.n : 0), 0);
  /** Buyers' values with the top 1% capped (pooled), so one odd order can't decide the test. */
  const capped = (list: typeof orders, value: (o: (typeof orders)[number]) => number) => {
    const raw = list.map((o) => ({ arm: o.variant, v: value(o) }));
    const cap = quantile(raw.map((x) => x.v), 0.99);
    return Object.fromEntries(arms.map((a) => [a, raw.filter((x) => x.arm === a).map((x) => Math.min(x.v, cap))]));
  };
  const firstVals = capped(firsts, firstValue);

  const checkoutRows =
    filters.page === "all" && started
      ? await prisma.experimentCheckout.groupBy({
          by: ["ab"],
          where: { shop: exp.shop, ab: { contains: `${exp.key}:` }, createdAt: { gte: new Date(from), lt: new Date(to) } },
          _count: { _all: true },
        })
      : null;

  const offers = arms.map((a) => {
    const os = firsts.filter((o) => o.variant === a);
    const visitors = visitorsOf(a, inPeriod);
    const addToCarts = visits.reduce((x, v) => x + (v.arm === a && pageOk(v.lang) && inPeriod(v.day) ? v.atc : 0), 0);
    const checkouts = checkoutRows
      ? checkoutRows.filter((c) => c.ab.split("|").includes(`${exp.key}:${a}`)).reduce((x, c) => x + c._count._all, 0)
      : null;
    const adSpend = pickArm(spend.byArm, a);
    const adOrders = os.filter((o) => spend.paidCampaign(visitorOf.get(o.orderId)?.campaign)).length;
    const withAddons = os.flatMap((o) => [o, ...kids(o, "addon")]);
    const revenue = withAddons.reduce((x, o) => x + o.netRevenue, 0);
    const profit = os.reduce((x, o) => x + firstValue(o), 0);
    // Renewals follow the buyers of the period, whenever the renewal itself happens.
    const due = os.filter((o) => now - o.createdAt.getTime() >= RENEWAL_WINDOW);
    const renewed = due.filter((o) => kids(o, "renewal").length).length;
    const renewals = os.flatMap((o) => kids(o, "renewal"));
    const subscribers = os.filter((o) => subsOf.has(o.orderId));
    const cancelled = subscribers.filter((o) => subsOf.get(o.orderId)!.every((s) => s.cancelledAt)).length;
    const v = exp.variants.find((x) => x.key === a)!;
    return {
      key: a,
      name: v.name,
      isControl: a === control,
      visitors,
      addToCarts,
      checkouts,
      orders: os.length,
      conversion: div(os.length, visitors),
      adSpend: r2(adSpend),
      cpa: spendReady && os.length ? r2(adSpend / os.length) : null,
      adOrders,
      adCpa: spendReady && adOrders ? r2(adSpend / adOrders) : null,
      revenue: r2(revenue),
      aov: os.length ? r2(revenue / os.length) : null,
      profit: r2(profit),
      profitPerOrder: os.length ? r2(profit / os.length) : null,
      profitPerVisitor: visitors ? perVisitor(firstVals[a], visitors).mean : null,
      profitAfterAds: spendReady ? r2(profit - adSpend) : null,
      refunds: os.filter((o) => o.refunded > 0 || o.cancelled).length,
      chargebacks: os.filter((o) => o.chargeback > 0).length,
      subscribers: subscribers.length,
      cancelled,
      renewalsDue: due.length,
      renewed,
      renewalRevenue: r2(renewals.reduce((x, o) => x + o.netRevenue, 0)),
      renewalProfit: r2(renewals.reduce((x, o) => x + profitOf(o), 0)),
    };
  });

  // Verdict: always on the whole test and the chosen page, whatever the period.
  const wholeOrders = Object.fromEntries(arms.map((a) => [a, allFirsts.filter((o) => o.variant === a).length]));
  const challenger = arms.find((a) => a !== control) || control;
  const cutoff = now - RENEWAL_WINDOW;
  const cutoffDay = dayOf(cutoff);
  const matured = allFirsts.filter((o) => dayOf(o.createdAt.getTime()) < cutoffDay);
  const renewalReady = [control, challenger].every((a) => matured.filter((o) => o.variant === a).length >= MIN_RENEWALS_DUE);
  const basis = renewalReady
    ? { vals: capped(matured, withRenewal), visitors: (a: string) => visitorsOf(a, (d) => d < cutoffDay) }
    : { vals: capped(allFirsts, firstValue), visitors: (a: string) => visitorsOf(a, () => true) };
  const cPer = perVisitor(basis.vals[control], basis.visitors(control));
  const tPer = perVisitor(basis.vals[challenger], basis.visitors(challenger));
  const cmp = compare(tPer, cPer);
  const wholeVisitors = arms.map((a) => visits.reduce((x, v) => x + (v.arm === a ? v.n : 0), 0));
  // After a change of shares only the visitors who came since can show whether the new split works.
  const checkedVisitors = exp.splitChangedAt ? await visitorsSince(exp.id, arms, exp.splitChangedAt) : wholeVisitors;
  const srm = srmPValue(checkedVisitors, arms.map((a) => weights[a] || 0));
  const splitOk = srm === null || srm >= 0.001;
  const daysRun = started ? Math.floor((testTo - testFrom) / DAY) : 0;
  const shortDate = (ms: number) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone }).format(new Date(ms));
  const verdict = offerVerdict({
    visitors: arms.reduce((x, a) => x + visitorsOf(a, () => true), 0),
    daysRun,
    minDays: exp.minDays,
    minOrders: Math.min(...arms.map((a) => wholeOrders[a])),
    pBeat: cmp.pBeat,
    splitOk,
    renewalReady,
    renewalFrom: started && now < started + 28 * DAY ? shortDate(started + 28 * DAY) : null,
    ended: exp.status === "ended",
  });
  const tBuyers = basis.vals[challenger].length;
  const need = breakEvenRate(cPer.mean, tBuyers ? basis.vals[challenger].reduce((x, y) => x + y, 0) / tBuyers : 0);

  // Retention: every buyer of the test, whatever the period. Renewals and cancellations keep coming in after it ended.
  const kept = arms.map((a) => ({
    key: a,
    ...retention(
      allFirsts
        .filter((o) => o.variant === a)
        .map((o) => ({
          orderedAt: o.createdAt.getTime(),
          subs: (subsOf.get(o.orderId) || []).map((s) => ({ cancelledAt: s.cancelledAt?.getTime() ?? null, intervalDays: s.intervalDays })),
          renewals: kids(o, "renewal").filter((x) => !x.cancelled && x.netRevenue > 0).map((x) => x.createdAt.getTime()),
        })),
      now,
    ),
  }));

  // Day by day.
  const days: string[] = [];
  if (started) for (let t = dayStart(dayOf(from)); t < Math.max(to, from + 1); t += DAY) days.push(dayOf(t + DAY / 2));
  const daily = days.map((day) => ({
    day,
    partial: day === dayOf(now) && exp.status === "running",
    offers: Object.fromEntries(
      arms.map((a) => {
        const n = visitorsOf(a, (d) => d === day);
        const os = firsts.filter((o) => o.variant === a && dayOf(o.createdAt.getTime()) === day);
        const money = pickArm(spend.byDay[day], a);
        return [
          a,
          {
            visitors: n,
            orders: os.length,
            spend: r2(money),
            conversion: div(os.length, n),
            cpa: spendReady && os.length && money > 0 ? r2(money / os.length) : null,
            profit: r2(os.reduce((x, o) => x + firstValue(o), 0) - (spendReady ? money : 0)),
          },
        ];
      }),
    ),
  }));

  const campaignOrders = new Map<string, Record<string, number>>();
  for (const o of firsts) {
    const id = spend.campaignId(visitorOf.get(o.orderId)?.campaign);
    if (!id) continue;
    const row = campaignOrders.get(id) || Object.fromEntries(arms.map((a) => [a, 0]));
    row[o.variant]++;
    campaignOrders.set(id, row);
  }
  const campaigns = spend.campaigns.map((c) => ({
    id: c.id,
    name: c.name,
    spend: r2(c.spend),
    counted: c.counted,
    match: c.match === null ? null : Math.round(Math.min(1, c.match) * 100),
    offers: Object.fromEntries(
      arms.map((a) => {
        const s = pickArm(Object.fromEntries(cells.map((x) => [x, c.byArm[x].spend])), a);
        const n = pickArm(Object.fromEntries(cells.map((x) => [x, c.byArm[x].visitors])), a);
        const os = campaignOrders.get(c.id)?.[a] || 0;
        return [a, { spend: r2(s), visitors: n, orders: os, cpa: os ? r2(s / os) : null }];
      }),
    ),
  }));
  const periodVisits = visits.filter((v) => inPeriod(v.day) && pageOk(v.lang));
  const tagged = periodVisits.reduce((x, v) => x + (spend.paidCampaign(v.campaign) ? v.n : 0), 0);
  const allVisitors = periodVisits.reduce((x, v) => x + v.n, 0);
  const c0 = offers.find((o) => o.key === control)!;
  const t0 = offers.find((o) => o.key === challenger)!;

  return {
    kind: "offer" as const,
    test: {
      name: exp.name,
      status: exp.status,
      startedAt: started ? new Date(started).toISOString() : null,
      endedAt: exp.endedAt ? exp.endedAt.toISOString() : null,
      day: started ? daysRun + 1 : 0,
      minDays: exp.minDays,
      orderCap: exp.orderCap,
      capReached: !!exp.capReachedAt,
      alert: exp.alertText,
      weights: arms.map((a) => Math.round(((weights[a] || 0) / (arms.reduce((x, k) => x + (weights[k] || 0), 0) || 1)) * 100)),
    },
    control,
    challenger,
    filters,
    timeZone,
    generatedAt: new Date(now).toISOString(),
    verdict,
    compare: {
      conversionP: c0.visitors && t0.visitors ? twoPropP(t0.orders, t0.visitors, c0.orders, c0.visitors) : null,
      perVisitor: { control: cPer.mean, test: tPer.mean, diff: cmp.diff, low: cmp.low, high: cmp.high, pBeat: cmp.pBeat },
      withRenewals: renewalReady,
      needConversion: need,
      testConversion: div(tBuyers, basis.visitors(challenger)),
    },
    offers,
    retention: kept.map((k) => ({ ...k, cycles: k.cycles.map((x) => ({ ...x, readyAt: x.readyAt === null ? null : shortDate(x.readyAt) })) })),
    daily,
    campaigns,
    data: {
      spendReady,
      accounts: parseAccountIds(costsRow?.metaAccountIds).length,
      spendSyncedAt: costsRow?.metaSyncedAt?.toISOString() || null,
      spendProblem: !!costsRow?.metaSyncError,
      spendLeftOut: r2(spend.left),
      taggedShare: allVisitors ? Math.round((tagged / allVisitors) * 100) : null,
      splitOk,
      split: shares(wholeVisitors),
      checkedSplit: shares(checkedVisitors),
      costsReady: costsConfigured(costsRow),
    },
  };
}
