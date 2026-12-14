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

/** Default questions: the 5 open questions Shan approved (Dec 14, 2026). Customers answer in their own words. */
export const DEFAULT_QUESTIONS: SurveyQuestion[] = [
  {
    id: "start",
    type: "text",
    required: true,
    label: { en: "What was going on with your kid, or in your life, that made you start looking for something like Zoyava?", es: "¿Qué estaba pasando con tu hijo, o en tu vida, que te hizo empezar a buscar algo como Zoyava?" },
  },
  {
    id: "worried",
    type: "text",
    required: false,
    label: { en: "What were you most worried about before you bought?", es: "¿Qué era lo que más te preocupaba antes de comprar?" },
  },
  {
    id: "almost_stopped",
    type: "text",
    required: false,
    label: { en: "What almost stopped you from buying?", es: "¿Qué casi te impidió comprar?" },
  },
  {
    id: "tried_before",
    type: "text",
    required: false,
    label: { en: "What did you try before Zoyava, and why didn’t it work for you?", es: "¿Qué probaste antes de Zoyava y por qué no te funcionó?" },
  },
  {
    id: "tell_friend",
    type: "text",
    required: false,
    label: { en: "If a friend asked you what Zoyava is, what would you tell her?", es: "Si una amiga te preguntara qué es Zoyava, ¿qué le dirías?" },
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
