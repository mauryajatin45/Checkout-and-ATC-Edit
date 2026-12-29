/* Pure maths for the offer test dashboard: ad spend per offer, value per visitor, verdict. No database, no server imports. */
import { normCdf } from "./stats";

export interface SpendRow {
  date: string; // YYYY-MM-DD
  campaignId: string;
  campaignName: string;
  spend: number;
  landingViews: number;
}
export interface VisitRow {
  day: string; // YYYY-MM-DD, report time zone
  arm: string;
  campaign: string | null;
  n?: number; // visitors in this row (default 1)
}

/** Below this share of Meta's landing page views, a campaign is mostly sending people to other pages. */
export const MIN_MATCH = 0.2;
/** Fewer matched visitors than this on a day: use the campaign's split over the whole period instead. */
const MIN_DAY_VISITORS = 20;

const norm = (s: string) => {
  let v = String(s || "").replace(/\+/g, " ");
  try {
    v = decodeURIComponent(v);
  } catch {
    // keep as is
  }
  return v.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 80);
};

/** Ad links carry the campaign id or its name in utm_campaign: both lead to the campaign id. */
export function campaignIndex(spend: SpendRow[]) {
  const map = new Map<string, string>();
  for (const s of spend) {
    map.set(s.campaignId, s.campaignId);
    const n = norm(s.campaignName);
    if (n && !map.has(n)) map.set(n, s.campaignId);
  }
  return (raw: string | null | undefined) => (raw ? map.get(String(raw).trim()) || map.get(norm(raw)) || null : null);
}

export interface CampaignSplit {
  id: string;
  name: string;
  spend: number;
  landingViews: number;
  visitors: number;
  match: number | null; // tracked visitors / Meta landing page views
  counted: boolean;
  byArm: Record<string, { visitors: number; spend: number }>;
}

/**
 * Both offers get visitors from the same ads, so Meta can't report spend per offer. Each campaign's spend is split by
 * how many of its visitors landed in each group. A campaign with no visitors in the test, or whose visitors are only a
 * small part of its landing page views, is advertising something else and is left out (and listed).
 * dayShare: part of a day's spend that belongs to the test (first day of a test that started at noon = 0.5).
 */
export function allocateSpend(input: {
  arms: string[];
  weights: Record<string, number>;
  spend: SpendRow[];
  visits: VisitRow[];
  dayShare?: (date: string) => number;
}) {
  const { arms, weights, spend, visits } = input;
  const share = input.dayShare || (() => 1);
  const idOf = campaignIndex(spend);
  const zero = () => Object.fromEntries(arms.map((a) => [a, 0])) as Record<string, number>;
  const wsum = arms.reduce((x, a) => x + (weights[a] || 0), 0) || 1;

  const total = new Map<string, Record<string, number>>(); // campaign -> arm -> visitors
  const daily = new Map<string, Record<string, number>>(); // campaign|day -> arm -> visitors
  for (const v of visits) {
    const id = idOf(v.campaign);
    if (!id || !arms.includes(v.arm)) continue;
    for (const [m, k] of [[total, id], [daily, `${id}|${v.day}`]] as const) {
      const row = m.get(k) || zero();
      row[v.arm] += v.n ?? 1;
      m.set(k, row);
    }
  }
  const sum = (r: Record<string, number>) => arms.reduce((x, a) => x + r[a], 0);

  const camps = new Map<string, CampaignSplit>();
  for (const s of spend) {
    const money = s.spend * share(s.date);
    const c = camps.get(s.campaignId) || {
      id: s.campaignId, name: s.campaignName, spend: 0, landingViews: 0, visitors: 0, match: null, counted: false,
      byArm: Object.fromEntries(arms.map((a) => [a, { visitors: 0, spend: 0 }])),
    };
    c.name = s.campaignName || c.name;
    c.spend += money;
    c.landingViews += s.landingViews * share(s.date);
    camps.set(s.campaignId, c);
  }
  for (const c of camps.values()) {
    const t = total.get(c.id);
    c.visitors = t ? sum(t) : 0;
    if (t) for (const a of arms) c.byArm[a].visitors = t[a];
    c.match = c.landingViews > 0 ? c.visitors / c.landingViews : null;
    c.counted = c.visitors > 0 && (c.match === null || c.match >= MIN_MATCH);
  }

  const byArm = zero();
  const byDay = new Map<string, Record<string, number>>();
  for (const s of spend) {
    const c = camps.get(s.campaignId)!;
    if (!c.counted) continue;
    const d = daily.get(`${s.campaignId}|${s.date}`);
    const base = d && sum(d) >= MIN_DAY_VISITORS ? d : total.get(s.campaignId);
    const n = base ? sum(base) : 0;
    const money = s.spend * share(s.date);
    const day = byDay.get(s.date) || zero();
    for (const a of arms) {
      const part = money * (n ? base![a] / n : (weights[a] || 0) / wsum);
      byArm[a] += part;
      day[a] += part;
      c.byArm[a].spend += part;
    }
    byDay.set(s.date, day);
  }
  const list = [...camps.values()].filter((c) => c.spend > 0 || c.visitors > 0).sort((x, y) => y.spend - x.spend);
  return {
    byArm,
    byDay: Object.fromEntries(byDay),
    campaigns: list,
    counted: list.filter((c) => c.counted).reduce((x, c) => x + c.spend, 0),
    left: list.filter((c) => !c.counted).reduce((x, c) => x + c.spend, 0),
    campaignId: idOf,
    /** Visitor came from one of the ad campaigns we have spend for. */
    paidCampaign: (raw: string | null | undefined) => {
      const id = idOf(raw);
      return !!id && !!camps.get(id)?.counted;
    },
  };
}

/**
 * Value per visitor for one group: `values` are the buyers' profits, everyone else is 0.
 * Returns mean and the variance of the mean over all visitors.
 */
export function perVisitor(values: number[], visitors: number) {
  if (visitors < 2) return { mean: 0, varMean: 0, n: visitors };
  const s = values.reduce((a, b) => a + b, 0);
  const s2 = values.reduce((a, b) => a + b * b, 0);
  const mean = s / visitors;
  return { mean, varMean: (s2 - visitors * mean * mean) / (visitors - 1) / visitors, n: visitors };
}

export function compare(test: ReturnType<typeof perVisitor>, control: ReturnType<typeof perVisitor>) {
  const diff = test.mean - control.mean;
  const se = Math.sqrt(test.varMean + control.varMean);
  if (!(se > 0)) return { diff, low: diff, high: diff, pBeat: null as number | null };
  return { diff, low: diff - 1.96 * se, high: diff + 1.96 * se, pBeat: normCdf(diff / se) as number | null };
}

export type VerdictState = "empty" | "split" | "collecting" | "ahead" | "behind" | "even" | "winner" | "loser";
export interface VerdictInput {
  visitors: number;
  daysRun: number;
  minDays: number;
  minOrders: number; // orders in the smaller group
  pBeat: number | null; // test beats control on profit per visitor
  splitOk: boolean;
  renewalReady: boolean; // enough buyers in both groups had their first renewal date
  renewalFrom: string | null; // date the first renewals start, "Jan 26"
  ended: boolean;
}
export const MIN_ORDERS = 100;

export function offerVerdict(v: VerdictInput): { state: VerdictState; title: string; text: string } {
  if (!v.visitors) return { state: "empty", title: "Waiting for the first visitors", text: "Numbers appear here a few minutes after the test starts." };
  if (!v.splitOk)
    return { state: "split", title: "Check the traffic split", text: "Visitors aren't being split as planned, so the numbers can't be trusted yet." };
  const ready = v.daysRun >= v.minDays && v.minOrders >= MIN_ORDERS;
  if (!ready && !v.ended) {
    const need = [
      v.daysRun < v.minDays ? `day ${Math.min(v.daysRun + 1, v.minDays)} of ${v.minDays}` : null,
      v.minOrders < MIN_ORDERS ? `${v.minOrders} of ${MIN_ORDERS} orders in the smaller group` : null,
    ].filter(Boolean);
    return { state: "collecting", title: "Too early to call", text: `Still collecting: ${need.join(", ")}.` };
  }
  const p = v.pBeat ?? 0.5;
  const pct = (x: number) => `${Math.min(99, Math.round(x * 100))}%`;
  if (p >= 0.95) {
    return v.renewalReady
      ? { state: "winner", title: "The test offer wins", text: `It makes more profit per visitor, renewals included (${pct(p)} sure).` }
      : { state: "ahead", title: "The test offer is ahead", text: `${pct(p)} sure on first orders. Its renewals are cheaper, so wait for them before switching everyone${v.renewalFrom ? `: they start ${v.renewalFrom}` : ""}.` };
  }
  if (p <= 0.05) {
    return v.renewalReady
      ? { state: "loser", title: "The current offer wins", text: `The test offer makes less profit per visitor (${pct(1 - p)} sure).` }
      : { state: "behind", title: "The test offer is behind", text: `It makes less profit per visitor (${pct(1 - p)} sure). Cheaper renewals won't close the gap, so it's safe to stop.` };
  }
  return { state: "even", title: "No clear winner yet", text: `The gap is small enough to be chance (${pct(Math.max(p, 1 - p))} sure). Keep it running.` };
}

/** Order rate the test offer needs so its profit per visitor equals the control's. */
export function breakEvenRate(controlPerVisitor: number, testPerBuyer: number) {
  return testPerBuyer > 0 && controlPerVisitor > 0 ? controlPerVisitor / testPerBuyer : null;
}

export interface AlertSide {
  name: string;
  orders: number;
  visitors: number;
  cpa: number | null; // null until ad spend is connected
}
/**
 * Text of the warning when the test offer converts `limit` worse than the current one, or costs `limit` more per order.
 * Both offers get visitors from the same ads, so without ad spend the CPA gap follows from the conversion gap.
 */
export function offerAlert(x: { limit: number; test: AlertSide; control: AlertSide }): string | null {
  const { limit, test, control } = x;
  if (!test.visitors || !control.visitors || !control.orders || !test.orders) return null;
  const ct = test.orders / test.visitors;
  const cc = control.orders / control.visitors;
  const drop = 1 - ct / cc;
  const real = test.cpa !== null && control.cpa !== null && control.cpa > 0;
  const rise = real ? test.cpa! / control.cpa! - 1 : cc / ct - 1;
  const eps = 1e-9;
  if (drop < limit - eps && rise < limit - eps) return null;
  const p = (n: number) => `${(n * 100).toFixed(2)}%`;
  const conv = `"${test.name}" converts at ${p(ct)} against ${p(cc)} for "${control.name}" (${Math.abs(Math.round(drop * 100))}% ${drop >= 0 ? "lower" : "higher"}), after ${test.orders} orders.`;
  const cost = real
    ? ` CPA is $${test.cpa!.toFixed(2)} against $${control.cpa!.toFixed(2)} (${Math.abs(Math.round(rise * 100))}% ${rise >= 0 ? "higher" : "lower"}).`
    : ` That makes its CPA about ${Math.round(rise * 100)}% higher (worked out from conversion, ad spend isn't connected).`;
  return conv + cost;
}
