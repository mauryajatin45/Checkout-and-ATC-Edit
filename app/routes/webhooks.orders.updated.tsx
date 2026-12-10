import type { ActionFunctionArgs } from "@remix-run/node";
import { authenticate } from "../shopify.server";
import { refreshTestOrder } from "../lib/experimentOrders.server";

/** orders/updated: keeps A/B test order snapshots current (post-purchase additions, removals, refunds). Always 200. */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  try {
    await refreshTestOrder(shop, payload);
  } catch (err) {
    console.error(`[AB] orders/updated ${shop} ${payload?.id} failed:`, err);
  }
  return new Response();
};
