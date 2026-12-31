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
 * The accepted offers that were really paid. `charges` counts the first payment plus each paid offer; `adultBags` is
 * what is still on the order, so it tells which one was declined when a buyer took two offers.
 */
export function paidOffers(taken: Map<string, number>, o: { upsellDeclines: number; charges: number; adultBags: number }) {
  if (!o.upsellDeclines || !taken.size) return taken;
  let drop = taken.size - Math.max(0, o.charges - 1);
  if (drop <= 0) return taken;
  const paid = new Map(taken);
  const remove = (name: string) => {
    if (drop > 0 && paid.delete(name)) drop--;
  };
  if (!o.adultBags) remove("Adult gummies");
  for (const name of [...paid.keys()]) if (name !== "Adult gummies") remove(name);
  remove("Adult gummies");
  return paid;
}
