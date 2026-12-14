// Thank You Offer — block on Shopify's Thank you page (purchase.thank-you.block.render).
//
// The order is already complete here, so nothing can be added to it. Each product gets a "Buy now" button that
// opens a NEW checkout (cart permalink) with the product, quantity, the buyer's email/address and the offer's
// discount code filled in; Shop Pay buyers confirm in one tap. The offer itself is configured in the app
// (Checkout and ATC → Thank You Page) and fetched from our backend; prices are read live from the Storefront API.
// Uses Polaris web components through the remote DOM (`document`), like the other extensions in this app.

const BACKENDS = [
  ["parrox-us", "https://checkoutandatc.parrox.us.terzettoo.com"],
  ["parrox", "https://checkoutandatc.parrox.terzettoo.com"],
];
const DEFAULT_BACKEND = "https://checkoutandatc.zoyava.terzettoo.com";

function backendFor(domain) {
  const d = String(domain || "").toLowerCase();
  for (const [needle, url] of BACKENDS) if (d.includes(needle)) return url;
  return DEFAULT_BACKEND;
}

const val = (s) => (s && typeof s === "object" && "value" in s ? s.value : s);
const numericId = (gid) => String(gid || "").split("/").pop().split("?")[0];

export default async function () {
  const api = globalThis.shopify;
  if (!api || typeof document === "undefined") return;
  const offer = new ThankYouOffer(api);
  try {
    await offer.start();
  } catch (err) {
    console.error("[Thank You Offer]", err);
  }
}

class ThankYouOffer {
  constructor(api) {
    this.api = api;
    this.shopDomain = (api.shop && (val(api.shop.myshopifyDomain) || api.shop.myshopifyDomain)) || "";
    this.backend = backendFor(this.shopDomain);
    const sf = (api.shop && (val(api.shop.storefrontUrl) || api.shop.storefrontUrl)) || `https://${this.shopDomain}`;
    this.storefront = String(sf).replace(/\/$/, "");
    this.isEditor = !!(api.extension && (val(api.extension.editor) || api.extension.editor));
    this.campaign = null;
    this.threeMonth = null; // ZOY-PP-001 3-month box for buyers the post-purchase page couldn't reach
    this.items = [];
    this.qty = {};
    this.root = null;
    this.timerNode = null;
    this.deadline = 0;
    this.timer = null;
  }

  // ─── data ─────────────────────────────────────────────────────────────────

  orderRef() {
    const oc = val(this.api.orderConfirmation) || {};
    return numericId(oc.order && oc.order.id) || String(oc.number || "");
  }

  orderProductIds() {
    const lines = val(this.api.lines) || [];
    const ids = new Set();
    for (const l of lines) {
      const pid = l && l.merchandise && l.merchandise.product && l.merchandise.product.id;
      if (pid) ids.add(numericId(pid));
    }
    return [...ids];
  }

  async post(path, payload, keepalive) {
    let token = "";
    try {
      token = await this.api.sessionToken.get();
    } catch (e) {}
    return fetch(`${this.backend}${path}`, {
      method: "POST",
      keepalive: !!keepalive,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ shop: this.shopDomain, ...payload }),
    });
  }

  track(type, item) {
    if (!this.campaign || this.isEditor) return;
    this.post(
      "/api/thank-you/event",
      { campaignId: this.campaign.id, itemId: item ? item.id : null, type, referenceId: this.orderRef(), quantity: item ? this.qty[item.id] : null },
      true,
    ).catch(() => {});
  }

  /** Live price / availability / image from the Storefront API, in the buyer's country when known. */
  async livePrices(variantIds) {
    if (typeof this.api.query !== "function" || !variantIds.length) return {};
    const country = (() => {
      try {
        const c = val(this.api.localization && this.api.localization.country);
        return (c && c.isoCode) || null;
      } catch (e) {
        return null;
      }
    })();
    const q = `query TyVariants($ids: [ID!]!${country ? ", $country: CountryCode" : ""}) ${country ? "@inContext(country: $country)" : ""} {
      nodes(ids: $ids) {
        ... on ProductVariant { id availableForSale price { amount currencyCode } compareAtPrice { amount } image { url }
          product { featuredImage { url } rating: metafield(namespace: "reviews", key: "rating") { value } ratingCount: metafield(namespace: "reviews", key: "rating_count") { value } } }
      }
    }`;
    try {
      const res = await this.api.query(q, {
        variables: { ids: variantIds.map((id) => `gid://shopify/ProductVariant/${id}`), ...(country ? { country } : {}) },
      });
      const out = {};
      for (const n of (res && res.data && res.data.nodes) || []) {
        if (!n || !n.id) continue;
        out[numericId(n.id)] = {
          available: n.availableForSale !== false,
          price: Number(n.price && n.price.amount),
          currency: (n.price && n.price.currencyCode) || "USD",
          compareAt: Number(n.compareAtPrice && n.compareAtPrice.amount) || 0,
          image: (n.image && n.image.url) || (n.product && n.product.featuredImage && n.product.featuredImage.url) || "",
          rating: parseRating(n.product && n.product.rating && n.product.rating.value),
          ratingCount: Number(n.product && n.product.ratingCount && n.product.ratingCount.value) || 0,
        };
      }
      return out;
    } catch (e) {
      return {};
    }
  }

  checkoutToken() {
    try {
      return String(val(this.api.checkoutToken) || "");
    } catch (e) {
      return "";
    }
  }

  /** ZOY-PP-001 groups A/B: the 3-month box for buyers who didn't get the post-purchase page (Apple Pay, Google Pay ...). */
  async loadThreeMonth() {
    if (this.isEditor) return;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await this.post("/api/thank-you/three-month", { orderId: this.orderRef(), checkoutToken: this.checkoutToken() });
        const data = res.ok ? await res.json() : null;
        if (data && data.card) {
          this.threeMonth = data.card;
          return;
        }
        if (!data || !data.retry) return;
      } catch (e) {
        return;
      }
      await new Promise((r) => setTimeout(r, 2500));
    }
  }

  async start() {
    let data = null;
    const [, res] = await Promise.all([
      this.loadThreeMonth(),
      this.post("/api/thank-you/offer", { orderId: this.orderRef(), productIds: this.orderProductIds() }).catch(() => null),
    ]);
    try {
      if (res && res.ok) data = await res.json();
    } catch (e) {}
    this.campaign = data && data.campaign;

    if (!this.campaign) {
      if (this.threeMonth) return this.draw();
      if (this.isEditor) this.drawPlaceholder("No live offer matches this preview. Create one in Checkout and ATC → Thank You Page.");
      return;
    }

    const owned = new Set(this.orderProductIds());
    const candidates = this.campaign.items.filter((it) => !(it.skipIfInOrder && owned.has(String(it.productId))));
    const live = await this.livePrices(candidates.map((it) => String(it.variantId)));
    const pct = Number(this.campaign.discountPercent) || 0;

    this.items = candidates
      .map((it) => {
        const l = live[String(it.variantId)];
        if (l && !l.available) return null;
        const base = l && Number.isFinite(l.price) ? l.price : Number(it.price) || 0;
        const unit = Math.round(base * (1 - pct / 100) * 100) / 100;
        // The crossed-out price set in the app wins; otherwise the product's compare-at price (or the pre-discount price).
        const compare = Number(it.compareAtPrice) > 0 ? Number(it.compareAtPrice) : Math.max((l && l.compareAt) || 0, pct > 0 ? base : 0);
        return {
          ...it,
          unit,
          compare,
          currency: (l && l.currency) || "USD",
          image: it.imageUrl || (l && l.image) || "",
          rating: (l && l.rating) || 0,
          ratingCount: (l && l.ratingCount) || 0,
        };
      })
      .filter(Boolean)
      // One focused offer converts better than a list: products are a fallback order, show the first eligible one.
      .slice(0, 1);
    if (!this.items.length) {
      this.campaign = null;
      if (this.threeMonth) return this.draw();
      if (this.isEditor) this.drawPlaceholder("The offer's products are sold out or already in this order.");
      return;
    }
    for (const it of this.items) this.qty[it.id] = 1;

    await this.startTimer();
    if (this.deadline && Date.now() >= this.deadline) {
      // The offer really ends when the timer says so (no resetting clocks).
      this.campaign = null;
      if (this.threeMonth) return this.draw();
      if (this.isEditor) this.drawPlaceholder(this.t("ended"));
      return;
    }
    this.draw();
    this.track("view");
  }

  async startTimer() {
    const minutes = Number(this.campaign.timerMinutes) || 0;
    if (!minutes) return;
    if (this.isEditor) {
      // The checkout editor reuses one sample order: always preview a fresh countdown there.
      this.deadline = Date.now() + minutes * 60000;
      this.timer = setInterval(() => this.tick(), 1000);
      return;
    }
    const key = `ty_deadline_${this.campaign.id}_${this.orderRef()}`;
    let saved = 0;
    try {
      saved = Number(await this.api.storage.read(key)) || 0;
    } catch (e) {}
    this.deadline = saved > Date.now() - 86400000 && saved ? saved : Date.now() + minutes * 60000;
    if (!saved) {
      try {
        await this.api.storage.write(key, String(this.deadline));
      } catch (e) {}
    }
    this.timer = setInterval(() => this.tick(), 1000);
  }

  timeLeft() {
    const ms = Math.max(0, this.deadline - Date.now());
    const m = Math.floor(ms / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  tick() {
    if (this.timerNode) setText(this.timerNode, this.timeLeft());
    if (Date.now() >= this.deadline && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      // Time is up: remove the offer so the countdown means what it says.
      if (this.root && !this.isEditor) {
        this.campaign = null;
        if (this.threeMonth) this.draw();
        else {
          try {
            document.body.removeChild(this.root);
          } catch (e) {}
          this.root = null;
        }
      }
    }
  }

  // ─── helpers ──────────────────────────────────────────────────────────────

  lang() {
    try {
      const l = val(this.api.localization && this.api.localization.language);
      return String((l && l.isoCode) || "en").toLowerCase().slice(0, 2);
    } catch (e) {
      return "en";
    }
  }

  t(key, n) {
    const es = this.lang() === "es";
    const S = {
      endsIn: es ? "Termina en" : "Ends in",
      qty: es ? "Cant." : "Qty",
      save: es ? "Ahorras" : "You save",
      reviews: es ? `${n} reseñas` : `${n} reviews`,
      ended: es ? "Esta oferta ha terminado." : "This offer has ended.",
      buy: es ? "Comprar ahora · {price}" : "Buy now · {price}",
      plusShipping: es ? "+ envío" : "+ shipping",
    };
    return S[key];
  }

  money(amount, currency) {
    try {
      if (this.api.i18n && typeof this.api.i18n.formatCurrency === "function") {
        return this.api.i18n.formatCurrency(amount, { currency });
      }
    } catch (e) {}
    try {
      return new Intl.NumberFormat("en-US", { style: "currency", currency: currency || "USD" }).format(amount);
    } catch (e) {
      return `$${Number(amount).toFixed(2)}`;
    }
  }

  fill(text, item) {
    const first = item || this.items[0];
    const off = first && first.compare > first.unit ? (1 - first.unit / first.compare) * 100 : Number(this.campaign.discountPercent) || 0;
    let out = String(text || "");
    // No real saving on this product: drop "at {percent}% off"-style phrases instead of showing "0% off".
    if (Math.round(off) < 1) out = out.replace(/\s*(?:[—–-]\s*)?(?:at|for|with)?\s*\{percent\}%\s*(?:off)?/gi, "");
    return out
      .replace(/\{product\}/g, (first && first.productTitle) || "")
      .replace(/\{percent\}/g, String(Math.round(off)))
      .replace(/\{price\}/g, first ? this.money(first.unit * (this.qty[first.id] || 1), first.currency) : "");
  }

  threeMonthUrl() {
    const c = this.threeMonth;
    const params = [];
    const add = (k, v) => {
      if (v !== undefined && v !== null && String(v).trim() !== "") params.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
    };
    add("discount", c.code);
    add("attributes[_zv_3mo]", c.token);
    add("attributes[_zv_3mo_from_order]", this.orderRef());
    this.prefill(add);
    return `${this.storefront}/cart/${c.variantId}:${c.quantity}?${params.join("&")}`;
  }

  /** The buyer's email and shipping address, so the new checkout is one tap (when Shopify shares them). */
  prefill(add) {
    try {
      const bi = this.api.buyerIdentity;
      const email = bi && (val(bi.email) || "");
      add("checkout[email]", email);
    } catch (e) {}
    try {
      const a = val(this.api.shippingAddress);
      if (a) {
        add("checkout[shipping_address][first_name]", a.firstName);
        add("checkout[shipping_address][last_name]", a.lastName);
        add("checkout[shipping_address][address1]", a.address1);
        add("checkout[shipping_address][address2]", a.address2);
        add("checkout[shipping_address][city]", a.city);
        add("checkout[shipping_address][province]", a.provinceCode);
        add("checkout[shipping_address][zip]", a.zip);
        add("checkout[shipping_address][country]", a.countryCode);
        add("checkout[shipping_address][phone]", a.phone);
      }
    } catch (e) {}
  }

  buyUrl(item) {
    const q = this.qty[item.id] || 1;
    const params = [];
    const add = (k, v) => {
      if (v !== undefined && v !== null && String(v).trim() !== "") params.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
    };
    add("discount", this.campaign.discountCode);
    add("attributes[_ty_offer]", this.campaign.id);
    add("attributes[_ty_from_order]", this.orderRef());
    // Signed by our backend for this order: lets the add-on price through the checkout's add-on guard.
    add("attributes[_ty_sig]", this.campaign.tySig);
    // Prefill the new checkout with what the buyer just entered (only when Shopify shares it with the app).
    try {
      const bi = this.api.buyerIdentity;
      const email = bi && (val(bi.email) || "");
      add("checkout[email]", email);
    } catch (e) {}
    try {
      const a = val(this.api.shippingAddress);
      if (a) {
        add("checkout[shipping_address][first_name]", a.firstName);
        add("checkout[shipping_address][last_name]", a.lastName);
        add("checkout[shipping_address][address1]", a.address1);
        add("checkout[shipping_address][address2]", a.address2);
        add("checkout[shipping_address][city]", a.city);
        add("checkout[shipping_address][province]", a.provinceCode);
        add("checkout[shipping_address][zip]", a.zip);
        add("checkout[shipping_address][country]", a.countryCode);
        add("checkout[shipping_address][phone]", a.phone);
      }
    } catch (e) {}
    return `${this.storefront}/cart/${item.variantId}:${q}${params.length ? `?${params.join("&")}` : ""}`;
  }

  // ─── view ─────────────────────────────────────────────────────────────────

  mount(node) {
    if (this.root) {
      try {
        document.body.removeChild(this.root);
      } catch (e) {}
    }
    this.root = node;
    document.body.appendChild(node);
  }

  drawPlaceholder(message) {
    this.mount(el("s-banner", { tone: "info", heading: "Thank You Offer" }, [el("s-text", {}, message)]));
  }

  itemRow(item) {
    const qty = this.qty[item.id] || 1;
    const off = item.compare > item.unit ? Math.round((1 - item.unit / item.compare) * 100) : 0;

    const prices = [];
    if (item.compare > item.unit + 0.009) prices.push(el("s-text", { type: "redundant", color: "subdued" }, this.money(item.compare * qty, item.currency)));
    prices.push(el("s-text", { type: "strong" }, this.money(item.unit * qty, item.currency)));
    // It's a new order: shipping is added at checkout. Say so next to the price.
    if (item.showShippingNote) prices.push(el("s-text", { type: "small", color: "subdued" }, this.t("plusShipping")));
    if (off >= 1) prices.push(el("s-badge", { tone: "critical" }, `${off}% OFF`));

    const infoParts = [el("s-text", { type: "strong" }, item.productTitle)];
    if (item.rating >= 4 && item.ratingCount >= 10) {
      infoParts.push(el("s-text", { type: "small", color: "subdued" }, `${stars(item.rating)} ${item.rating.toFixed(1)} · ${this.t("reviews", item.ratingCount)}`));
    }
    infoParts.push(el("s-stack", { direction: "inline", gap: "small-200", alignItems: "center" }, prices));
    const saved = (item.compare - item.unit) * qty;
    if (saved > 0.009) infoParts.push(el("s-text", { type: "small", tone: "success" }, `${this.t("save")} ${this.money(saved, item.currency)}`));
    const info = el("s-stack", { gap: "small-200" }, infoParts);
    const top = item.image
      ? el("s-grid", { gridTemplateColumns: "80px 1fr", gap: "base", alignItems: "center" }, [
          el("s-image", { src: item.image, alt: item.productTitle, aspectRatio: "1", objectFit: "contain", borderRadius: "base", inlineSize: "fill" }),
          info,
        ])
      : info;

    const button = el("s-button", { variant: "primary", href: this.buyUrl(item), inlineSize: "fill" }, this.fill(this.campaign.buttonLabel || this.t("buy"), item));
    on(button, "click", () => this.track("click", item));

    let actions = button;
    const maxQ = Math.max(1, Number(item.maxQuantity) || 1);
    if (maxQ > 1) {
      const opts = Array.from({ length: maxQ }, (_, i) => el("s-option", { value: String(i + 1), selected: i + 1 === qty }, String(i + 1)));
      const select = el("s-select", { label: this.t("qty"), value: String(qty) }, opts);
      on(select, "change", (e) => {
        const v = Number((e && e.currentTarget && e.currentTarget.value) || select.value) || 1;
        this.qty[item.id] = Math.min(maxQ, Math.max(1, v));
        this.draw();
      });
      actions = el("s-grid", { gridTemplateColumns: "88px 1fr", gap: "base", alignItems: "end" }, [select, button]);
    }
    return el("s-stack", { gap: "base" }, [top, actions]);
  }

  /** ZOY-PP-001 3-month box for wallet buyers: hook first, price per bag at the bottom, plan terms under the button. */
  threeMonthCard() {
    const c = this.threeMonth;
    const es = this.lang() === "es";
    const m = (n) => this.money(n, "USD");
    const off = c.regularPrice > c.unitPrice ? Math.round((1 - c.unitPrice / c.regularPrice) * 100) : 0;
    const units = 3 * c.kids;
    const date = new Date(Date.now() + 84 * 86400000);
    let when;
    try {
      when = date.toLocaleDateString(es ? "es-US" : "en-US", { month: "long", day: "numeric", year: "numeric" });
    } catch (e) {
      when = date.toISOString().slice(0, 10);
    }
    const T = es
      ? {
          badge: "SOLO PARA TU PEDIDO",
          hook: "Que la rutina de tus hijos no se detenga en el primer mes.",
          hookSub: "Los hábitos nuevos tardan unos meses en quedarse. Si se acaba la primera bolsa, se empieza de cero.",
          pills: ["3 meses de su gomita diaria"],
          promise: "Llévate los meses 2 y 3 ahora, al precio más bajo que ofrecemos.",
          summary: "Tu mejora",
          line: `${c.quantity} bolsas más (meses 2 y 3)`,
          perBag: "Precio por bolsa",
          ship: "Envío",
          shipVal: "Se calcula al pagar",
          due: "Total",
          button: `Sí, asegurar ${m(c.unitPrice)} por bolsa »`,
          small: "Abre un pago rápido con tus datos ya completados. Se envía aparte del pedido de hoy. El precio vence en 7 días.",
          planTitle: "Tu plan de 3 meses incluye",
          plan: [
            `${c.quantity} bolsas más ahora. Los meses 2 y 3 quedan cubiertos.`,
            `Luego una caja de 3 meses: ${units} bolsas a ${m(c.unitPrice)} por bolsa cada 3 meses, la primera alrededor del ${when}.`,
            "Cámbiala, sáltala o cancélala cuando quieras desde tu cuenta.",
            "Garantía de devolución de 60 días.",
          ],
          proof: "★★★★★ 4.9/5 de más de 100,000 reseñas",
        }
      : {
          badge: "ONLY FOR YOUR ORDER",
          hook: "Don't let your kids' routine stop at month one.",
          hookSub: "New habits take a few months to stick. Running out after the first bag means starting over.",
          pills: ["3 months of their daily gummy"],
          promise: "Get months 2 and 3 now, at the lowest price we offer.",
          summary: "Your upgrade",
          line: `${c.quantity} more bags (months 2 & 3)`,
          perBag: "Price per bag",
          ship: "Shipping",
          shipVal: "Calculated at checkout",
          due: "Total",
          button: `Yes, lock in ${m(c.unitPrice)} a bag »`,
          small: "Opens a quick checkout with your details filled in. Ships separately from today's order. This price ends in 7 days.",
          planTitle: "Your 3-month plan includes",
          plan: [
            `${c.quantity} more bags now. Months 2 and 3 are covered.`,
            `Then a 3-month box: ${units} bags at ${m(c.unitPrice)} a bag every 3 months, first one around ${when}.`,
            "Change, skip or cancel anytime from your account.",
            "60-day money-back guarantee.",
          ],
          proof: "★★★★★ 4.9/5 from 100,000+ reviews",
        };
    const row = (label, value, strong) =>
      el("s-stack", { direction: "inline", justifyContent: "space-between", alignItems: "center", gap: "base" }, [
        el("s-text", strong ? { type: "strong" } : { color: "subdued" }, label),
        typeof value === "string" ? el("s-text", strong ? { type: "strong" } : {}, value) : value,
      ]);
    const perBag = el("s-stack", { direction: "inline", gap: "small-200", alignItems: "center" }, [
      c.regularPrice > c.unitPrice + 0.009 ? el("s-text", { type: "redundant", color: "subdued" }, m(c.regularPrice)) : null,
      el("s-text", { type: "strong" }, m(c.unitPrice)),
    ]);
    const summary = el("s-box", { padding: "base", border: "base", borderRadius: "base" }, [
      el("s-stack", { gap: "small-200" }, [
        el("s-text", { type: "strong" }, T.summary),
        el("s-text", {}, T.line),
        row(T.perBag, perBag),
        row(T.ship, T.shipVal),
        el("s-divider"),
        row(T.due, m(c.total), true),
      ]),
    ]);
    const button = el("s-button", { variant: "primary", href: this.threeMonthUrl(), inlineSize: "fill" }, T.button);
    on(button, "click", () => {
      this.post("/api/thank-you/three-month", { action: "click", token: c.token }, true).catch(() => {});
    });
    const body = [
      el("s-badge", { tone: "warning" }, T.badge),
      el("s-heading", {}, T.hook),
      el("s-text", { color: "subdued" }, T.hookSub),
      el("s-stack", { direction: "inline", gap: "small-200" }, T.pills.filter((x) => !/\b0%/.test(x)).map((x) => el("s-badge", { tone: "success" }, x))),
      el("s-image", { src: `${this.backend}/pp/offer-${es ? "es" : "en"}.jpg`, alt: T.line, aspectRatio: "1.17", objectFit: "cover", borderRadius: "base", inlineSize: "fill" }),
      el("s-text", {}, T.promise),
      el("s-text", { type: "small", tone: "warning" }, T.proof),
      summary,
      button,
      el("s-text", { type: "small", color: "subdued" }, T.small),
      el("s-stack", { gap: "small-300" }, [el("s-text", { type: "strong" }, T.planTitle), ...T.plan.map((x) => el("s-text", {}, `✓ ${x}`))]),
    ];
    return el("s-box", { padding: "base", border: "base", borderRadius: "base", background: "base" }, [el("s-stack", { gap: "base" }, body)]);
  }

  draw() {
    const c = this.campaign;
    if (!c) {
      if (this.threeMonth) this.mount(this.threeMonthCard());
      return;
    }
    const head = [];
    const badgeAndTimer = [];
    if (c.badgeText) badgeAndTimer.push(el("s-badge", { tone: "critical" }, this.fill(c.badgeText)));
    if (this.deadline && Date.now() < this.deadline) {
      this.timerNode = el("s-text", { type: "strong", tone: "critical" }, this.timeLeft());
      badgeAndTimer.push(el("s-stack", { direction: "inline", gap: "small-300", alignItems: "center" }, [el("s-text", { color: "subdued" }, this.t("endsIn")), this.timerNode]));
    } else {
      this.timerNode = null;
    }
    if (badgeAndTimer.length) {
      head.push(el("s-stack", { direction: "inline", justifyContent: "space-between", alignItems: "center", gap: "base" }, badgeAndTimer));
    }
    if (c.headline) head.push(el("s-heading", {}, this.fill(c.headline)));
    if (c.subheadline) head.push(el("s-text", { color: "subdued" }, this.fill(c.subheadline)));

    const body = [el("s-stack", { gap: "small-200" }, head)];
    this.items.forEach((it, i) => {
      if (i > 0) body.push(el("s-divider"));
      body.push(this.itemRow(it));
    });
    if (c.smallPrint) body.push(el("s-text", { type: "small", color: "subdued" }, this.fill(c.smallPrint)));

    const offerBox = el("s-box", { padding: "base", border: "base", borderRadius: "base", background: "base" }, [el("s-stack", { gap: "base" }, body)]);
    // The 3-month box comes first: it's the bigger decision, and the adult offer still sits right under it.
    this.mount(this.threeMonth ? el("s-stack", { gap: "base" }, [this.threeMonthCard(), offerBox]) : offerBox);
  }
}

// ─── tiny DOM helpers (remote DOM: set both attribute and property) ─────────

function el(tag, props = {}, children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    const attr = k.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
    try {
      node.setAttribute(attr, v === true ? "" : String(v));
    } catch (e) {}
    try {
      node[k] = v;
    } catch (e) {}
  }
  if (children !== undefined && children !== null) {
    const list = Array.isArray(children) ? children : [children];
    for (const c of list) {
      if (c === null || c === undefined || c === false) continue;
      node.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
    }
  }
  return node;
}

function parseRating(raw) {
  if (!raw) return 0;
  try {
    const v = JSON.parse(raw);
    return Number(v && v.value) || 0;
  } catch (e) {
    return Number(raw) || 0;
  }
}

function stars(r) {
  const full = Math.round(r);
  return "★★★★★".slice(0, full) + "☆☆☆☆☆".slice(0, 5 - full);
}

function setText(node, text) {
  while (node.firstChild) node.removeChild(node.firstChild);
  node.appendChild(document.createTextNode(String(text)));
}

function on(node, type, fn) {
  try {
    node.addEventListener(type, fn);
  } catch (e) {
    try {
      node[`on${type}`] = fn;
    } catch (e2) {}
  }
}
