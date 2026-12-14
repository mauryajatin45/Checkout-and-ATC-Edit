/** Customer survey: shared by the admin page (browser), server models and docs. No server-only imports here. */

export type QuestionType = "single" | "multi" | "text" | "rating";

/** Text in each storefront language. Spanish falls back to English when empty. */
export interface Localized {
  en: string;
  es?: string;
}

export interface SurveyQuestion {
  id: string;
  type: QuestionType;
  label: Localized;
  /** single / multi: the choices */
  options?: Localized[];
  /** single / multi: add an "Other" choice with a text box */
  allowOther?: boolean;
  required?: boolean;
}

export interface SurveyCopy {
  title: string;
  intro: string;
  submitLabel: string;
  thanks: string;
  /** Shown above the form when a discount is on; {percent} is filled in. */
  incentive: string;
}

export const DEFAULT_COPY: Record<"en" | "es", SurveyCopy> = {
  en: {
    title: "Quick question (30 seconds)",
    intro: "Help us make Zoyava better for families like yours.",
    submitLabel: "Send my answers",
    thanks: "Thank you! Your feedback helps us a lot.",
    incentive: "Answer and get {percent}% off your next order.",
  },
  es: {
    title: "Una pregunta rápida (30 segundos)",
    intro: "Ayúdanos a mejorar Zoyava para familias como la tuya.",
    submitLabel: "Enviar mis respuestas",
    thanks: "¡Gracias! Tu opinión nos ayuda mucho.",
    incentive: "Responde y obtén {percent}% de descuento en tu próximo pedido.",
  },
};

/** Default questions (Dec 2026): Shan asked to drop "how did you hear about us" and start with "what made you choose Zoyava". */
export const DEFAULT_QUESTIONS: SurveyQuestion[] = [
  {
    id: "why_zoyava",
    type: "single",
    required: true,
    label: { en: "What made you choose Zoyava?", es: "¿Qué te hizo elegir Zoyava?" },
    options: [
      { en: "Natural ingredients (zeolite)", es: "Ingredientes naturales (zeolita)" },
      { en: "Reviews from other parents", es: "Reseñas de otros padres" },
      { en: "A recommendation (doctor, friend, creator)", es: "Una recomendación (médico, amigo, creador)" },
      { en: "My kids like the taste", es: "A mis hijos les gusta el sabor" },
      { en: "The price / the offer", es: "El precio / la oferta" },
      { en: "The 60-day money-back guarantee", es: "La garantía de devolución de 60 días" },
    ],
    allowOther: true,
  },
  {
    id: "main_reason",
    type: "single",
    required: true,
    label: { en: "What's the main reason you're giving Zoyava to your family?", es: "¿Cuál es la razón principal por la que le das Zoyava a tu familia?" },
    options: [
      { en: "Worried about toxins / heavy metals", es: "Preocupación por toxinas / metales pesados" },
      { en: "Focus or mood", es: "Concentración o ánimo" },
      { en: "Sleep", es: "Sueño" },
      { en: "Digestion / gut health", es: "Digestión / salud intestinal" },
      { en: "Immune support", es: "Defensas" },
      { en: "General wellness", es: "Bienestar general" },
    ],
    allowOther: true,
  },
  {
    id: "buy_today",
    type: "single",
    required: true,
    label: { en: "What made you buy today?", es: "¿Qué te hizo comprar hoy?" },
    options: [
      { en: "The holiday sale / discount", es: "La oferta de fiestas / el descuento" },
      { en: "Reviews from other parents", es: "Reseñas de otros padres" },
      { en: "The 60-day money-back guarantee", es: "La garantía de devolución de 60 días" },
      { en: "A recommendation (doctor, friend, creator)", es: "Una recomendación (médico, amigo, creador)" },
      { en: "I was finally ready to try it", es: "Por fin me decidí a probarlo" },
    ],
    allowOther: true,
  },
  {
    id: "kids_ages",
    type: "multi",
    required: false,
    label: { en: "How old are the kids taking it?", es: "¿Qué edad tienen los niños que lo toman?" },
    options: [
      { en: "3–5", es: "3–5" },
      { en: "6–8", es: "6–8" },
      { en: "9–12", es: "9–12" },
      { en: "13+", es: "13+" },
    ],
  },
  {
    id: "consider_time",
    type: "single",
    required: false,
    label: { en: "How long did you think about it before buying?", es: "¿Cuánto tiempo lo pensaste antes de comprar?" },
    options: [
      { en: "Bought the same day I found it", es: "Lo compré el mismo día que lo encontré" },
      { en: "A few days", es: "Unos días" },
      { en: "1–2 weeks", es: "1–2 semanas" },
      { en: "A month or more", es: "Un mes o más" },
    ],
  },
  {
    id: "almost_stopped",
    type: "text",
    required: false,
    label: { en: "Did anything almost stop you from buying?", es: "¿Algo casi te impidió comprar?" },
  },
];

export const MAX_QUESTIONS = 10;
export const OTHER = "__other__";

export function parseQuestions(raw: string | null | undefined): SurveyQuestion[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function parseCopy(raw: string | null | undefined): Record<"en" | "es", SurveyCopy> {
  try {
    const v = raw ? JSON.parse(raw) : {};
    return {
      en: { ...DEFAULT_COPY.en, ...(v.en || {}) },
      es: { ...DEFAULT_COPY.es, ...(v.es || {}) },
    };
  } catch {
    return DEFAULT_COPY;
  }
}

export function loc(text: Localized | undefined, lang: string): string {
  if (!text) return "";
  return (lang === "es" && text.es && text.es.trim()) || text.en || "";
}

/** Answer as shown in reports / CSV: choices joined with "; ", "Other: ..." for the free-text choice. */
export function answerText(q: SurveyQuestion, value: unknown): string {
  const list = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  return list
    .map((v) => String(v))
    .filter(Boolean)
    .join("; ");
}
