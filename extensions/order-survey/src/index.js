// Customer Survey — block on the Thank you page (purchase.thank-you.block.render) and the Order status page
// (customer-account.order-status.block.render).
//
// Asks the questions set in Checkout and ATC → Survey ("how did you hear about us", "what made you buy" ...),
// in English or Spanish, once per order. On submit the backend stores the answers and, when a reward is on,
// returns a one-time % off code that is shown right here. Polaris web components through the remote DOM.

const BACKENDS = [
  ["parrox-us", "https://checkoutandatc.parrox.us.terzettoo.com"],
  ["parrox", "https://checkoutandatc.parrox.terzettoo.com"],
];
const DEFAULT_BACKEND = "https://checkoutandatc.zoyava.terzettoo.com";
const OTHER = "__other__";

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
  try {
    await new Survey(api).start();
  } catch (err) {
    console.error("[Customer Survey]", err);
  }
}

const UI = {
  en: {
    other: "Other", otherLabel: "Please tell us", required: "Please pick an answer to continue.", error: "Something went wrong. Please try again.",
    sending: "Getting your code…", done: "Thanks, we already have your answers.", rating: "1 = not at all, 5 = very",
    off: (p) => `${p}% OFF`, headline: (p) => `Get ${p}% off your next order`, sub: (n) => `${n} quick taps · about 20 seconds. Your code appears right here.`,
    subOpen: (n) => `${n} short questions · about 2 minutes. Your code appears right here.`,
    minHint: (m, u) => `Please write at least ${m} ${u === "words" ? "words" : "characters"} (2–3 sentences).`,
    short: (have, m, u) => `Please write a little more: ${have} of ${m} ${u === "words" ? "words" : "characters"}.`,
    step: (i, n) => `Question ${i} of ${n}`, next: "Next", back: "Back", skip: "Skip", finish: (p) => (p ? `Get my ${p}% code` : "Send my answers"),
    left: (n) => (n === 1 ? "Last one, then your code shows up" : `${n} to go, then your code shows up`),
    codeTitle: (p) => `Your ${p}% code is ready`, copy: "Copy code", copied: "Copied", shop: (p) => `Shop now with ${p}% off`,
    valid: (d) => `Works once, on your next order${d ? `, for ${d} days` : ""}. Also on subscriptions (first box).`,
  },
  es: {
    other: "Otro", otherLabel: "Cuéntanos", required: "Elige una respuesta para seguir.", error: "Algo salió mal. Inténtalo de nuevo.",
    sending: "Generando tu código…", done: "Gracias, ya tenemos tus respuestas.", rating: "1 = nada, 5 = mucho",
    off: (p) => `${p}% DESCUENTO`, headline: (p) => `Obtén ${p}% de descuento en tu próximo pedido`, sub: (n) => `${n} toques rápidos · unos 20 segundos. Tu código aparece aquí mismo.`,
    subOpen: (n) => `${n} preguntas cortas · unos 2 minutos. Tu código aparece aquí mismo.`,
    minHint: (m, u) => `Escribe al menos ${m} ${u === "words" ? "palabras" : "caracteres"} (2 o 3 frases).`,
    short: (have, m, u) => `Escribe un poco más: ${have} de ${m} ${u === "words" ? "palabras" : "caracteres"}.`,
    step: (i, n) => `Pregunta ${i} de ${n}`, next: "Siguiente", back: "Atrás", skip: "Omitir", finish: (p) => (p ? `Obtener mi código de ${p}%` : "Enviar respuestas"),
    left: (n) => (n === 1 ? "Última, y aparece tu código" : `Faltan ${n} y aparece tu código`),
    codeTitle: (p) => `Tu código de ${p}% está listo`, copy: "Copiar código", copied: "Copiado", shop: (p) => `Comprar con ${p}% de descuento`,
    valid: (d) => `Úsalo una vez en tu próximo pedido${d ? `, durante ${d} días` : ""}. También en suscripciones (primera caja).`,
  },
};

class Survey {
  constructor(api) {
    this.api = api;
    this.shopDomain = (api.shop && (val(api.shop.myshopifyDomain) || api.shop.myshopifyDomain)) || "";
    this.backend = backendFor(this.shopDomain);
    this.isEditor = !!(api.extension && (val(api.extension.editor) || api.extension.editor));
    this.lang = this.language();
    this.survey = null;
    this.answers = {};
    this.error = null;
    this.sending = false;
    this.done = null; // { discountCode }
    this.step = 0;
    this.root = null;
  }

  language() {
    try {
      const l = val(this.api.localization && this.api.localization.language);
      return String((l && l.isoCode) || "en").toLowerCase().slice(0, 2) === "es" ? "es" : "en";
    } catch (e) {
      return "en";
    }
  }

  ui(key) {
    return (UI[this.lang] || UI.en)[key];
  }

  order() {
    const oc = val(this.api.orderConfirmation);
    if (oc && oc.order) return { id: numericId(oc.order.id), name: oc.number ? String(oc.number) : "" };
    const o = val(this.api.order);
    if (o && o.id) return { id: numericId(o.id), name: o.name || "" };
    return { id: "", name: "" };
  }

  email() {
    try {
      const bi = this.api.buyerIdentity;
      return (bi && val(bi.email)) || "";
    } catch (e) {
      return "";
    }
  }

  async post(payload) {
    let token = "";
    try {
      token = await this.api.sessionToken.get();
    } catch (e) {}
    const res = await fetch(`${this.backend}/api/survey`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ shop: this.shopDomain, language: this.lang, ...payload }),
    });
    return { ok: res.ok, data: await res.json().catch(() => ({})) };
  }

  async start() {
    const order = this.order();
    let data = null;
    try {
      // checkoutToken: links answers already given on the post-purchase page to this order (then shown as answered).
      let checkoutToken = "";
      try {
        checkoutToken = String(val(this.api.checkoutToken) || "");
      } catch (e) {}
      const r = await this.post({ action: "get", orderId: order.id, checkoutToken });
      data = r.data;
    } catch (e) {}
    this.survey = data && data.survey;
    if (!this.survey) {
      if (this.isEditor) this.mount(el("s-banner", { tone: "info", heading: "Customer Survey" }, [el("s-text", {}, "Turn the survey on in Checkout and ATC → Survey to show it here.")]));
      return;
    }
    if (this.survey.answered) this.done = { discountCode: this.survey.answered.discountCode, already: true };
    this.draw();
  }

  set(qid, value) {
    this.answers[qid] = value;
  }

  /** Length of a text answer in the question's unit. */
  length(q) {
    const t = String(this.answers[q.id] || "").trim();
    if (!t) return 0;
    return q.minUnit === "words" ? t.split(/\s+/).filter(Boolean).length : t.length;
  }

  /** A text answer that was started but is under the minimum (empty optional answers can still be skipped). */
  tooShort(q) {
    if (!q || q.type !== "text" || !q.minLength) return false;
    const n = this.length(q);
    return (n > 0 || q.required) && n < q.minLength;
  }

  shortMessage(q) {
    return this.ui("short")(this.length(q), q.minLength, q.minUnit);
  }

  missing() {
    return (this.survey.questions || []).filter((q) => {
      if (!q.required) return false;
      const v = this.answers[q.id];
      return v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
    });
  }

  async submit() {
    if (this.sending) return;
    const missing = this.missing();
    if (missing.length) {
      this.error = this.ui("required");
      this.step = Math.max(0, this.questions().indexOf(missing[0]));
      return this.draw();
    }
    const short = this.questions().find((q) => this.tooShort(q));
    if (short) {
      this.error = this.shortMessage(short);
      this.step = Math.max(0, this.questions().indexOf(short));
      return this.draw();
    }
    if (this.isEditor) {
      this.done = { discountCode: this.survey.discountPercent ? "THANKS-PREVIEW" : null };
      return this.draw();
    }
    this.sending = true;
    this.error = null;
    this.draw();
    const order = this.order();
    try {
      const r = await this.post({ action: "submit", v: 2, orderId: order.id, orderName: order.name, email: this.email(), answers: this.answers });
      if (!r.ok || !r.data || !r.data.ok) throw new Error((r.data && r.data.error) || "failed");
      this.done = { discountCode: r.data.discountCode || null };
    } catch (e) {
      const m = String((e && e.message) || "");
      const q = m.startsWith("short:") ? this.questions().find((x) => `short:${x.id}` === m) : null;
      this.error = q ? this.shortMessage(q) : m.startsWith("missing") ? this.ui("required") : this.ui("error");
      if (q) this.step = Math.max(0, this.questions().indexOf(q));
    }
    this.sending = false;
    this.draw();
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

  question(q) {
    const label = q.label;
    if (q.type === "text") {
      const field = el("s-text-area", {
        label,
        value: this.answers[q.id] || "",
        rows: q.minLength ? 4 : 3,
        details: q.minLength ? this.ui("minHint")(q.minLength, q.minUnit) : undefined,
      });
      const save = (e) => this.set(q.id, String((e && e.currentTarget && e.currentTarget.value) || field.value || ""));
      on(field, "input", save);
      on(field, "change", save);
      return field;
    }
    const multiple = q.type === "multi";
    const options =
      q.type === "rating"
        ? [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) }))
        : q.options.map((o, i) => ({ value: String(i), label: o }));
    if (q.type !== "rating" && q.allowOther) options.push({ value: OTHER, label: this.ui("other") });
    const current = this.answers[q.id];
    const selected = new Set((Array.isArray(current) ? current : current !== undefined ? [current] : []).map(String));
    const list = el(
      "s-choice-list",
      { label, name: q.id, multiple, values: [...selected], details: q.type === "rating" ? this.ui("rating") : undefined },
      options.map((o) => el("s-choice", { value: o.value, selected: selected.has(o.value) }, o.label)),
    );
    on(list, "change", (e) => {
      const t = (e && e.currentTarget) || list;
      const values = (t.values || []).map(String);
      if (multiple) this.set(q.id, values);
      else this.set(q.id, q.type === "rating" ? Number(values[0]) : values[0]);
      this.error = null;
      // One-tap questions move on by themselves; "Other" opens its text box instead.
      if (!multiple && values[0] !== undefined && values[0] !== OTHER && !this.isLast()) return this.go(1);
      this.draw();
    });
    const parts = [list];
    if (selected.has(OTHER)) {
      const other = el("s-text-field", { label: this.ui("otherLabel"), value: this.answers[`${q.id}__other`] || "" });
      const save = (e) => this.set(`${q.id}__other`, String((e && e.currentTarget && e.currentTarget.value) || other.value || ""));
      on(other, "input", save);
      on(other, "change", save);
      parts.push(other);
    }
    return el("s-stack", { gap: "small-200" }, parts);
  }

  questions() {
    return this.survey.questions || [];
  }

  isLast() {
    return this.step >= this.questions().length - 1;
  }

  answered(q) {
    const v = this.answers[q.id];
    return !(v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length));
  }

  go(delta) {
    const q = this.questions()[this.step];
    if (delta > 0 && q && q.required && !this.answered(q)) {
      this.error = this.ui("required");
      return this.draw();
    }
    if (delta > 0 && this.tooShort(q)) {
      this.error = this.shortMessage(q);
      return this.draw();
    }
    this.error = null;
    this.step = Math.max(0, Math.min(this.questions().length - 1, this.step + delta));
    this.draw();
  }

  card(children) {
    return el("s-box", { padding: "base", border: "base", borderRadius: "large", background: "base" }, [el("s-stack", { gap: "base" }, children)]);
  }

  storefront() {
    try {
      const u = val(this.api.shop && this.api.shop.storefrontUrl);
      return String(u || "").replace(/\/+$/, "");
    } catch (e) {
      return "";
    }
  }

  drawDone() {
    const c = this.survey.copy || {};
    const pct = this.survey.discountPercent || 0;
    const code = this.done.discountCode;
    if (!code) return this.mount(this.card([el("s-heading", {}, this.done.already ? this.ui("done") : c.thanks)]));
    const parts = [
      el("s-stack", { direction: "inline", gap: "small-200", alignItems: "center" }, [el("s-badge", { tone: "success" }, this.ui("off")(pct))]),
      el("s-heading", {}, this.ui("codeTitle")(pct)),
      el("s-box", { padding: "base", border: "base", borderRadius: "base", background: "subdued" }, [
        el("s-stack", { direction: "inline", gap: "base", alignItems: "center", justifyContent: "space-between" }, [
          el("s-text", { type: "strong" }, code),
          el("s-button", { variant: "secondary", command: "--copy", commandFor: "zv-survey-code" }, this.ui("copy")),
        ]),
      ]),
      el("s-clipboard-item", { id: "zv-survey-code", text: code }),
    ];
    const shop = this.storefront();
    if (shop) parts.push(el("s-button", { variant: "primary", inlineSize: "fill", href: `${shop}/discount/${encodeURIComponent(code)}` }, this.ui("shop")(pct)));
    parts.push(el("s-text", { type: "small", color: "subdued" }, this.ui("valid")(this.survey.discountDays || 0)));
    if (!this.done.already && c.thanks) parts.push(el("s-text", { color: "subdued" }, c.thanks));
    this.mount(this.card(parts));
  }

  draw() {
    if (this.done) return this.drawDone();
    const c = this.survey.copy || {};
    const qs = this.questions();
    const n = qs.length;
    const pct = this.survey.discountPercent || 0;
    const q = qs[this.step];

    // Header: the reward first, big and clear.
    const head = [];
    if (pct) {
      head.push(el("s-stack", { direction: "inline", gap: "small-200", alignItems: "center" }, [el("s-badge", { tone: "success" }, this.ui("off")(pct))]));
      head.push(el("s-heading", {}, this.ui("headline")(pct)));
      head.push(el("s-text", { color: "subdued" }, qs.some((x) => x.type === "text") ? this.ui("subOpen")(n) : this.ui("sub")(n)));
    } else {
      head.push(el("s-heading", {}, c.title));
      if (c.intro) head.push(el("s-text", { color: "subdued" }, c.intro));
    }
    const body = [el("s-stack", { gap: "small-200" }, head), el("s-divider", {})];

    // One question at a time.
    body.push(
      el("s-stack", { direction: "inline", gap: "base", justifyContent: "space-between", alignItems: "center" }, [
        el("s-text", { type: "small", color: "subdued" }, this.ui("step")(this.step + 1, n)),
        pct && n - this.step - 1 > 0 ? el("s-text", { type: "small", color: "subdued" }, this.ui("left")(n - this.step - 1)) : null,
      ]),
    );
    if (q) body.push(this.question(q));
    if (this.error) body.push(el("s-banner", { tone: "critical" }, [el("s-text", {}, this.error)]));

    // Controls
    const controls = [];
    if (this.step > 0) {
      const back = el("s-button", { variant: "secondary" }, this.ui("back"));
      on(back, "click", () => this.go(-1));
      controls.push(back);
    }
    if (this.isLast()) {
      const send = el("s-button", { variant: "primary", loading: this.sending, disabled: this.sending }, this.sending ? this.ui("sending") : this.ui("finish")(pct));
      on(send, "click", () => this.submit());
      controls.push(send);
    } else {
      const needsNext = q && (q.type === "multi" || q.type === "text" || this.answers[q.id] === OTHER || !q.required);
      if (needsNext) {
        const next = el("s-button", { variant: q && !q.required && !this.answered(q) ? "secondary" : "primary" }, q && !q.required && !this.answered(q) ? this.ui("skip") : this.ui("next"));
        on(next, "click", () => this.go(1));
        controls.push(next);
      } else if (q && this.answered(q)) {
        const next = el("s-button", { variant: "primary" }, this.ui("next"));
        on(next, "click", () => this.go(1));
        controls.push(next);
      }
    }
    if (controls.length) body.push(el("s-stack", { direction: "inline", gap: "base", justifyContent: "end" }, controls));
    this.mount(this.card(body));
  }
}

// ─── tiny DOM helpers (remote DOM: set both attribute and property) ─────────

function el(tag, props = {}, children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    const attr = k.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
    try {
      node.setAttribute(attr, v === true ? "" : Array.isArray(v) ? v.join(",") : String(v));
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

function on(node, type, fn) {
  try {
    node.addEventListener(type, fn);
  } catch (e) {
    try {
      node[`on${type}`] = fn;
    } catch (e2) {}
  }
}
