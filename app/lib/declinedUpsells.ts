/*
 * A post-purchase offer is added to the order first and charged after. When the bank declines that charge, Shopify takes
 * the item off again without a refund, but the order's total_price still includes it.
 */
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Part of total_price that was taken off the order without ever being paid (so without a refund). */
export function unpaidRemoved(total: unknown, currentTotal: unknown, refunded: number) {
  if (currentTotal === undefined || currentTotal === null || currentTotal === "") return 0;
  return Math.max(0, r2(num(total) - num(currentTotal) - refunded));
}
