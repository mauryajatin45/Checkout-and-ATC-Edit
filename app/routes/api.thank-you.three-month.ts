import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { authenticatePostPurchase, json, logExtensionCall } from "../lib/postPurchaseAuth.server";
import { threeMonthClicked, threeMonthForOrder } from "../lib/threeMonthThankYou.server";

// Thank-you page "3-month box" (buyers the post-purchase page couldn't reach). Checkout session token (Bearer).
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { cors } = await authenticatePostPurchase(request);
  return cors(json({ ok: true }));
};

/** POST { shop, orderId, checkoutToken } -> { card | null, retry? }   POST { shop, action: "click", token } -> { ok } */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, body, cors } = await authenticatePostPurchase(request, { logSuccess: false });
  if (!shop) return cors(json({ card: null }, { status: 401 }));
  try {
    if (body.action === "click") {
      await threeMonthClicked(shop, String(body.token || ""));
      logExtensionCall(request, 200, shop, `3mo click ${String(body.token || "").slice(0, 12)}`);
      return cors(json({ ok: true }));
    }
    const r = await threeMonthForOrder(shop, { orderId: String(body.orderId || ""), checkoutToken: body.checkoutToken ? String(body.checkoutToken) : null });
    logExtensionCall(
      request,
      200,
      shop,
      `3mo order=${String(body.orderId || "")} ${r.card ? `card group=${r.card.group} qty=${r.card.quantity} total=${r.card.total}` : `none (${r.retry ? "retry" : r.reason})`}`,
    );
    return cors(json({ card: r.card, retry: !!r.retry }));
  } catch (error: any) {
    console.error("[3-month thank-you]", error);
    logExtensionCall(request, 500, shop, `3mo failed: ${String(error?.message || error).slice(0, 200)}`);
    return cors(json({ card: null, error: "failed" }, { status: 500 }));
  }
};
