import type { LoaderFunctionArgs } from "@remix-run/node";
import { authenticate } from "../shopify.server";
import { contributionCsv } from "../lib/contribution.server";

/** Event-level CSV of a test: one row per order (first orders and renewals) with arm and contribution parts. */
export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const q = new URL(request.url).searchParams;
  const csv = await contributionCsv(session.shop, params.id!, {
    period: (["24h", "7d", "30d"].includes(String(q.get("period"))) ? q.get("period") : "all") as any,
    segment: q.get("segment") || null,
  });
  return new Response("﻿" + csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="ab-test-orders-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
};
