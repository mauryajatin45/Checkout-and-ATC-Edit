import type { ActionFunctionArgs } from "@remix-run/node";
import { authenticate } from "../shopify.server";
import { markOrderCancelled } from "../models/experiments.server";
import { requestSubSwitchRevert } from "../lib/subSwitch.server";

/** orders/cancelled: drop the order from A/B results and undo any "3-month box" subscription switch. */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  try {
    await markOrderCancelled(String(payload.id));
    await requestSubSwitchRevert(
      shop,
      { orderId: String(payload.id), customerId: payload.customer?.id ? String(payload.customer.id) : null, orderCreatedAt: payload.created_at ? new Date(payload.created_at) : null },
      "order cancelled",
    );
  } catch (err) {
    console.error(`[AB] orders/cancelled ${shop} ${payload?.id} failed:`, err);
  }
  return new Response();
};
