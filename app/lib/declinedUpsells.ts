/*
 * A post-purchase offer is added to the order first and charged after. When the bank declines that charge, Shopify takes
 * the item off again without a refund, but the order's total_price (and our "accept" event) still include it.
 */
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Part of total_price that was taken off the order without ever being paid (so without a refund). */
export function unpaidRemoved(total: unknown, currentTotal: unknown, refunded: number) {
  if (currentTotal === undefined || currentTotal === null || currentTotal === "") return 0;
  return Math.max(0, r2(num(total) - num(currentTotal) - refunded));
}

/**
 * The accepted offers that were really paid. `upsellDeclines` matches Shopify's failed charges; `charges` doesn't (it can
 * also count the first payment's capture), so it isn't used. What is still on the order tells the rest:
 * - adult gummies: paid if there are adult bags left on it;
 * - 3-month box: paid if the order's paid total covers the box plus a first bag (a second try can go through);
 * - anything else: declined, when a decline is left that isn't explained by the adult gummies.
 */
const FIRST_BAG = 15;
export function paidOffers(taken: Map<string, number>, o: { upsellDeclines: number; adultBags: number; total: number }) {
  if (!o.upsellDeclines || !taken.size) return taken;
  const paid = new Map(taken);
  let left = o.upsellDeclines;
  if (!o.adultBags && paid.delete("Adult gummies")) left--;
  for (const [name, revenue] of [...paid]) {
    if (left <= 0) break;
    if (name === "Adult gummies" || (name === "3-month box" && o.total >= revenue + FIRST_BAG)) continue;
    paid.delete(name);
    left--;
  }
  return paid;
}
