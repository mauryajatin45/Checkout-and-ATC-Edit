import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { authenticatePostPurchase, json, logExtensionCall } from "../lib/postPurchaseAuth.server";
import { matchFunnel, publicFunnel, type OrderLine } from "../models/postPurchase.server";

// Preflight (OPTIONS) is answered inside authenticatePostPurchase.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { cors } = await authenticatePostPurchase(request);
  return cors(json({ ok: true }));
};

/**
 * POST { referenceId, shop, lineItems: [{ productId, variantId, quantity }], total } -> { funnel | null }
 * The customer id comes from Shopify's signed token; it only seeds the A/B fallback group.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, body, claims, cors } = await authenticatePostPurchase(request, { logSuccess: false });
  try {
    const lines: OrderLine[] = Array.isArray(body.lineItems) ? body.lineItems : [];
    const signedInput = (claims as any)?.input_data?.initialPurchase || {};
    const funnel = shop
      ? await matchFunnel(shop, lines, {
          referenceId: String(signedInput.referenceId || body.referenceId || ""),
          customerId: signedInput.customerId ? String(signedInput.customerId) : null,
          total: Number(body.total),
          variantIds: lines.map((l) => String(l.variantId)),
        })
      : null;
    const ab = funnel && (funnel as any).ab;
    logExtensionCall(
      request,
      200,
      shop || null,
      `funnel=${funnel ? funnel.id : "none"} lines=${lines.length}${ab ? ` ab=${ab.testKey}:${ab.group} via=${ab.source}` : ""}`,
    );
    return cors(json({ funnel: funnel ? publicFunnel(funnel) : null }));
  } catch (error: any) {
    logExtensionCall(request, 500, shop || null, `lookup failed: ${String(error?.message || error).slice(0, 200)}`);
    console.error("[Post-purchase] offer lookup failed:", error);
    return cors(json({ funnel: null, error: "lookup_failed" }, { status: 500 }));
  }
};
