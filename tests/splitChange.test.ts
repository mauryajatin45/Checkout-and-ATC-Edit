import { describe, expect, it } from "vitest";
import { sharesChanged } from "../app/lib/experiments.shared";
import { srmPValue } from "../app/lib/stats";

const g = (a: number, b: number) => [{ key: "A", weight: a }, { key: "B", weight: b }];

describe("changing the traffic shares of a running test", () => {
  it("sees a real change, and ignores the same split written differently", () => {
    expect(sharesChanged(g(70, 30), g(50, 50))).toBe(true);
    expect(sharesChanged(g(50, 50), g(1, 1))).toBe(false);
    expect(sharesChanged(g(70, 30), g(70, 30))).toBe(false);
    expect(sharesChanged(g(70, 30), [...g(70, 30)].reverse())).toBe(false);
  });

  it("the whole test fails a 50/50 check after a 70/30 start, the newer visitors pass it", () => {
    expect(srmPValue([14299 + 1000, 6108 + 1010], [50, 50])!).toBeLessThan(0.001);
    expect(srmPValue([1000, 1010], [50, 50])!).toBeGreaterThan(0.001);
    expect(srmPValue([1400, 600], [50, 50])!).toBeLessThan(0.001); // a split that really broke is still caught
    expect(srmPValue([0, 0], [50, 50])).toBeNull(); // nobody yet: no warning
  });
});
