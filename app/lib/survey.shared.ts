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

/** Starter questions until the client sends theirs: why they bought and what made them buy. */
export const DEFAULT_QUESTIONS: SurveyQuestion[] = [
  {
    id: "source",
    type: "single",
    required: true,
    label: { en: "How did you first hear about us?", es: "¿Cómo nos conociste?" },
    options: [
      { en: "Facebook / Instagram", es: "Facebook / Instagram" },
      { en: "TikTok", es: "TikTok" },
      { en: "YouTube", es: "YouTube" },
      { en: "Google search", es: "Búsqueda en Google" },
      { en: "A friend or family member", es: "Un amigo o familiar" },
    ],
    allowOther: true,
  },
  {
    id: "why",
    type: "multi",
    required: true,
    label: { en: "What made you buy today?", es: "¿Qué te hizo comprar hoy?" },
    options: [
      { en: "Worried about toxins / heavy metals", es: "Preocupación por toxinas / metales pesados" },
      { en: "Kids' focus or mood", es: "Concentración o ánimo de los niños" },
      { en: "Sleep", es: "Sueño" },
      { en: "Digestion / gut health", es: "Digestión / salud intestinal" },
      { en: "Immune support", es: "Defensas" },
      { en: "The discount", es: "El descuento" },
      { en: "Reviews from other parents", es: "Reseñas de otros padres" },
    ],
    allowOther: true,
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
