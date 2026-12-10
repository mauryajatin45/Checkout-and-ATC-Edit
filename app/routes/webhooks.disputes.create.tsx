import type { ActionFunctionArgs } from "@remix-run/node";
import { authenticate } from "../shopify.server";
import { recordTestDispute } from "../lib/experimentOrders.server";

/** disputes/create: a chargeback on an A/B test order counts against its arm. Always 200. */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  try {
    await recordTestDispute(shop, payload);
  } catch (err) {
    console.error(`[AB] disputes/create ${shop} failed:`, err);
  }
  return new Response();
};
