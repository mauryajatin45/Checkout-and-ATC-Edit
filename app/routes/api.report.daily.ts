import type { LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { timingSafeEqual } from "node:crypto";
import prisma from "../db.server";
import { dailyReport } from "../lib/dailyReport.server";

/**
 * GET /api/report/daily?shop=<x>.myshopify.com&key=<report key>[&hours=24][&format=text]
 * The daily A/B update (Slack text + numbers). Key: A/B Tests → Costs → "Daily report key".
 */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);
  const shop = String(url.searchParams.get("shop") || "");
  const key = String(url.searchParams.get("key") || "");
  const row = shop ? await prisma.experimentCosts.findUnique({ where: { shop }, select: { reportKey: true } }) : null;
  const ok =
    !!row?.reportKey && key.length === row.reportKey.length && timingSafeEqual(Buffer.from(key), Buffer.from(row.reportKey));
  if (!ok) return json({ error: "not found" }, { status: 404 });
  const report = await dailyReport(shop, { hours: Number(url.searchParams.get("hours")) || 24 });
  if (url.searchParams.get("format") === "text") {
    return new Response(report.text, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }
  return json(report, { headers: { "Cache-Control": "no-store" } });
};
