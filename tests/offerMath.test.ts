import { describe, expect, it } from "vitest";
import { allocateSpend, breakEvenRate, compare, offerAlert, offerVerdict, perVisitor } from "../app/lib/offerMath";
import { mean, variance } from "../app/lib/stats";

const spendRow = (o: Partial<Parameters<typeof allocateSpend>[0]["spend"][number]>) => ({ date: "2026-12-29", campaignId: "120001", campaignName: "Kids | Broad", spend: 100, landingViews: 100, ...o });
const base = { arms: ["A", "B"], weights: { A: 70, B: 30 } };

describe("allocateSpend", () => {
  it("splits a campaign's spend by where its visitors landed, matching id or name", () => {
    const r = allocateSpend({
      ...base,
      spend: [spendRow({})],
      visits: [
        { day: "2026-12-29", arm: "A", campaign: "120001", n: 60 },
        { day: "2026-12-29", arm: "B", campaign: "Kids+%7C+Broad", n: 20 },
      ],
    });
    expect(r.byArm.A).toBeCloseTo(75);
    expect(r.byArm.B).toBeCloseTo(25);
    expect(r.left).toBe(0);
  });

  it("leaves out campaigns that send people elsewhere, and never loses or doubles money", () => {
    const r = allocateSpend({
      ...base,
      spend: [spendRow({}), spendRow({ campaignId: "120002", campaignName: "Adult", spend: 500, landingViews: 500 }), spendRow({ campaignId: "120003", campaignName: "Other page", spend: 40, landingViews: 50 })],
      visits: [
        { day: "2026-12-29", arm: "A", campaign: "120001", n: 70 },
        { day: "2026-12-29", arm: "B", campaign: "120001", n: 30 },
        { day: "2026-12-29", arm: "B", campaign: "120002", n: 5 }, // 1% of its landing views: strays
      ],
    });
    expect(r.byArm.A + r.byArm.B).toBeCloseTo(100);
    expect(r.left).toBeCloseTo(540);
    expect(r.paidCampaign("120001")).toBe(true);
    expect(r.paidCampaign("120002")).toBe(false);
  });

  it("uses the whole period's split on a day with few visitors, and counts only the test's part of a day", () => {
    const r = allocateSpend({
      ...base,
      spend: [spendRow({}), spendRow({ date: "2026-12-30" })],
      visits: [
        { day: "2026-12-29", arm: "A", campaign: "120001", n: 75 },
        { day: "2026-12-29", arm: "B", campaign: "120001", n: 25 },
        { day: "2026-12-30", arm: "B", campaign: "120001", n: 1 },
      ],
      dayShare: (d) => (d === "2026-12-29" ? 0.5 : 1),
    });
    expect(r.byDay["2026-12-29"].A).toBeCloseTo(37.5);
    expect(r.byDay["2026-12-30"].B).toBeCloseTo((100 * 26) / 101);
    expect(r.byArm.A + r.byArm.B).toBeCloseTo(150);
  });
});

describe("value per visitor", () => {
  it("equals the plain mean and variance with every non-buyer as a zero", () => {
    const buyers = [5, 9, 12.5, -3];
    const everyone = [...buyers, ...Array(196).fill(0)];
    const p = perVisitor(buyers, 200);
    expect(p.mean).toBeCloseTo(mean(everyone));
    expect(p.varMean).toBeCloseTo(variance(everyone) / 200);
  });
  it("compares both ways round", () => {
    const a = perVisitor(Array(300).fill(10), 10000);
    const b = perVisitor(Array(200).fill(10), 10000);
    expect(compare(a, b).pBeat!).toBeGreaterThan(0.99);
    expect(compare(b, a).pBeat!).toBeLessThan(0.01);
    expect(compare(perVisitor([], 100), perVisitor([], 100)).pBeat).toBeNull();
  });
  it("finds the conversion rate that ties", () => {
    expect(breakEvenRate(0.3, 6)).toBeCloseTo(0.05);
    expect(breakEvenRate(0.3, -1)).toBeNull();
  });
});

describe("offerVerdict", () => {
  const v = { visitors: 5000, daysRun: 15, minDays: 14, minOrders: 200, pBeat: 0.97, splitOk: true, renewalReady: false, renewalFrom: "Jan 26", ended: false };
  it("doesn't call it early, on few orders, or on a broken split", () => {
    expect(offerVerdict({ ...v, daysRun: 6 }).state).toBe("collecting");
    expect(offerVerdict({ ...v, minOrders: 40 }).state).toBe("collecting");
    expect(offerVerdict({ ...v, splitOk: false }).state).toBe("split");
    expect(offerVerdict({ ...v, visitors: 0 }).state).toBe("empty");
  });
  it("waits for renewals before naming the test offer the winner", () => {
    expect(offerVerdict(v).state).toBe("ahead");
    expect(offerVerdict({ ...v, renewalReady: true }).state).toBe("winner");
  });
  it("calls a loss, and a tie", () => {
    expect(offerVerdict({ ...v, pBeat: 0.02 }).state).toBe("behind");
    expect(offerVerdict({ ...v, pBeat: 0.02, renewalReady: true }).state).toBe("loser");
    expect(offerVerdict({ ...v, pBeat: 0.6 }).state).toBe("even");
  });
});

describe("offerAlert", () => {
  const control = { name: "Current", orders: 250, visitors: 5000, cpa: null as number | null }; // 5%
  const test = (orders: number, cpa: number | null = null) => ({ name: "New", orders, visitors: 2500, cpa });
  it("stays quiet inside the limit", () => {
    expect(offerAlert({ limit: 0.25, test: test(125), control })).toBeNull();
    expect(offerAlert({ limit: 0.25, test: test(101), control })).toBeNull(); // 19% lower, CPA +24%
  });
  it("warns on CPA worked out from conversion when there is no ad spend", () => {
    const a = offerAlert({ limit: 0.25, test: test(100), control }); // 20% lower = CPA +25%
    expect(a).toContain("20% lower");
    expect(a).toContain("25% higher");
    expect(a).toContain("isn't connected");
  });
  it("uses real CPA when both sides have it", () => {
    expect(offerAlert({ limit: 0.25, test: test(125, 60), control: { ...control, cpa: 40 } })).toContain("$60.00 against $40.00 (50% higher)");
    expect(offerAlert({ limit: 0.25, test: test(125, 44), control: { ...control, cpa: 40 } })).toBeNull();
  });
  it("never divides by zero", () => {
    expect(offerAlert({ limit: 0.25, test: test(0), control })).toBeNull();
    expect(offerAlert({ limit: 0.25, test: test(100), control: { ...control, visitors: 0 } })).toBeNull();
  });
});
