import type { LoaderFunctionArgs } from "@remix-run/node";
import { authenticate } from "../shopify.server";
import { funnelEventsCsv, type Period } from "../lib/funnelPerformance.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const p = new URL(request.url).searchParams.get("period") as Period;
  const csv = await funnelEventsCsv(session.shop, ["24h", "7d", "30d", "90d", "all"].includes(p) ? p : "30d");
  return new Response("﻿" + csv, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="post-purchase-events-${p || "30d"}.csv"` },
  });
};
