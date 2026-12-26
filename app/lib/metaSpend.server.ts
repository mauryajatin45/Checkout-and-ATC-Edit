import prisma from "../db.server";

/*
 * Meta ad spend per campaign per day, for the offer test dashboard. Read-only: one GET to the Marketing API's
 * insights per ad account, hourly, from the app's minute worker.
 *
 * - Token: META_ADS_TOKEN on the server (a system user token with ads_read). Never in the database or in a URL.
 *   Servers without it skip everything here.
 * - Accounts: ExperimentCosts.metaAccountIds (A/B Tests -> Costs).
 * - Meta corrects recent days, so every run re-reads the last 3 days.
 */

const DAY = 86400000;
const HOUR = 3600000;
const RETRY = 10 * 60000;
const FIRST_SYNC_DAYS = 28;
const version = () => (/^v\d+\.\d+$/.test(process.env.META_API_VERSION || "") ? process.env.META_API_VERSION! : "v26.0");

export const metaTokenReady = () => !!process.env.META_ADS_TOKEN;

/** "act_123, 456" -> ["123", "456"] */
export function parseAccountIds(raw?: string | null): string[] {
  return [...new Set((String(raw || "").match(/\d{5,20}/g) || []).map(String))];
}

async function graph(path: string, params: Record<string, string>) {
  const url = new URL(`https://graph.facebook.com/${version()}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${process.env.META_ADS_TOKEN}` }, signal: AbortSignal.timeout(30000) });
  const body: any = await res.json().catch(() => null);
  if (!res.ok || body?.error) {
    const e = body?.error;
    throw new Error(e?.message ? `${e.message}${e.code ? ` (code ${e.code})` : ""}` : `Meta answered ${res.status}`);
  }
  return body;
}

export interface SpendDay {
  date: string;
  campaignId: string;
  campaignName: string;
  spend: number;
  clicks: number;
  landingViews: number;
}

/** One insights row -> our row. Exported for tests. */
export function toSpendDay(r: any): SpendDay {
  const landing = (r?.actions || []).find((a: any) => a?.action_type === "landing_page_view");
  return {
    date: String(r?.date_start || ""),
    campaignId: String(r?.campaign_id || ""),
    campaignName: String(r?.campaign_name || "").slice(0, 190),
    spend: Number(r?.spend) || 0,
    clicks: Math.round(Number(r?.inline_link_clicks) || 0),
    landingViews: Math.round(Number(landing?.value) || 0),
  };
}

async function insights(accountId: string, since: string, until: string): Promise<SpendDay[]> {
  const out: SpendDay[] = [];
  let after = "";
  for (let page = 0; page < 40; page++) {
    const body = await graph(`act_${accountId}/insights`, {
      level: "campaign",
      time_increment: "1",
      time_range: JSON.stringify({ since, until }),
      fields: "campaign_id,campaign_name,spend,inline_link_clicks,actions",
      limit: "500",
      ...(after ? { after } : {}),
    });
    out.push(...(body?.data || []).map(toSpendDay));
    after = body?.paging?.next ? body?.paging?.cursors?.after || "" : "";
    if (!after) return out.filter((r) => r.date && r.campaignId);
  }
  throw new Error("Too many campaigns to read in one go");
}

const ymd = (ms: number, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(ms));

/** Read every configured account and store its days. Throws nothing: the outcome is kept in the settings row. */
export async function syncMetaSpend(shop: string): Promise<{ ok: boolean; rows: number; error?: string }> {
  const costs = await prisma.experimentCosts.findUnique({ where: { shop } });
  const accounts = parseAccountIds(costs?.metaAccountIds);
  if (!accounts.length) return { ok: false, rows: 0, error: "No ad account set" };
  if (!metaTokenReady()) return { ok: false, rows: 0, error: "META_ADS_TOKEN isn't set on the server" };
  const started = Date.now();
  const last = costs?.metaSyncedAt?.getTime();
  const sinceMs = last ? Math.min(last, started) - 3 * DAY : started - FIRST_SYNC_DAYS * DAY;
  let rows = 0;
  let timezone = "";
  const errors: string[] = [];
  for (const id of accounts) {
    try {
      const info = await graph(`act_${id}`, { fields: "name,currency,timezone_name" });
      const tz = String(info?.timezone_name || "America/New_York");
      timezone = timezone || tz;
      const days = await insights(id, ymd(sinceMs, tz), ymd(started, tz));
      for (const d of days) {
        const data = { accountId: id, campaignName: d.campaignName, spend: d.spend, clicks: d.clicks, landingViews: d.landingViews };
        await prisma.adSpendDay.upsert({
          where: { shop_date_campaignId: { shop, date: d.date, campaignId: d.campaignId } },
          create: { shop, date: d.date, campaignId: d.campaignId, ...data },
          update: data,
        });
      }
      rows += days.length;
    } catch (err: any) {
      errors.push(`Ad account ${id}: ${err?.message || "failed"}`);
    }
  }
  // Only a full read counts as synced, so a failed account is read again from the last good day.
  await prisma.experimentCosts.update({
    where: { shop },
    data: {
      ...(timezone ? { metaTimezone: timezone } : {}),
      ...(errors.length ? {} : { metaSyncedAt: new Date(started) }),
      metaSyncError: errors.length ? errors.join("\n").slice(0, 2000) : null,
    },
  });
  return { ok: !errors.length, rows, error: errors[0] };
}

const lastTry = new Map<string, number>();
let busy = false;

/** Minute worker tick: hourly per shop, every 10 minutes after an error. */
export async function processMetaSpend() {
  if (busy || !metaTokenReady()) return;
  busy = true;
  try {
    const shops = await prisma.experimentCosts.findMany({
      where: { metaAccountIds: { not: null } },
      select: { shop: true, metaAccountIds: true, metaSyncedAt: true, metaSyncError: true },
    });
    for (const s of shops) {
      if (!parseAccountIds(s.metaAccountIds).length) continue;
      const now = Date.now();
      if (now - (lastTry.get(s.shop) || 0) < RETRY) continue;
      if (!s.metaSyncError && s.metaSyncedAt && now - s.metaSyncedAt.getTime() < HOUR) continue;
      lastTry.set(s.shop, now);
      const r = await syncMetaSpend(s.shop);
      if (!r.ok) console.error(`[MetaSpend] ${s.shop}: ${r.error}`);
    }
  } finally {
    busy = false;
  }
}
