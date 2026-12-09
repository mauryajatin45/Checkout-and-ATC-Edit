import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { authenticatePostPurchase, json } from "../lib/postPurchaseAuth.server";
import { recordCheckout } from "../models/experiments.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { cors } = await authenticatePostPurchase(request, { logSuccess: false });
  return cors(json({ ok: true }));
};

/**
 * Checkout extension: POST { token, ab, total, variantIds } — this checkout carries these A/B groups.
 * Lets the post-purchase page (which gets no cart attributes) find the buyer's group.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, body, cors } = await authenticatePostPurchase(request, { logSuccess: false });
  try {
    if (shop && body.token && body.ab) {
      const variantIds: string[] = Array.isArray(body.variantIds) ? body.variantIds.map((v: unknown) => String(String(v).split("/").pop())) : [];
      await recordCheckout(shop, String(body.token), String(body.ab), body.total === null ? null : Number(body.total), variantIds);
    }
  } catch (err) {
    console.error("[AB] checkout record failed", err);
  }
  return cors(json({ ok: true }));
};
