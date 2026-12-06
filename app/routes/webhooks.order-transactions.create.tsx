import type { ActionFunctionArgs } from "@remix-run/node";
import { authenticate } from "../shopify.server";
import { removeUnpaidUpsellItems } from "../lib/unpaidUpsell.server";

/**
 * order_transactions/create
 *
 * When the charge for a post-purchase upsell is declined, Shopify leaves the item on the order as "Partially paid".
 * On a failed SALE we remove the unpaid upsell items this app added (see lib/unpaidUpsell.server.ts).
 * Always answers 200 so Shopify doesn't retry on our own errors; failures are logged.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload, admin } = await authenticate.webhook(request);

  const kind = String(payload?.kind || "").toLowerCase();
  const status = String(payload?.status || "").toLowerCase();
  const orderId = payload?.order_id;

  if (kind !== "sale" || status !== "failure" || !orderId || !admin) {
    return new Response();
  }

  try {
    const result = await removeUnpaidUpsellItems(admin, `gid://shopify/Order/${orderId}`);
    console.log(`[unpaid-upsell] ${topic} ${shop} order ${orderId}:`, JSON.stringify(result));
  } catch (err) {
    console.error(`[unpaid-upsell] ${shop} order ${orderId} failed:`, err);
  }
  return new Response();
};
