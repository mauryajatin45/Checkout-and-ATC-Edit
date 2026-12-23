/*
 * Post-purchase results in plain numbers, one definition everywhere:
 *   take rate = customers who took the offer ÷ customers who saw it.
 * The same offer can sit in several funnels (subscriber / one-time, adults in the order or not ...): here it is one row.
 * Pure functions, shared by the results screen and its tests.
 */

/** Below this many customers a take rate moves too much to compare. */
export const MIN_SAW = 100;

export type OfferStep = {
  id: string;
  step: number;
  product: string;
  variant?: string | null;
  type: string; // "product" | "next_box"
  image?: string | null;
  price?: number | null; // per unit, after the discount
  perKid?: number;
  fixedQuantity?: number;
  threeMonth?: boolean;
  views: number;
  accepts: number;
  revenue: number;
};
export type FunnelRow = { id: string; name: string; enabled: boolean; inTest?: boolean; pages: number; takers: number; revenue: number; offers: OfferStep[] };

export type OfferResult = {
  key: string;
  name: string;
  detail: string;
  image: string | null;
  saw: number;
  took: number;
  rate: number; // %
  revenue: number;
  per100: number; // extra revenue per 100 customers who saw it
  paidLater: boolean; // "next box": nothing charged today
  enough: boolean;
  live: boolean;
  spanish: boolean;
  places: Array<{ funnelId: string; funnel: string; live: boolean; step: number; saw: number; took: number; rate: number }>;
};

export type SortBy = "rate" | "took" | "per100";

export const rate = (took: number, saw: number) => (saw ? Math.round((took / saw) * 1000) / 10 : 0);
const r2 = (n: number) => Math.round(n * 100) / 100;
const usd = (n: number) => `$${n.toFixed(2)}`;

const isSpanish = (title: string) => /gomitas|bolsa|niñ|adulto/i.test(title);

/** What to call an offer, so two versions of the same product (e.g. $29.99 vs $24.99) are easy to tell apart. */
export function offerLabel(o: Pick<OfferStep, "product" | "variant" | "type" | "price" | "perKid" | "fixedQuantity" | "threeMonth">) {
  const price = o.price ? usd(o.price) : "";
  if (o.threeMonth) return { name: `3-month box${price ? ` at ${price} a bag` : ""}`, detail: o.product };
  if (o.type === "next_box") return { name: `${o.product} (next box)`, detail: "Added to their next box, $0 today" };
  const qty = o.perKid ? `${o.perKid} per kid` : o.fixedQuantity && o.fixedQuantity > 1 ? `${o.fixedQuantity} at once` : "";
  return { name: o.product, detail: [price && (qty ? `${price} each` : price), qty, "charged now"].filter(Boolean).join(" · ") };
}

/** Every offer once, whatever funnels it's in. */
export function offerResults(funnels: FunnelRow[]): OfferResult[] {
  const map = new Map<string, OfferResult>();
  for (const f of funnels) {
    const live = f.enabled || !!f.inTest;
    for (const o of f.offers) {
      const { name, detail } = offerLabel(o);
      // The 3-month box is the same offer on the English and the Spanish page.
      const key = [name, o.threeMonth ? "" : detail, o.type].join("|").toLowerCase();
      const row: OfferResult = map.get(key) || {
        key, name, detail, image: null, saw: 0, took: 0, rate: 0, revenue: 0, per100: 0,
        paidLater: o.type === "next_box", enough: false, live: false, spanish: !o.threeMonth && isSpanish(o.product), places: [],
      };
      map.set(key, row);
      if (o.threeMonth && row.detail !== detail) row.detail = "English and Spanish pages";
      row.image ||= o.image || null;
      row.saw += o.views;
      row.took += o.accepts;
      row.revenue += o.revenue;
      row.live ||= live;
      row.places.push({ funnelId: f.id, funnel: f.name, live, step: o.step, saw: o.views, took: o.accepts, rate: rate(o.accepts, o.views) });
    }
  }
  return [...map.values()]
    .filter((r) => r.saw > 0)
    .map((r) => ({
      ...r,
      rate: rate(r.took, r.saw),
      revenue: r2(r.revenue),
      per100: r.saw ? r2((r.revenue / r.saw) * 100) : 0,
      enough: r.saw >= MIN_SAW,
      places: r.places.filter((p) => p.saw > 0).sort((a, b) => b.saw - a.saw),
    }));
}

/** Offers with enough customers first, best on top; the rest after, by how many saw them. */
export function sortOffers(list: OfferResult[], by: SortBy): OfferResult[] {
  return [...list].sort((a, b) => Number(b.enough) - Number(a.enough) || (a.enough ? b[by] - a[by] || b.saw - a.saw : b.saw - a.saw));
}

/** Is a's take rate really higher than b's, or could it be chance? (two-proportion z-test, 95%) */
export function clearlyAhead(a: { took: number; saw: number }, b: { took: number; saw: number }) {
  if (!a.saw || !b.saw) return false;
  const p = (a.took + b.took) / (a.saw + b.saw);
  const se = Math.sqrt(p * (1 - p) * (1 / a.saw + 1 / b.saw));
  return se > 0 && (a.took / a.saw - b.took / b.saw) / se >= 1.96;
}

/** The one-line answer to "which offer is being taken more?" */
export function winner(list: OfferResult[]): { offer: OfferResult; next: OfferResult | null; clear: boolean } | null {
  const [first, second] = sortOffers(list, "rate").filter((o) => o.enough && o.took > 0);
  if (!first) return null;
  return { offer: first, next: second || null, clear: !second || clearlyAhead(first, second) };
}
