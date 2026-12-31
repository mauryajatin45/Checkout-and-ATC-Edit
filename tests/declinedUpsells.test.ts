import { expect, it as test } from "vitest";
import { unpaidRemoved } from "../app/lib/declinedUpsells";

test("only money that was never paid is taken off", () => {
  expect(unpaidRemoved("74.94", "24.95", 0)).toBe(49.99); // declined box (#78039)
  expect(unpaidRemoved("84.94", "84.94", 0)).toBe(0); // paid box
  expect(unpaidRemoved("84.94", "0.00", 84.94)).toBe(0); // cancelled and refunded
  expect(unpaidRemoved("160.91", "60.94", 99.97)).toBe(0); // box refunded later
  expect(unpaidRemoved("24.95", undefined, 0)).toBe(0);
});
