import type { ActionFunctionArgs } from "@remix-run/node";
import { authenticate } from "../shopify.server";
import { recordOrder } from "../models/experiments.server";

/**
 * orders/create: an order from a visitor in an A/B test (cart attribute `_zv_ab`) is counted under its group.
 * Always 200; errors are logged.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  try {
    await recordOrder(shop, payload);
  } catch (err) {
    console.error(`[AB] orders/create ${shop} ${payload?.id} failed:`, err);
  }
  return new Response();
};
