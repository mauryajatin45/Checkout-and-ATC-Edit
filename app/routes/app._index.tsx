import type { LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { useLoaderData, useNavigate } from "@remix-run/react";
import { TitleBar } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { ensureStore, funnelStats } from "../models/postPurchase.server";
import { contributionReport } from "../lib/contribution.server";
import { rechargeConfigured } from "../lib/recharge.server";
import { HomeView, type Attention, type Feature, type HomeData, type TestSummary } from "../components/HomeView";

const DAY = 86400000;
const money = (n: number) => `$${(Math.round((n || 0) * 100) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n: number) => `${n >= 0 ? "+" : "−"}${money(Math.abs(n))}`;
const since = (d: Date) => {
  const h = Math.floor((Date.now() - d.getTime()) / 3600000);
  return h < 48 ? `${h}h` : `${Math.floor(h / 24)} days`;
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const store = await ensureStore(shop, session.accessToken || undefined);
  const storeId = (store as any)?.id || (await prisma.store.findUnique({ where: { shopDomain: shop } }))?.id || "";

  const [day, month, running, failedSwitches, failedNextBox, extErrors, funnels, tyCampaigns, upsells, timer, trust, survey, sticky, reviews] = await Promise.all([
    funnelStats(shop, 1),
    funnelStats(shop, 30),
    prisma.experiment.findMany({ where: { shop, status: "running" }, include: { variants: { orderBy: { position: "asc" } } }, orderBy: { startedAt: "asc" } }),
    prisma.subSwitchRequest.count({ where: { shop, status: "failed", createdAt: { gte: new Date(Date.now() - 7 * DAY) } } }),
    prisma.nextBoxRequest.count({ where: { shop, status: "failed", createdAt: { gte: new Date(Date.now() - 7 * DAY) } } }),
    prisma.extensionLog.count({ where: { status: { gte: 500 }, createdAt: { gte: new Date(Date.now() - DAY) } } }),
    prisma.postPurchaseFunnel.findMany({ where: { storeId }, select: { enabled: true } }),
    prisma.thankYouCampaign.findMany({ where: { storeId }, select: { enabled: true } }),
    prisma.checkoutUpsellCampaign.findMany({ where: { storeId }, select: { enabled: true } }),
    prisma.checkoutTimerSettings.findUnique({ where: { storeId } }),
    prisma.checkoutTrustBlock.findUnique({ where: { storeId } }),
    prisma.survey.findUnique({ where: { shop } }),
    prisma.stickyAtcConfig.count({ where: { enabled: true, product: { storeId } } }),
    prisma.checkoutConfig.count({ where: { enabled: true, product: { storeId } } }),
  ]);

  const sum = (s: Record<string, { views: number; accepts: number; revenue: number }>) =>
    Object.values(s).reduce((a, x) => ({ views: a.views + x.views, accepts: a.accepts + x.accepts, revenue: a.revenue + x.revenue }), { views: 0, accepts: 0, revenue: 0 });
  const d = sum(day.byFunnel);
  const m = sum(month.byFunnel);

  const attention: Attention[] = [];
  if (failedSwitches) attention.push({ tone: "critical", title: `${failedSwitches} subscription switch${failedSwitches === 1 ? "" : "es"} failed`, detail: "Customers took the 3-month box but Recharge wasn't updated.", url: "/app/experiments", action: "Review" });
  if (failedNextBox) attention.push({ tone: "critical", title: `${failedNextBox} next-box add${failedNextBox === 1 ? "" : "s"} failed`, detail: "Accepted “add to my next box” offers that didn't reach Recharge.", url: "/app/post-purchase", action: "Retry" });
  if (extErrors) attention.push({ tone: "warning", title: `${extErrors} checkout extension error${extErrors === 1 ? "" : "s"} today`, detail: "Some post-purchase or thank-you calls failed on our server.", url: "/app/post-purchase", action: "See health checks" });

  const tests: TestSummary[] = [];
  for (const e of running) {
    const r: any = await contributionReport(shop, e.id).catch(() => null);
    if (!r) continue;
    if (e.variants.some((v) => /3-month|three/i.test(v.name)) && !rechargeConfigured())
      attention.push({ tone: "critical", title: "Recharge isn't connected", detail: "Accepted 3-month boxes will wait until RECHARGE_API_TOKEN is set on the server.", url: `/app/experiments/${e.id}`, action: "Open test" });
    const name = (k: string) => e.variants.find((v) => v.key === k)?.name || `Group ${k}`;
    const pnl = (k: string) => (r.pnl || []).find((p: any) => p.arm === k) || {};
    const base = pnl(r.control).contributionPerBuyer || 0;
    const groups = r.arms.map((a: string) => {
      const per = pnl(a).contributionPerBuyer || 0;
      const diff = per - base;
      return {
        label: name(a),
        perOrder: money(per),
        vsControl: a === r.control ? null : `${signed(diff)} per order vs current`,
        tone: a === r.control ? undefined : diff > 0.005 ? ("success" as const) : diff < -0.005 ? ("critical" as const) : undefined,
      };
    });
    const challengers = r.arms.filter((a: string) => a !== r.control).map((a: string) => ({ a, diff: (pnl(a).contributionPerBuyer || 0) - base }));
    const best = challengers.sort((x: any, y: any) => y.diff - x.diff)[0];
    const pick = r.decision?.pick;
    const verdict = pick
      ? `Result: ship ${name(pick)}. ${r.decision.pickWhy || ""}`.trim()
      : best
        ? `${best.diff >= 0 ? "Leading" : "Closest"}: ${name(best.a)} at ${signed(best.diff)} profit per order vs the current flow. Too early to call — keep it running.`
        : "Collecting data.";
    const breaches = (r.guardrails || []).filter((g: any) => g.breach);
    tests.push({
      id: e.id,
      name: e.name,
      code: e.code || e.key,
      live: e.startedAt ? since(e.startedAt) : "—",
      orders: (r.pnl || []).reduce((x: number, p: any) => x + (p.buyers || 0), 0),
      samplePct: r.sample?.reachedPct ?? null,
      verdict,
      verdictTone: pick ? "success" : best && best.diff >= 0 ? "info" : "attention",
      groups,
      health: breaches.length ? breaches.map((g: any) => `${g.name.replace(/^([A-Z]): /, (_: string, k: string) => `${name(k)}: `)} (${g.value})`).join(" · ") : null,
    });
  }

  const live = (list: { enabled: boolean }[], unit: string): Pick<Feature, "status" | "detail"> => {
    const n = list.filter((x) => x.enabled).length;
    if (!list.length) return { status: "Off", detail: `No ${unit}s yet` };
    return { status: n ? "Live" : "Off", detail: `${n} of ${list.length} ${unit}${list.length === 1 ? "" : "s"} live` };
  };
  const features: Feature[] = [
    { name: "Post-purchase offers", what: "One-click offers after payment, before the thank-you page", url: "/app/post-purchase", ...live(funnels, "funnel") },
    { name: "Thank-you page offers", what: "Offers for Apple Pay, Shop Pay and other wallet buyers", url: "/app/thank-you", ...live(tyCampaigns, "offer") },
    { name: "A/B tests", what: "Split visitors and compare offers by profit", url: "/app/experiments", status: running.length ? "Live" : "Off", detail: running.length ? `${running.length} running` : "None running" },
    { name: "Checkout upsells", what: "Product offers inside checkout", url: "/app/upsells", ...live(upsells, "campaign") },
    { name: "Checkout timer", what: "“Your order is reserved for…” countdown", url: "/app/timer", status: timer?.enabled ? "Live" : "Off", detail: timer ? `${timer.timerMinutes} minutes` : "Not set up" },
    { name: "Trust badges", what: "Guarantee and shipping badges in checkout", url: "/app/trust", status: trust?.enabled ? "Live" : "Off", detail: trust ? "Set up" : "Not set up" },
    { name: "Customer survey", what: "Questions on the thank-you page, with a reward code", url: "/app/survey", status: survey?.enabled ? "Live" : "Off", detail: survey ? "Set up" : "Not set up" },
    { name: "Sticky add-to-cart and checkout reviews", what: "Per-product widgets", url: "/app/products", status: sticky || reviews ? "Live" : "Off", detail: `${sticky} sticky bar · ${reviews} reviews` },
  ];

  const data: HomeData = {
    attention,
    money: [
      { label: "Post-purchase extra revenue, last 24h", value: money(d.revenue), sub: `${d.accepts} offers accepted` },
      { label: "Offer acceptance rate, last 24h", value: d.views ? `${Math.round((d.accepts / d.views) * 1000) / 10}%` : "—", sub: `${d.views.toLocaleString()} offer pages shown` },
      { label: "Post-purchase extra revenue, 30 days", value: money(m.revenue), sub: `${m.accepts.toLocaleString()} offers accepted` },
    ],
    tests,
    features,
  };
  return json(data);
};

export default function Home() {
  const data = useLoaderData<typeof loader>() as unknown as HomeData;
  const navigate = useNavigate();
  return (
    <>
      <TitleBar title="Overview" />
      <HomeView data={data} go={navigate} />
    </>
  );
}
