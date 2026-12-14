/* Plain-language verdict for one A/B test, from the contribution report. Shared by the home page and the test page. */

export type VerdictGroup = { key: string; label: string; perOrder: string; vsControl: string | null; tone?: "success" | "critical" };
export type Verdict = {
  text: string;
  tone: "success" | "attention" | "info";
  groups: VerdictGroup[];
  orders: number;
  samplePct: number | null;
  health: string | null;
};

export const fmtMoney = (n: number) => `$${(Math.round((n || 0) * 100) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const fmtSigned = (n: number) => `${n >= 0 ? "+" : "−"}${fmtMoney(Math.abs(n))}`;

export function testVerdict(r: any, variants: Array<{ key: string; name: string }>): Verdict {
  const name = (k: string) => variants.find((v) => v.key === k)?.name || `Group ${k}`;
  const pnl = (k: string) => (r?.pnl || []).find((p: any) => p.arm === k) || {};
  const base = pnl(r.control).contributionPerBuyer || 0;
  const groups: VerdictGroup[] = (r.arms || []).map((a: string) => {
    const per = pnl(a).contributionPerBuyer || 0;
    const diff = per - base;
    return {
      key: a,
      label: name(a),
      perOrder: fmtMoney(per),
      vsControl: a === r.control ? null : `${fmtSigned(diff)} per order vs current`,
      tone: a === r.control ? undefined : diff > 0.005 ? "success" : diff < -0.005 ? "critical" : undefined,
    };
  });
  const challengers = (r.arms || [])
    .filter((a: string) => a !== r.control)
    .map((a: string) => ({ a, diff: (pnl(a).contributionPerBuyer || 0) - base }))
    .sort((x: any, y: any) => y.diff - x.diff);
  const best = challengers[0];
  const pick = r.decision?.pick;
  const text = pick
    ? `Result: go with ${name(pick)}. ${r.decision.pickWhy || ""}`.trim()
    : best
      ? `${best.diff >= 0 ? "Leading" : "Closest"}: ${name(best.a)} at ${fmtSigned(best.diff)} profit per order vs the current flow. Too early to call — keep it running.`
      : "Collecting data.";
  const breaches = (r.guardrails || []).filter((g: any) => g.breach);
  return {
    text,
    tone: pick ? "success" : best && best.diff >= 0 ? "info" : "attention",
    groups,
    orders: (r.pnl || []).reduce((x: number, p: any) => x + (p.buyers || 0), 0),
    samplePct: r.sample?.reachedPct ?? null,
    health: breaches.length
      ? breaches.map((g: any) => `${String(g.name).replace(/^([A-Z]): /, (_: string, k: string) => `${name(k)}: `)} (${g.value})`).join(" · ")
      : null,
  };
}
