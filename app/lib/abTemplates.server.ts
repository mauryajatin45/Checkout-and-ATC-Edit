import { createFunnel } from "../models/postPurchase.server";
import { createExperiment } from "../models/experiments.server";
import type { OfferInput } from "./postPurchase.shared";
import prisma from "../db.server";

/*
 * Ready-made test: Zoyava kids post-purchase "3-month box" (Zee's plan, Dec 2026).
 *   Both groups: one tap adds 2 bags per kid to the first order (1 kid = 2 bags ... 5 kids = 10 bags), same box,
 *   and the subscription becomes 3 bags per kid every 84 days at the group's per-bag price, for good.
 *   Group A: $29.99 / bag ($59.98 ... $299.90).  Group B: $24.99 / bag ($49.98 ... $249.90).
 * Runs on the EN and ES kids pages; the ES funnels are in Spanish with the Spanish bags.
 * Everything is created as a draft (funnels off, test in "draft") so it can be checked before it goes live.
 */

export const KIDS_TEST_KEY = "pp-kids-3mo";
const PAGES = { en: "zeolite-kids-detox-gummies", es: "gomitas-desintoxicantes-de-zeolita-para-ninos" };
const GROUPS = [
  { key: "A", unit: 29.99 },
  { key: "B", unit: 24.99 },
];

type Admin = { graphql: (q: string, o?: any) => Promise<Response> };

async function productByHandle(admin: Admin, handle: string) {
  const res = await admin.graphql(
    `query P($h: String!) { productByIdentifier(identifier: { handle: $h }) { id title featuredMedia { preview { image { url } } }
      variants(first: 30) { nodes { id title price } } } }`,
    { variables: { h: handle } },
  );
  return (await res.json())?.data?.productByIdentifier as
    | { id: string; title: string; featuredMedia?: { preview?: { image?: { url: string } } }; variants: { nodes: Array<{ id: string; title: string; price: string }> } }
    | null;
}

const COPY = {
  en: {
    badge: "ONE-TIME OFFER",
    headline: "Get months 2 & 3 now for {unit} a bag",
    sub: "Add {qty} more bags to this order ({kids} kid(s) × 2), shipped in the same box. Your subscription then becomes a 3-month box at this same price.",
    bullets: ["Only {unit} per bag (regular $39.99)", "Ships with today's order, in the same box", "Keeps {unit} per bag on every 3-month box", "Change, skip or cancel anytime"],
    accept: "Yes, add {qty} bags · {price}",
    decline: "No thanks, keep my monthly delivery",
    guarantee: "One-click checkout. You're charged the total shown, on the payment method used for this order. Covered by our 60-day money-back guarantee.",
    discount: "3-month box offer",
  },
  es: {
    badge: "OFERTA ÚNICA",
    headline: "Llévate los meses 2 y 3 ahora a {unit} la bolsa",
    sub: "Agrega {qty} bolsas más a este pedido ({kids} niño(s) × 2), en la misma caja. Tu suscripción pasa a ser una caja de 3 meses a este mismo precio.",
    bullets: ["Solo {unit} por bolsa (normal $39.99)", "Se envía con tu pedido de hoy, en la misma caja", "Mantienes {unit} por bolsa en cada caja de 3 meses", "Cámbiala, sáltala o cancélala cuando quieras"],
    accept: "Sí, agregar {qty} bolsas · {price}",
    decline: "No gracias, sigo con mi entrega mensual",
    guarantee: "Pago con un clic. Se cobra el total mostrado al método de pago de este pedido. Cubierto por nuestra garantía de devolución de 60 días.",
    discount: "Oferta caja de 3 meses",
  },
};

export async function createKidsThreeMonthTest(shop: string, admin: Admin) {
  const existing = await prisma.experiment.findFirst({ where: { shop, key: KIDS_TEST_KEY } });
  if (existing) return { id: existing.id, created: false };

  const funnelsByGroup: Record<string, string[]> = { A: [], B: [] };
  for (const lang of ["en", "es"] as const) {
    const p = await productByHandle(admin, PAGES[lang]);
    if (!p) throw new Error(`Product ${PAGES[lang]} not found`);
    // The 1-bag subscription variant: "1 Kid (1 Bag)" / "1 Niño (1 Bolsa)". Used for the upsell line and the box.
    const bag = p.variants.nodes.find((v) => /^1\s*(kid|niñ)/i.test(v.title) && !/one-time/i.test(v.title));
    if (!bag) throw new Error(`No 1-bag variant on ${p.title}`);
    const base = Number(bag.price);
    const c = COPY[lang];
    for (const g of GROUPS) {
      const unit = `$${g.unit.toFixed(2)}`;
      const fill = (t: string) => t.replace(/\{unit\}/g, unit);
      const step: OfferInput = {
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
        discountPercent: Math.round((1 - g.unit / base) * 1000000) / 10000,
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
      };
      const f = await createFunnel(shop, {
        name: `A/B ${KIDS_TEST_KEY} · group ${g.key} · ${lang.toUpperCase()} · ${unit}/bag`,
        enabled: false,
        priority: 0,
        triggerType: "products",
        triggerProducts: [{ id: p.id, title: p.title }],
        buyerType: "subscriber",
        includeVariants: [],
        excludeVariants: [],
        timerMinutes: 10,
        steps: [step],
      });
      funnelsByGroup[g.key].push(f.id);
    }
  }
  const exp = await createExperiment(shop, {
    key: KIDS_TEST_KEY,
    name: "Kids post-purchase: 3-month box at $29.99 (A) vs $24.99 (B) per bag",
    type: "post_purchase",
    pages: [PAGES.en, PAGES.es],
    trafficPercent: 100,
    notes:
      "Same ad URLs. Both groups: +2 bags per kid in the first order, then 3 bags per kid every 84 days at the group's per-bag price for good. Decline = normal 28-day sub. Read results once both groups have enough orders (agree the number up front).",
    variants: GROUPS.map((g) => ({ key: g.key, name: `$${g.unit.toFixed(2)} per bag`, weight: 50, funnelIds: funnelsByGroup[g.key] })),
  });
  return { id: exp.id, created: true };
}
