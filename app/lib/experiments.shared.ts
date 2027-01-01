/** A/B split tests: shared by admin pages (browser) and server models. No server-only imports here. */

export type ExperimentType = "post_purchase" | "pdp";
export type ExperimentStatus = "draft" | "running" | "paused" | "ended";

/** Cart / order attribute that carries the visitor's groups: "testKey:GROUP|otherTest:GROUP". */
export const AB_ATTRIBUTE = "_zv_ab";

export interface VariantInput {
  key: string;
  name: string;
  weight: number;
  funnelIds?: string[];
}

export interface ExperimentInput {
  key: string;
  name: string;
  type: ExperimentType;
  pages: string[];
  trafficPercent: number;
  notes?: string | null;
  // Test id from the brief (e.g. "ZOY-PP-001"), pre-registered sample size per arm, minimum runtime in days
  code?: string | null;
  sampleSizePerArm?: number | null;
  minDays?: number | null;
  // Product page tests: end at this many orders on a test offer; warn when one does this % worse
  orderCap?: number | null;
  alertPercent?: number | null;
  variants: VariantInput[];
}

/** "a:B|c:A" -> { a: "B", c: "A" }. Ignores junk. */
export function parseAb(raw: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(raw || "").split("|")) {
    const [k, v] = part.split(":");
    const key = (k || "").trim();
    const val = (v || "").trim();
    if (/^[a-z0-9-]{1,40}$/i.test(key) && /^[A-Z0-9]{1,8}$/i.test(val)) out[key] = val.toUpperCase();
  }
  return out;
}

export function formatAb(groups: Record<string, string>): string {
  return Object.entries(groups)
    .map(([k, v]) => `${k}:${v}`)
    .join("|");
}

/** Lower-case handle from a URL, "/products/x" or "x". */
export function cleanHandle(v: string): string {
  const s = String(v || "").trim().toLowerCase();
  const m = s.match(/\/products\/([^/?#]+)/);
  return (m ? m[1] : s.replace(/^\/+|\/+$/g, "")).slice(0, 190);
}

export function cleanKey(v: string): string {
  return String(v || "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/**
 * Same bucketing as the storefront script (extensions/sticky-atc/blocks/ab_split.liquid): FNV-1a of
 * "visitor:testKey" -> 0..9999. Used for the post-purchase fallback when a buyer's group isn't known.
 */
export function bucket(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % 10000;
}

/** Pick a group by weight from a bucket 0..9999 (independent of the traffic % bucket). */
export function pickVariant<T extends { key: string; weight: number }>(variants: T[], b: number): T | null {
  const total = variants.reduce((a, v) => a + Math.max(0, v.weight), 0);
  if (!total) return null;
  let x = (b / 10000) * total;
  for (const v of variants) {
    x -= Math.max(0, v.weight);
    if (x < 0) return v;
  }
  return variants[variants.length - 1];
}

/**
 * Two-sided test of two proportions. Returns the p-value (0..1); null when there isn't enough data.
 * Used for a rough "is B really different from A" line in the report, not as a stopping rule.
 */
export function twoProportionP(x1: number, n1: number, x2: number, n2: number): number | null {
  if (n1 < 30 || n2 < 30) return null;
  const p1 = x1 / n1;
  const p2 = x2 / n2;
  const p = (x1 + x2) / (n1 + n2);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  if (!se) return null;
  const z = Math.abs(p1 - p2) / se;
  // Normal CDF via erf approximation (Abramowitz-Stegun 7.1.26)
  const t = 1 / (1 + 0.3275911 * (z / Math.SQRT2));
  const erf =
    1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-(z * z) / 2);
  return Math.max(0, Math.min(1, 1 - erf));
}

/** Did a group's share of the traffic change? 50/50 and 1/1 are the same split. */
export function sharesChanged(before: Array<{ key: string; weight: number }>, after: Array<{ key: string; weight: number }>): boolean {
  const total = (list: Array<{ weight: number }>) => list.reduce((x, v) => x + Math.max(0, v.weight), 0) || 1;
  const b = total(before);
  const a = total(after);
  return after.some((v) => Math.abs(v.weight / a - (before.find((x) => x.key === v.key)?.weight ?? 0) / b) > 0.0001);
}

/** Storefront pages can serve the old shares from cache for a few minutes after a change. */
export const SPLIT_SETTLE_MS = 5 * 60000;
