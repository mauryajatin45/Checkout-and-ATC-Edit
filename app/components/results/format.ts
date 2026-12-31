/* Number formats and colours shared by the results pages. */
export const money = (n: number) => `${n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const money0 = (n: number) => `${n < 0 ? "−" : ""}$${Math.round(Math.abs(n)).toLocaleString("en-US")}`;
export const count = (n: number) => n.toLocaleString("en-US");
export const pct = (n: number, d = 2) => `${(n * 100).toFixed(d)}%`;
export const COLORS = ["var(--a)", "var(--b)", "var(--c)", "var(--d)"];

/** "12% lower than Current offer" with the direction that's better for the business. */
export function diffText(t: number | null, c: number | null, better: "up" | "down" | null) {
  if (t === null || c === null || !c) return null;
  const d = (t - c) / Math.abs(c);
  const tone = Math.abs(d) < 0.005 || !better ? "none" : d > 0 === (better === "up") ? "good" : "bad";
  const text = Math.abs(d) < 0.005 ? "Same" : `${d > 0 ? "▲" : "▼"} ${Math.abs(d * 100).toFixed(Math.abs(d) < 0.1 ? 1 : 0)}%`;
  return { tone, text, dir: Math.abs(d) < 0.005 ? "" : d > 0 ? "higher" : "lower" };
}
