// Recurring price line for the order summary (purchase.checkout.reductions.render-after).
// The store's checkout text blanks Shopify's own "First payment ..., then ..." (so it no longer repeats under
// each product); this shows it once inside the order summary, before the pay button on every screen size.
const val = (s) => (s && typeof s === "object" && "value" in s ? s.value : s);
const SHOPS = ["a94f3b-3"]; // Zoyava only: other stores keep Shopify's own text

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    node.setAttribute(k, String(v));
    const prop = k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    try { node[prop] = v; } catch (e) {}
  }
  for (const c of [].concat(children || [])) {
    if (c === null || c === undefined || c === false) continue;
    node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}

function isSpanish(api) {
  try {
    const lang = val(api.localization && api.localization.language);
    return String((lang && lang.isoCode) || "").toLowerCase().startsWith("es");
  } catch (e) {
    return false;
  }
}

export default async function () {
  const api = globalThis.shopify;
  if (!api || typeof document === "undefined") return;
  const shop = String((api.shop && (val(api.shop.myshopifyDomain) || api.shop.myshopifyDomain)) || "");
  if (!SHOPS.some((s) => shop.includes(s))) return;
  const es = isSpanish(api);
  let seq = 0, box = null, line = null;
  const draw = async () => {
    const my = ++seq;
    let text = "";
    try { text = await recurringText(api, es); } catch (err) { console.error("[Recurring line]", err); }
    if (my !== seq) return; // a newer cart update already redrew
    if (!box) {
      if (!text) return;
      line = el("s-text", {}, text);
      box = el("s-stack", { gap: "none" }, [el("s-text", { type: "strong" }, es ? "Subtotal recurrente" : "Recurring subtotal"), line]);
      document.body.appendChild(box);
      return;
    }
    // update in place (no remove/re-add, which the checkout's remote DOM doesn't like)
    line.textContent = text || "";
  };
  await draw();
  // Keep it right when the cart changes (quantity edits, upsell adds, removals)
  try { if (api.lines && typeof api.lines.subscribe === "function") api.lines.subscribe(() => { draw(); }); } catch (e) {}
}

async function recurringText(api, es) {
  const lines = (val(api.lines) || []).filter((l) => l && l.merchandise && l.merchandise.sellingPlan);
  if (!lines.length || typeof api.query !== "function") return "";
  const q = `query Z($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id
    sellingPlanAllocations(first: 25) { nodes { sellingPlan { id name
      billingPolicy { ... on SellingPlanRecurringBillingPolicy { interval intervalCount } } }
      priceAdjustments { price { amount currencyCode } } } } } } }`;
  const res = await api.query(q, { variables: { ids: [...new Set(lines.map((l) => l.merchandise.id))] } });
  const byId = {};
  for (const n of (res && res.data && res.data.nodes) || []) if (n && n.id) byId[n.id] = n;
  let first = 0, renew = 0, cur = "USD", every = "";
  for (const l of lines) {
    const amt = l.cost && l.cost.totalAmount;
    first += Number((amt && amt.amount) || 0);
    if (amt && amt.currencyCode) cur = amt.currencyCode;
    const planId = l.merchandise.sellingPlan.id;
    const alloc = ((byId[l.merchandise.id] || {}).sellingPlanAllocations || { nodes: [] }).nodes.find((a) => a.sellingPlan && a.sellingPlan.id === planId);
    if (!alloc) return "";
    const adj = alloc.priceAdjustments || [];
    const last = adj[adj.length - 1];
    if (!last) return "";
    renew += Number(last.price.amount) * (l.quantity || 1);
    const bp = alloc.sellingPlan.billingPolicy || {};
    const unit = String(bp.interval || "").toLowerCase();
    const n = Number(bp.intervalCount || 0);
    const days = (String(alloc.sellingPlan.name || "").match(/(\d+)\s*day/i) || [])[1];
    let label = unit && n ? (n === 1 ? unit : `${n} ${unit}s`) : days ? `${days} days` : "";
    // Client wording: 4-weekly plans read as "1 month" (billing itself stays every 28 days)
    if (label === "28 days" || label === "4 weeks" || label === "month") label = "1 month";
    if (!label || (every && every !== label)) return ""; // unknown or mixed intervals
    every = label;
  }
  const fmt = (v) => new Intl.NumberFormat("en-US", { style: "currency", currency: cur }).format(v);
  if (es) {
    const ES_EVERY = { "1 month": "1 mes", month: "mes", week: "semana", day: "día", year: "año" };
    const esEvery = ES_EVERY[every] || every.replace(/(\d+) days/, "$1 días").replace(/(\d+) weeks/, "$1 semanas").replace(/(\d+) months/, "$1 meses");
    return `Primer pago ${fmt(first)}, luego ${fmt(renew)} cada ${esEvery}`;
  }
  return `First payment ${fmt(first)}, then ${fmt(renew)} every ${every}`;
}

