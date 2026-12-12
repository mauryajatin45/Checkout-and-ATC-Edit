/*
 * Post Purchase Offer: the one-click page Shopify shows between payment and the thank-you page.
 *
 * ShouldRender asks our backend which funnel fits this order (by the products bought) and only shows the page
 * when there is an offer worth showing. Render draws the offer, prices it with Shopify (calculateChangeset, so
 * shipping, taxes and currency are exact), and on "Pay now" asks the backend to sign the change and applies it
 * to the order with the customer's saved payment method. Up to 3 offers per order; later offers can depend on
 * whether the previous one was accepted or declined.
 *
 * Funnels are configured in the app under "Post Purchase".
 */
import {
  extend,
  Banner,
  BlockStack,
  Bookend,
  Button,
  CalloutBanner,
  Heading,
  Image,
  InlineStack,
  Layout,
  Select,
  Separator,
  Spinner,
  Text,
  TextBlock,
  TextContainer,
  Tiles,
  View,
} from "@shopify/post-purchase-ui-extensions";

const MAX_ACCEPTED = 3;

function backendFor(domain) {
  const d = String(domain || "").toLowerCase();
  if (d.includes("parrox-us")) return "https://checkoutandatc.parrox.us.terzettoo.com";
  if (d.includes("parrox")) return "https://checkoutandatc.parrox.terzettoo.com";
  return "https://checkoutandatc.zoyava.terzettoo.com";
}

function post(inputData, path, body) {
  return fetch(`${backendFor(inputData.shop && inputData.shop.domain)}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${inputData.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ shop: inputData.shop && inputData.shop.domain, referenceId: inputData.initialPurchase.referenceId, ...body }),
  });
}

/** Kids in the order: "2 Kids (2 Bags)" / "3 Niños (3 Bolsas)" lines, times their quantity. 0 if none. */
function kidsInOrder(inputData) {
  let kids = 0;
  (inputData.initialPurchase.lineItems || []).forEach((l) => {
    const title = (l.product && l.product.variant && l.product.variant.title) || "";
    const m = String(title).match(/^\s*(\d+)\s*(?:kids?|niñ[oa]s?|ninos?)\b/i);
    if (m) kids += Number(m[1]) * (Number(l.quantity) || 1);
  });
  return Math.min(5, kids);
}

function lang(inputData) {
  return String(inputData.locale || "en").toLowerCase().slice(0, 2) === "es" ? "es" : "en";
}

const STRINGS = {
  en: {
    confirmed: "Your order is confirmed. One last exclusive offer before your receipt",
    addedOneMore: "Added to your order. One more offer, only on this page:",
    waitTitle: "Wait! Your order isn't complete",
    greatChoice: "✓ Great choice!",
    priceExpires: "This price expires in ",
    offerExpires: "This offer expires in ",
    quantity: "Quantity",
    subtotal: "Subtotal",
    shipping: "Shipping",
    taxes: "Taxes",
    total: "Total",
    free: "Free",
    youSave: "You save",
    plusShipping: "shipping",
    adding: "Adding to your order…",
    updating: "Updating…",
    payNow: "Pay now · {price}",
    decline: "Decline this offer",
    couldNotAdd: "We couldn't add this to your order. You have not been charged.",
    notAvailable: "This offer is not available.",
    tooMany: "That many aren't available. You can still add one.",
    off: "{pct}% OFF",
    renewalTitle: "Your subscription after this",
    confirmedTitle: "Payment received, your order is confirmed",
    onlyHere: "Before you go: one offer for this order only. It won't be shown again.",
    endsIn: "Offer ends in",
    ended: "This offer has ended.",
    proof: "★★★★★ 4.9/5 from 100,000+ reviews",
    sameBox: "Ships in the same box, no extra shipping",
    chargedToday: "Charged today",
    lockTitle: "Lock in {unit} a bag",
    todayBags: "Today: {qty} bags",
    thenBags: "Then every {months} months: {units} bags",
    saveLine: "You save {bag} on every bag, about {year} a year",
    thenTitle: "Then every {months} months",
    bagsFor: "bags for",
    saveTitle: "Save {bag} a bag",
    yearSub: "about {year} a year",
    renewal: "Your subscription becomes a {months}-month box: {units} bags at {unit} per bag ({boxTotal}) every {days} days, first renewal around {date}. You can change, skip or cancel anytime from your account.",
  },
  es: {
    confirmed: "Tu pedido está confirmado. Una última oferta exclusiva antes de tu recibo",
    addedOneMore: "Agregado a tu pedido. Una oferta más, solo en esta página:",
    waitTitle: "¡Espera! Tu pedido no está completo",
    greatChoice: "✓ ¡Excelente elección!",
    priceExpires: "Este precio vence en ",
    offerExpires: "Esta oferta vence en ",
    quantity: "Cantidad",
    subtotal: "Subtotal",
    shipping: "Envío",
    taxes: "Impuestos",
    total: "Total",
    free: "Gratis",
    youSave: "Ahorras",
    plusShipping: "envío",
    adding: "Agregando a tu pedido…",
    updating: "Actualizando…",
    payNow: "Pagar ahora · {price}",
    decline: "Rechazar esta oferta",
    couldNotAdd: "No pudimos agregar esto a tu pedido. No se te ha cobrado.",
    notAvailable: "Esta oferta no está disponible.",
    off: "{pct}% DESC.",
    tooMany: "No hay tantas disponibles. Aún puedes agregar una.",
    renewalTitle: "Tu suscripción después de esto",
    confirmedTitle: "Pago recibido, tu pedido está confirmado",
    onlyHere: "Antes de irte: una oferta solo para este pedido. No se volverá a mostrar.",
    endsIn: "La oferta termina en",
    ended: "Esta oferta ha terminado.",
    proof: "★★★★★ 4.9/5 de más de 100,000 reseñas",
    sameBox: "Se envía en la misma caja, sin envío extra",
    chargedToday: "Se cobra hoy",
    lockTitle: "Asegura {unit} por bolsa",
    todayBags: "Hoy: {qty} bolsas",
    thenBags: "Luego cada {months} meses: {units} bolsas",
    saveLine: "Ahorras {bag} en cada bolsa, unos {year} al año",
    thenTitle: "Luego cada {months} meses",
    bagsFor: "bolsas por",
    saveTitle: "Ahorra {bag} por bolsa",
    yearSub: "unos {year} al año",
    renewal: "Tu suscripción pasa a ser una caja de {months} meses: {units} bolsas a {unit} por bolsa ({boxTotal}) cada {days} días, primera renovación alrededor del {date}. Puedes cambiarla, saltarla o cancelarla cuando quieras desde tu cuenta.",
  },
};

function fetchFunnel(inputData) {
  const lineItems = (inputData.initialPurchase.lineItems || []).map((l) => ({
    productId: l.product && l.product.id,
    variantId: l.product && l.product.variant && l.product.variant.id,
    quantity: l.quantity,
    // Set on subscription lines; lets a funnel target subscribers or one-time buyers.
    sellingPlanId: l.sellingPlanId || null,
  }));
  const totalSet = inputData.initialPurchase.totalPriceSet;
  const total = totalSet && totalSet.presentmentMoney ? Number(totalSet.presentmentMoney.amount) : null;
  return post(inputData, "/api/post-purchase/offer", { lineItems, total })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => (d && d.funnel && d.funnel.steps && d.funnel.steps.length ? d.funnel : null))
    .catch(() => null);
}

/** Breadcrumbs for the app's Connection check: which stage the page reached, and any crash. Never throws. */
function diag(inputData, stage, detail) {
  try {
    post(inputData, "/api/post-purchase/diag", { stage, detail: detail ? String(detail).slice(0, 500) : "" }).catch(() => {});
  } catch (e) {}
}

function track(inputData, funnel, step, type, extra) {
  post(inputData, "/api/post-purchase/event", {
    funnelId: funnel.id,
    offerId: step ? step.id : null,
    type,
    ...(extra || {}),
  }).catch(() => {});
}

function orderProductIds(inputData) {
  const ids = new Set();
  (inputData.initialPurchase.lineItems || []).forEach((l) => {
    if (l.product) ids.add(Number(l.product.id));
  });
  return ids;
}

/**
 * Index of the next step to show, starting at `from`. `outcome` is what happened to the previous step
 * ("accepted" | "declined" | null for the first one). Steps for a product already in the order are skipped
 * (when the offer says so) and count as declined.
 */
function nextStep(funnel, from, outcome, owned) {
  let last = outcome;
  for (let i = from; i < funnel.steps.length; i++) {
    const s = funnel.steps[i];
    const allowed = i === 0 || last === null || s.showWhen === "always" || s.showWhen === last;
    if (!allowed) continue;
    if (s.skipIfInOrder && owned.has(Number(s.productId))) {
      last = "declined";
      continue;
    }
    return i;
  }
  return -1;
}

const isNextBox = (step) => !!step && step.offerType === "next_box";

function changesFor(step, quantity) {
  // "Add to my next box" charges nothing now: preview it as a metafield-only change ($0 outstanding).
  if (isNextBox(step)) {
    return [{ type: "set_metafield", namespace: "checkout_and_atc", key: "next_box_offer", value: "preview", valueType: "string" }];
  }
  const change = { type: "add_variant", variantId: Number(step.variantId), quantity };
  if (step.discountPercent > 0) {
    change.discount = { value: step.discountPercent, valueType: "percentage", title: step.discountTitle || "Exclusive offer" };
  }
  return [change];
}

extend("Checkout::PostPurchase::ShouldRender", async ({ inputData, storage }) => {
  try {
    const funnel = await fetchFunnel(inputData);
    const first = funnel ? nextStep(funnel, 0, null, orderProductIds(inputData)) : -1;
    if (!funnel || first === -1) return { render: false };
    // Shopify keeps this storage with the checkout; a large funnel (several steps, long copy) can make it skip the
    // page. Store it only when small: Render fetches the funnel again when the storage is empty.
    // Only a tiny marker goes in the storage: with the 3-month funnels stored (~3 KB) Shopify kept re-asking
    // ShouldRender and never opened the page. Render fetches the funnel itself (same as on Shop Pay).
    const size = JSON.stringify({ funnel }).length;
    await storage.update({ f: 1 });
    diag(inputData, "should_render", `yes step=${first} size=${size} stored=marker`);
    return { render: true };
  } catch (e) {
    diag(inputData, "should_render_exception", (e && e.message) || e);
    return { render: false };
  }
});

extend("Checkout::PostPurchase::Render", (root, api) => {
  diag(api.inputData, "render_start", "");
  let page;
  try {
    page = new OfferPage(root, api);
  } catch (e) {
    diag(api.inputData, "render_exception", (e && e.message) || e);
    api.done();
    return;
  }
  // A crash must never leave the buyer on a spinner: report it and continue to the thank-you page.
  page.start().catch((e) => {
    diag(api.inputData, "render_exception", (e && e.stack) || (e && e.message) || e);
    try {
      api.done();
    } catch (err) {}
  });
});

class OfferPage {
  constructor(root, api) {
    this.root = root;
    this.api = api;
    this.input = api.inputData;
    this.funnel = null;
    this.owned = orderProductIds(this.input);
    this.kids = kidsInOrder(this.input);
    this.lang = lang(this.input);
    this.stepIndex = -1;
    this.qty = 1;
    this.calc = null; // Shopify's calculated purchase for the current step and quantity
    this.calculating = false;
    this.accepting = false;
    this.error = null;
    this.accepted = 0;
    this.deadline = 0;
    this.timerText = null;
    this.timer = null;
    this.page = null;
  }

  async start() {
    this.mount([this.c(BlockStack, { alignment: "center", spacing: "loose" }, [this.c(Spinner, { size: "large" })])]);
    const stored = this.api.storage.initialData;
    // Shop Pay renders this page on another domain, where the ShouldRender storage is not readable: fetch again.
    diag(this.input, "render_fetch", stored && stored.funnel ? "stored" : "fetch");
    this.funnel = (stored && stored.funnel) || (await fetchFunnel(this.input));
    if (!this.funnel) return this.finish();
    const minutes = Number(this.funnel.timerMinutes) || 0;
    if (minutes > 0) {
      this.deadline = Date.now() + minutes * 60000;
      // Some sandboxes don't expose timers: the countdown then just shows the start value.
      if (typeof setInterval === "function") this.timer = setInterval(() => this.tick(), 1000);
    }
    this.goTo(nextStep(this.funnel, 0, null, this.owned));
  }

  startQty(step) {
    if (Number(step.quantityPerKid) > 0) return Number(step.quantityPerKid) * Math.max(1, this.kids);
    return Number(step.fixedQuantity) > 0 ? Number(step.fixedQuantity) : 1;
  }

  /** Text in the buyer's language (EN / ES). */
  s(key) {
    return (STRINGS[this.lang] || STRINGS.en)[key] || STRINGS.en[key] || key;
  }

  c(type, props, children) {
    return this.root.createComponent(type, props || {}, children || []);
  }

  t(text) {
    return this.root.createText(String(text));
  }

  mount(children) {
    const page = this.c(BlockStack, { spacing: "loose" }, children);
    if (this.page) this.root.removeChild(this.page);
    this.root.appendChild(page);
    this.page = page;
  }

  get step() {
    return this.funnel && this.stepIndex >= 0 ? this.funnel.steps[this.stepIndex] : null;
  }

  async goTo(index) {
    if (index < 0 || this.accepted >= MAX_ACCEPTED) return this.finish();
    this.stepIndex = index;
    this.qty = this.startQty(this.step);
    this.error = null;
    this.calc = null;
    const ok = await this.recalculate();
    if (!ok) {
      // Sold out, unsupported payment method, etc.: quietly move on instead of showing a broken offer.
      track(this.input, this.funnel, this.step, "error", { detail: this.error || "calculate_failed" });
      this.owned.add(Number(this.step.productId));
      return this.goTo(nextStep(this.funnel, index + 1, "declined", this.owned));
    }
    track(this.input, this.funnel, this.step, "view");
    try {
      this.draw();
    } catch (e) {
      diag(this.input, "draw_exception", (e && e.stack) || (e && e.message) || e);
      throw e;
    }
  }

  async recalculate() {
    this.calculating = true;
    try {
      const res = await this.api.calculateChangeset({ changes: changesFor(this.step, this.qty) });
      if (res.status !== "processed" || (res.errors && res.errors.length)) {
        this.error = (res.errors && res.errors[0] && res.errors[0].message) || this.s("notAvailable");
        return false;
      }
      this.calc = res.calculatedPurchase;
      return true;
    } catch (e) {
      this.error = String((e && e.message) || e);
      return false;
    } finally {
      this.calculating = false;
    }
  }

  async setQty(qty) {
    this.qty = qty;
    this.draw();
    const ok = await this.recalculate();
    if (!ok) {
      this.qty = 1;
      await this.recalculate();
      this.error = this.s("tooMany");
    } else {
      this.error = null;
    }
    this.draw();
  }

  async accept() {
    if (this.accepting) return;
    this.accepting = true;
    this.error = null;
    this.draw();
    const step = this.step;
    try {
      const r = await post(this.input, "/api/post-purchase/sign", { offerId: step.id, quantity: this.qty, kids: Math.max(1, this.kids) });
      const signed = r.ok ? await r.json() : null;
      if (!signed || !signed.token) throw new Error(this.s("couldNotAdd"));
      const result = await this.api.applyChangeset(signed.token);
      if (result.errors && result.errors.length) {
        throw new Error(result.errors[0].message || this.s("couldNotAdd"));
      }
      const charged = isNextBox(step) ? null : this.calc && this.calc.totalOutstandingSet;
      track(this.input, this.funnel, step, "accept", {
        quantity: this.qty,
        revenue: charged ? Number(charged.shopMoney.amount) : null,
        currency: charged ? charged.shopMoney.currencyCode : null,
      });
      this.accepted += 1;
      this.owned.add(Number(step.productId));
      this.accepting = false;
      this.goTo(nextStep(this.funnel, this.stepIndex + 1, "accepted", this.owned));
    } catch (e) {
      this.accepting = false;
      this.error = String((e && e.message) || e);
      track(this.input, this.funnel, step, "error", { detail: this.error });
      this.draw();
    }
  }

  decline() {
    if (this.accepting) return;
    track(this.input, this.funnel, this.step, "decline");
    this.goTo(nextStep(this.funnel, this.stepIndex + 1, "declined", this.owned));
  }

  finish() {
    if (this.timer && typeof clearInterval === "function") clearInterval(this.timer);
    this.timer = null;
    this.api.done();
  }

  // ─── formatting ───────────────────────────────────────────────────────────

  /** Header shared by both offer layouts: confirmation + countdown. */
  header(firstAccepted) {
    this.timerText = this.deadline ? this.t(this.timeLeft()) : null;
    const children = [
      this.c(TextBlock, {}, [
        this.t(firstAccepted ? "Added to your order. One more offer: " : "Your order is confirmed. One last offer before your receipt"),
      ]),
    ];
    if (this.timerText) {
      children.push(
        this.c(TextBlock, { size: "small" }, [
          this.t("This offer expires in "),
          this.c(Text, { emphasized: true, appearance: "critical" }, [this.timerText]),
        ]),
      );
    }
    return this.c(
      CalloutBanner,
      { title: firstAccepted ? "Great choice!" : "Wait! Your order isn't complete", background: "secondary", border: "none", alignment: "center", spacing: "tight" },
      children,
    );
  }

  /**
   * "Add to my next box": a subscription that starts with the customer's next delivery. Nothing is charged
   * today; first and recurring prices, the interval and how to cancel are shown before the button.
   */
  drawNextBox() {
    const step = this.step;
    const busy = this.calculating || this.accepting;
    const cur = (this.calc && this.calc.totalOutstandingSet.presentmentMoney.currencyCode) || "USD";
    const first = Number(step.subFirstPrice) || 0;
    const recurring = Number(step.subRecurringPrice) || 0;
    const days = Number(step.subIntervalDays) || 28;
    const p = { pct: recurring > first && recurring > 0 ? (1 - first / recurring) * 100 : 0, total: 0, save: Math.max(0, recurring - first), cur };
    const fill = (text) =>
      this.fill(text, p)
        .replace(/\{first\}/g, this.money(first, cur))
        .replace(/\{recurring\}/g, this.money(recurring, cur))
        .replace(/\{days\}/g, String(days));

    const details = [];
    if (step.badgeText) details.push(this.c(TextBlock, { size: "small", emphasized: true, appearance: "critical" }, [this.t(fill(step.badgeText))]));
    details.push(this.c(Heading, { level: 2 }, [this.t(fill(step.headline || step.productTitle))]));
    if (step.subheadline) details.push(this.c(TextBlock, { subdued: true }, [this.t(fill(step.subheadline))]));
    details.push(
      this.c(InlineStack, { spacing: "tight", alignment: "baseline" }, [
        this.c(Text, { size: "xlarge", emphasized: true }, [this.t(this.money(0, cur))]),
        this.c(Text, { size: "medium", subdued: true }, [this.t("today")]),
      ]),
    );
    const bullets = (step.bullets || []).filter(Boolean);
    const terms = bullets.length
      ? bullets
      : [
          `First delivery ${this.money(first, cur)}, then ${this.money(recurring, cur)} every ${days} days`,
          "Skip or cancel anytime from your account",
        ];
    details.push(
      this.c(
        BlockStack,
        { spacing: "xtight" },
        terms.map((b) => this.c(TextBlock, {}, [this.c(Text, { emphasized: true, appearance: "success" }, [this.t("✓ ")]), this.t(fill(b))])),
      ),
    );
    details.push(this.c(Separator, {}));
    details.push(this.row("Charged today", this.money(0, cur), true));
    details.push(this.row("First delivery", this.money(first, cur)));
    details.push(this.row(`Then every ${days} days`, this.money(recurring, cur)));
    if (this.error) details.push(this.c(Banner, { status: "critical" }, [this.c(TextBlock, {}, [this.t(this.error)])]));
    details.push(
      this.c(BlockStack, { spacing: "tight" }, [
        this.c(
          Button,
          { submit: true, loading: busy, loadingLabel: "Adding…", disabled: !this.calc, onPress: () => this.accept() },
          [this.t(fill(step.acceptLabel || "Add to my deliveries"))],
        ),
        this.c(Button, { subdued: true, disabled: this.accepting, onPress: () => this.decline() }, [this.t(fill(step.declineLabel || "No thanks"))]),
      ]),
    );
    if (step.guaranteeText) {
      details.push(this.c(TextContainer, { alignment: "center" }, [this.c(TextBlock, { size: "small", subdued: true }, [this.t(fill(step.guaranteeText))])]));
    }
    const media = step.imageUrl
      ? this.c(Image, { source: step.imageUrl, description: step.productTitle, aspectRatio: 1.35, fit: "contain", bordered: false })
      : this.c(View, {}, []);
    const layout = this.c(
      Layout,
      {
        media: [
          { viewportSize: "small", sizes: [1, 0, 1], maxInlineSize: 0.9 },
          { viewportSize: "medium", sizes: [532, 0, 1], maxInlineSize: 420 },
          { viewportSize: "large", sizes: [560, 38, 340] },
        ],
      },
      [media, this.c(View, {}, []), this.c(BlockStack, { spacing: "loose" }, details)],
    );
    this.mount([this.offerHeader(this.accepted > 0), layout]);
  }

  /** "Your subscription becomes a 3-month box: 6 bags at $29.99 per bag ($179.94) every 84 days ..." */
  renewalText(step, cur) {
    const kids = Math.max(1, this.kids);
    const units = (Number(step.renewalUnitsPerKid) || 3) * kids;
    const unit = Number(step.renewalUnitPrice) || 0;
    const days = Number(step.renewalIntervalDays) || 84;
    const date = new Date(Date.now() + days * 86400000);
    let when;
    try {
      when = date.toLocaleDateString(this.lang === "es" ? "es-US" : "en-US", { month: "long", day: "numeric", year: "numeric" });
    } catch (e) {
      when = date.toISOString().slice(0, 10);
    }
    return this.s("renewal")
      .replace("{months}", String(Math.round(days / 28)))
      .replace("{units}", String(units))
      .replace("{unit}", this.money(unit, cur))
      .replace("{boxTotal}", this.money(Math.round(unit * units * 100) / 100, cur))
      .replace("{days}", String(days))
      .replace("{date}", when);
  }

  money(amount, currency) {
    const n = Number(amount) || 0;
    try {
      return new Intl.NumberFormat(this.input.locale || "en-US", { style: "currency", currency: currency || "USD" }).format(n);
    } catch (e) {
      return `$${n.toFixed(2)}`;
    }
  }

  prices() {
    const step = this.step;
    const calc = this.calc;
    const line = calc && calc.updatedLineItems && calc.updatedLineItems.find((l) => Number(l.variantId) === Number(step.variantId));
    const cur = (calc && calc.totalOutstandingSet.presentmentMoney.currencyCode) || "USD";
    const pct = Number(step.discountPercent) || 0;
    const lineTotal = line ? Number(line.totalPriceSet.presentmentMoney.amount) : 0;
    const unit = line ? Number(line.priceSet.presentmentMoney.amount) : 0;
    // Regular price before our discount, in the customer's currency.
    const regularUnit = pct > 0 && pct < 100 ? unit / (1 - pct / 100) : unit;
    // Crossed-out price: the merchant's "compare at" if set (scaled into the customer's currency), else the regular price.
    const shopUnit = line ? Number(line.priceSet.shopMoney.amount) : 0;
    const rate = shopUnit > 0 ? unit / shopUnit : 1;
    // Per-kids crossed-out price (the buyer's own renewal price per bag), else the step's compare-at.
    const byKids = String(step.compareAtByKids || "").split(",").map(Number).filter((n) => n > 0);
    const compareBase = byKids.length ? byKids[Math.min(Math.max(1, this.kids), byKids.length) - 1] : Number(step.compareAtPrice || 0);
    const compareUnit = byKids.length ? compareBase * rate : Math.max(compareBase * rate, regularUnit);
    const shipping = (calc ? calc.addedShippingLines : []).reduce((a, s) => a + Number(s.priceSet.presentmentMoney.amount), 0);
    const taxes = (calc ? calc.addedTaxLines : []).reduce((a, t) => a + Number(t.priceSet.presentmentMoney.amount), 0);
    const total = calc ? Number(calc.totalOutstandingSet.presentmentMoney.amount) : 0;
    const compareTotal = compareUnit * this.qty;
    // % shown to the customer = saving against the crossed-out price (covers pre-discounted variants too).
    const off = compareTotal > 0 && lineTotal > 0 && lineTotal < compareTotal ? (1 - lineTotal / compareTotal) * 100 : pct;
    return {
      cur,
      pct: off,
      lineTotal,
      compareTotal,
      save: Math.max(0, compareTotal - lineTotal),
      shipping,
      taxes,
      total,
    };
  }

  fill(text, p) {
    return String(text || "")
      .replace(/\{product\}/g, this.step.productTitle || "")
      .replace(/\{percent\}/g, String(Math.round(p.pct)))
      .replace(/\{price\}/g, this.money(p.total, p.cur))
      .replace(/\{save\}/g, this.money(p.save, p.cur))
      .replace(/\{regular\}/g, this.money(p.compareTotal, p.cur))
      .replace(/\{regularunit\}/g, this.money(this.qty ? p.compareTotal / this.qty : 0, p.cur))
      .replace(/\{subtotal\}/g, this.money(p.lineTotal, p.cur))
      .replace(/\{kids\}/g, String(Math.max(1, this.kids)))
      .replace(/\{qty\}/g, String(this.qty))
      .replace(/\{unit\}/g, this.money(this.qty ? p.lineTotal / this.qty : 0, p.cur));
  }

  // ─── timer ────────────────────────────────────────────────────────────────

  timeLeft() {
    const ms = Math.max(0, this.deadline - Date.now());
    const m = Math.floor(ms / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  tick() {
    if (!this.timerText) return;
    this.timerText.updateText(this.timeLeft());
    if (Date.now() >= this.deadline && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      // The countdown is real: when it ends, the offer ends (never mid-payment).
      if (!this.accepting) {
        track(this.input, this.funnel, this.step, "decline", { detail: "timer_ended" });
        this.mount([this.c(CalloutBanner, { title: this.s("ended"), background: "secondary", border: "none", alignment: "center" }, [])]);
        setTimeout(() => this.finish(), 1500);
      }
    }
  }

  // ─── view ─────────────────────────────────────────────────────────────────

  row(label, value, strong) {
    return this.c(Tiles, {}, [
      this.c(TextBlock, { emphasized: !!strong, subdued: !strong }, [this.t(label)]),
      this.c(TextContainer, { alignment: "trailing" }, [this.c(TextBlock, { emphasized: !!strong }, [this.t(value)])]),
    ]);
  }

  /** Countdown header: the order is done, this is a bonus, and it really ends when the clock does. */
  offerHeader(firstAccepted) {
    this.timerText = this.deadline ? this.t(this.timeLeft()) : null;
    const parts = [
      this.c(Banner, { status: "success", title: firstAccepted ? this.s("greatChoice") : this.s("confirmedTitle") }, [
        this.c(TextBlock, {}, [this.t(firstAccepted ? this.s("addedOneMore") : this.s("onlyHere"))]),
      ]),
    ];
    if (this.timerText) {
      parts.push(
        this.c(TextContainer, { alignment: "center" }, [
          this.c(TextBlock, {}, [
            this.c(Text, { size: "medium" }, [this.t(`⏱ ${this.s("endsIn")} `)]),
            this.c(Text, { size: "xlarge", emphasized: true, appearance: "critical" }, [this.timerText]),
          ]),
        ]),
      );
    }
    return this.c(BlockStack, { spacing: "tight" }, parts);
  }

  /** "Today 2 bags $59.98 · then every 3 months 3 bags $89.97 · save $10 a bag (~$130 a year)" */
  valueStack(step, p) {
    const kids = Math.max(1, this.kids);
    const unit = Number(step.renewalUnitPrice) || 0;
    const regular = this.qty ? p.compareTotal / this.qty : 0;
    const units = (Number(step.renewalUnitsPerKid) || 3) * kids;
    const days = Number(step.renewalIntervalDays) || 84;
    const perBag = Math.max(0, regular - unit);
    const perYear = Math.round(perBag * units * (365 / days));
    const line = (label, now, before) =>
      this.c(Bookend, { trailing: true, alignment: "baseline" }, [
        this.c(TextBlock, {}, [this.t(label)]),
        this.c(InlineStack, { spacing: "xtight", alignment: "baseline" }, [
          before > now + 0.009 ? this.c(Text, { role: "deletion", subdued: true }, [this.t(this.money(before, p.cur))]) : this.t(""),
          this.c(Text, { emphasized: true }, [this.t(this.money(now, p.cur))]),
        ]),
      ]);
    const cell = (title, sub) => this.c(BlockStack, { spacing: "xtight" }, [this.c(TextBlock, { emphasized: true }, [this.t(title)]), this.c(TextBlock, { size: "small", subdued: true }, [this.t(sub)])]);
    const tiles = this.c(Tiles, { maxPerLine: 3, breakAt: 420, spacing: "loose" }, [
      cell(`🔒 ${this.s("lockTitle").replace("{unit}", this.money(unit, p.cur))}`, this.s("todayBags").replace("{qty}", String(this.qty)) + ` · ${this.money(p.lineTotal, p.cur)}`),
      cell(`📦 ${this.s("thenTitle").replace("{months}", String(Math.round(days / 28)))}`, `${units} ${this.s("bagsFor")} ${this.money(unit * units, p.cur)}`),
      cell(`💰 ${this.s("saveTitle").replace("{bag}", this.money(perBag, p.cur))}`, this.s("yearSub").replace("{year}", this.money(perYear, p.cur))),
    ]);
    void line;
    return this.c(Banner, { status: "success", iconHidden: true }, [tiles]);
  }

  draw() {
    const step = this.step;
    if (!step) return;
    if (isNextBox(step)) return this.drawNextBox();
    const p = this.prices();
    const busy = this.calculating || this.accepting;
    const firstAccepted = this.accepted > 0;
    const isBox = !!(step.renewalSwitch && Number(step.renewalUnitPrice) > 0);

    const header = this.offerHeader(firstAccepted);

    // Badge + headline
    const top = [];
    if (step.badgeText || p.pct > 0) {
      const badge = [this.fill(step.badgeText, p), p.pct > 0 ? this.s("off").replace("{pct}", String(Math.round(p.pct))) : ""].filter(Boolean).join(" · ");
      top.push(this.c(TextBlock, { size: "small", emphasized: true, appearance: "critical" }, [this.t(badge)]));
    }
    top.push(this.c(Heading, { level: 1 }, [this.t(this.fill(step.headline || step.productTitle, p))]));
    top.push(
      this.c(TextBlock, { size: "small", emphasized: true, appearance: "warning" }, [
        this.t(step.ratingText ? this.fill(step.ratingText, p) : this.s("proof")),
      ]),
    );

    // Hero: small picture next to the price (the offer stays above the fold on phones)
    const priceParts = [];
    if (p.compareTotal > p.lineTotal + 0.009) {
      priceParts.push(this.c(Text, { role: "deletion", size: "large", subdued: true }, [this.t(this.money(p.compareTotal, p.cur))]));
    }
    priceParts.push(this.c(Text, { size: "xlarge", emphasized: true }, [this.t(this.calc ? this.money(p.lineTotal, p.cur) : "…")]));
    const priceBlock = [this.c(InlineStack, { spacing: "tight", alignment: "baseline" }, priceParts)];
    if (p.save > 0.009) {
      priceBlock.push(this.c(TextBlock, { emphasized: true, appearance: "success" }, [this.t(`${this.s("youSave")} ${this.money(p.save, p.cur)}`)]));
    }
    if (step.showShippingNote && this.calc && p.shipping > 0.009) {
      priceBlock.push(this.c(TextBlock, { size: "small", subdued: true }, [this.t(`+ ${this.money(p.shipping, p.cur)} ${this.s("plusShipping")}`)]));
    } else if (this.calc) {
      priceBlock.push(this.c(TextBlock, { size: "small", subdued: true }, [this.t(this.s("sameBox"))]));
    }
    const hero = step.imageUrl
      ? this.c(
          Layout,
          {
            media: [
              { viewportSize: "small", sizes: [0.34, 0.04, 0.62] },
              { viewportSize: "medium", sizes: [0.3, 0.04, 0.66] },
              { viewportSize: "large", sizes: [0.3, 0.04, 0.66] },
            ],
            blockAlignment: "center",
          },
          [
            this.c(Image, { source: step.imageUrl, description: step.productTitle, aspectRatio: 1, fit: "contain" }),
            this.c(View, {}, []),
            this.c(BlockStack, { spacing: "xtight" }, priceBlock),
          ],
        )
      : this.c(BlockStack, { spacing: "xtight" }, priceBlock);

    const body = [this.c(BlockStack, { spacing: "tight" }, top), hero];
    if (isBox) body.push(this.valueStack(step, p));
    else if (step.subheadline) body.push(this.c(TextBlock, { subdued: true }, [this.t(this.fill(step.subheadline, p))]));

    // Benefits
    const bullets = (step.bullets || []).filter(Boolean);
    if (bullets.length) {
      body.push(
        this.c(
          BlockStack,
          { spacing: "xtight" },
          bullets.map((b) => this.c(TextBlock, {}, [this.c(Text, { emphasized: true, appearance: "success" }, [this.t("✓ ")]), this.t(this.fill(b, p))])),
        ),
      );
    }

    // Quantity
    const maxQty = Math.max(1, Number(step.maxQuantity) || 1);
    if (maxQty > 1 && !(Number(step.fixedQuantity) > 0) && !(Number(step.quantityPerKid) > 0)) {
      body.push(
        this.c(Select, {
          label: this.s("quantity"),
          value: String(this.qty),
          disabled: busy,
          options: Array.from({ length: maxQty }, (_, i) => ({ value: String(i + 1), label: String(i + 1) })),
          onChange: (v) => this.setQty(Number(v) || 1),
        }),
      );
    }

    // Full cost before the button (one line), then the subscription change in plain words.
    body.push(this.c(Separator, {}));
    body.push(this.row(this.s("chargedToday"), this.calc ? this.money(p.total, p.cur) : "…", true));
    body.push(
      this.c(TextBlock, { size: "small", subdued: true }, [
        this.t(
          this.calc
            ? `${this.s("subtotal")} ${this.money(p.lineTotal, p.cur)} · ${this.s("shipping")} ${p.shipping > 0 ? this.money(p.shipping, p.cur) : this.s("free")} · ${this.s("taxes")} ${this.money(p.taxes, p.cur)}`
            : "…",
        ),
      ]),
    );
    if (isBox) {
      body.push(
        this.c(Banner, { status: "info", title: this.s("renewalTitle") }, [this.c(TextBlock, { size: "small" }, [this.t(this.renewalText(step, p.cur))])]),
      );
    }
    if (this.error) body.push(this.c(Banner, { status: "critical" }, [this.c(TextBlock, {}, [this.t(this.error)])]));

    // Actions
    body.push(
      this.c(BlockStack, { spacing: "tight" }, [
        this.c(
          Button,
          { submit: true, loading: busy, loadingLabel: this.accepting ? this.s("adding") : this.s("updating"), disabled: !this.calc, onPress: () => this.accept() },
          [this.t(this.fill(step.acceptLabel || this.s("payNow"), p))],
        ),
        this.c(Button, { plain: true, disabled: this.accepting, onPress: () => this.decline() }, [this.t(this.fill(step.declineLabel || this.s("decline"), p))]),
      ]),
    );
    if (step.guaranteeText) {
      body.push(this.c(TextContainer, { alignment: "center" }, [this.c(TextBlock, { size: "small", subdued: true }, [this.t(this.fill(step.guaranteeText, p))])]));
    }

    const column = this.c(
      Layout,
      {
        media: [
          { viewportSize: "small", sizes: [1], maxInlineSize: 0.95 },
          { viewportSize: "medium", sizes: [1], maxInlineSize: 520 },
          { viewportSize: "large", sizes: [1], maxInlineSize: 560 },
        ],
        inlineAlignment: "center",
      },
      [this.c(BlockStack, { spacing: "loose" }, body)],
    );
    this.mount([header, column]);
  }
}
