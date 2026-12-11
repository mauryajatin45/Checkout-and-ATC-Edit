/** Shared by the post-purchase admin pages (browser) and server models. No server-only imports here. */

export const MAX_STEPS = 3;

export type ShowWhen = "always" | "accepted" | "declined";
export type TriggerType = "all" | "products";
/** Who a funnel is for: any order, orders with a subscription line, or orders without one. */
export type BuyerType = "any" | "subscriber" | "onetime";

export interface TriggerProduct {
  id: string; // gid://shopify/Product/123
  title: string;
}

/** "product": add to this order now. "next_box": $0 today, added to the customer's subscription (Recharge). */
export type OfferType = "product" | "next_box";

export interface OfferInput {
  offerType?: OfferType;
  subFirstPrice?: string | null;
  subRecurringPrice?: string | null;
  subIntervalDays?: number;
  subVariantId?: string | null;
  showWhen?: ShowWhen;
  skipIfInOrder?: boolean;
  showShippingNote?: boolean;
  productId: string;
  variantId: string;
  productTitle: string;
  variantTitle?: string | null;
  imageUrl?: string | null;
  variantPrice?: string | null;
  compareAtPrice?: string | null;
  discountPercent?: number;
  discountTitle?: string | null;
  maxQuantity?: number;
  /** > 0: always this quantity, no picker. */
  fixedQuantity?: number;
  badgeText?: string | null;
  headline?: string | null;
  subheadline?: string | null;
  bullets?: string[];
  ratingText?: string | null;
  guaranteeText?: string | null;
  acceptLabel?: string | null;
  declineLabel?: string | null;
  /** > 0: quantity = this many per kid in the order ("2 Kids (2 Bags)" = 2 kids), no picker. */
  quantityPerKid?: number;
  /** After accept: switch the new Recharge subscription to a bigger box (see SubSwitchRequest). */
  renewalSwitch?: boolean;
  renewalVariantId?: string | null;
  renewalUnitPrice?: string | null;
  renewalUnitsPerKid?: number;
  renewalIntervalDays?: number;
  /** Crossed-out price per item by kids in the order, "39.99,37.99,34.99,34.00,33.00" (1..5 kids). */
  compareAtByKids?: string | null;
}

/** "39.99, 37.99 ,34.99" -> "39.99,37.99,34.99" (max 5 prices); empty when nothing valid. */
export function cleanPriceList(v: unknown): string | null {
  const list = String(v || "")
    .split(/[,\s]+/)
    .map((x) => Number(x.replace(/[$]/g, "")))
    .filter((n) => Number.isFinite(n) && n > 0)
    .slice(0, 5)
    .map((n) => n.toFixed(2));
  return list.length ? list.join(",") : null;
}

/** Kids in an order line, from its variant title ("2 Kids (2 Bags)", "3 Niños (3 Bolsas)"). 0 = not a kids pack. */
export function kidsInTitle(title: string | null | undefined): number {
  const m = String(title || "").match(/^\s*(\d+)\s*(?:kids?|niñ[oa]s?|ninos?)\b/i);
  return m ? Math.min(10, Math.max(0, Number(m[1]))) : 0;
}

export interface FunnelInput {
  name: string;
  enabled?: boolean;
  priority?: number;
  triggerType?: TriggerType;
  triggerProducts?: TriggerProduct[];
  buyerType?: BuyerType;
  /** The order must contain one of these variants (empty = no requirement). Same { id, title } shape. */
  includeVariants?: TriggerProduct[];
  /** The order must contain none of these variants. */
  excludeVariants?: TriggerProduct[];
  timerMinutes?: number;
  steps: OfferInput[];
}

export function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

