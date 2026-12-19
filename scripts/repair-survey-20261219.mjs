/**
 * One-time repair (Dec 19, 2026), run on boot by scripts/migrate.mjs. Safe to run again: it only acts on a survey
 * that is still in the broken state.
 *
 * What happened: on Zoyava the 6 questions were rewritten in place in the editor ("How did you first hear about
 * Zoyava?" became "Who are you to the child…", and so on). Answers are stored by question id and the ids stayed the
 * same, so the ~600 earlier answers showed under the new questions.
 *
 * Fix:
 *  - the earlier 6 questions go to Survey.archive with their real wording; earlier responses keep their answers
 *    under those ids, and each gets a snapshot of the questions it actually answered;
 *  - the new questions get new ids; responses given to the new questions (after the edit) move to the new ids;
 *  - the survey is set to Shan's final questions (EN + ES, 125-character minimum on the open questions).
 *
 * A response belongs to the NEW questions if its first answer is Mom / Dad / Grandparent (never a choice of the old
 * "How did you hear about us" question), or it was given after the survey was last saved (the in-place edit).
 */
import { PrismaClient } from "@prisma/client";

const log = (...a) => console.log("[repair-survey]", ...a);

const OLD = {
  source: { label: "How did you first hear about Zoyava?", type: "single" },
  main_reason: { label: "What's the main reason you're giving Zoyava to your family?", type: "single" },
  buy_today: { label: "What made you buy today?", type: "single" },
  kids_ages: { label: "How old are the kids taking it?", type: "multi" },
  consider_time: { label: "How long did you think about it before buying?", type: "single" },
  almost_stopped: { label: "Did anything almost stop you from buying?", type: "text" },
};

/** Old slot id → new id (the 7th, added during the edit, has a generated "q…" id). */
const MOVE = {
  source: "relationship",
  main_reason: "child_age",
  buy_today: "kid_in_words",
  kids_ages: "ad_hook",
  consider_time: "tried_before_2",
  almost_stopped: "almost_stopped_2",
};

// Same as DEFAULT_QUESTIONS in app/lib/survey.shared.ts (kept here because this runs as plain Node before the app).
const MIN = 125;
const FINAL = [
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
    minLength: MIN,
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
    minLength: MIN,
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
    minLength: MIN,
    minUnit: "chars",
    label: { en: "What else have you already tried before this, and why didn't it stick?", es: "¿Qué otras cosas ya probaste antes de esto y por qué no funcionaron?" },
  },
  {
    id: "almost_stopped_2",
    type: "text",
    required: false,
    minLength: MIN,
    minUnit: "chars",
    label: { en: "What almost stopped you from buying?", es: "¿Qué casi te impidió comprar?" },
  },
  {
    id: "first_notice",
    type: "text",
    required: false,
    minLength: MIN,
    minUnit: "chars",
    label: { en: "What's the #1 thing you're hoping to notice first?", es: "¿Qué es lo primero que más esperas notar?" },
  },
];

const parse = (t, d) => {
  try {
    return t ? JSON.parse(t) : d;
  } catch {
    return d;
  }
};

/** Pure: decide what each response becomes. Exported for the test. */
export function planRepair(survey, responses) {
  const qs = parse(survey.questions, []);
  const first = qs.find((q) => q.id === "source");
  if (!first || !/^who are you to the child/i.test(String(first.label?.en || ""))) return null;
  const extra = qs.find((q) => !(q.id in OLD)); // the 7th question added during the edit
  const move = { ...MOVE, ...(extra ? { [extra.id]: "first_notice" } : {}) };
  const asked = qs.map((q) => ({ id: q.id, type: q.type, label: q.label?.en || "" }));
  const cutoff = new Date(survey.updatedAt).getTime();
  const updates = [];
  let toNew = 0;
  let kept = 0;
  for (const r of responses) {
    const a = parse(r.answers, {});
    const pick = String(a.source ?? "");
    const isNew = ["Mom", "Dad", "Grandparent"].includes(pick) || new Date(r.createdAt).getTime() >= cutoff;
    if (isNew) {
      const out = {};
      for (const [k, v] of Object.entries(a)) out[move[k] || k] = v;
      updates.push({ id: r.id, answers: JSON.stringify(out), questions: JSON.stringify(asked.map((q) => ({ ...q, id: move[q.id] || q.id }))) });
      toNew++;
    } else {
      if (!r.questions) updates.push({ id: r.id, questions: JSON.stringify(Object.entries(OLD).map(([id, q]) => ({ id, ...q }))) });
      kept++;
    }
  }
  const until = new Date(cutoff).toISOString();
  const archive = { ...parse(survey.archive, {}) };
  for (const [id, q] of Object.entries(OLD)) archive[id] = { ...q, until };
  return { updates, toNew, kept, archive, questions: FINAL };
}

export async function repairSurvey20261219() {
  const db = new PrismaClient();
  try {
    for (const survey of await db.survey.findMany()) {
      const responses = await db.surveyResponse.findMany({ where: { shop: survey.shop }, select: { id: true, answers: true, questions: true, createdAt: true } });
      const plan = planRepair(survey, responses);
      if (!plan) continue;
      const copy = parse(survey.copy, {});
      if (copy?.en?.title === "Quick question (30 seconds)") copy.en.title = "A few quick questions";
      if (copy?.es?.title === "Una pregunta rápida (30 segundos)") copy.es.title = "Unas preguntas rápidas";
      await db.$transaction([
        ...plan.updates.map((u) => db.surveyResponse.update({ where: { id: u.id }, data: { ...(u.answers ? { answers: u.answers } : {}), questions: u.questions } })),
        db.survey.update({ where: { shop: survey.shop }, data: { questions: JSON.stringify(plan.questions), archive: JSON.stringify(plan.archive), copy: JSON.stringify(copy) } }),
      ]);
      log(`${survey.shop}: ${plan.kept} earlier responses kept under their real questions, ${plan.toNew} moved to the new questions; survey set to the final questions.`);
    }
  } finally {
    await db.$disconnect();
  }
}
