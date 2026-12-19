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
  Checkbox,
  Radio,
  TextField,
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
/** Designed graphics (public/pp on our server): the UI kit has no custom colours or fonts, so brand visuals are images. */
const ART = (inputData, name, lang) => `${backendFor(inputData.shop && inputData.shop.domain)}/pp/${name}-${lang}.${name.startsWith("celebrate") ? "gif" : "jpg"}`;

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
    // Hook-first 3-month page
    addTitle: "Add to today's box",
    oneTime: "One-time purchase, not a subscription.",
    continueNo: "No thanks, continue",
    oneTapG: "One tap. Charged to the card you just used. 60-day money-back guarantee.",
    quietOne: "✓ Order confirmed. One more offer before your receipt.",
    quietTop: "✓ Order confirmed. One quick upgrade before your receipt.",
    heroSub: "New habits take a few months to stick. Running out after the first bag means starting over.",
    heldFor: "This price is held for you for ",
    upgradeTitle: "Your 3-month upgrade",
    upgradeLine: "{product} · {qty} more bags",
    savePerBag: "You save {save} on every bag",
    shipSame: "FREE · same box",
    dueTodayN: "Due today ({qty} bags)",
    claim2: "Yes, add months 2 & 3 · {unit}/bag",
    pass2: "No thanks, just month 1",
    oneTap: "One tap. Charged to the card you just used.",
    guaranteeText: "Not happy for any reason? Contact us within 60 days for a full refund.",
    nextTitle: "What happens next",
    next1: "Your order ships in 1–2 business days.",
    next2: "Tracking comes by email.",
    next3: "Manage or cancel your subscription anytime from your account.",
    hookStrip: "Don't close this page: one upgrade, only for this order.",
    hook: "Don't let your kids' routine stop at month one.",
    hookSub: "New habits take a few months to stick. Running out after the first bag means starting over.",
    pill1: "3 months of their daily gummy",
    pill2: "Ships in today's box",
    pill3: "Save {pct}% on every bag",
    promise: "Get months 2 and 3 now, at the lowest price we offer, before this page closes.",
    lowest: "Lowest price we offer. Only on this page.",
    summary: "Your upgrade",
    bagsLine: "{qty} more bags (months 2 & 3)",
    perBag: "Price per bag",
    dueToday: "Due today",
    claim: "Yes, lock in {unit} a bag",
    pass: "No thanks, I'll pay full price later",
    planTitle: "Your 3-month plan includes",
    plan1: "{qty} more bags in today's box. Months 2 and 3 are covered.",
    plan2: "Then a 3-month box: {units} bags at {unit} a bag every 3 months, first one around {date}.",
    plan3: "Change, skip or cancel anytime from your account. No contracts.",
    plan4: "60-day money-back guarantee on every bag.",
    guaranteeTitle: "Try it risk-free for 60 days",
    guaranteeBody: "If you're not happy for any reason, contact us within 60 days and we'll refund you.",
    whyTitle: "Why parents choose Zoyava",
    why1: "★★★★★ 4.9/5 from 100,000+ reviews",
    why2: "Free shipping, same box as today's order",
    why3: "Cancel or change anytime, in two clicks",
    // Success screens + survey
    doneTitleBox: "You're all set! Your 3-month box is locked in",
    doneBodyBox: "{qty} more bags are added to today's box, at {unit} a bag from now on.",
    doneTitle: "Added to your order!",
    doneBody: "{product} ships in the same box. No extra shipping.",
    oneMore: "One more thing, just for you",
    continue: "Continue",
    surveyHead: "Get {pct}% off your next order",
    surveyHeadNoReward: "Help us get better",
    surveyStep: "Question {i} of {n}",
    surveyNext: "Next",
    surveySkip: "Skip",
    surveySend: "Get my code",
    surveySendNoReward: "Send my answers",
    surveyPick: "Please write a short answer.",
    surveyShort: "Please write a little more: {have} of {min} {unit}.",
    surveyMin: "At least {min} {unit} (2–3 sentences).",
    unitChars: "characters",
    unitWords: "words",
    yourAnswer: "Your answer",
    surveyOther: "Other",
    surveyOtherLabel: "Please tell us",
    surveyThanks: "Thank you!",
    surveyCode: "Your {pct}% code for next time:",
    surveyCodeNote: "We'll also show it on your receipt.",
    toReceipt: "Continue to my receipt",
    skipSurvey: "Skip and see my receipt",
    renewal: "Your subscription becomes a {months}-month box: {units} bags at {unit} per bag ({boxTotal}) every {months} months, first renewal around {date}. You can change, skip or cancel anytime from your account.",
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
    addTitle: "Agregar a la caja de hoy",
    oneTime: "Compra única, no es una suscripción.",
    continueNo: "No gracias, continuar",
    oneTapG: "Un toque. Se cobra a la tarjeta que acabas de usar. Garantía de devolución de 60 días.",
    quietOne: "✓ Pedido confirmado. Una oferta más antes de tu recibo.",
    quietTop: "✓ Pedido confirmado. Una mejora rápida antes de tu recibo.",
    heroSub: "Los hábitos nuevos tardan unos meses en quedarse. Si se acaba la primera bolsa, se empieza de cero.",
    heldFor: "Guardamos este precio para ti durante ",
    upgradeTitle: "Tu mejora de 3 meses",
    upgradeLine: "{product} · {qty} bolsas más",
    savePerBag: "Ahorras {save} en cada bolsa",
    shipSame: "GRATIS · misma caja",
    dueTodayN: "A pagar hoy ({qty} bolsas)",
    claim2: "Sí, agregar meses 2 y 3 · {unit}/bolsa",
    pass2: "No gracias, solo el mes 1",
    oneTap: "Un toque. Se cobra a la tarjeta que acabas de usar.",
    guaranteeText: "¿No estás contento por cualquier motivo? Escríbenos dentro de 60 días y te devolvemos el dinero.",
    nextTitle: "Qué sigue",
    next1: "Tu pedido se envía en 1 a 2 días hábiles.",
    next2: "Recibirás el número de seguimiento por correo.",
    next3: "Administra o cancela tu suscripción cuando quieras desde tu cuenta.",
    hookStrip: "No cierres esta página: una mejora, solo para este pedido.",
    hook: "Que la rutina de tus hijos no se detenga en el primer mes.",
    hookSub: "Los hábitos nuevos tardan unos meses en quedarse. Si se acaba la primera bolsa, se empieza de cero.",
    pill1: "3 meses de su gomita diaria",
    pill2: "Se envía en la caja de hoy",
    pill3: "Ahorra {pct}% en cada bolsa",
    promise: "Llévate los meses 2 y 3 ahora, al precio más bajo que ofrecemos, antes de que se cierre esta página.",
    lowest: "Nuestro precio más bajo. Solo en esta página.",
    summary: "Tu mejora",
    bagsLine: "{qty} bolsas más (meses 2 y 3)",
    perBag: "Precio por bolsa",
    dueToday: "A pagar hoy",
    claim: "Sí, asegurar {unit} por bolsa",
    pass: "No gracias, pagaré el precio completo después",
    planTitle: "Tu plan de 3 meses incluye",
    plan1: "{qty} bolsas más en la caja de hoy. Los meses 2 y 3 quedan cubiertos.",
    plan2: "Luego una caja de 3 meses: {units} bolsas a {unit} por bolsa cada 3 meses, la primera alrededor del {date}.",
    plan3: "Cámbiala, sáltala o cancélala cuando quieras desde tu cuenta. Sin contratos.",
    plan4: "Garantía de devolución de 60 días en cada bolsa.",
    guaranteeTitle: "Pruébalo sin riesgo durante 60 días",
    guaranteeBody: "Si no estás contento por cualquier motivo, escríbenos dentro de 60 días y te devolvemos el dinero.",
    whyTitle: "Por qué los padres eligen Zoyava",
    why1: "★★★★★ 4.9/5 de más de 100,000 reseñas",
    why2: "Envío gratis, en la misma caja que tu pedido de hoy",
    why3: "Cancela o cambia cuando quieras, en dos clics",
    doneTitleBox: "¡Listo! Tu caja de 3 meses está asegurada",
    doneBodyBox: "Agregamos {qty} bolsas más a la caja de hoy, a {unit} por bolsa de ahora en adelante.",
    doneTitle: "¡Agregado a tu pedido!",
    doneBody: "{product} se envía en la misma caja. Sin envío extra.",
    oneMore: "Una cosa más, solo para ti",
    continue: "Continuar",
    surveyHead: "Obtén {pct}% de descuento en tu próximo pedido",
    surveyHeadNoReward: "Ayúdanos a mejorar",
    surveyStep: "Pregunta {i} de {n}",
    surveyNext: "Siguiente",
    surveySkip: "Omitir",
    surveySend: "Obtener mi código",
    surveySendNoReward: "Enviar respuestas",
    surveyPick: "Escribe una respuesta corta.",
    surveyShort: "Escribe un poco más: {have} de {min} {unit}.",
    surveyMin: "Al menos {min} {unit} (2 o 3 frases).",
    unitChars: "caracteres",
    unitWords: "palabras",
    yourAnswer: "Tu respuesta",
    surveyOther: "Otro",
    surveyOtherLabel: "Cuéntanos",
    surveyThanks: "¡Gracias!",
    surveyCode: "Tu código de {pct}% para la próxima vez:",
    surveyCodeNote: "También lo verás en tu recibo.",
    toReceipt: "Continuar a mi recibo",
    skipSurvey: "Omitir y ver mi recibo",
    renewal: "Tu suscripción pasa a ser una caja de {months} meses: {units} bolsas a {unit} por bolsa ({boxTotal}) cada {months} meses, primera renovación alrededor del {date}. Puedes cambiarla, saltarla o cancelarla cuando quieras desde tu cuenta.",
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
const isBoxStep = (step) => !!(step && step.renewalSwitch && Number(step.renewalUnitPrice) > 0);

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
    this.celebrate = null; // what was just accepted: shown as a confetti screen above the next offer
    this.survey = null;
    this.surveyStep = 0;
    this.answers = {};
    this.surveyError = null;
    this.surveyCode = null;
    this.surveySending = false;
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
    if (index < 0 || this.accepted >= MAX_ACCEPTED) return this.afterOffers();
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
      const p = this.prices();
      this.celebrate = { step, qty: this.qty, box: isBoxStep(step), unit: this.qty ? p.lineTotal / this.qty : 0, cur: p.cur };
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
    this.celebrate = null;
    this.goTo(nextStep(this.funnel, this.stepIndex + 1, "declined", this.owned));
  }

  finish() {
    if (this.timer && typeof clearInterval === "function") clearInterval(this.timer);
    this.timer = null;
    this.api.done();
  }


  // ─── after the offers: confetti, then the survey ──────────────────────────

  afterOffers() {
    if (this.timer && typeof clearInterval === "function") clearInterval(this.timer);
    this.timer = null;
    // The survey opens under the confetti for what was just added (one screen, one less tap).
    return this.startSurvey();
  }

  /** No survey to show: still celebrate what was added before leaving for the receipt. */
  finishWithCelebration() {
    if (!this.celebrate) return this.finish();
    this.mount([this.narrow([this.celebration(this.celebrate), this.c(Button, { submit: true, onPress: () => this.finish() }, [this.t(this.s("toReceipt"))])])]);
  }

  /** Confetti GIF with the success headline built in, plus what was just added as real text. */
  celebration(c) {
    const fill = (txt) =>
      txt
        .replace("{qty}", String(c.qty))
        .replace("{unit}", this.money(c.unit, c.cur))
        .replace("{product}", String((c.step && c.step.productTitle) || "").replace(/^Adults /, "Adult "));
    const title = this.s(c.box ? "doneTitleBox" : "doneTitle");
    return this.c(BlockStack, { spacing: "tight" }, [
      this.c(Image, { source: ART(this.input, c.box ? "celebrate-box" : "celebrate-product", this.lang), description: title, aspectRatio: 2.79, fit: "contain" }),
      this.c(TextContainer, { alignment: "center" }, [this.c(TextBlock, {}, [this.t(fill(this.s(c.box ? "doneBodyBox" : "doneBody")))])]),
    ]);
  }

  /** One centred column (offers, success screens, survey). */
  narrow(children) {
    return this.c(
      Layout,
      {
        media: [
          { viewportSize: "small", sizes: [1], maxInlineSize: 0.95 },
          { viewportSize: "medium", sizes: [1], maxInlineSize: 520 },
          { viewportSize: "large", sizes: [1], maxInlineSize: 560 },
        ],
        inlineAlignment: "center",
      },
      [this.c(BlockStack, { spacing: "loose" }, children)],
    );
  }

  surveyKey() {
    return `ref:${this.input.initialPurchase.referenceId}`;
  }

  async startSurvey() {
    try {
      const r = await post(this.input, "/api/survey", { action: "get", orderId: this.surveyKey(), language: this.lang });
      const d = r.ok ? await r.json() : null;
      const sv = d && d.survey;
      if (!sv || sv.answered || !(sv.questions || []).length) return this.finishWithCelebration();
      this.survey = sv;
      this.surveyStep = 0;
      diag(this.input, "survey_shown", `${sv.questions.length} questions`);
      this.drawSurvey();
    } catch (e) {
      this.finishWithCelebration();
    }
  }

  surveyPct() {
    return Number(this.survey && this.survey.discountPercent) || 0;
  }

  drawSurvey() {
    const sv = this.survey;
    const q = sv.questions[this.surveyStep];
    const n = sv.questions.length;
    const pct = this.surveyPct();
    const last = this.surveyStep === n - 1;
    const head = [
      this.c(Heading, { level: 2 }, [this.t(pct ? this.s("surveyHead").replace("{pct}", String(pct)) : this.s("surveyHeadNoReward"))]),
      this.c(TextBlock, { size: "small", subdued: true }, [this.t(this.s("surveyStep").replace("{i}", String(this.surveyStep + 1)).replace("{n}", String(n)))]),
    ];
    const field = [];
    field.push(this.c(TextBlock, { emphasized: true, size: "medium" }, [this.t(q.label)]));
    const opts = (q.options || []).map((label, i) => ({ value: String(i), label }));
    if (q.allowOther) opts.push({ value: "__other__", label: this.s("surveyOther") });
    const cur = this.answers[q.id];
    if (q.type === "single") {
      opts.forEach((o) =>
        field.push(this.c(Radio, { name: `q_${q.id}`, checked: cur === o.value, onChange: (v) => v && this.answer(q.id, o.value) }, [this.t(o.label)])),
      );
    } else if (q.type === "multi") {
      const list = Array.isArray(cur) ? cur : [];
      opts.forEach((o) =>
        field.push(
          this.c(Checkbox, { name: `q_${q.id}_${o.value}`, checked: list.includes(o.value), onChange: (v) => this.answer(q.id, v ? [...list, o.value] : list.filter((x) => x !== o.value)) }, [this.t(o.label)]),
        ),
      );
    } else if (q.type === "rating") {
      ["1", "2", "3", "4", "5"].forEach((v) => field.push(this.c(Radio, { name: `q_${q.id}`, checked: cur === v, onChange: (on) => on && this.answer(q.id, v) }, [this.t(`${"★".repeat(Number(v))}`)])));
    } else {
      field.push(this.c(TextField, { label: this.s("yourAnswer"), multiline: q.minLength ? 4 : true, value: String(cur || ""), onChange: (v) => (this.answers[q.id] = v) }));
      if (q.minLength) field.push(this.c(TextBlock, { size: "small", subdued: true }, [this.t(this.s("surveyMin").replace("{min}", String(q.minLength)).replace("{unit}", this.s(q.minUnit === "words" ? "unitWords" : "unitChars")))]));
    }
    const otherPicked = cur === "__other__" || (Array.isArray(cur) && cur.includes("__other__"));
    if (otherPicked) field.push(this.c(TextField, { label: this.s("surveyOtherLabel"), value: String(this.answers[`${q.id}__other`] || ""), onChange: (v) => (this.answers[`${q.id}__other`] = v) }));
    if (this.surveyError) field.push(this.c(Banner, { status: "critical" }, [this.c(TextBlock, {}, [this.t(this.surveyError)])]));
    const actions = [
      this.c(
        Button,
        { submit: true, loading: this.surveySending, disabled: this.surveySending, onPress: () => this.surveyNext() },
        [this.t(last ? (pct ? this.s("surveySend") : this.s("surveySendNoReward")) : this.s("surveyNext"))],
      ),
    ];
    if (!q.required) actions.push(this.c(Button, { plain: true, disabled: this.surveySending, onPress: () => this.surveyNext(true) }, [this.t(this.s("surveySkip"))]));
    actions.push(this.c(Button, { plain: true, subdued: true, disabled: this.surveySending, onPress: () => this.finish() }, [this.t(this.s("skipSurvey"))]));
    const top = this.celebrate && this.surveyStep === 0 ? [this.celebration(this.celebrate)] : [];
    this.mount([
      this.narrow([
        ...top,
        this.c(CalloutBanner, { background: "secondary", border: "none", alignment: "leading", spacing: "tight" }, [this.c(BlockStack, { spacing: "xtight" }, head)]),
        this.c(BlockStack, { spacing: "tight" }, field),
        this.c(BlockStack, { spacing: "tight" }, actions),
      ]),
    ]);
  }

  answer(id, value) {
    this.answers[id] = value;
    this.surveyError = null;
    this.drawSurvey();
  }

  async surveyNext(skip) {
    const sv = this.survey;
    const q = sv.questions[this.surveyStep];
    const v = this.answers[q.id];
    const empty = v === undefined || v === "" || (Array.isArray(v) && !v.length);
    if (!skip && q.required && empty) {
      this.surveyError = this.s("surveyPick");
      return this.drawSurvey();
    }
    if (skip) delete this.answers[q.id];
    // Minimum length for written answers (skipping an optional one is still fine).
    if (!skip && q.type === "text" && q.minLength) {
      const t = String(v || "").trim();
      const have = !t ? 0 : q.minUnit === "words" ? t.split(/\s+/).filter(Boolean).length : t.length;
      if ((have > 0 || q.required) && have < q.minLength) {
        this.surveyError = this.s("surveyShort").replace("{have}", String(have)).replace("{min}", String(q.minLength)).replace("{unit}", this.s(q.minUnit === "words" ? "unitWords" : "unitChars"));
        return this.drawSurvey();
      }
    }
    this.surveyError = null;
    if (this.surveyStep < sv.questions.length - 1) {
      this.surveyStep += 1;
      return this.drawSurvey();
    }
    this.surveySending = true;
    this.drawSurvey();
    const raw = {};
    for (const [k, val] of Object.entries(this.answers)) {
      if (k.endsWith("__other")) raw[k] = val;
      else if (Array.isArray(val)) raw[k] = val.map((x) => (x === "__other__" ? "__other__" : Number(x)));
      else if (val === "__other__") raw[k] = "__other__";
      else raw[k] = /^\d+$/.test(String(val)) && sv.questions.find((x) => x.id === k && x.type !== "text" && x.type !== "rating") ? Number(val) : val;
    }
    try {
      const r = await post(this.input, "/api/survey", { action: "submit", v: 2, orderId: this.surveyKey(), language: this.lang, answers: raw });
      const d = r.ok ? await r.json() : null;
      this.surveyCode = (d && d.discountCode) || null;
    } catch (e) {}
    this.surveySending = false;
    const pct = this.surveyPct();
    const parts = [
      this.c(TextContainer, { alignment: "center" }, [this.c(Heading, { level: 1 }, [this.t(this.s("surveyThanks"))])]),
    ];
    if (this.surveyCode) {
      parts.push(
        this.c(CalloutBanner, { background: "secondary", border: "none", alignment: "center", spacing: "tight" }, [
          this.c(TextBlock, {}, [this.t(this.s("surveyCode").replace("{pct}", String(pct)))]),
          this.c(TextBlock, { size: "xlarge", emphasized: true }, [this.t(this.surveyCode)]),
          this.c(TextBlock, { size: "small", subdued: true }, [this.t(this.s("surveyCodeNote"))]),
        ]),
      );
    }
    parts.push(
      this.c(BlockStack, { spacing: "xtight" }, [
        this.c(Heading, { level: 3 }, [this.t(this.s("nextTitle"))]),
        ...["next1", "next2", "next3"].map((k) => this.c(TextBlock, {}, [this.c(Text, { emphasized: true, appearance: "success" }, [this.t("✓ ")]), this.t(this.s(k))])),
      ]),
    );
    parts.push(this.c(Button, { submit: true, onPress: () => this.finish() }, [this.t(this.s("toReceipt"))]));
    this.mount([this.narrow(parts)]);
  }

  // ─── 3-month box: hook first, price at the bottom, plan under the button ─

  drawBox() {
    const step = this.step;
    const p = this.prices();
    const busy = this.calculating || this.accepting;
    const cur = p.cur;
    const unit = this.qty ? p.lineTotal / this.qty : 0;
    const regularUnit = this.qty ? p.compareTotal / this.qty : 0;
    const kids = Math.max(1, this.kids);
    const units = (Number(step.renewalUnitsPerKid) || 3) * kids;
    const renewUnit = Number(step.renewalUnitPrice) || unit;
    const days = Number(step.renewalIntervalDays) || 84;
    const date = new Date(Date.now() + days * 86400000);
    let when;
    try {
      when = date.toLocaleDateString(this.lang === "es" ? "es-US" : "en-US", { month: "long", day: "numeric", year: "numeric" });
    } catch (e) {
      when = date.toISOString().slice(0, 10);
    }
    const f = (key) =>
      this.s(key)
        .replace(/\{qty\}/g, String(this.qty))
        .replace(/\{units\}/g, String(units))
        .replace(/\{unit\}/g, this.money(key === "plan2" ? renewUnit : unit, cur))
        .replace("{save}", this.money(Math.max(0, regularUnit - unit), cur))
        .replace("{product}", step.productTitle || "")
        .replace("{days}", String(days))
        .replace("{date}", when);
    const art = (name, ratio, alt) => this.c(Image, { source: ART(this.input, name, this.lang), description: alt || "", decorative: !alt, aspectRatio: ratio, fit: "cover" });
    const check = (text) => this.c(TextBlock, {}, [this.c(Text, { emphasized: true, appearance: "success" }, [this.t("✓ ")]), this.t(text)]);

    const parts = [];
    if (this.celebrate) parts.push(this.celebration(this.celebrate), this.c(Heading, { level: 2 }, [this.t(this.s("oneMore"))]));
    else parts.push(this.c(TextContainer, { alignment: "center" }, [this.c(TextBlock, { size: "small", subdued: true }, [this.t(this.s("quietTop"))])]));

    // Hook, benefits, the offer itself, proof: all before any price.
    parts.push(art("hero", 1.3, this.s("hook")));
    parts.push(this.c(TextContainer, { alignment: "center" }, [this.c(TextBlock, { size: "medium" }, [this.t(this.s("heroSub"))])]));
    parts.push(art("benefits", 3.9));
    parts.push(art("offer", 1.17, this.s("bagsLine").replace("{qty}", String(this.qty))));
    parts.push(art("proof", this.lang === "es" ? 3.9 : 2.34));

    // Countdown right above the buy box (real time left on the offer).
    if (this.deadline) {
      this.timerText = this.t(this.timeLeft());
      parts.push(
        this.c(CalloutBanner, { background: "secondary", border: "none", alignment: "center", spacing: "xtight" }, [
          this.c(TextBlock, {}, [this.t(`⏱ ${this.s("heldFor")}`), this.c(Text, { size: "large", emphasized: true, appearance: "critical" }, [this.timerText])]),
        ]),
      );
    } else this.timerText = null;

    // Buy box: per-bag price, then the one total.
    const box = [
      this.c(Heading, { level: 3 }, [this.t(this.s("upgradeTitle"))]),
      step.imageUrl
        ? this.c(Layout, { media: [{ viewportSize: "small", sizes: [0.2, 0.04, 0.76] }, { viewportSize: "medium", sizes: [0.16, 0.04, 0.8] }, { viewportSize: "large", sizes: [0.16, 0.04, 0.8] }], blockAlignment: "center" }, [
            this.c(Image, { source: step.imageUrl, description: "", decorative: true, aspectRatio: 1, fit: "cover" }),
            this.c(View, {}, []),
            this.c(TextBlock, {}, [this.t(f("upgradeLine"))]),
          ])
        : this.c(TextBlock, {}, [this.t(f("upgradeLine"))]),
      this.c(Bookend, { trailing: true, alignment: "baseline" }, [
        this.c(TextBlock, { subdued: true }, [this.t(this.s("perBag"))]),
        this.c(TextBlock, {}, [
          regularUnit > unit + 0.009 ? this.c(Text, { role: "deletion", subdued: true }, [this.t(`${this.money(regularUnit, cur)} `)]) : this.t(""),
          this.c(Text, { size: "xlarge", emphasized: true }, [this.t(this.calc ? this.money(unit, cur) : "…")]),
        ]),
      ]),
    ];
    if (regularUnit > unit + 0.009) box.push(this.c(TextBlock, { size: "small", emphasized: true, appearance: "success" }, [this.t(f("savePerBag"))]));
    box.push(this.c(Separator, {}));
    box.push(this.row(this.s("shipping"), p.shipping > 0.009 ? this.money(p.shipping, cur) : this.s("shipSame")));
    if (p.taxes > 0.009) box.push(this.row(this.s("taxes"), this.money(p.taxes, cur)));
    box.push(this.row(f("dueTodayN"), this.calc ? this.money(p.total, cur) : "…", true));
    parts.push(this.c(CalloutBanner, { background: "transparent", border: "block", alignment: "leading", spacing: "tight" }, [this.c(BlockStack, { spacing: "tight" }, box)]));
    if (this.error) parts.push(this.c(Banner, { status: "critical" }, [this.c(TextBlock, {}, [this.t(this.error)])]));
    parts.push(
      this.c(BlockStack, { spacing: "tight" }, [
        this.c(Button, { submit: true, loading: busy, loadingLabel: this.accepting ? this.s("adding") : this.s("updating"), disabled: !this.calc, onPress: () => this.accept() }, [this.t(f("claim2"))]),
        this.c(Button, { plain: true, disabled: this.accepting, onPress: () => this.decline() }, [this.t(this.s("pass2"))]),
        this.c(TextContainer, { alignment: "center" }, [this.c(TextBlock, { size: "small", subdued: true }, [this.t(this.s("oneTap"))])]),
      ]),
    );

    // Under the buy box: the plan (renewal terms as real text), then the guarantee.
    parts.push(
      this.c(BlockStack, { spacing: "tight" }, [
        this.c(Heading, { level: 3 }, [this.t(this.s("planTitle"))]),
        art("timeline", 4.2),
        check(f("plan1")),
        check(f("plan2")),
        check(f("plan3")),
        check(f("plan4")),
      ]),
    );
    parts.push(art("guarantee", 2.9, this.s("guaranteeTitle")));
    parts.push(this.c(TextContainer, { alignment: "center" }, [this.c(TextBlock, { subdued: true }, [this.t(this.s("guaranteeText"))])]));
    this.mount([this.narrow(parts)]);
  }


  /**
   * One-time add-on (adult gummies, extra kids bag): short, one screen. A designed hero for the adult gummies,
   * the funnel's own headline + photo for anything else; price only in the buy box.
   */
  drawAddon() {
    const step = this.step;
    const p = this.prices();
    const busy = this.calculating || this.accepting;
    const cur = p.cur;
    const isAdult = /adult/i.test(`${step.productTitle} ${step.variantTitle || ""}`);
    const unitNow = this.qty ? p.lineTotal / this.qty : 0;
    const unitWas = this.qty ? p.compareTotal / this.qty : 0;
    const parts = [];
    if (this.celebrate) parts.push(this.celebration(this.celebrate));
    else parts.push(this.c(TextContainer, { alignment: "center" }, [this.c(TextBlock, { size: "small", subdued: true }, [this.t(this.s("quietOne"))])]));
    if (isAdult) {
      parts.push(this.c(Image, { source: ART(this.input, "adult-hero", this.lang), description: step.productTitle, aspectRatio: 1.22, fit: "cover" }));
      parts.push(this.c(Image, { source: ART(this.input, "adult-chips", this.lang), description: "", decorative: true, aspectRatio: 4.02, fit: "cover" }));
    } else {
      parts.push(this.c(TextContainer, { alignment: "center" }, [this.c(Heading, { level: 1 }, [this.t(this.fill(step.headline || step.productTitle, p))])]));
      if (step.subheadline) parts.push(this.c(TextContainer, { alignment: "center" }, [this.c(TextBlock, { subdued: true }, [this.t(this.fill(step.subheadline, p))])]));
      if (step.imageUrl) parts.push(this.c(Image, { source: step.imageUrl, description: step.productTitle, aspectRatio: 1.3, fit: "contain" }));
      const bullets = (step.bullets || []).filter(Boolean);
      if (bullets.length) parts.push(this.c(BlockStack, { spacing: "xtight" }, bullets.map((b) => this.c(TextBlock, {}, [this.c(Text, { emphasized: true, appearance: "success" }, [this.t("✓ ")]), this.t(this.fill(b, p))]))));
    }
    parts.push(this.c(TextContainer, { alignment: "center" }, [this.c(TextBlock, { size: "small", emphasized: true, appearance: "warning" }, [this.t(step.ratingText ? this.fill(step.ratingText, p) : this.s("proof"))])]));
    if (this.deadline) {
      this.timerText = this.t(this.timeLeft());
      parts.push(
        this.c(CalloutBanner, { background: "secondary", border: "none", alignment: "center", spacing: "xtight" }, [
          this.c(TextBlock, {}, [this.t(`⏱ ${this.s("heldFor")}`), this.c(Text, { size: "large", emphasized: true, appearance: "critical" }, [this.timerText])]),
        ]),
      );
    } else this.timerText = null;

    const box = [this.c(Heading, { level: 3 }, [this.t(this.s("addTitle"))])];
    const line = `${String(step.productTitle || "").replace(/^Adults /, "Adult ")}${this.qty > 1 ? ` × ${this.qty}` : ""}`;
    box.push(
      step.imageUrl
        ? this.c(Layout, { media: [{ viewportSize: "small", sizes: [0.2, 0.04, 0.76] }, { viewportSize: "medium", sizes: [0.16, 0.04, 0.8] }, { viewportSize: "large", sizes: [0.16, 0.04, 0.8] }], blockAlignment: "center" }, [
            this.c(Image, { source: step.imageUrl, description: "", decorative: true, aspectRatio: 1, fit: "cover" }),
            this.c(View, {}, []),
            this.c(BlockStack, { spacing: "xtight" }, [
              this.c(TextBlock, {}, [this.t(line)]),
              this.c(TextBlock, {}, [
                unitWas > unitNow + 0.009 ? this.c(Text, { role: "deletion", subdued: true }, [this.t(`${this.money(unitWas, cur)} `)]) : this.t(""),
                this.c(Text, { size: "xlarge", emphasized: true }, [this.t(this.calc ? this.money(unitNow, cur) : "…")]),
              ]),
            ]),
          ])
        : this.c(TextBlock, {}, [this.t(line)]),
    );
    if (p.save > 0.009) box.push(this.c(TextBlock, { size: "small", emphasized: true, appearance: "success" }, [this.t(`${this.s("youSave")} ${this.money(p.save, cur)}`)]));
    const maxQty = Math.max(1, Number(step.maxQuantity) || 1);
    if (maxQty > 1 && !(Number(step.fixedQuantity) > 0) && !(Number(step.quantityPerKid) > 0)) {
      box.push(
        this.c(Select, {
          label: this.s("quantity"),
          value: String(this.qty),
          disabled: busy,
          options: Array.from({ length: maxQty }, (_, i) => ({ value: String(i + 1), label: String(i + 1) })),
          onChange: (v) => this.setQty(Number(v) || 1),
        }),
      );
    }
    box.push(this.c(Separator, {}));
    box.push(this.row(this.s("shipping"), p.shipping > 0.009 ? this.money(p.shipping, cur) : this.s("shipSame")));
    if (p.taxes > 0.009) box.push(this.row(this.s("taxes"), this.money(p.taxes, cur)));
    box.push(this.row(this.s("chargedToday"), this.calc ? this.money(p.total, cur) : "…", true));
    box.push(this.c(TextBlock, { size: "small", subdued: true }, [this.t(this.s("oneTime"))]));
    parts.push(this.c(CalloutBanner, { background: "transparent", border: "block", alignment: "leading", spacing: "tight" }, [this.c(BlockStack, { spacing: "tight" }, box)]));
    if (this.error) parts.push(this.c(Banner, { status: "critical" }, [this.c(TextBlock, {}, [this.t(this.error)])]));
    parts.push(
      this.c(BlockStack, { spacing: "tight" }, [
        this.c(Button, { submit: true, loading: busy, loadingLabel: this.accepting ? this.s("adding") : this.s("updating"), disabled: !this.calc, onPress: () => this.accept() }, [this.t(this.fill(step.acceptLabel || this.s("payNow"), p))]),
        this.c(Button, { plain: true, disabled: this.accepting, onPress: () => this.decline() }, [this.t(this.s("continueNo"))]),
        this.c(TextContainer, { alignment: "center" }, [this.c(TextBlock, { size: "small", subdued: true }, [this.t(this.s("oneTapG"))])]),
      ]),
    );
    this.mount([this.narrow(parts)]);
  }

  /** "Order confirmed" strip at the very top of the box page. */
  boxStrip() {
    return this.c(Banner, { status: "success", title: this.s("confirmedTitle") }, [this.c(TextBlock, {}, [this.t(this.s("hookStrip"))])]);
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
  offerHeader(firstAccepted, timerOnly) {
    this.timerText = this.deadline ? this.t(this.timeLeft()) : null;
    const parts = timerOnly ? [] : [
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
    if (isBoxStep(step)) return this.drawBox();
    return this.drawAddon();
  }
}
