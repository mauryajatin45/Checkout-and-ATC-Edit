import { expect, it as test } from "vitest";
import { paidOffers, unpaidRemoved } from "../app/lib/declinedUpsells";

test("only money that was never paid is taken off", () => {
  expect(unpaidRemoved("74.94", "24.95", 0)).toBe(49.99); // declined box (#78039)
  expect(unpaidRemoved("84.94", "84.94", 0)).toBe(0); // paid box
  expect(unpaidRemoved("84.94", "0.00", 84.94)).toBe(0); // cancelled and refunded
  expect(unpaidRemoved("160.91", "60.94", 99.97)).toBe(0); // box refunded later
  expect(unpaidRemoved("24.95", undefined, 0)).toBe(0);
});

test("a declined offer isn't taken", () => {
  const keys = (m: Map<string, number>, o: any) => [...paidOffers(m, o).keys()];
  const box = (r: number) => new Map([["3-month box", r]]);
  const two = new Map([["3-month box", 59.99], ["Adult gummies", 17.99]]);
  expect(keys(box(49.99), { upsellDeclines: 1, adultBags: 0, total: 24.95 })).toEqual([]); // #78039
  expect(keys(box(99.97), { upsellDeclines: 1, adultBags: 0, total: 40 })).toEqual([]); // #79533
  expect(keys(box(49.99), { upsellDeclines: 2, adultBags: 0, total: 24.95 })).toEqual([]); // #77146, tried twice
  expect(keys(box(49.99), { upsellDeclines: 1, adultBags: 0, total: 74.94 })).toEqual(["3-month box"]); // second try paid
  expect(keys(two, { upsellDeclines: 1, adultBags: 1, total: 46.93 })).toEqual(["Adult gummies"]); // #77586
  expect(keys(two, { upsellDeclines: 1, adultBags: 0, total: 84.94 })).toEqual(["3-month box"]);
  expect(keys(two, { upsellDeclines: 2, adultBags: 0, total: 24.95 })).toEqual([]);
  expect(keys(new Map([["Extra kids bags", 14.99]]), { upsellDeclines: 1, adultBags: 0, total: 52.49 })).toEqual([]);
  expect(keys(two, { upsellDeclines: 0, adultBags: 0, total: 24.95 })).toEqual(["3-month box", "Adult gummies"]);
});
