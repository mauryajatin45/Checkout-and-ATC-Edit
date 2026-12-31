/* Plain-language verdict for an after-checkout test. Pure: no database, no server imports. */

export interface UpsellVerdictInput {
  orders: number;
  control: string;
  compare: Array<{ key: string; name: string; diff: number | null; pBeat: number | null }>;
  /** Enough buyers are old enough to include their first renewal. */
  mature: boolean;
  minMatured: number;
  targetN: number | null;
  daysRun: number;
  minDays: number;
  splitOk: boolean;
  windowDays: number;
}
export type UpsellVerdict = { state: "empty" | "split" | "collecting" | "winner" | "loser" | "even"; title: string; text: string };

const count = (n: number) => n.toLocaleString("en-US");
const sure = (p: number) => `${Math.min(99, Math.round(p * 100))}%`;

/**
 * A 3-month box charges for two extra bags today and then skips the next renewals, so it always looks better on first
 * orders than it is. A winner is only called on orders old enough to include the renewal it skips.
 */
export function upsellVerdict(v: UpsellVerdictInput): UpsellVerdict {
  if (!v.orders) return { state: "empty", title: "Waiting for the first orders", text: "Numbers appear here a few minutes after the first order in the test." };
  if (!v.splitOk) return { state: "split", title: "Check the split", text: "Orders aren't splitting between the groups as planned, so the numbers can't be trusted yet." };
  if (!v.mature)
    return {
      state: "collecting",
      title: "Too early to call",
      text: `The fair comparison needs orders that are ${v.windowDays} days old, so the first renewal is counted. The smallest group has ${count(v.minMatured)} so far.`,
    };
  if (v.daysRun < v.minDays || !v.targetN || v.minMatured < v.targetN)
    return {
      state: "collecting",
      title: "Too early to call",
      text: v.targetN
        ? `Still collecting: ${count(v.minMatured)} of ${count(v.targetN)} orders that are ${v.windowDays} days old in the smallest group.`
        : "Still collecting orders.",
    };
  const best = [...v.compare].filter((c) => c.pBeat !== null).sort((a, b) => (b.diff ?? 0) - (a.diff ?? 0))[0];
  if (best && best.pBeat! >= 0.95)
    return { state: "winner", title: `${best.name} wins`, text: `It makes more profit per order than ${v.control}, first renewal included (${sure(best.pBeat!)} sure).` };
  if (v.compare.length && v.compare.every((c) => c.pBeat !== null && c.pBeat <= 0.05))
    return { state: "loser", title: `${v.control} wins`, text: "Every other group makes less profit per order, first renewal included." };
  return { state: "even", title: "No clear winner", text: "At the full sample the gap is still small enough to be chance. Keep the current offer unless you want to run it longer." };
}
