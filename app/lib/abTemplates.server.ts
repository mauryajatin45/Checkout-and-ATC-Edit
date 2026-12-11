import { createFunnel, deleteFunnel } from "../models/postPurchase.server";
import { createExperiment } from "../models/experiments.server";
import { parseJsonArray, type OfferInput, type TriggerProduct } from "./postPurchase.shared";
import prisma from "../db.server";

/*
 * Ready-made test: Zoyava kids post-purchase "3-month box" (Zee's plan, Dec 2026).
 *
 * Offer 1, the only thing that differs between the groups: one tap adds 2 bags per kid to the first order
 * (1 kid = 2 bags ... 5 kids = 10 bags), same box, and the subscription becomes 3 bags per kid every 84 days at
 * the group's per-bag price, for good.   Group A: $29.99 / bag.   Group B: $24.99 / bag.
 *
 * Offer 2 depends on whether the order already has the Adult Gummies (added at checkout):
 *   Path 1, adults in the order:  1 more kids bag, only if they declined offer 1.
 *   Path 2, no adults:            the Adult Gummies upsell, whether or not they took offer 1.
 * Offer 2 is the same for both groups (copied from the live "Map C · subscriber" and "Map D · subscriber"
 * funnels for English; Spanish versions with the Spanish products). Nobody sees the same product offered twice:
 * the adult upsell is only on Path 2, which excludes every adult variant.
 * Then the Thank you page (survey).
 *
 * Runs on the EN and ES kids pages. Everything is created as drafts (funnels off, test "draft").
 */

export const KIDS_TEST_KEY = "pp-kids-3mo";
const PAGES = { en: "zeolite-kids-detox-gummies", es: "gomitas-desintoxicantes-de-zeolita-para-ninos" };
const ADULT_HANDLES = ["zeolite-detox-gummies", "zeolite-detox-gummies-for-adults", "gomitas-desintoxicantes-de-zeolita-para-adultos"];
const ES_ADULT = "gomitas-desintoxicantes-de-zeolita-para-adultos";
const GROUPS = [
  { key: "A", unit: 29.99 },
  { key: "B", unit: 24.99 },
];
// Same offer price as the English adult upsell ($17.99, crossed-out $39.99).
const ADULT_OFFER_PRICE = 17.99;
const KIDS_BAG_PRICE = 14.99;
// Renewal price per bag today (Shopify, Dec 2026): 1 kid $39.99 … 5 kids $33.00.
const RENEWAL_PRICE_BY_KIDS = "39.99,37.99,34.99,34.00,33.00";

type Admin = { graphql: (q: string, o?: any) => Promise<Response> };
interface Product {
  id: string;
  title: string;
  featuredMedia?: { preview?: { image?: { url: string } } };
  variants: { nodes: Array<{ id: string; title: string; price: string }> };
}

async function productByHandle(admin: Admin, handle: string): Promise<Product | null> {
  const res = await admin.graphql(
    `query P($h: String!) { productByIdentifier(identifier: { handle: $h }) { id title featuredMedia { preview { image { url } } }
      variants(first: 30) { nodes { id title price } } } }`,
    { variables: { h: handle } },
  );
  return (await res.json())?.data?.productByIdentifier || null;
}

const pct = (price: number, base: number) => Math.round((1 - price / base) * 1000000) / 10000;

const THREE_MONTH = {
  en: {
    badge: "ONE-TIME OFFER",
    headline: "Your next {qty} bags: {subtotal} instead of {regular}",
    sub: "Get months 2 & 3 now for {unit} a bag instead of {regularunit}, added to this order ({kids} kid(s) × 2) and shipped in the same box. Your subscription then becomes a 3-month box at this same price.",
    bullets: ["Only {unit} per bag (your regular price {regularunit})", "Ships with today's order, in the same box", "Keeps {unit} per bag on every 3-month box", "Change, skip or cancel anytime"],
    accept: "Yes, add {qty} bags · {price}",
    decline: "No thanks, keep my monthly delivery",
    guarantee: "One-click checkout. You're charged the total shown, on the payment method used for this order. Covered by our 60-day money-back guarantee.",
    discount: "3-month box offer",
  },
  es: {
    badge: "OFERTA ÚNICA",
    headline: "Tus próximas {qty} bolsas: {subtotal} en vez de {regular}",
    sub: "Llévate los meses 2 y 3 ahora a {unit} la bolsa en vez de {regularunit}, agregados a este pedido ({kids} niño(s) × 2) en la misma caja. Tu suscripción pasa a ser una caja de 3 meses a este mismo precio.",
    bullets: ["Solo {unit} por bolsa (tu precio normal {regularunit})", "Se envía con tu pedido de hoy, en la misma caja", "Mantienes {unit} por bolsa en cada caja de 3 meses", "Cámbiala, sáltala o cancélala cuando quieras"],
    accept: "Sí, agregar {qty} bolsas · {price}",
    decline: "No gracias, sigo con mi entrega mensual",
    guarantee: "Pago con un clic. Se cobra el total mostrado al método de pago de este pedido. Cubierto por nuestra garantía de devolución de 60 días.",
    discount: "Oferta caja de 3 meses",
  },
};

// Spanish versions of the live English offer 2s ("Map C · subscriber" kids bag, "Map D · subscriber" adults).
const ES_KIDS_BAG = {
  badge: "SOLO EN ESTA PÁGINA",
  headline: "¿Hay otro pequeño en casa?",
  sub: "Agrega una segunda bolsa para tu otro hijo por $14.99, menos que el precio de tu primer pedido de hoy. Una rutina para los dos: la misma gomita, a la misma hora, sin “¿por qué a él sí?”.",
  bullets: ["Se envía en la misma caja, sin envío extra", "Cubierto por nuestra garantía de devolución de 60 días"],
  accept: "Agregar una bolsa · {price}",
  decline: "No gracias",
  guarantee: "Un clic: se cobra a la tarjeta que acabas de usar. Se envía en la misma caja que tu pedido.",
  discount: "Oferta exclusiva",
};
const ES_ADULTS = {
  badge: "SOLO EN ESTA PÁGINA",
  headline: "Gomitas de Zeolita para Adultos, $17.99",
  sub: "Más barato que en el pago, y solo en esta página. Compra única, se envía con las gomitas de los niños.",
  bullets: ["Fórmula para adultos · 60 gomitas de frutos rojos", "Compra única, no es una suscripción", "Se envía en la misma caja, sin envío extra"],
  accept: "Agregar las mías · {price}",
  decline: "No gracias",
  guarantee: "Un clic: se cobra a la tarjeta que acabas de usar. Se envía en la misma caja que tu pedido.",
  discount: "Oferta exclusiva",
};

/** A stored offer row back into the editor shape, to copy a live offer as-is. */
function offerRowToInput(r: any): OfferInput {
  return {
    offerType: r.offerType,
    showWhen: r.showWhen,
    skipIfInOrder: r.skipIfInOrder,
    showShippingNote: r.showShippingNote,
    productId: r.productId,
    variantId: r.variantId,
    productTitle: r.productTitle,
    variantTitle: r.variantTitle,
    imageUrl: r.imageUrl,
    variantPrice: r.variantPrice,
    compareAtPrice: r.compareAtPrice,
    discountPercent: r.discountPercent,
    discountTitle: r.discountTitle,
    maxQuantity: r.maxQuantity,
    fixedQuantity: r.fixedQuantity,
    badgeText: r.badgeText,
    headline: r.headline,
    subheadline: r.subheadline,
    bullets: parseJsonArray<string>(r.bullets),
    ratingText: r.ratingText,
    guaranteeText: r.guaranteeText,
    acceptLabel: r.acceptLabel,
    declineLabel: r.declineLabel,
  };
}

/** Removes the not-yet-started test and its funnels (to rebuild it). Refuses once the test has run. */
async function removeDraftTest(shop: string) {
  const existing = await prisma.experiment.findFirst({ where: { shop, key: KIDS_TEST_KEY }, include: { variants: true } });
  if (!existing) return;
  if (existing.startedAt) throw new Error("The kids 3-month test has already run: it can't be rebuilt. End it and create a new one.");
  const funnelIds = existing.variants.flatMap((v) => parseJsonArray<string>(v.funnelIds));
  await prisma.experiment.delete({ where: { id: existing.id } });
  for (const id of funnelIds) await deleteFunnel(shop, id);
}

export async function createKidsThreeMonthTest(shop: string, admin: Admin, opts: { rebuild?: boolean } = {}) {
  const existing = await prisma.experiment.findFirst({ where: { shop, key: KIDS_TEST_KEY } });
  if (existing && !opts.rebuild) return { id: existing.id, created: false };
  if (existing) await removeDraftTest(shop);

  // Offer 2 sources: the live English funnels.
  const store = await prisma.store.findUnique({ where: { shopDomain: shop } });
  const live = store
    ? await prisma.postPurchaseFunnel.findMany({ where: { storeId: store.id }, include: { steps: { orderBy: { position: "asc" } } } })
    : [];
  const mapC = live.find((f) => f.name.startsWith("Map C · subscriber"));
  const mapD = live.find((f) => f.name.startsWith("Map D · subscriber"));
  if (!mapC || !mapD) throw new Error("Couldn't find the live “Map C · subscriber” and “Map D · subscriber” funnels to copy offer 2 from.");

  const en = await productByHandle(admin, PAGES.en);
  const es = await productByHandle(admin, PAGES.es);
  const esAdult = await productByHandle(admin, ES_ADULT);
  if (!en || !es || !esAdult) throw new Error("Kids or Spanish adult product not found");

  const enKidsIds = new Set([en.id, ...parseJsonArray<TriggerProduct>(mapC.triggerProducts).map((p) => p.id)]);
  const enKidsBagRow = mapC.steps.find((s) => s.offerType === "product" && enKidsIds.has(s.productId));
  const enAdultRow = mapD.steps.find((s) => s.offerType === "product" && !enKidsIds.has(s.productId));
  if (!enKidsBagRow || !enAdultRow) throw new Error("Map C / Map D don't have the kids bag / adult offers this test copies.");

  // "Adults already in the order": every variant of every adult product (EN, new EN, ES), plus Map D's list.
  const adultVariants = new Map<string, string>();
  for (const v of parseJsonArray<TriggerProduct>(mapD.excludeVariants)) adultVariants.set(v.id, v.title);
  for (const h of ADULT_HANDLES) {
    const p = h === ES_ADULT ? esAdult : await productByHandle(admin, h);
    for (const v of p?.variants.nodes || []) if (!adultVariants.has(v.id)) adultVariants.set(v.id, `${p!.title} · ${v.title}`);
  }
  const adultList = [...adultVariants].map(([id, title]) => ({ id, title }));

  // Offer 2s, per language.
  const enKidsBag: OfferInput = { ...offerRowToInput(enKidsBagRow), showWhen: "declined", skipIfInOrder: false };
  const enAdult: OfferInput = { ...offerRowToInput(enAdultRow), showWhen: "always", skipIfInOrder: true };
  const esBag = es.variants.nodes.find((v) => /adicional|add-on/i.test(v.title)) || es.variants.nodes.find((v) => /^1\s*niñ/i.test(v.title));
  const esAdultVariant = esAdult.variants.nodes.find((v) => /^1\s*adulto$/i.test(v.title.trim())) || esAdult.variants.nodes[0];
  if (!esBag || !esAdultVariant) throw new Error("Spanish kids bag / adult variant not found");
  const esKidsBag: OfferInput = {
    offerType: "product",
    showWhen: "declined",
    skipIfInOrder: false,
    showShippingNote: enKidsBag.showShippingNote,
    productId: es.id,
    variantId: esBag.id,
    productTitle: es.title,
    variantTitle: esBag.title,
    imageUrl: es.featuredMedia?.preview?.image?.url || null,
    variantPrice: esBag.price,
    compareAtPrice: "39.99",
    discountPercent: Number(esBag.price) > KIDS_BAG_PRICE ? pct(KIDS_BAG_PRICE, Number(esBag.price)) : 0,
    discountTitle: ES_KIDS_BAG.discount,
    maxQuantity: 1,
    fixedQuantity: 0,
    badgeText: ES_KIDS_BAG.badge,
    headline: ES_KIDS_BAG.headline,
    subheadline: ES_KIDS_BAG.sub,
    bullets: ES_KIDS_BAG.bullets,
    guaranteeText: ES_KIDS_BAG.guarantee,
    acceptLabel: ES_KIDS_BAG.accept,
    declineLabel: ES_KIDS_BAG.decline,
  };
  const esAdultOffer: OfferInput = {
    offerType: "product",
    showWhen: "always",
    skipIfInOrder: true,
    showShippingNote: enAdult.showShippingNote,
    productId: esAdult.id,
    variantId: esAdultVariant.id,
    productTitle: esAdult.title,
    variantTitle: esAdultVariant.title,
    imageUrl: esAdult.featuredMedia?.preview?.image?.url || enAdult.imageUrl || null,
    variantPrice: esAdultVariant.price,
    compareAtPrice: "39.99",
    discountPercent: pct(ADULT_OFFER_PRICE, Number(esAdultVariant.price)),
    discountTitle: ES_ADULTS.discount,
    maxQuantity: 1,
    fixedQuantity: 0,
    badgeText: ES_ADULTS.badge,
    headline: ES_ADULTS.headline,
    subheadline: ES_ADULTS.sub,
    bullets: ES_ADULTS.bullets,
    guaranteeText: ES_ADULTS.guarantee,
    acceptLabel: ES_ADULTS.accept,
    declineLabel: ES_ADULTS.decline,
  };

  const funnelsByGroup: Record<string, string[]> = { C: [], A: [], B: [] };
  for (const lang of ["en", "es"] as const) {
    const p = lang === "en" ? en : es;
    // The 1-bag subscription variant: "1 Kid (1 Bag)" / "1 Niño (1 Bolsa)". Used for the upsell line and the box.
    const bag = p.variants.nodes.find((v) => /^1\s*(kid|niñ)/i.test(v.title) && !/one-time|única/i.test(v.title));
    if (!bag) throw new Error(`No 1-bag variant on ${p.title}`);
    const base = Number(bag.price);
    const c = THREE_MONTH[lang];
    const trigger =
      lang === "en" ? parseJsonArray<TriggerProduct>(mapC.triggerProducts) : [{ id: es.id, title: es.title }];
    for (const g of GROUPS) {
      const unit = `$${g.unit.toFixed(2)}`;
      const fill = (t: string) => t.replace(/\{unit\}/g, unit);
      const threeMonth: OfferInput = {
        offerType: "product",
        showWhen: "always",
        skipIfInOrder: false,
        showShippingNote: true,
        productId: p.id,
        variantId: bag.id,
        productTitle: p.title,
        variantTitle: bag.title,
        imageUrl: p.featuredMedia?.preview?.image?.url || null,
        variantPrice: bag.price,
        compareAtPrice: "39.99",
        discountPercent: pct(g.unit, base),
        discountTitle: c.discount,
        maxQuantity: 1,
        fixedQuantity: 0,
        quantityPerKid: 2,
        badgeText: c.badge,
        headline: fill(c.headline),
        subheadline: fill(c.sub),
        bullets: c.bullets.map(fill),
        guaranteeText: c.guarantee,
        acceptLabel: c.accept,
        declineLabel: c.decline,
        renewalSwitch: true,
        renewalVariantId: bag.id,
        renewalUnitPrice: g.unit.toFixed(2),
        renewalUnitsPerKid: 3,
        renewalIntervalDays: 84,
        // The buyer's own renewal price per bag by kids in the order (1..5 kids): the crossed-out price.
        compareAtByKids: RENEWAL_PRICE_BY_KIDS,
      };
      const common = {
        enabled: false,
        priority: 0,
        triggerType: "products" as const,
        triggerProducts: trigger,
        buyerType: "subscriber" as const,
        timerMinutes: 10,
      };
      // Path 1 first: it's the narrower one (adults in the order).
      const p1 = await createFunnel(shop, {
        ...common,
        name: `A/B ${KIDS_TEST_KEY} · ${g.key} · ${lang.toUpperCase()} · Path 1 (adults at checkout) · ${unit}/bag`,
        includeVariants: adultList,
        excludeVariants: [],
        steps: [threeMonth, lang === "en" ? enKidsBag : esKidsBag],
      });
      const p2 = await createFunnel(shop, {
        ...common,
        name: `A/B ${KIDS_TEST_KEY} · ${g.key} · ${lang.toUpperCase()} · Path 2 (no adults) · ${unit}/bag`,
        includeVariants: [],
        excludeVariants: adultList,
        steps: [threeMonth, lang === "en" ? enAdult : esAdultOffer],
      });
      funnelsByGroup[g.key].push(p1.id, p2.id);
    }
    // Control = today's flow without the 3-month offer: the same offer 2, shown first.
    const ctrlCommon = {
      enabled: false,
      priority: 0,
      triggerType: "products" as const,
      triggerProducts: trigger,
      buyerType: "subscriber" as const,
      timerMinutes: 10,
    };
    const c1 = await createFunnel(shop, {
      ...ctrlCommon,
      name: `A/B ${KIDS_TEST_KEY} · Control · ${lang.toUpperCase()} · Path 1 (adults at checkout) · kids bag`,
      includeVariants: adultList,
      excludeVariants: [],
      steps: [{ ...(lang === "en" ? enKidsBag : esKidsBag), showWhen: "always" }],
    });
    const c2 = await createFunnel(shop, {
      ...ctrlCommon,
      name: `A/B ${KIDS_TEST_KEY} · Control · ${lang.toUpperCase()} · Path 2 (no adults) · adult gummies`,
      includeVariants: [],
      excludeVariants: adultList,
      steps: [{ ...(lang === "en" ? enAdult : esAdultOffer), showWhen: "always" }],
    });
    funnelsByGroup.C.push(c1.id, c2.id);
  }
  const exp = await createExperiment(shop, {
    key: KIDS_TEST_KEY,
    name: "Kids post-purchase: 3-month box at $29.99 (A) vs $24.99 (B) per bag vs current flow",
    code: "ZOY-PP-001",
    minDays: 14,
    // Brief v2: ~3,200 buyers per arm; the report can raise it to ~4,800 from live variance.
    sampleSizePerArm: 3200,
    type: "post_purchase",
    pages: [PAGES.en, PAGES.es],
    trafficPercent: 100,
    notes:
      "Control (current flow, 34%) / A $29.99 per bag (33%) / B $24.99 per bag (33%). The arms differ only in offer 1 " +
      "(3-month box: +2 bags per kid now, then 3 bags per kid every 84 days at the arm's per-bag price for good); control has no offer 1. " +
      "Offer 2 is the same in every arm: Path 1 (adults added at checkout) = 1 more kids bag (in A/B only if they declined offer 1); " +
      "Path 2 (no adults) = Adult Gummies upsell. Then the Thank you page survey. EN + ES. Decision: net contribution per buyer, " +
      "Stage 1 at full sample (~30 days), Stage 2 after the first 84-day renewal.",
    variants: [
      { key: "C", name: "Control (current flow)", weight: 34, funnelIds: funnelsByGroup.C },
      ...GROUPS.map((g) => ({ key: g.key, name: `$${g.unit.toFixed(2)} per bag`, weight: 33, funnelIds: funnelsByGroup[g.key] })),
    ],
  });
  return { id: exp.id, created: true };
}

/*
 * A/A test before the real one: two arms with the identical flow (the kids test's control funnels, copied per arm),
 * 50/50 on the same pages, to prove the split and the report show no difference. End it before starting the real test.
 */
export const AA_TEST_KEY = "aa-kids";

export async function createKidsAATest(shop: string) {
  const existing = await prisma.experiment.findFirst({ where: { shop, key: AA_TEST_KEY } });
  if (existing) return { id: existing.id, created: false };
  const kids = await prisma.experiment.findFirst({ where: { shop, key: KIDS_TEST_KEY }, include: { variants: true } });
  const control = kids?.variants.find((v) => v.key === "C");
  if (!kids || !control) throw new Error("Create the kids 3-month test first: the A/A test copies its control flow.");
  const source = await prisma.postPurchaseFunnel.findMany({
    where: { id: { in: parseJsonArray<string>(control.funnelIds) } },
    include: { steps: { orderBy: { position: "asc" } } },
  });
  const byArm: Record<string, string[]> = { A: [], B: [] };
  for (const arm of ["A", "B"]) {
    for (const f of source) {
      const copy = await createFunnel(shop, {
        name: f.name.replace(`A/B ${KIDS_TEST_KEY} · Control`, `A/A ${AA_TEST_KEY} · ${arm}`),
        enabled: false,
        priority: f.priority,
        triggerType: f.triggerType as any,
        triggerProducts: parseJsonArray<TriggerProduct>(f.triggerProducts),
        buyerType: (f as any).buyerType,
        includeVariants: parseJsonArray<TriggerProduct>((f as any).includeVariants),
        excludeVariants: parseJsonArray<TriggerProduct>((f as any).excludeVariants),
        timerMinutes: f.timerMinutes,
        steps: f.steps.map(offerRowToInput),
      } as any);
      byArm[arm].push(copy.id);
    }
  }
  const exp = await createExperiment(shop, {
    key: AA_TEST_KEY,
    name: "A/A check: identical arms on the kids pages",
    type: "post_purchase",
    pages: [PAGES.en, PAGES.es],
    trafficPercent: 100,
    code: "ZOY-AA-001",
    minDays: 1,
    notes: "Both arms get the same flow (today's kids post-purchase offers). Run 1–2 days: visitors, orders and contribution should not differ and the sample-ratio check should pass. End it, then start ZOY-PP-001.",
    variants: [
      { key: "A", name: "Same flow", weight: 50, funnelIds: byArm.A },
      { key: "B", name: "Same flow", weight: 50, funnelIds: byArm.B },
    ],
  });
  return { id: exp.id, created: true };
}
