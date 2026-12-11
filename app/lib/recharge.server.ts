/**
 * Minimal Recharge API client (API version 2021-11) for the post-purchase "add to my next box" offer.
 * The token comes from the RECHARGE_API_TOKEN environment variable and never leaves the server.
 * Token permissions needed: subscriptions read/write; customers, addresses, charges, products read.
 */

const BASE = "https://api.rechargeapps.com";

export class RechargeError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export function rechargeConfigured() {
  return !!process.env.RECHARGE_API_TOKEN;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = process.env.RECHARGE_API_TOKEN;
  if (!token) throw new RechargeError("RECHARGE_API_TOKEN is not set", 0);
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "X-Recharge-Access-Token": token,
      "X-Recharge-Version": "2021-11",
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new RechargeError(`Recharge ${method} ${path.split("?")[0]} ${res.status}: ${text.slice(0, 300)}`, res.status);
  return (text ? JSON.parse(text) : {}) as T;
}

export interface RcSubscription {
  id: number;
  address_id: number;
  customer_id: number;
  status: string;
  next_charge_scheduled_at: string | null;
  price: string | number;
  external_product_id?: { ecommerce?: string };
  external_variant_id?: { ecommerce?: string };
  product_title?: string;
}

export async function findCustomerByShopifyId(shopifyCustomerId: string) {
  const r = await call<{ customers: Array<{ id: number; email: string }> }>(
    "GET",
    `/customers?external_customer_id=${encodeURIComponent(shopifyCustomerId)}`,
  );
  return r.customers?.[0] || null;
}

export async function activeSubscriptions(customerId: number) {
  const r = await call<{ subscriptions: RcSubscription[] }>("GET", `/subscriptions?customer_id=${customerId}&status=active&limit=50`);
  return r.subscriptions || [];
}

export async function getSubscription(id: string | number) {
  const r = await call<{ subscription: RcSubscription }>("GET", `/subscriptions/${id}`);
  return r.subscription;
}

export async function createSubscription(input: {
  addressId: number;
  productId: string;
  variantId: string;
  productTitle?: string | null;
  variantTitle?: string | null;
  price: string;
  intervalDays: number;
  nextChargeDate: string; // YYYY-MM-DD
}) {
  const r = await call<{ subscription: RcSubscription }>("POST", "/subscriptions", {
    address_id: input.addressId,
    external_product_id: { ecommerce: input.productId },
    external_variant_id: { ecommerce: input.variantId },
    product_title: input.productTitle || undefined,
    variant_title: input.variantTitle || undefined,
    quantity: 1,
    price: Number(input.price),
    order_interval_unit: "day",
    order_interval_frequency: input.intervalDays,
    charge_interval_frequency: input.intervalDays,
    next_charge_scheduled_at: input.nextChargeDate,
  });
  return r.subscription;
}

export async function setSubscriptionPrice(id: string | number, price: string) {
  const r = await call<{ subscription: RcSubscription }>("PUT", `/subscriptions/${id}`, { price: Number(price) });
  return r.subscription;
}

// ─── subscription switch (post-purchase "3-month box") ───────────────────────

export interface RcSubscriptionFull extends RcSubscription {
  quantity: number;
  variant_title?: string;
  order_interval_unit: string;
  order_interval_frequency: string | number;
  charge_interval_frequency: string | number;
  created_at: string;
  cancelled_at?: string | null;
  properties?: Array<{ name: string; value: string }>;
}

/** All of a customer's subscriptions, any status (newest first). */
export async function allCustomerSubscriptions(customerId: number) {
  const r = await call<{ subscriptions: RcSubscriptionFull[] }>("GET", `/subscriptions?customer_id=${customerId}&limit=50`);
  return r.subscriptions || [];
}

/** Sets one line property on a subscription (keeps the others); renewal orders carry it on their line. */
export async function setSubscriptionProperty(sub: RcSubscriptionFull, name: string, value: string) {
  const props = (sub.properties || []).filter((p) => p && p.name !== name);
  props.push({ name, value });
  const r = await call<{ subscription: RcSubscriptionFull }>("PUT", `/subscriptions/${sub.id}`, { properties: props });
  return r.subscription;
}

export async function customerSubscriptions(customerId: number) {
  const r = await call<{ subscriptions: RcSubscriptionFull[] }>("GET", `/subscriptions?customer_id=${customerId}&status=active&limit=50`);
  return r.subscriptions || [];
}

export async function getSubscriptionFull(id: string | number) {
  const r = await call<{ subscription: RcSubscriptionFull }>("GET", `/subscriptions/${id}`);
  return r.subscription;
}

export async function updateSubscription(
  id: string | number,
  input: {
    productId?: string;
    variantId?: string;
    variantTitle?: string | null;
    quantity?: number;
    price?: string | number;
    intervalUnit?: string;
    intervalFrequency?: number;
  },
) {
  const body: Record<string, unknown> = {};
  if (input.productId) body.external_product_id = { ecommerce: String(input.productId) };
  if (input.variantId) body.external_variant_id = { ecommerce: String(input.variantId) };
  if (input.variantTitle) body.variant_title = input.variantTitle;
  if (input.quantity) body.quantity = input.quantity;
  if (input.price !== undefined) body.price = Number(input.price);
  if (input.intervalFrequency) {
    body.order_interval_unit = input.intervalUnit || "day";
    body.order_interval_frequency = input.intervalFrequency;
    body.charge_interval_frequency = input.intervalFrequency;
  }
  const r = await call<{ subscription: RcSubscriptionFull }>("PUT", `/subscriptions/${id}`, body);
  return r.subscription;
}

export async function setNextChargeDate(id: string | number, date: string) {
  const r = await call<{ subscription: RcSubscriptionFull }>("POST", `/subscriptions/${id}/set_next_charge_date`, { date });
  return r.subscription;
}

/** The Shopify order id of the customer's most recent successful charge (their first order, for a new subscriber). */
export async function latestChargeOrderId(customerId: number) {
  const r = await call<{ charges: Array<{ external_order_id?: { ecommerce?: string }; processed_at?: string }> }>(
    "GET",
    `/charges?customer_id=${customerId}&status=success&sort_by=id-desc&limit=5`,
  );
  return r.charges?.[0]?.external_order_id?.ecommerce || null;
}

/** Cancels a subscription (no customer email from this call). */
export async function cancelSubscription(id: string | number, reason: string) {
  const r = await call<{ subscription: RcSubscriptionFull }>("POST", `/subscriptions/${id}/cancel`, {
    cancellation_reason: reason,
    send_email: false,
  });
  return r.subscription;
}

/** Subscription ids on the Recharge charge(s) that created a Shopify order (empty when Recharge hasn't linked it yet). */
export async function subscriptionIdsForShopifyOrder(shopifyOrderId: string) {
  const r = await call<{ charges: Array<{ line_items?: Array<{ purchase_item_id?: number; purchase_item_type?: string }> }> }>(
    "GET",
    `/charges?external_order_id=${encodeURIComponent(shopifyOrderId)}&limit=5`,
  );
  const ids = new Set<number>();
  for (const c of r.charges || [])
    for (const li of c.line_items || []) if (li.purchase_item_id && (li.purchase_item_type || "subscription") === "subscription") ids.add(li.purchase_item_id);
  return [...ids];
}

export async function findCustomerByEmail(email: string) {
  const r = await call<{ customers: Array<{ id: number; email: string }> }>("GET", `/customers?email=${encodeURIComponent(email)}`);
  return r.customers?.[0] || null;
}
