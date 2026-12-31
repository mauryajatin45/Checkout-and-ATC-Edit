import prisma from "../db.server";
import { type Costs, costsConfigured, getCosts, orderContribution } from "./contribution.server";
import { paidOffers } from "./declinedUpsells";
import { type PageFilter, type Period, tzOffset } from "./offerReport.server";
import { parseJsonArray } from "./postPurchase.shared";
import { mean, quantile, requiredN, srmPValue, variance, welch } from "./stats";
import { upsellVerdict } from "./upsellVerdict";

/*
 * Numbers behind the shared results page (/r/<token>) for an after-checkout (post-purchase) test: up to four groups,
 * each with its own offers, compared per order.
 *
 * - Every order in a group counts, whether or not the buyer saw the offer page (Shopify skips it for Apple Pay and
 *   others). Wallets are spread evenly over the groups, so this keeps the comparison fair.
 * - Shown / taken come from the offer page itself, matched to the order by its checkout token. An accepted offer whose
 *   charge the bank declined doesn't count as taken.
 * - Orders in the test group of a product page test are left out: those buyers can get a different after-checkout offer.
 * - Profit = net revenue (add-ons included) - refunds - chargebacks - product, shipping and fees.
 */

const DAY = 86400000;
const MIN = 60000;
/** The decision window: long enough for the first 4-week renewal, which a 3-month box buyer skips. */
export const WINDOW_DAYS = 30;
const MIN_MATURED = 50;
/** Days with fewer orders than this aren't drawn: one accepted offer would look like a spike. */
const MIN_DAY = 10;

const r2 = (x: number) => Math.round(x * 100) / 100;
const div = (a: number, b: number) => (b ? a / b : null);

/** One name for the English and Spanish version of the same offer. */
export function offerLabel(o: { renewalSwitch: boolean; productTitle: string }) {
  if (o.renewalSwitch) return "3-month box";
  if (/adult/i.test(o.productTitle)) return "Adult gummies";
  if (/kids|niñ|nino/i.test(o.productTitle)) return "Extra kids bags";
  return o.productTitle;
}

const cache = new Map<string, { at: number; data: any }>();
const CACHE_MS = 60000;

export async function upsellReport(token: string, filters: { period: Period; page: PageFilter }) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const exp = await prisma.experiment.findUnique({ where: { shareToken: token }, include: { variants: { orderBy: { position: "asc" } } } });
  if (!exp || exp.type !== "post_purchase") return null;
  const key = `${exp.id}|${exp.updatedAt.getTime()}|${filters.period}|${filters.page}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data as UpsellReport;
  const data = await build(exp, filters);
  if (cache.size > 200) cache.clear();
  cache.set(key, { at: Date.now(), data });
  return data;
}

type Exp = NonNullable<Awaited<ReturnType<typeof findExp>>>;
const findExp = (id: string) => prisma.experiment.findUnique({ where: { id }, include: { variants: true } });
export type UpsellReport = Awaited<ReturnType<typeof build>>;

async function build(exp: Exp, filters: { period: Period; page: PageFilter }) {
  const now = Date.now();
  const costsRow = await getCosts(exp.shop);
  const costs = (costsRow || { kidsBagCogs: 0, adultBagCogs: 0, shipPerOrder: 0, shipPerExtraBag: 0, feePercent: 0, feeFixed: 0, chargebackFee: 0 }) as Costs;
  const timeZone = costsRow?.metaTimezone || "America/New_York";
  const offset = tzOffset(now, timeZone);
  const dayOf = (ms: number) => new Date(ms + offset * MIN).toISOString().slice(0, 10);
  const dayStart = (day: string) => Date.parse(`${day}T00:00:00Z`) - offset * MIN;

  const arms = exp.variants.map((v) => v.key);
  const control = arms[0];
  const weights = exp.variants.map((v) => v.weight);
  const started = exp.startedAt?.getTime() ?? null;
  const testFrom = started ?? now;
  const testTo = exp.endedAt?.getTime() ?? now;
  const today = dayOf(testTo);
  const from = Math.max(
    testFrom,
    filters.period === "today" ? dayStart(today) : filters.period === "yesterday" ? dayStart(today) - DAY : filters.period === "7d" ? dayStart(today) - 6 * DAY : testFrom,
  );
  const to = filters.period === "yesterday" ? Math.max(from, dayStart(today)) : testTo + 1;

  const armOf = new Map<string, string>();
  for (const v of exp.variants) for (const id of parseJsonArray<string>(v.funnelIds)) armOf.set(id, v.key);
  const funnelIds = [...armOf.keys()];

  const [orders, subs, events, offerRows, cards, pageTests] = await Promise.all([
    prisma.experimentOrder.findMany({ where: { experimentId: exp.id, excluded: false } }),
    prisma.experimentSub.findMany({ where: { experimentId: exp.id, tagStatus: "tagged" }, select: { orderId: true, cancelledAt: true } }),
    funnelIds.length
      ? prisma.postPurchaseEvent.findMany({
          where: { funnelId: { in: funnelIds }, type: { in: ["view", "accept"] }, createdAt: { gte: new Date(testFrom) } },
          select: { referenceId: true, funnelId: true, offerId: true, type: true, revenue: true },
        })
      : Promise.resolve([]),
    funnelIds.length
      ? prisma.postPurchaseOffer.findMany({ where: { funnelId: { in: funnelIds } }, select: { id: true, productTitle: true, renewalSwitch: true } })
      : Promise.resolve([]),
    prisma.threeMonthThankYou.findMany({ where: { shop: exp.shop, experimentKey: exp.key }, select: { orderId: true, status: true } }),
    prisma.experiment.findMany({ where: { shop: exp.shop, type: "pdp" }, include: { variants: { orderBy: { position: "asc" } } } }),
  ]);

  const elsewhere = pageTests.length
    ? await prisma.experimentOrder.findMany({
        where: { OR: pageTests.map((t) => ({ experimentId: t.id, kind: "first", variant: { not: t.variants[0]?.key || "" } })) },
        select: { orderId: true },
      })
    : [];
  const leftOut = new Set(elsewhere.map((o) => o.orderId));

  type Row = (typeof orders)[number];
  const pageOk = (o: Row) => filters.page === "all" || (o.lang === "es" ? "es" : "en") === filters.page;
  const inTest = orders.filter((o) => o.kind === "first" && arms.includes(o.variant) && pageOk(o));
  const allFirsts = inTest.filter((o) => !leftOut.has(o.orderId));
  const inPeriod = (o: Row) => o.createdAt.getTime() >= from && o.createdAt.getTime() < to;
  const firsts = allFirsts.filter(inPeriod);

  const children = new Map<string, Row[]>();
  for (const o of orders) {
    if (o.kind === "first" || !o.parentOrderId) continue;
    children.set(o.parentOrderId, [...(children.get(o.parentOrderId) || []), o]);
  }
  const kids = (o: Row, kind: string) => (children.get(o.orderId) || []).filter((c) => c.kind === kind);
  const subsOf = new Map<string, typeof subs>();
  for (const s of subs) subsOf.set(s.orderId, [...(subsOf.get(s.orderId) || []), s]);
  const cardOf = new Map(cards.map((c) => [c.orderId, c]));

  // What each buyer saw and took on the offer page. The page can redraw, so each offer counts once per checkout.
  const label = new Map(offerRows.map((o) => [o.id, offerLabel(o)]));
  type Seen = { shown: Set<string>; taken: Map<string, number> };
  const seenBy = new Map<string, Seen>();
  for (const e of events) {
    const name = e.offerId ? label.get(e.offerId) : null;
    if (!e.referenceId || !name) continue;
    const k = `${armOf.get(e.funnelId)}|${e.referenceId}`;
    const s = seenBy.get(k) || { shown: new Set<string>(), taken: new Map<string, number>() };
    s.shown.add(name);
    if (e.type === "accept") s.taken.set(name, Math.max(s.taken.get(name) || 0, e.revenue || 0));
    seenBy.set(k, s);
  }
  const seen = (o: Row): Seen | undefined => {
    const s = o.checkoutToken ? seenBy.get(`${o.variant}|${o.checkoutToken}`) : undefined;
    return s && o.upsellDeclines ? { shown: s.shown, taken: paidOffers(s.taken, o) } : s;
  };
  const upsellOf = (o: Row) => [...(seen(o)?.taken.values() || [])].reduce((x, y) => x + y, 0) + kids(o, "addon").reduce((x, a) => x + a.netRevenue, 0);
  const tookAny = (o: Row) => !!seen(o)?.taken.size || cardOf.get(o.orderId)?.status === "ordered" || kids(o, "addon").length > 0;

  const profitOf = (o: Row) => orderContribution(o, costs).contribution;
  const firstValue = (o: Row) => profitOf(o) + kids(o, "addon").reduce((x, a) => x + profitOf(a), 0);
  const windowValue = (o: Row) =>
    firstValue(o) + kids(o, "renewal").reduce((x, r) => x + (r.createdAt.getTime() - o.createdAt.getTime() <= WINDOW_DAYS * DAY ? profitOf(r) : 0), 0);
  const matured = (list: Row[]) => list.filter((o) => now - o.createdAt.getTime() >= WINDOW_DAYS * DAY);

  const offers = arms.map((a, i) => {
    const os = firsts.filter((o) => o.variant === a);
    const withAddons = os.flatMap((o) => [o, ...kids(o, "addon")]);
    const revenue = withAddons.reduce((x, o) => x + o.netRevenue, 0);
    const profit = os.reduce((x, o) => x + firstValue(o), 0);
    const upsell = os.reduce((x, o) => x + upsellOf(o), 0);
    const saw = os.filter((o) => seen(o));
    const old = matured(os);
    const subscribers = os.filter((o) => subsOf.has(o.orderId));
    const carded = os.filter((o) => cardOf.has(o.orderId));
    return {
      key: a,
      name: exp.variants[i].name,
      isControl: a === control,
      orders: os.length,
      sawPage: saw.length,
      tookOnPage: saw.filter((o) => seen(o)!.taken.size).length,
      tookAny: os.filter(tookAny).length,
      cards: carded.length,
      cardOrders: carded.filter((o) => cardOf.get(o.orderId)!.status === "ordered").length,
      upsell: r2(upsell),
      upsellPerOrder: os.length ? r2(upsell / os.length) : null,
      aov: os.length ? r2(revenue / os.length) : null,
      profitPerOrder: os.length ? r2(profit / os.length) : null,
      matured: old.length,
      profit30: old.length ? r2(old.reduce((x, o) => x + windowValue(o), 0) / old.length) : null,
      refunds: os.filter((o) => o.refunded > 0 || o.cancelled).length,
      chargebacks: os.filter((o) => o.chargeback > 0).length,
      declines: os.reduce((x, o) => x + o.upsellDeclines, 0),
      subscribers: subscribers.length,
      cancelled: subscribers.filter((o) => subsOf.get(o.orderId)!.every((s) => s.cancelledAt)).length,
    };
  });

  // Offer by offer: of the buyers in this period who saw it, how many took it.
  const names = [...new Set(offerRows.map((o) => label.get(o.id)!))].sort((x, y) => Number(y === "3-month box") - Number(x === "3-month box") || x.localeCompare(y));
  const byOffer = names.map((name) => ({
    name,
    offers: Object.fromEntries(
      arms.map((a) => {
        const s = firsts.filter((o) => o.variant === a).map(seen).filter((x): x is Seen => !!x);
        const taken = s.filter((x) => x.taken.has(name));
        return [a, { shown: s.filter((x) => x.shown.has(name)).length, taken: taken.length, revenue: r2(taken.reduce((x, y) => x + (y.taken.get(name) || 0), 0)) }];
      }),
    ),
  }));

  // Verdict: always the whole test for the chosen language, whatever the period.
  const inArm = (list: Row[], a: string) => list.filter((o) => o.variant === a);
  const old = matured(allFirsts);
  const minMatured = Math.min(...arms.map((a) => inArm(old, a).length));
  const mature = minMatured >= MIN_MATURED;
  const raw = (mature ? old : allFirsts).map((o) => ({ arm: o.variant, v: mature ? windowValue(o) : firstValue(o) }));
  const cap = quantile(raw.map((x) => x.v), 0.99); // one odd order can't decide the test
  const vals = Object.fromEntries(arms.map((a) => [a, raw.filter((x) => x.arm === a).map((x) => Math.min(x.v, cap))]));
  const estimated = raw.length >= 200 ? requiredN(variance(Object.values(vals).flat()), Math.abs(mean(vals[control])) * 0.1) : null;
  const pre = exp.sampleSizePerArm || null;
  const targetN = pre ? Math.min(Math.round(pre * 1.5), Math.max(pre, estimated || pre)) : estimated;
  const compare = arms
    .filter((a) => a !== control)
    .map((a) => {
      const w = welch(vals[a], vals[control]);
      return { key: a, name: exp.variants.find((v) => v.key === a)!.name, diff: w ? r2(w.diff) : null, low: w ? r2(w.low) : null, high: w ? r2(w.high) : null, pBeat: w ? w.pBeat : null };
    });
  const daysRun = started ? Math.floor((testTo - testFrom) / DAY) : 0;
  const split = arms.map((a) => inArm(inTest, a).length);
  const srm = filters.page === "all" ? srmPValue(split, weights) : null;
  const splitOk = srm === null || srm >= 0.001;
  const verdict = upsellVerdict({
    orders: allFirsts.length,
    control: exp.variants[0]?.name || "the current offer",
    compare,
    mature,
    minMatured,
    targetN,
    daysRun,
    minDays: exp.minDays,
    splitOk,
    windowDays: WINDOW_DAYS,
  });

  const days: string[] = [];
  if (started) for (let t = dayStart(dayOf(from)); t < Math.max(to, from + 1); t += DAY) days.push(dayOf(t + DAY / 2));
  const daily = days.map((day) => ({
    day,
    partial: day === dayOf(now) && exp.status === "running",
    offers: Object.fromEntries(
      arms.map((a) => {
        const os = firsts.filter((o) => o.variant === a && dayOf(o.createdAt.getTime()) === day);
        const saw = os.filter((o) => seen(o));
        const revenue = os.flatMap((o) => [o, ...kids(o, "addon")]).reduce((x, o) => x + o.netRevenue, 0);
        return [
          a,
          {
            orders: os.length,
            take: saw.length >= MIN_DAY ? div(saw.filter((o) => seen(o)!.taken.size).length, saw.length) : null,
            upsell: os.length >= MIN_DAY ? r2(os.reduce((x, o) => x + upsellOf(o), 0) / os.length) : null,
            aov: os.length >= MIN_DAY ? r2(revenue / os.length) : null,
            profit: os.length >= MIN_DAY ? r2(os.reduce((x, o) => x + firstValue(o), 0) / os.length) : null,
          },
        ];
      }),
    ),
  }));

  const total = split.reduce((x, y) => x + y, 0);
  const weightSum = weights.reduce((x, y) => x + y, 0) || 1;
  return {
    kind: "upsell" as const,
    test: {
      name: exp.name,
      status: exp.status,
      startedAt: started ? new Date(started).toISOString() : null,
      day: started ? daysRun + 1 : 0,
      minDays: exp.minDays,
      weights: weights.map((w) => Math.round((w / weightSum) * 100)),
    },
    control,
    filters,
    timeZone,
    generatedAt: new Date(now).toISOString(),
    verdict,
    compare,
    basis: { mature, windowDays: WINDOW_DAYS, minMatured, targetN },
    offers,
    byOffer,
    daily,
    data: {
      costsReady: costsConfigured(costsRow),
      splitOk,
      split: split.map((n) => (total ? Math.round((n / total) * 1000) / 10 : null)),
      leftOut: inTest.filter((o) => inPeriod(o) && leftOut.has(o.orderId)).length,
    },
  };
}
