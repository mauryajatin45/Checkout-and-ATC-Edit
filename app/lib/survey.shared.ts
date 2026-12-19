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
  /** text: a minimum answer length (when the customer answers). */
  minLength?: number;
  minUnit?: "chars" | "words";
  /** text: the answer is an age (or ages); results show age brackets. */
  ageBuckets?: boolean;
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
    title: "A few quick questions",
    intro: "Help us make Zoyava better for families like yours.",
    submitLabel: "Send my answers",
    thanks: "Thank you! Your feedback helps us a lot.",
    incentive: "Answer and get {percent}% off your next order.",
  },
  es: {
    title: "Unas preguntas rápidas",
    intro: "Ayúdanos a mejorar Zoyava para familias como la tuya.",
    submitLabel: "Enviar mis respuestas",
    thanks: "¡Gracias! Tu opinión nos ayuda mucho.",
    incentive: "Responde y obtén {percent}% de descuento en tu próximo pedido.",
  },
};

/** Shan's post-purchase questions (Dec 19, 2026): one quick pick (who + age), then open questions in the customer's own words. */
export const DEFAULT_MIN = 125;
export const DEFAULT_QUESTIONS: SurveyQuestion[] = [
  {
    id: "relationship",
    type: "single",
    required: true,
    label: { en: "Who are you to the child?", es: "¿Qué eres del niño o la niña?" },
    options: [
      { en: "Mom", es: "Mamá" },
      { en: "Dad", es: "Papá" },
      { en: "Grandparent", es: "Abuelo/a" },
    ],
    allowOther: true,
  },
  {
    id: "child_age",
    type: "text",
    required: true,
    ageBuckets: true,
    label: { en: "How old is your child? (If more than one, list their ages)", es: "¿Qué edad tiene tu hijo o hija? (Si son varios, escribe sus edades)" },
  },
  {
    id: "kid_in_words",
    type: "text",
    required: true,
    minLength: DEFAULT_MIN,
    minUnit: "chars",
    label: {
      en: "How would you describe what's going on with your kid to a close friend, in your own words?",
      es: "¿Cómo le describirías a una amiga cercana lo que está pasando con tu hijo o hija, con tus propias palabras?",
    },
  },
  {
    id: "ad_hook",
    type: "text",
    required: false,
    minLength: DEFAULT_MIN,
    minUnit: "chars",
    label: {
      en: "What did you see or hear in our ad that made you stop and think, “that's my kid”?",
      es: "¿Qué viste o escuchaste en nuestro anuncio que te hizo pensar: “ese es mi hijo”?",
    },
  },
  {
    id: "tried_before_2",
    type: "text",
    required: false,
    minLength: DEFAULT_MIN,
    minUnit: "chars",
    label: { en: "What else have you already tried before this, and why didn't it stick?", es: "¿Qué otras cosas ya probaste antes de esto y por qué no funcionaron?" },
  },
  {
    id: "almost_stopped_2",
    type: "text",
    required: false,
    minLength: DEFAULT_MIN,
    minUnit: "chars",
    label: { en: "What almost stopped you from buying?", es: "¿Qué casi te impidió comprar?" },
  },
  {
    id: "first_notice",
    type: "text",
    required: false,
    minLength: DEFAULT_MIN,
    minUnit: "chars",
    label: { en: "What's the #1 thing you're hoping to notice first?", es: "¿Qué es lo primero que más esperas notar?" },
  },
];

/** Questions that were asked before and are no longer (or were reworded): id → what was asked. Kept so old answers keep their real question. */
export type QuestionArchive = Record<string, { label: string; type: QuestionType; until?: string }>;

export function parseArchive(raw: string | null | undefined): QuestionArchive {
  try {
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** Length of a free-text answer in the question's unit. */
export function textLength(text: string, unit: "chars" | "words" | undefined): number {
  const t = String(text || "").trim();
  if (!t) return 0;
  return unit === "words" ? t.split(/\s+/).filter(Boolean).length : t.length;
}

/** "3, 7 and 10" -> ["3–5", "6–8", "9–12"]: age brackets for reporting from a free-text age answer. */
export function ageBuckets(text: unknown): string[] {
  const nums = (String(text ?? "").match(/\d{1,2}/g) || []).map(Number).filter((n) => n >= 0 && n <= 25);
  const b = (n: number) => (n <= 2 ? "Under 3" : n <= 5 ? "3–5" : n <= 8 ? "6–8" : n <= 12 ? "9–12" : n <= 17 ? "13–17" : "18+");
  return [...new Set(nums.map(b))];
}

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
