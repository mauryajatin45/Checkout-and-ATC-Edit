import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  costs: null as any,
  rows: [] as any[],
  updates: [] as any[],
}));
vi.mock("../app/db.server", () => ({
  default: {
    experimentCosts: {
      findUnique: async () => db.costs,
      update: async ({ data }: any) => {
        db.updates.push(data);
      },
    },
    adSpendDay: {
      upsert: async ({ create }: any) => {
        db.rows.push(create);
      },
    },
  },
}));
import { parseAccountIds, syncMetaSpend, toSpendDay } from "../app/lib/metaSpend.server";

const row = (id: string, date: string) => ({
  campaign_id: id,
  campaign_name: `Campaign ${id}`,
  spend: "12.34",
  inline_link_clicks: "9",
  date_start: date,
  date_stop: date,
  actions: [{ action_type: "link_click", value: "9" }, { action_type: "landing_page_view", value: "7" }],
});
const answer = (body: any, status = 200) => new Response(JSON.stringify(body), { status });

describe("Meta ad spend", () => {
  beforeEach(() => {
    db.rows = [];
    db.updates = [];
    process.env.META_ADS_TOKEN = "test-token";
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reads account ids however they're typed", () => {
    expect(parseAccountIds("act_1234567890, 9876543210\n1234567890")).toEqual(["1234567890", "9876543210"]);
    expect(parseAccountIds("")).toEqual([]);
  });

  it("reads spend, clicks and landing page views", () => {
    expect(toSpendDay(row("1", "2026-12-29"))).toEqual({ date: "2026-12-29", campaignId: "1", campaignName: "Campaign 1", spend: 12.34, clicks: 9, landingViews: 7 });
  });

  it("follows every page, only sends GETs, and keeps the token out of the address", async () => {
    db.costs = { metaAccountIds: "1234567890", metaSyncedAt: null };
    const calls: Array<{ url: string; init: any }> = [];
    vi.stubGlobal("fetch", async (url: URL, init: any) => {
      calls.push({ url: String(url), init });
      if (!String(url).includes("/insights")) return answer({ name: "Zoyava", currency: "USD", timezone_name: "America/Los_Angeles" });
      return String(url).includes("after=next")
        ? answer({ data: [row("2", "2026-12-30")], paging: { cursors: { after: "end" } } })
        : answer({ data: [row("1", "2026-12-29")], paging: { cursors: { after: "next" }, next: "https://graph.facebook.com/more" } });
    });
    const r = await syncMetaSpend("x.myshopify.com");
    expect(r).toMatchObject({ ok: true, rows: 2 });
    expect(db.rows.map((x) => x.campaignId)).toEqual(["1", "2"]);
    expect(db.updates[0]).toMatchObject({ metaTimezone: "America/Los_Angeles", metaSyncError: null });
    expect(db.updates[0].metaSyncedAt).toBeInstanceOf(Date);
    for (const c of calls) {
      expect(c.init.method).toBeUndefined();
      expect(c.url).not.toContain("test-token");
      expect(c.init.headers.Authorization).toBe("Bearer test-token");
    }
  });

  it("keeps the good account's spend when another fails, and doesn't mark the read as complete", async () => {
    db.costs = { metaAccountIds: "1111111111, 2222222222", metaSyncedAt: null };
    vi.stubGlobal("fetch", async (url: URL) => {
      if (String(url).includes("act_1111111111")) return answer({ error: { message: "No access to this ad account", code: 200 } }, 403);
      return String(url).includes("/insights") ? answer({ data: [row("5", "2026-12-29")] }) : answer({ timezone_name: "America/New_York" });
    });
    const r = await syncMetaSpend("x.myshopify.com");
    expect(r.ok).toBe(false);
    expect(db.rows).toHaveLength(1);
    expect(db.updates[0].metaSyncError).toContain("No access to this ad account");
    expect(db.updates[0].metaSyncedAt).toBeUndefined();
  });

  it("does nothing without a token", async () => {
    delete process.env.META_ADS_TOKEN;
    db.costs = { metaAccountIds: "1234567890" };
    expect((await syncMetaSpend("x.myshopify.com")).ok).toBe(false);
    expect(db.rows).toHaveLength(0);
  });
});
