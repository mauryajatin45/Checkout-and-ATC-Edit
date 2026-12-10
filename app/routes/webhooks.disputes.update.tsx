import type { ActionFunctionArgs } from "@remix-run/node";
import { authenticate } from "../shopify.server";
import { recordTestDispute } from "../lib/experimentOrders.server";

/** disputes/update: status changes (won / lost) on chargebacks of A/B test orders. Always 200. */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  try {
    await recordTestDispute(shop, payload);
  } catch (err) {
    console.error(`[AB] disputes/update ${shop} failed:`, err);
  }
  return new Response();
};
