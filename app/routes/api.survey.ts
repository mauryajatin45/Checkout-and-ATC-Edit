import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { authenticatePostPurchase, json, logExtensionCall } from "../lib/postPurchaseAuth.server";
import { SurveyError, linkPostPurchaseResponse, publicSurvey, submitResponse } from "../models/survey.server";

// Thank you / Order status page survey block. Authenticated with the checkout session token (Bearer).
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { cors } = await authenticatePostPurchase(request, { logSuccess: false });
  return cors(json({ ok: true }));
};

/**
 * POST { shop, action: "get", orderId, language } -> { survey | null }
 * POST { shop, action: "submit", orderId, orderName, email, language, answers } -> { ok, discountCode }
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, body, claims, cors } = await authenticatePostPurchase(request, { logSuccess: false });
  const orderId = String(body.orderId || "").split("/").pop()!.slice(0, 40);
  const lang = String(body.language || "en").toLowerCase().slice(0, 2) === "es" ? "es" : "en";
  try {
    if (!shop) return cors(json({ error: "no_shop" }, { status: 400 }));
    if (body.action === "submit") {
      const sub = String((claims as any)?.sub || "");
      const result = await submitResponse(shop, {
        orderId,
        orderName: body.orderName ? String(body.orderName) : null,
        customerId: sub.includes("Customer") ? sub.split("/").pop() : null,
        email: body.email ? String(body.email) : null,
        language: lang,
        answers: body.answers && typeof body.answers === "object" ? body.answers : {},
        strict: Number(body.v) >= 2,
      });
      logExtensionCall(request, 200, shop, `survey submit order=${orderId} code=${result.discountCode ? "yes" : "no"}${result.duplicate ? " dup" : ""}`);
      return cors(json({ ok: true, discountCode: result.discountCode }));
    }
    if (body.checkoutToken && !orderId.startsWith("ref:")) await linkPostPurchaseResponse(shop, orderId, String(body.checkoutToken));
    const survey = await publicSurvey(shop, lang, orderId);
    return cors(json({ survey }));
  } catch (err) {
    if (err instanceof SurveyError) return cors(json({ error: err.message }, { status: 400 }));
    console.error("[Survey] failed", err);
    return cors(json({ error: "failed" }, { status: 500 }));
  }
};
