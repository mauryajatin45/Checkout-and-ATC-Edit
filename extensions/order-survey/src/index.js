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
  en: { other: "Other", otherLabel: "Please tell us", required: "Please answer the questions marked *.", error: "Something went wrong. Please try again.", sending: "Sending…", yourCode: "Your code", useIt: "Use it at checkout on your next order.", done: "Thanks, we already have your answers.", rating: "1 = not at all, 5 = very", choose: "Choose one" },
  es: { other: "Otro", otherLabel: "Cuéntanos", required: "Responde las preguntas marcadas con *.", error: "Algo salió mal. Inténtalo de nuevo.", sending: "Enviando…", yourCode: "Tu código", useIt: "Úsalo al pagar en tu próximo pedido.", done: "Gracias, ya tenemos tus respuestas.", rating: "1 = nada, 5 = mucho", choose: "Elige una" },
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
      const r = await this.post({ action: "get", orderId: order.id });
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

  missing() {
    return (this.survey.questions || []).filter((q) => {
      if (!q.required) return false;
      const v = this.answers[q.id];
      return v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
    });
  }

  async submit() {
    if (this.sending) return;
    if (this.missing().length) {
      this.error = this.ui("required");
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
      const r = await this.post({ action: "submit", orderId: order.id, orderName: order.name, email: this.email(), answers: this.answers });
      if (!r.ok || !r.data || !r.data.ok) throw new Error((r.data && r.data.error) || "failed");
      this.done = { discountCode: r.data.discountCode || null };
    } catch (e) {
      this.error = String((e && e.message) || "").startsWith("missing") ? this.ui("required") : this.ui("error");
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
    const label = `${q.label}${q.required ? " *" : ""}`;
    if (q.type === "text") {
      const field = el("s-text-area", { label, value: this.answers[q.id] || "", rows: 2 });
      on(field, "input", (e) => this.set(q.id, String((e && e.currentTarget && e.currentTarget.value) || field.value || "")));
      on(field, "change", (e) => this.set(q.id, String((e && e.currentTarget && e.currentTarget.value) || field.value || "")));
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
      const before = selected.has(OTHER);
      if (multiple) this.set(q.id, values);
      else this.set(q.id, q.type === "rating" ? Number(values[0]) : values[0]);
      // Show / hide the "Other" text box.
      if (before !== values.includes(OTHER)) this.draw();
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

  draw() {
    const c = this.survey.copy || {};
    if (this.done) {
      const body = [el("s-heading", {}, this.done.already ? this.ui("done") : c.thanks)];
      if (this.done.discountCode) {
        body.push(
          el("s-stack", { gap: "small-200" }, [
            el("s-text", { color: "subdued" }, this.ui("yourCode")),
            el("s-box", { padding: "base", border: "base", borderRadius: "base", background: "subdued" }, [el("s-text", { type: "strong" }, this.done.discountCode)]),
            el("s-text", { type: "small", color: "subdued" }, this.ui("useIt")),
          ]),
        );
      }
      return this.mount(el("s-box", { padding: "base", border: "base", borderRadius: "base", background: "base" }, [el("s-stack", { gap: "base" }, body)]));
    }
    const head = [el("s-heading", {}, c.title)];
    if (c.intro) head.push(el("s-text", { color: "subdued" }, c.intro));
    if (c.incentive) head.push(el("s-badge", { tone: "success" }, c.incentive));
    const body = [el("s-stack", { gap: "small-200" }, head)];
    for (const q of this.survey.questions || []) body.push(this.question(q));
    if (this.error) body.push(el("s-banner", { tone: "critical" }, [el("s-text", {}, this.error)]));
    const button = el("s-button", { variant: "primary", inlineSize: "fill", loading: this.sending, disabled: this.sending }, this.sending ? this.ui("sending") : c.submitLabel);
    on(button, "click", () => this.submit());
    body.push(button);
    this.mount(el("s-box", { padding: "base", border: "base", borderRadius: "base", background: "base" }, [el("s-stack", { gap: "base" }, body)]));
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
