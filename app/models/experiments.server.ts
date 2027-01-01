import { randomBytes } from "node:crypto";
import prisma from "../db.server";
import { unauthenticated } from "../shopify.server";
import {
  AB_ATTRIBUTE,
  bucket,
  cleanHandle,
  cleanKey,
  parseAb,
  pickVariant,
  sharesChanged,
  twoProportionP,
  type ExperimentInput,
} from "../lib/experiments.shared";
import { parseJsonArray } from "../lib/postPurchase.shared";

/*
 * A/B split tests.
 *
 * Assignment happens on the storefront (theme app embed "A/B split", reads the config this file publishes to the
 * shop metafield checkout_and_atc.ab_config): a visitor gets one group per test on their first visit to one of the
 * test's pages and keeps it (cookie). The group is written to the cart as `_zv_ab`, so:
 *   - the checkout extension records { checkout token, groups, total } (ExperimentCheckout), which the
 *     post-purchase page uses to find the buyer's group (Shopify gives it no cart attributes);
 *   - the orders/create webhook records the order under its group (ExperimentOrder).
 * Visitors are counted from a beacon the embed sends once per visitor per test (ExperimentVisitor).
 */

export const AB_METAFIELD = { namespace: "checkout_and_atc", key: "ab_config" };

const variantsInclude = { variants: { orderBy: { position: "asc" as const } } };

export type ExperimentWithVariants = NonNullable<Awaited<ReturnType<typeof getExperiment>>>;

// ─── admin CRUD ─────────────────────────────────────────────────────────────

export async function listExperiments(shop: string) {
  return prisma.experiment.findMany({ where: { shop }, include: variantsInclude, orderBy: { createdAt: "desc" } });
}

export async function getExperiment(shop: string, id: string) {
  return prisma.experiment.findFirst({ where: { id, shop }, include: variantsInclude });
}

export function validateExperiment(data: ExperimentInput): string | null {
  if (!cleanKey(data.key)) return "Enter a test key (letters, numbers and dashes).";
  if (!String(data.name || "").trim()) return "Name the test.";
  if (!data.pages.map(cleanHandle).filter(Boolean).length) return "Add at least one product page (handle or URL).";
  if (!data.variants || data.variants.length < 2) return "A test needs at least two groups.";
  const keys = new Set<string>();
  for (const v of data.variants) {
    const k = String(v.key || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{1,8}$/.test(k)) return "Group keys are short letters/numbers, like A and B.";
    if (keys.has(k)) return `Group ${k} is listed twice.`;
    keys.add(k);
    if (!(Number(v.weight) > 0)) return `Give group ${k} a traffic share above 0.`;
    if (data.type === "post_purchase" && !(v.funnelIds && v.funnelIds.length)) {
      return `Pick the post-purchase funnel(s) group ${k} gets.`;
    }
  }
  return null;
}

function experimentData(data: ExperimentInput) {
  return {
    key: cleanKey(data.key),
    name: String(data.name).trim().slice(0, 190),
    type: data.type === "pdp" ? "pdp" : "post_purchase",
    pages: JSON.stringify([...new Set(data.pages.map(cleanHandle).filter(Boolean))].slice(0, 20)),
    trafficPercent: Math.min(100, Math.max(1, Math.round(Number(data.trafficPercent) || 100))),
    notes: data.notes ? String(data.notes).slice(0, 4000) : null,
    code: data.code ? String(data.code).trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 40) || null : null,
    sampleSizePerArm: Number(data.sampleSizePerArm) > 0 ? Math.round(Number(data.sampleSizePerArm)) : null,
    minDays: Math.min(365, Math.max(1, Math.round(Number(data.minDays) || 14))),
    orderCap: data.type === "pdp" && Number(data.orderCap) > 0 ? Math.max(1, Math.round(Number(data.orderCap))) : null,
    alertPercent: data.type === "pdp" && Number(data.alertPercent) > 0 ? Math.min(90, Math.max(1, Math.round(Number(data.alertPercent)))) : null,
  };
}

function variantRows(data: ExperimentInput) {
  return data.variants.slice(0, 6).map((v, i) => ({
    key: String(v.key).trim().toUpperCase().slice(0, 8),
    name: String(v.name || `Group ${v.key}`).trim().slice(0, 190),
    weight: Math.max(1, Math.min(10000, Math.round(Number(v.weight) || 1))),
    funnelIds: JSON.stringify((v.funnelIds || []).map(String).slice(0, 10)),
    position: i,
  }));
}

export async function createExperiment(shop: string, data: ExperimentInput) {
  return prisma.experiment.create({
    data: { shop, ...experimentData(data), variants: { create: variantRows(data) } },
  });
}

/**
 * Edits a test. Once it has run, its key and group keys are locked (visitors carry them in cookies and orders);
 * names, weights, pages and funnels can still change.
 */
export async function updateExperiment(shop: string, id: string, data: ExperimentInput) {
  const existing = await getExperiment(shop, id);
  if (!existing) throw new Error("Test not found");
  const started = !!existing.startedAt;
  const d = experimentData(data);
  if (started && d.key !== existing.key) throw new Error("The test key can't change after the test has started.");
  const rows = variantRows(data);
  if (started) {
    const before = existing.variants.map((v) => v.key).sort().join(",");
    const after = rows.map((v) => v.key).sort().join(",");
    if (before !== after) throw new Error("Groups can't be added or removed after the test has started. End it and start a new one.");
  }
  await prisma.$transaction(async (tx) => {
    // A new limit is a new warning.
    const rearm = d.alertPercent !== existing.alertPercent ? { alertAt: null, alertText: null } : {};
    // New shares only reach new visitors, so the split check starts again from here.
    const resplit = started && sharesChanged(existing.variants, rows) ? { splitChangedAt: new Date() } : {};
    await tx.experiment.update({ where: { id }, data: { ...d, ...rearm, ...resplit } });
    await tx.experimentVariant.deleteMany({ where: { experimentId: id } });
    await tx.experimentVariant.createMany({ data: rows.map((r) => ({ ...r, experimentId: id })) });
  });
}

/** Private results page (/r/<token>). A new link replaces the old one; switching it off makes the page a 404. */
export async function setShareLink(shop: string, id: string, on: boolean) {
  const existing = await getExperiment(shop, id);
  if (!existing) throw new Error("Test not found");
  await prisma.experiment.update({ where: { id: existing.id }, data: { shareToken: on ? randomBytes(24).toString("base64url") : null } });
}

export async function setExperimentStatus(shop: string, id: string, status: string) {
  const existing = await getExperiment(shop, id);
  if (!existing) throw new Error("Test not found");
  if (!["running", "paused", "ended", "draft"].includes(status)) throw new Error("Unknown status");
  if (status === "running") {
    const err = validateExperiment({
      key: existing.key,
      name: existing.name,
      type: existing.type as any,
      pages: parseJsonArray<string>(existing.pages),
      trafficPercent: existing.trafficPercent,
      variants: existing.variants.map((v) => ({ key: v.key, name: v.name, weight: v.weight, funnelIds: parseJsonArray<string>(v.funnelIds) })),
    });
    if (err) throw new Error(err);
    // Two running tests on the same page and type would hide each other's effect.
    const others = await prisma.experiment.findMany({ where: { shop, status: "running", type: existing.type, id: { not: id } } });
    const pages = new Set(parseJsonArray<string>(existing.pages));
    const clash = others.find((o) => parseJsonArray<string>(o.pages).some((p) => pages.has(p)));
    if (clash) throw new Error(`"${clash.name}" is already running on the same page. Pause it first.`);
  }
  return prisma.experiment.update({
    where: { id },
    data: {
      status,
      startedAt: status === "running" && !existing.startedAt ? new Date() : undefined,
      endedAt: status === "ended" ? new Date() : status === "running" ? null : undefined,
      ...(status === "running" ? { capReachedAt: null, capPublishedAt: null } : {}),
    },
  });
}

export async function deleteExperiment(shop: string, id: string) {
  const existing = await getExperiment(shop, id);
  if (!existing) return;
  if (existing.startedAt) throw new Error("A test that has run keeps its data: end it instead of deleting.");
  await prisma.experiment.delete({ where: { id } });
}

// ─── storefront config (shop metafield read by the theme embed) ─────────────

/** What the storefront script needs: running tests, their pages, traffic share and group weights. */
export async function storefrontConfig(shop: string) {
  const running = await prisma.experiment.findMany({ where: { shop, status: "running" }, include: variantsInclude });
  return {
    v: 1,
    tests: running.map((e) => ({
      key: e.key,
      type: e.type,
      pages: parseJsonArray<string>(e.pages),
      traffic: e.trafficPercent,
      groups: e.variants.map((v) => ({ key: v.key, weight: v.weight })),
    })),
  };
}

/** Writes the running tests to the shop metafield. Called after every change; never throws. */
export async function publishConfig(shop: string, admin?: { graphql: (q: string, o?: any) => Promise<Response> }) {
  try {
    const client = admin || (await unauthenticated.admin(shop)).admin;
    const shopRes = await client.graphql(`{ shop { id } }`);
    const shopId = (await shopRes.json())?.data?.shop?.id;
    if (!shopId) return { ok: false, error: "shop id not found" };
    const value = JSON.stringify(await storefrontConfig(shop));
    const res = await client.graphql(
      `mutation SetAb($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { field message } } }`,
      { variables: { m: [{ ownerId: shopId, ...AB_METAFIELD, type: "json", value }] } },
    );
    const errors = (await res.json())?.data?.metafieldsSet?.userErrors || [];
    if (errors.length) return { ok: false, error: errors.map((e: any) => e.message).join("; ") };
    return { ok: true };
  } catch (err: any) {
    console.error("[AB] publish failed", err);
    return { ok: false, error: String(err?.message || err) };
  }
}

// ─── tracking ───────────────────────────────────────────────────────────────

/** Beacon from the storefront embed: a visitor entered a test. Idempotent. */
export async function recordVisit(
  shop: string,
  testKey: string,
  visitorId: string,
  variant: string,
  page?: string | null,
  extra: { device?: string; returning?: boolean; campaign?: string; entryCampaign?: string } = {},
) {
  const exp = await prisma.experiment.findFirst({ where: { shop, key: testKey, status: "running" }, include: variantsInclude });
  if (!exp) return false;
  const v = String(variant || "").toUpperCase();
  if (!exp.variants.some((x) => x.key === v)) return false;
  if (!/^[a-z0-9]{8,40}$/i.test(visitorId)) return false;
  const device = ["mobile", "tablet", "desktop"].includes(String(extra.device)) ? String(extra.device) : null;
  await prisma.experimentVisitor
    .create({
      data: {
        experimentId: exp.id,
        visitorId,
        variant: v,
        page: page ? cleanHandle(page) : null,
        device,
        returning: typeof extra.returning === "boolean" ? extra.returning : null,
        campaign: extra.campaign ? String(extra.campaign).slice(0, 80) : null,
        entryCampaign: extra.entryCampaign ? String(extra.entryCampaign).slice(0, 80) : null,
      },
    })
    .catch(() => null); // unique: already counted
  return true;
}

/** First add to cart of a test visitor (funnel step). */
export async function recordAddToCart(shop: string, testKey: string, visitorId: string) {
  const exp = await prisma.experiment.findFirst({ where: { shop, key: testKey, status: "running" }, select: { id: true } });
  if (!exp || !/^[a-z0-9]{8,40}$/i.test(visitorId)) return false;
  await prisma.experimentVisitor.updateMany({ where: { experimentId: exp.id, visitorId, atcAt: null }, data: { atcAt: new Date() } });
  return true;
}

/** Checkout extension: this checkout carries these groups. */
export async function recordCheckout(shop: string, token: string, ab: string, total: number | null, variantIds: string[]) {
  const groups = parseAb(ab);
  if (!token || !Object.keys(groups).length) return;
  const data = {
    ab: Object.entries(groups)
      .map(([k, v]) => `${k}:${v}`)
      .join("|"),
    total: Number.isFinite(Number(total)) ? Number(total) : null,
    variantIds: JSON.stringify(variantIds.map(String).sort().slice(0, 50)),
  };
  await prisma.experimentCheckout.upsert({
    where: { shop_token: { shop, token: String(token).slice(0, 190) } },
    update: data,
    create: { shop, token: String(token).slice(0, 190), ...data },
  });
  if (Math.random() < 0.02) {
    prisma.experimentCheckout.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 30 * 86400000) } } }).catch(() => {});
  }
}

/** orders/create webhook: record the order under each running test its cart attribute names. */
/** Kept for older callers: orders are recorded by lib/experimentOrders.server.ts (recordTestOrder). */
export async function recordOrder(shop: string, payload: any) {
  const { recordTestOrder } = await import("../lib/experimentOrders.server");
  return recordTestOrder(shop, payload);
}

export async function markOrderCancelled(orderId: string) {
  await prisma.experimentOrder.updateMany({ where: { orderId: String(orderId) }, data: { cancelled: true } });
}

// ─── post-purchase: which group is this buyer in? ───────────────────────────

export interface PurchaseContext {
  referenceId?: string | null;
  customerId?: string | null;
  total?: number | null;
  variantIds?: string[];
}

/** Running post-purchase tests with their groups' funnel ids. */
export async function runningPostPurchaseTests(shop: string) {
  const rows = await prisma.experiment.findMany({ where: { shop, status: "running", type: "post_purchase" }, include: variantsInclude });
  return rows.map((e) => ({
    ...e,
    variants: e.variants.map((v) => ({ ...v, funnels: parseJsonArray<string>(v.funnelIds) })),
  }));
}

/**
 * The buyer's groups, from the checkout the checkout extension recorded: same token as the post-purchase
 * reference id, else the latest recorded checkout in the last 3 hours with the same products and total.
 */
export async function groupsForPurchase(shop: string, ctx: PurchaseContext): Promise<{ groups: Record<string, string>; source: string }> {
  if (ctx.referenceId) {
    // Most reliable: the order itself (orders/create recorded its `_zv_ab` cart attribute under this checkout token).
    const orders = await prisma.experimentOrder.findMany({
      where: { shop, checkoutToken: String(ctx.referenceId), kind: "first" },
      select: { variant: true, experimentId: true },
    });
    if (orders.length) {
      const exps = await prisma.experiment.findMany({ where: { id: { in: orders.map((o) => o.experimentId) } }, select: { id: true, key: true } });
      const key = new Map(exps.map((e) => [e.id, e.key]));
      const groups = Object.fromEntries(orders.filter((o) => key.has(o.experimentId)).map((o) => [key.get(o.experimentId)!, o.variant]));
      if (Object.keys(groups).length) return { groups, source: "order" };
    }
    const byToken = await prisma.experimentCheckout.findUnique({ where: { shop_token: { shop, token: String(ctx.referenceId) } } });
    if (byToken) return { groups: parseAb(byToken.ab), source: "checkout_token" };
  }
  const variants = JSON.stringify((ctx.variantIds || []).map(String).sort());
  if (ctx.variantIds && ctx.variantIds.length) {
    const recent = await prisma.experimentCheckout.findMany({
      where: { shop, variantIds: variants, createdAt: { gte: new Date(Date.now() - 3 * 3600000) } },
      orderBy: { updatedAt: "desc" },
      take: 20,
    });
    const total = Number(ctx.total);
    const match = recent.find((r) => r.total === null || !Number.isFinite(total) || Math.abs((r.total || 0) - total) < 0.011);
    if (match) return { groups: parseAb(match.ab), source: "checkout_match" };
  }
  return { groups: {}, source: "none" };
}

/** A buyer with no recorded group (no cookie, script blocked): stable group from their customer id. */
export function fallbackGroup(test: { key: string; variants: Array<{ key: string; weight: number }> }, seed: string) {
  return pickVariant(test.variants, bucket(`${seed}:${test.key}:v`))?.key || null;
}

// ─── report ─────────────────────────────────────────────────────────────────

export interface GroupReport {
  key: string;
  name: string;
  weight: number;
  visitors: number;
  orders: number;
  revenue: number;
  conversion: number; // orders / visitors %
  ppViews: number;
  ppAccepts: number;
  ppDeclines: number;
  upsellRevenue: number;
  takeRate: number; // accepts / offers shown %
  upsellPerOrder: number;
  revenuePerVisitor: number; // (order revenue + upsell revenue) / visitors
  aov: number;
  switches: Record<string, number>;
  pValueConversion?: number | null;
  pValueTake?: number | null;
}

/** One post-purchase step for one group and one path ("with adults" / "no adults"), EN + ES together. */
export interface StepReport {
  group: string;
  path: string;
  step: number;
  offer: string;
  views: number;
  accepts: number;
  declines: number;
  takeRate: number;
  revenue: number;
}

const pathOf = (funnelName: string) =>
  /path 1/i.test(funnelName) ? "Adults at checkout" : /path 2/i.test(funnelName) ? "No adults at checkout" : "All orders";

export async function experimentReport(shop: string, id: string) {
  const exp = await getExperiment(shop, id);
  if (!exp) return null;
  const [visitors, orders, switches] = await Promise.all([
    prisma.experimentVisitor.groupBy({ by: ["variant"], where: { experimentId: id }, _count: { _all: true } }),
    prisma.experimentOrder.groupBy({
      by: ["variant"],
      where: { experimentId: id, cancelled: false, kind: "first", excluded: false },
      _count: { _all: true },
      _sum: { total: true },
    }),
    prisma.subSwitchRequest.groupBy({ by: ["variant", "status"], where: { shop, experimentKey: exp.key }, _count: { _all: true } }),
  ]);
  const funnelToVariant = new Map<string, string>();
  for (const v of exp.variants) for (const f of parseJsonArray<string>(v.funnelIds)) funnelToVariant.set(f, v.key);
  const funnelIds = [...funnelToVariant.keys()];
  const ppRows = funnelIds.length
    ? await prisma.postPurchaseEvent.groupBy({
        by: ["funnelId", "offerId", "type"],
        where: { funnelId: { in: funnelIds }, createdAt: { gte: exp.startedAt || exp.createdAt, ...(exp.endedAt ? { lte: exp.endedAt } : {}) } },
        _count: { _all: true },
        _sum: { revenue: true },
      })
    : [];
  const [offerRows, funnelRows] = funnelIds.length
    ? await Promise.all([
        prisma.postPurchaseOffer.findMany({
          where: { funnelId: { in: funnelIds } },
          select: { id: true, funnelId: true, position: true, productTitle: true, variantTitle: true, renewalSwitch: true },
        }),
        prisma.postPurchaseFunnel.findMany({ where: { id: { in: funnelIds } }, select: { id: true, name: true } }),
      ])
    : [[], []];
  const offerById = new Map(offerRows.map((o) => [o.id, o]));
  const funnelName = new Map(funnelRows.map((f) => [f.id, f.name]));
  // Step 1 is the offer under test; later steps are the same for every group.
  const isFirstStep = (offerId: string | null) => {
    const o = offerId ? offerById.get(offerId) : null;
    return !o || o.position === Math.min(...offerRows.filter((x) => x.funnelId === o.funnelId).map((x) => x.position));
  };
  const stepNo = (offerId: string | null) => {
    const o = offerId ? offerById.get(offerId) : null;
    if (!o) return 1;
    return offerRows.filter((x) => x.funnelId === o.funnelId && x.position < o.position).length + 1;
  };

  const stepMap = new Map<string, StepReport>();
  for (const r of ppRows) {
    const group = funnelToVariant.get(r.funnelId);
    if (!group || !["view", "accept", "decline"].includes(r.type)) continue;
    const path = pathOf(funnelName.get(r.funnelId) || "");
    const step = stepNo(r.offerId);
    const o = r.offerId ? offerById.get(r.offerId) : null;
    const k = `${group}|${path}|${step}`;
    const row =
      stepMap.get(k) ||
      ({ group, path, step, offer: "", views: 0, accepts: 0, declines: 0, takeRate: 0, revenue: 0 } as StepReport);
    if (!row.offer && o) row.offer = o.renewalSwitch ? "3-month box" : /adult/i.test(o.productTitle) ? "Adult Gummies" : `${o.productTitle} · ${o.variantTitle}`;
    if (r.type === "view") row.views += r._count._all;
    if (r.type === "accept") {
      row.accepts += r._count._all;
      row.revenue += r._sum.revenue || 0;
    }
    if (r.type === "decline") row.declines += r._count._all;
    stepMap.set(k, row);
  }
  const steps = [...stepMap.values()]
    .map((r) => ({ ...r, revenue: Math.round(r.revenue * 100) / 100, takeRate: r.views ? Math.round((r.accepts / r.views) * 1000) / 10 : 0 }))
    .sort((a, b) => a.path.localeCompare(b.path) || a.step - b.step || a.group.localeCompare(b.group));

  const groups: GroupReport[] = exp.variants.map((v) => {
    const vis = visitors.find((r) => r.variant === v.key)?._count._all || 0;
    const o = orders.find((r) => r.variant === v.key);
    const nOrders = o?._count._all || 0;
    const revenue = Math.round((o?._sum.total || 0) * 100) / 100;
    let views = 0,
      accepts = 0,
      declines = 0,
      upsell = 0;
    for (const r of ppRows) {
      if (funnelToVariant.get(r.funnelId) !== v.key) continue;
      const first = isFirstStep(r.offerId);
      // Views / accepts / take rate: the offer under test (step 1). Upsell revenue: every step.
      if (r.type === "view" && first) views += r._count._all;
      if (r.type === "accept") {
        if (first) accepts += r._count._all;
        upsell += r._sum.revenue || 0;
      }
      if (r.type === "decline" && first) declines += r._count._all;
    }
    upsell = Math.round(upsell * 100) / 100;
    const sw: Record<string, number> = {};
    for (const s of switches) if (s.variant === v.key) sw[s.status] = (sw[s.status] || 0) + s._count._all;
    return {
      key: v.key,
      name: v.name,
      weight: v.weight,
      visitors: vis,
      orders: nOrders,
      revenue,
      conversion: vis ? Math.round((nOrders / vis) * 10000) / 100 : 0,
      ppViews: views,
      ppAccepts: accepts,
      ppDeclines: declines,
      upsellRevenue: upsell,
      takeRate: views ? Math.round((accepts / views) * 1000) / 10 : 0,
      upsellPerOrder: nOrders ? Math.round((upsell / nOrders) * 100) / 100 : 0,
      revenuePerVisitor: vis ? Math.round(((revenue + upsell) / vis) * 100) / 100 : 0,
      aov: nOrders ? Math.round(((revenue + upsell) / nOrders) * 100) / 100 : 0,
      switches: sw,
    };
  });
  // Rough significance vs. the first group (control).
  const base = groups[0];
  for (const g of groups.slice(1)) {
    g.pValueConversion = twoProportionP(base.orders, base.visitors, g.orders, g.visitors);
    g.pValueTake = twoProportionP(base.ppAccepts, base.ppViews, g.ppAccepts, g.ppViews);
  }
  return { experiment: exp, groups, steps };
}
