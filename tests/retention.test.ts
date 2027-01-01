import { describe, expect, it } from "vitest";
import { curve, leftAt, renewalsPaid, retention, type RetentionBuyer } from "../app/lib/retention";

const DAY = 86400000;
const T0 = Date.parse("2026-12-30T12:00:00Z");
const buyer = (o: Partial<{ left: number | null; interval: number; renewals: number[]; at: number }> = {}): RetentionBuyer => {
  const at = T0 + (o.at || 0) * DAY;
  return { orderedAt: at, subs: [{ cancelledAt: o.left == null ? null : at + o.left * DAY, intervalDays: o.interval ?? 28 }], renewals: (o.renewals || []).map((d) => at + d * DAY) };
};

describe("retention", () => {
  it("shows nothing as due before the first renewal plus a week, but counts early payments", () => {
    const r = retention([buyer({ renewals: [28] }), buyer()], T0 + 30 * DAY);
    expect(r.cycles[0]).toMatchObject({ due: 0, paid: 0, early: 1 });
    expect(r.cycles[0].readyAt).toBe(T0 + 35 * DAY);
  });

  it("counts buyers who cancelled before the renewal as due and not paid", () => {
    const r = retention([buyer({ renewals: [28] }), buyer({ left: 5 }), buyer({ renewals: [33] }), buyer()], T0 + 35 * DAY);
    expect(r.cycles[0]).toMatchObject({ due: 4, paid: 2, early: 0 });
    expect(r).toMatchObject({ subscribers: 4, active: 3 });
  });

  it("follows the 2nd and 3rd renewal", () => {
    const r = retention([buyer({ renewals: [28, 56, 84] }), buyer({ renewals: [28, 56] }), buyer({ renewals: [28], left: 40 })], T0 + 91 * DAY);
    expect(r.cycles.map((c) => [c.paid, c.due])).toEqual([[3, 3], [2, 3], [1, 3]]);
  });

  it("waits 12 weeks for buyers on the 3-month box", () => {
    const r = retention([buyer({ interval: 84 }), buyer({ renewals: [28] })], T0 + 40 * DAY);
    expect(r.cycles[0]).toMatchObject({ due: 1, paid: 1 });
  });

  it("counts two renewal orders around the same day once", () => {
    expect(renewalsPaid([28 * DAY, 29 * DAY])).toBe(1);
    expect(renewalsPaid([56 * DAY, 28 * DAY])).toBe(2);
    expect(renewalsPaid([])).toBe(0);
  });

  it("a buyer leaves when the last subscription is cancelled; one-time buyers don't count", () => {
    const two = { orderedAt: T0, renewals: [], subs: [{ cancelledAt: T0 + DAY, intervalDays: 28 }, { cancelledAt: null, intervalDays: 28 }] };
    expect(leftAt(two)).toBeNull();
    expect(retention([two, { orderedAt: T0, renewals: [], subs: [] }], T0 + 2 * DAY)).toMatchObject({ subscribers: 1, active: 1 });
  });

  it("empty test", () => {
    const r = retention([], T0);
    expect(r).toMatchObject({ subscribers: 0, active: 0, curve: [] });
    expect(r.cycles[0].readyAt).toBeNull();
  });
});

describe("curve", () => {
  it("only counts buyers who are old enough, so new buyers don't lift it", () => {
    const old = [...Array.from({ length: 90 }, () => buyer()), ...Array.from({ length: 10 }, () => buyer({ left: 3 }))];
    const fresh = Array.from({ length: 900 }, () => buyer({ at: 10 }));
    const c = curve([...old, ...fresh], T0 + 10 * DAY);
    expect(c[2]).toBe(1);
    expect(c[3]).toBeCloseTo(0.9);
    expect(c).toHaveLength(11);
    expect(c[10]).toBeCloseTo(0.9);
  });
  it("stops when too few buyers are left to judge", () => {
    expect(curve(Array.from({ length: 19 }, () => buyer()), T0 + 5 * DAY)).toEqual([]);
  });
});
