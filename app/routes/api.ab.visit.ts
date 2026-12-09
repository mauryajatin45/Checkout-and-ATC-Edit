import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { authenticate } from "../shopify.server";
import { recordVisit } from "../models/experiments.server";

/**
 * Storefront beacon through the app proxy (/apps/checkout-atc/api/ab/visit): a visitor entered a test.
 * Body (text or JSON): { t: testKey, g: group, v: visitorId, p: page handle }. Signed by Shopify's app proxy.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  try {
    const { session } = await authenticate.public.appProxy(request);
    const shop = session?.shop || new URL(request.url).searchParams.get("shop") || "";
    const body = JSON.parse((await request.text()) || "{}");
    if (shop && body && body.t && body.g && body.v) {
      await recordVisit(shop, String(body.t).slice(0, 40), String(body.v).slice(0, 40), String(body.g).slice(0, 8), body.p ? String(body.p) : null);
    }
  } catch (err) {
    if (err instanceof Response) return new Response(null, { status: err.status });
    console.error("[AB] visit failed", err);
  }
  return new Response(null, { status: 204 });
};

export const loader = async (_: LoaderFunctionArgs) => new Response(null, { status: 204 });
