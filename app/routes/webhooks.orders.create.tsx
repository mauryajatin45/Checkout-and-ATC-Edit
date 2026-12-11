import type { ActionFunctionArgs } from "@remix-run/node";
import { authenticate } from "../shopify.server";
import { recordTestOrder } from "../lib/experimentOrders.server";
import { queueTestOrderCleanup } from "../lib/testOrderCleanup.server";

/**
 * orders/create: an order from a visitor in an A/B test (cart attribute `_zv_ab`) is counted under its group and tagged
 * with the test + arm; renewals of tagged subscriptions are attributed to the buyer's arm.
 * Always 200; errors are logged.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload, admin } = await authenticate.webhook(request);
  try {
    await recordTestOrder(shop, payload, admin as any);
  } catch (err) {
    console.error(`[AB] orders/create ${shop} ${payload?.id} failed:`, err);
  }
  try {
    await queueTestOrderCleanup(shop, payload);
  } catch (err) {
    console.error(`[TestCleanup] orders/create ${shop} ${payload?.id} failed:`, err);
  }
  return new Response();
};
