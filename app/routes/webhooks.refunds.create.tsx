import type { ActionFunctionArgs } from "@remix-run/node";
import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { requestSubSwitchRevert } from "../lib/subSwitch.server";

/**
 * refunds/create: if the refund includes the post-purchase "3-month box" upsell items, put the subscription back
 * to what it was (28-day box). Refunds of other items leave it alone.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  try {
    const orderId = String(payload.order_id || "");
    const refunded = new Set<string>(
      (payload.refund_line_items || []).map((r: any) => String(r?.line_item?.variant_id || "")).filter(Boolean),
    );
    if (!orderId || !refunded.size) return new Response();
    const known = await prisma.experimentOrder.findFirst({ where: { shop, orderId }, select: { customerId: true, createdAt: true } });
    const rows = await prisma.subSwitchRequest.findMany({
      where: {
        shop,
        status: { in: ["signed", "pending", "done"] },
        OR: [{ orderId }, ...(known?.customerId ? [{ customerId: known.customerId }] : [])],
      },
      select: { offerId: true },
    });
    if (!rows.length) return new Response();
    const offers = await prisma.postPurchaseOffer.findMany({ where: { id: { in: rows.map((r) => r.offerId) } }, select: { variantId: true } });
    const upsellVariants = offers.map((o) => String(o.variantId).split("/").pop());
    if (upsellVariants.some((v) => v && refunded.has(v))) {
      await requestSubSwitchRevert(shop, { orderId, customerId: known?.customerId, orderCreatedAt: known?.createdAt }, "upsell refunded");
    }
  } catch (err) {
    console.error(`[AB] refunds/create ${shop} ${payload?.order_id} failed:`, err);
  }
  return new Response();
};
