/*
 * Retention of a test's buyers: who still subscribes, and who paid their 1st, 2nd and 3rd renewal.
 * Pure functions (no database), so they can be tested. All buyers of the test count, also after it ended.
 */

const DAY = 86400000;
export const CYCLES = [1, 2, 3];
/** A failed card is retried for about a week, so a renewal only counts as missed after that. */
export const GRACE_DAYS = 7;
const DEFAULT_INTERVAL = 28;
/** Two renewal orders this close together are the same renewal (a buyer with two subscriptions). */
const SAME_RENEWAL_DAYS = 14;
/** The curve stops when fewer buyers than this are old enough: a few people would swing it. */
export const MIN_AT_RISK = 20;

export interface RetentionBuyer {
  orderedAt: number;
  subs: Array<{ cancelledAt: number | null; intervalDays: number | null }>;
  /** Times of the paid renewal orders. */
  renewals: number[];
}

/** When the buyer's last subscription was cancelled; null while one is still active. */
export function leftAt(b: RetentionBuyer): number | null {
  if (!b.subs.length || b.subs.some((s) => !s.cancelledAt)) return null;
  return Math.max(...b.subs.map((s) => s.cancelledAt!));
}

/** Number of renewals paid, counting orders on about the same day once. */
export function renewalsPaid(times: number[]): number {
  let n = 0;
  let start = -Infinity;
  for (const t of [...times].sort((a, b) => a - b)) {
    if (t - start < SAME_RENEWAL_DAYS * DAY) continue;
    n++;
    start = t;
  }
  return n;
}

const intervalOf = (b: RetentionBuyer) => Math.min(...b.subs.map((s) => (s.intervalDays && s.intervalDays > 0 ? s.intervalDays : DEFAULT_INTERVAL)));

export function retention(buyers: RetentionBuyer[], now: number) {
  const list = buyers.filter((b) => b.subs.length);
  const paid = list.map((b) => renewalsPaid(b.renewals));
  const cycles = CYCLES.map((n) => {
    // Everyone whose nth renewal should have been paid by now, also the ones who cancelled before it.
    const readyAt = list.map((b) => b.orderedAt + (intervalOf(b) * n + GRACE_DAYS) * DAY);
    const due = readyAt.map((t) => t <= now);
    return {
      n,
      due: due.filter(Boolean).length,
      paid: paid.filter((p, i) => due[i] && p >= n).length,
      // Before anyone is due: the ones who already paid, so the first renewals show up right away.
      early: paid.filter((p, i) => !due[i] && p >= n).length,
      readyAt: list.length ? readyAt.reduce((x, y) => Math.min(x, y), Infinity) : null,
    };
  });
  return {
    subscribers: list.length,
    active: list.filter((b) => leftAt(b) === null).length,
    cycles,
    curve: curve(list, now),
  };
}

/**
 * Share still subscribed by days since the first order (Kaplan-Meier): each day only counts buyers who are that old,
 * so yesterday's buyers don't make the offer look better than it is.
 */
export function curve(list: RetentionBuyer[], now: number): number[] {
  const rows = list.map((b) => {
    const left = leftAt(b);
    const age = Math.floor((now - b.orderedAt) / DAY);
    const gone = left === null ? null : Math.max(0, Math.floor((left - b.orderedAt) / DAY));
    return gone !== null && gone <= age ? { day: gone, left: true } : { day: age, left: false };
  });
  const out: number[] = [];
  let s = 1;
  for (let d = 0; ; d++) {
    const atRisk = rows.filter((r) => r.day >= d).length;
    if (atRisk < MIN_AT_RISK) break;
    s *= 1 - rows.filter((r) => r.left && r.day === d).length / atRisk;
    out.push(s);
  }
  return out;
}
