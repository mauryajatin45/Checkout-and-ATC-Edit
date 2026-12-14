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
    const col = (a: string) => (isAA ? `Group ${a}` : t.variants.find((v) => v.key === a)?.name || `Group ${a}`);
    const row = (label: string, f: (a: string) => string) => `| ${label} | ${arms.map(f).join(" | ")} |`;
    const head = `| | ${arms.map(col).join(" | ")} |\n|---|${arms.map(() => "---").join("|")}|`;
    const ppShown = (a: string) => fn(a, "Post-purchase page loaded (exposure)");
    const ppTaken = (a: string) => fn(a, "First offer accepted");
    const perOrder = (a: string) => money(pnl(a).contributionPerBuyer);
    const daysLive = Math.max(1, Math.ceil((now.getTime() - started.getTime()) / (24 * HOUR)));
    lines.push(
      isAA
        ? `**What's running:** an A/A check (${t.code || t.key}). Visitors to the kids pages (EN + ES) are split 50/50 into Group A and Group B, and both groups see exactly the same page and offers. It checks that the split and the tracking work before the real test (the 3-month box offer) starts, so any difference between A and B is random.`
        : `**What's running:** ${t.name} (${t.code || t.key}). Visitors to the kids pages (EN + ES) are split ${arms.length} ways; each group sees a different post-purchase offer. Live for ${dur(now.getTime() - started.getTime())}.`,
    );
    lines.push("");
    lines.push(`**Last ${hours} hours**`);
    lines.push(head);
    lines.push(row("Visitors", (a) => String(recent[a].visitors)));
    lines.push(row("Orders", (a) => String(recent[a].orders)));
    lines.push(row("Conversion", (a) => pct(recent[a].orders, recent[a].visitors)));
    lines.push(row("Took the post-purchase offer", (a) => `${recent[a].ppAccepts} of ${recent[a].ppPages}`));
    if (!isAA) {
      // "3-month box" accepts by group, and whether Recharge was actually switched (84 days, locked price).
      // Internal / test orders (tagged "test") are left out, like everywhere else in the report.
      const excludedIds = (await prisma.experimentOrder.findMany({ where: { experimentId: t.id, excluded: true }, select: { orderId: true } }))
        .map((o) => String(o.orderId).split("/").pop()!)
        .flatMap((id) => [id, `gid://shopify/Order/${id}`]);
      const notExcluded = excludedIds.length ? { orderId: { notIn: excludedIds } } : {};
      const sw = await prisma.subSwitchRequest.groupBy({
        by: ["variant", "status"],
        where: { shop, experimentKey: t.key, status: { not: "signed" }, createdAt: { gte: since }, ...notExcluded },
        _count: { _all: true },
      });
      const n = (a: string, st?: string[]) => sw.filter((x) => x.variant === a && (!st || st.includes(x.status))).reduce((y, x) => y + x._count._all, 0);
      const offers3mo = arms.filter((a) => n(a) > 0 || t.variants.find((v) => v.key === a && !/control/i.test(v.name)));
      lines.push(row("Took the 3-month box", (a) => (offers3mo.includes(a) ? String(n(a)) : "n/a")));
      // Buyers the post-purchase page can't reach (Apple Pay, Google Pay ...) get the offer on the Thank you page.
      const ty = await prisma.threeMonthThankYou.groupBy({
        by: ["variant", "status"],
        where: { shop, experimentKey: t.key, createdAt: { gte: since }, ...notExcluded },
        _count: { _all: true },
      });
      const tyN = (a: string, st?: string[]) => ty.filter((x) => x.variant === a && (!st || st.includes(x.status))).reduce((y, x) => y + x._count._all, 0);
      lines.push(row("…of which on the Thank you page (Apple Pay etc.)", (a) => (offers3mo.includes(a) ? `${tyN(a, ["ordered"])} of ${tyN(a)} shown` : "n/a")));
      lines.push(
        row("Switched in Recharge (84 days)", (a) => {
          if (!offers3mo.includes(a)) return "n/a";
          const extra = [n(a, ["pending"]) && `${n(a, ["pending"])} waiting`, n(a, ["failed"]) && `${n(a, ["failed"])} failed`, n(a, ["reverted", "reverting"]) && `${n(a, ["reverted", "reverting"])} undone`].filter(Boolean);
          return `${n(a, ["done"])}${extra.length ? ` (${extra.join(", ")})` : ""}`;
        }),
      );
    }
    lines.push(row("Revenue (after discounts, before tax)", (a) => money(recent[a].revenue)));
    lines.push(row("Average order", (a) => money(recent[a].orders ? recent[a].revenue / recent[a].orders : 0)));
    lines.push("");
    lines.push(`**Profit before ad spend** (since the test started, ${daysLive} day${daysLive === 1 ? "" : "s"} ago)`);
    lines.push("Revenue minus product cost, ShipFusion (pick/pack + postage), card fees and Recharge fees.");
    lines.push(head);
    lines.push(row("Orders", (a) => String(pnl(a).buyers ?? 0)));
    lines.push(row("Revenue", (a) => money(pnl(a).netRevenue)));
    lines.push(row("Profit before ad spend", (a) => money(pnl(a).contribution)));
    lines.push(row("Per order", perOrder));
    lines.push(row("Post-purchase offer taken", (a) => `${ppTaken(a)} of ${ppShown(a)}`));
    lines.push("");
    lines.push("Not included: ad spend (Meta cost per purchase), and refunds or chargebacks that haven't happened yet. So this is not net profit.");
    lines.push("");
    lines.push(
      breaches.length
        ? `**Health check:** ⚠️ needs a look: ${breaches.map((g: any) => `${g.name} (${g.value})`).join("; ")}.`
        : `**Health check:** OK. Visitors split evenly (${arms.map((a) => sc(a)?.visitors ?? 0).join(" vs ")}), and no problems with refunds, chargebacks or failed charges.`,
    );
    const minOrders = Math.min(...arms.map((a) => pnl(a).buyers || 0));
    lines.push(
      r.decision.pick
        ? `**Result:** ${col(r.decision.pick)}. ${r.decision.pickWhy}`
        : isAA
          ? `**Result so far:** too early to read (${minOrders}+ orders per group). The gap between A and B is within normal noise, as expected for identical groups.`
          : `**Result so far:** no call yet. ${r.sample.targetN ? `${r.sample.minBuyers} of ${r.sample.targetN} orders per group needed` : `${minOrders}+ orders per group so far`}. We only call it at the planned checkpoints so we don't stop early on noise.`,
    );
    blocks.push(lines.join("\n"));
    data.push({ test: t.code || t.key, name: t.name, arms, recent, scorecard: r.scorecard, pnl: r.pnl, guardrails: r.guardrails, decision: r.decision, sample: r.sample });
  }
  // Every post-purchase funnel that showed a page in the window.
  const perf = await funnelPerformance(shop, hours <= 24 ? "24h" : hours <= 168 ? "7d" : "30d").catch(() => null);
  if (perf) {
    const shown = perf.funnels.filter((f: any) => f.pages > 0);
    if (shown.length) {
      blocks.push(
        `**Post-purchase offers, whole store (last ${hours <= 24 ? "24 hours" : hours <= 168 ? "7 days" : "30 days"}, not just the test):** ${perf.total.pages} offer pages shown, ${perf.total.accepts} accepted (${perf.total.pages ? Math.round((perf.total.accepts / perf.total.pages) * 1000) / 10 : 0}%), ${money(perf.total.revenue)} extra revenue, about ${money(perf.total.contribution)} profit before ad spend.`,
      );
    }
    data.push({ funnels: perf.funnels.map((f: any) => ({ name: f.name, pages: f.pages, accepts: f.accepts, revenue: f.revenue, contribution: f.contribution })) });
  }
  const text = blocks.length ? blocks.join("\n\n") : "No A/B test is running right now.";
  return { generatedAt: now.toISOString(), hours, text, tests: data };
}
