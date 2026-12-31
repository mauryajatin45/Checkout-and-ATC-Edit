import { describe, expect, it } from "vitest";
import { type UpsellVerdictInput, upsellVerdict } from "../app/lib/upsellVerdict";

const input = (o: Partial<UpsellVerdictInput> = {}): UpsellVerdictInput => ({
  orders: 9000,
  control: "Current",
  compare: [
    { key: "A", name: "Box A", diff: 2, pBeat: 0.97 },
    { key: "B", name: "Box B", diff: 1, pBeat: 0.9 },
  ],
  mature: true,
  minMatured: 3000,
  targetN: 3000,
  daysRun: 40,
  minDays: 14,
  splitOk: true,
  windowDays: 30,
  ...o,
});

describe("upsellVerdict", () => {
  it("names the winner at the full sample", () => expect(upsellVerdict(input())).toMatchObject({ state: "winner", title: "Box A wins" }));
  it("never calls a winner before the first renewals are in", () => expect(upsellVerdict(input({ mature: false, minMatured: 10 })).state).toBe("collecting"));
  it("never calls a winner before the sample or the minimum days", () => {
    expect(upsellVerdict(input({ minMatured: 2999 })).state).toBe("collecting");
    expect(upsellVerdict(input({ daysRun: 5 })).state).toBe("collecting");
    expect(upsellVerdict(input({ targetN: null })).state).toBe("collecting");
  });
  it("keeps the current offer when every group does worse", () =>
    expect(upsellVerdict(input({ compare: [{ key: "A", name: "Box A", diff: -2, pBeat: 0.01 }] })).title).toBe("Current wins"));
  it("says so when the gap can be chance", () => expect(upsellVerdict(input({ compare: [{ key: "A", name: "Box A", diff: 0.1, pBeat: 0.6 }] })).state).toBe("even"));
  it("doesn't judge a broken split or an empty test", () => {
    expect(upsellVerdict(input({ splitOk: false })).state).toBe("split");
    expect(upsellVerdict(input({ orders: 0 })).state).toBe("empty");
  });
});
