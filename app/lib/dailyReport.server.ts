import prisma from "../db.server";
import { contributionReport } from "./contribution.server";
import { parseJsonArray } from "./postPurchase.shared";
import { funnelPerformance } from "./funnelPerformance.server";

/*
 * Daily A/B update for Slack (#dtc-update, 7 PM IST). Built from the same numbers as the app's report.
 * Text uses standard markdown (posted through the Slack connector). Internal / test orders are left out, like everywhere else.
 */

const HOUR = 3600000;
const money = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "–" : `${v < 0 ? "−" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 1000) / 10}%` : "–");
const ist = (d: Date) =>
  d.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) + " IST";
const dur = (ms: number) => {
  const h = Math.floor(ms / HOUR);
  return h >= 48 ? `${Math.floor(h / 24)} days ${h % 24}h` : `${h}h ${Math.floor((ms % HOUR) / 60000)}m`;
};

async function last24(shop: string, exp: { id: string; key: string }, arms: string[], since: Date) {
  const v = await prisma.experiment.findUnique({ where: { id: exp.id }, include: { variants: true } });
  const funnelArm = new Map<string, string>();
  for (const x of v?.variants || []) for (const id of parseJsonArray<string>(x.funnelIds)) funnelArm.set(id, x.key);
  const [visitors, atc, orders, events] = await Promise.all([
    prisma.experimentVisitor.groupBy({ by: ["variant"], where: { experimentId: exp.id, createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.experimentVisitor.groupBy({ by: ["variant"], where: { experimentId: exp.id, atcAt: { gte: since } }, _count: { _all: true } }),
    prisma.experimentOrder.findMany({ where: { experimentId: exp.id, kind: "first", excluded: false, createdAt: { gte: since } }, select: { variant: true, netRevenue: true } }),
    funnelArm.size
      ? prisma.postPurchaseEvent.findMany({ where: { funnelId: { in: [...funnelArm.keys()] }, createdAt: { gte: since }, type: { in: ["view", "accept"] } }, select: { funnelId: true, type: true, referenceId: true, revenue: true } })
      : Promise.resolve([] as Array<{ funnelId: string; type: string; referenceId: string | null; revenue: number | null }>),
  ]);
  const by = (rows: Array<{ variant: string; _count: { _all: number } }>, a: string) => rows.find((r) => r.variant === a)?._count._all || 0;
  return Object.fromEntries(
    arms.map((a) => {
      const ev = events.filter((e) => funnelArm.get(e.funnelId) === a);
      const pages = new Set(ev.filter((e) => e.type === "view").map((e) => e.referenceId || Math.random())).size;
      const accepts = ev.filter((e) => e.type === "accept");
      const os = orders.filter((o) => o.variant === a);
      return [
        a,
        {
          visitors: by(visitors as any, a),
          atc: by(atc as any, a),
          orders: os.length,
          revenue: os.reduce((x, o) => x + o.netRevenue, 0),
          ppPages: pages,
          ppAccepts: accepts.length,
          ppRevenue: accepts.reduce((x, e) => x + (e.revenue || 0), 0),
        },
      ];
    }),
  );
}

export async function dailyReport(shop: string, opts: { hours?: number } = {}) {
  const hours = Math.min(168, Math.max(1, Number(opts.hours) || 24));
  const tests = await prisma.experiment.findMany({ where: { shop, status: "running" }, include: { variants: { orderBy: { position: "asc" } } }, orderBy: { startedAt: "asc" } });
  const now = new Date();
  const since = new Date(now.getTime() - hours * HOUR);
  const blocks: string[] = [];
  const data: any[] = [];
  for (const t of tests) {
    const r: any = await contributionReport(shop, t.id);
    if (!r) continue;
    const arms: string[] = r.arms;
    const recent = await last24(shop, t, arms, since);
    const started = t.startedAt || t.createdAt;
    const sc = (a: string) => r.scorecard.find((s: any) => s.arm === a);
    const pnl = (a: string) => (r.pnl || []).find((p: any) => p.arm === a) || {};
    const fn = (a: string, step: string) => r.funnel.find((f: any) => f.arm === a)?.steps.find((s: any) => s.step === step)?.count || 0;
    const join = (f: (a: string) => string) => arms.map(f).join(" / ");
    const isAA = /^aa-|A\/A/i.test(`${t.key} ${t.name}`);
    const breaches = r.guardrails.filter((g: any) => g.breach);
    const lines: string[] = [];
    lines.push(`**${t.code || t.key} · ${t.name}**`);
    lines.push(`Live for ${dur(now.getTime() - started.getTime())} (since ${ist(started)}). Arms ${arms.join(" / ")}${isAA ? " are identical, so any gap is noise" : ""}. Internal and test orders are left out.`);
    lines.push("");
    const young = now.getTime() - started.getTime() < hours * HOUR;
    lines.push(`**Last ${hours} hours** (${join((a) => a)})${young ? " · the test is younger than this, so these equal the since-start totals" : ""}`);
    lines.push(`• Visitors: ${join((a) => String(recent[a].visitors))}`);
    lines.push(`• Added to cart: ${join((a) => String(recent[a].atc))}`);
    lines.push(`• Orders: ${join((a) => String(recent[a].orders))} · net revenue ${join((a) => money(recent[a].revenue))}`);
    lines.push(`• Post-purchase page shown: ${join((a) => String(recent[a].ppPages))} · upsells accepted ${join((a) => String(recent[a].ppAccepts))} (${join((a) => money(recent[a].ppRevenue))})`);
    lines.push("");
    lines.push(`**Since start** (${join((a) => a)})`);
    lines.push(`• Visitors ${join((a) => String(sc(a)?.visitors ?? 0))} · orders ${join((a) => String(sc(a)?.buyers ?? 0))} · conversion ${join((a) => pct(sc(a)?.buyers || 0, sc(a)?.visitors || 0))}`);
    lines.push(`• Post-purchase page shown ${join((a) => pct(fn(a, "Post-purchase page loaded (exposure)"), fn(a, "Orders")))} of orders · first offer taken ${join((a) => pct(fn(a, "First offer accepted"), fn(a, "Post-purchase page loaded (exposure)")))}`);
    lines.push(`• Net revenue ${join((a) => money(pnl(a).netRevenue))} (upsells ${join((a) => money(pnl(a).upsellRevenue))}) · AOV ${join((a) => money(pnl(a).aov))}`);
    lines.push(`• Contribution ${join((a) => money(pnl(a).contribution))} · margin ${join((a) => (pnl(a).marginPct === null || pnl(a).marginPct === undefined ? "–" : `${pnl(a).marginPct}%`))}`);
    const perBuyer = join((a) => money(sc(a)?.windows?.[0]?.perBuyer));
    const vs = arms
      .slice(1)
      .map((a) => {
        const w = sc(a)?.windows?.[0];
        const sg = (x: number) => `${x >= 0 ? "+" : "−"}${money(Math.abs(x))}`;
        return w && w.diff !== null ? `${a} vs ${arms[0]}: ${sg(w.diff)} (95% range ${sg(w.low)} to ${sg(w.high)}, P(better) ${w.pBeat}%)` : null;
      })
      .filter(Boolean)
      .join("; ");
    lines.push(`• Contribution per buyer (decision metric, day 0) ${perBuyer}${vs ? `. ${vs}` : ""}`);
    lines.push("");
    lines.push(
      breaches.length
        ? `**Guardrails:** ⚠️ ${breaches.map((g: any) => `${g.name} (${g.value})`).join("; ")}`
        : `**Guardrails:** all ${r.guardrails.length} OK`,
    );
    lines.push(
      `**Status:** ${r.decision.stage}. ${r.sample.targetN ? `Sample ${r.sample.minBuyers} of ${r.sample.targetN} buyers per arm` : `${r.sample.minBuyers}+ buyers per arm so far`}, day ${r.sample.daysRun} of at least ${r.sample.minDays ?? "–"}.${r.decision.pick ? ` Call: ${r.decision.pick} (${r.decision.pickWhy})` : " No call yet."}`,
    );
    blocks.push(lines.join("\n"));
    data.push({ test: t.code || t.key, name: t.name, arms, recent, scorecard: r.scorecard, pnl: r.pnl, guardrails: r.guardrails, decision: r.decision, sample: r.sample });
  }
  // Every post-purchase funnel that showed a page in the window.
  const perf = await funnelPerformance(shop, hours <= 24 ? "24h" : hours <= 168 ? "7d" : "30d").catch(() => null);
  if (perf) {
    const shown = perf.funnels.filter((f: any) => f.pages > 0).sort((a: any, b: any) => b.revenue - a.revenue);
    if (shown.length) {
      const fl = [`**Post-purchase funnels (last ${hours <= 24 ? "24 hours" : hours <= 168 ? "7 days" : "30 days"})**`];
      for (const f of shown) {
        fl.push(`• ${f.name}: ${f.pages} pages · ${f.accepts} accepted (${f.pages ? Math.round((f.accepts / f.pages) * 1000) / 10 : 0}%) · ${money(f.revenue)} revenue · est. ${money(f.contribution)} contribution`);
      }
      fl.push(`Total: ${perf.total.pages} pages · ${perf.total.accepts} accepted · ${money(perf.total.revenue)} revenue · est. ${money(perf.total.contribution)} contribution`);
      blocks.push(fl.join("\n"));
    }
    data.push({ funnels: perf.funnels.map((f: any) => ({ name: f.name, pages: f.pages, accepts: f.accepts, revenue: f.revenue, contribution: f.contribution })) });
  }
  const text = blocks.length ? blocks.join("\n\n———\n\n") : "No A/B test is running right now.";
  return { generatedAt: now.toISOString(), hours, text, tests: data };
}
