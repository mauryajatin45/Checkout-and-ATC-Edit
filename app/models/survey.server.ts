import { randomBytes } from "node:crypto";
import prisma from "../db.server";
import { unauthenticated } from "../shopify.server";
import {
  DEFAULT_QUESTIONS,
  MAX_QUESTIONS,
  OTHER,
  ageBuckets,
  loc,
  parseArchive,
  parseCopy,
  parseQuestions,
  textLength,
  type QuestionArchive,
  type SurveyCopy,
  type SurveyQuestion,
} from "../lib/survey.shared";

/*
 * Customer survey on the Thank you / Order status page ("why did you buy, what made you buy").
 * Questions are set in the app (Checkout and ATC → Survey). Each order can answer once. Answers are stored in
 * English (choice labels from the English text) so EN and ES orders report together. Optional: a one-time
 * % off code for answering, and a copy of every response POSTed to a Google Sheet (Apps Script web app).
 */

// ─── settings ───────────────────────────────────────────────────────────────

export async function getSurvey(shop: string) {
  return prisma.survey.findUnique({ where: { shop } });
}

export interface SurveyInput {
  enabled: boolean;
  copy: Record<"en" | "es", SurveyCopy>;
  questions: SurveyQuestion[];
  discountEnabled: boolean;
  discountPercent: number;
  discountDays: number;
  codePrefix: string;
  sheetsWebhookUrl?: string | null;
}

export function validateSurvey(d: SurveyInput): string | null {
  if (!d.questions.length) return "Add at least one question.";
  if (d.questions.length > MAX_QUESTIONS) return `At most ${MAX_QUESTIONS} questions.`;
  for (const [i, q] of d.questions.entries()) {
    if (!q.label?.en?.trim()) return `Question ${i + 1}: write the question.`;
    if ((q.type === "single" || q.type === "multi") && !(q.options || []).filter((o) => o.en?.trim()).length) {
      return `Question ${i + 1}: add at least one choice.`;
    }
  }
  if (d.discountEnabled && !(d.discountPercent > 0 && d.discountPercent <= 50)) return "The discount must be between 1% and 50%.";
  if (d.sheetsWebhookUrl && !/^https:\/\/script\.google(usercontent)?\.com\//.test(d.sheetsWebhookUrl.trim())) {
    return "The Google Sheets link must be an Apps Script web app URL (https://script.google.com/...).";
  }
  return null;
}

function cleanQuestions(list: SurveyQuestion[]): SurveyQuestion[] {
  const ids = new Set<string>();
  return list.slice(0, MAX_QUESTIONS).map((q, i) => {
    let id = String(q.id || "").replace(/[^a-z0-9_]/gi, "").slice(0, 40) || `q${i + 1}`;
    while (ids.has(id)) id = `${id}_${i}`;
    ids.add(id);
    const type = (["single", "multi", "text", "rating"].includes(q.type) ? q.type : "single") as SurveyQuestion["type"];
    return {
      id,
      type,
      label: { en: String(q.label?.en || "").slice(0, 300), es: String(q.label?.es || "").slice(0, 300) },
      options:
        type === "single" || type === "multi"
          ? (q.options || [])
              .filter((o) => o && String(o.en || "").trim())
              .slice(0, 12)
              .map((o) => ({ en: String(o.en).slice(0, 150), es: String(o.es || "").slice(0, 150) }))
          : undefined,
      allowOther: (type === "single" || type === "multi") && !!q.allowOther,
      required: !!q.required,
      ...(type === "text" && Number(q.minLength) > 0
        ? { minLength: Math.min(2000, Math.round(Number(q.minLength))), minUnit: q.minUnit === "words" ? ("words" as const) : ("chars" as const) }
        : {}),
      ...(type === "text" && q.ageBuckets ? { ageBuckets: true } : {}),
    };
  });
}

const norm = (t: unknown) => String(t ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const newId = (label: string) =>
  `${norm(label).split(" ").filter(Boolean).slice(0, 3).join("_").slice(0, 24) || "q"}_${Date.now().toString(36).slice(-5)}`;

/**
 * Answers are stored by question id. So a question whose wording or type changes gets a NEW id, and the old one goes to
 * the archive with what it asked: earlier answers keep showing under the question people actually answered (this is what
 * went wrong on Dec 19 when questions were rewritten in place). Removed questions are archived too.
 */
export function versionQuestions(previous: SurveyQuestion[], next: SurveyQuestion[], archive: QuestionArchive, now = new Date()) {
  const prev = new Map(previous.map((q) => [q.id, q]));
  const out = { questions: [] as SurveyQuestion[], archive: { ...archive } };
  const used = new Set<string>();
  for (const q of next) {
    let id = q.id;
    const was = prev.get(id);
    if (was && (norm(was.label?.en) !== norm(q.label?.en) || was.type !== q.type)) {
      out.archive[was.id] = { label: was.label.en, type: was.type, until: now.toISOString() };
      id = newId(q.label?.en || "");
    }
    while (used.has(id)) id = `${id}_2`;
    used.add(id);
    out.questions.push({ ...q, id });
  }
  for (const was of previous) {
    if (!next.some((q) => q.id === was.id) && !out.archive[was.id]) out.archive[was.id] = { label: was.label.en, type: was.type, until: now.toISOString() };
  }
  return out;
}

export async function saveSurvey(shop: string, d: SurveyInput) {
  const existing = await getSurvey(shop);
  const versioned = versionQuestions(parseQuestions(existing?.questions), cleanQuestions(d.questions), parseArchive((existing as any)?.archive));
  const data = {
    enabled: !!d.enabled,
    copy: JSON.stringify(d.copy),
    questions: JSON.stringify(versioned.questions),
    archive: JSON.stringify(versioned.archive),
    discountEnabled: !!d.discountEnabled,
    discountPercent: Math.min(50, Math.max(1, Number(d.discountPercent) || 5)),
    discountDays: Math.min(365, Math.max(1, Math.round(Number(d.discountDays) || 60))),
    codePrefix: String(d.codePrefix || "THANKS").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) || "THANKS",
    sheetsWebhookUrl: d.sheetsWebhookUrl ? d.sheetsWebhookUrl.trim().slice(0, 1000) : null,
  };
  return prisma.survey.upsert({ where: { shop }, update: data, create: { shop, ...data } });
}

export function surveyForEditor(s: Awaited<ReturnType<typeof getSurvey>>): SurveyInput {
  return {
    enabled: s?.enabled ?? false,
    copy: parseCopy(s?.copy),
    questions: s ? parseQuestions(s.questions) : DEFAULT_QUESTIONS,
    discountEnabled: s?.discountEnabled ?? true,
    discountPercent: s?.discountPercent ?? 5,
    discountDays: s?.discountDays ?? 60,
    codePrefix: s?.codePrefix ?? "THANKS",
    sheetsWebhookUrl: s?.sheetsWebhookUrl ?? "",
  };
}

// ─── storefront (extension) ─────────────────────────────────────────────────

/** What the Thank you page block draws, in the buyer's language. Choice values are their index. */
/**
 * Answers given on the post-purchase page are stored under "ref:<checkout token>" (the order id isn't known there).
 * When the Thank you page asks for the real order, move them over so the block shows "answered" with the code.
 */
export async function linkPostPurchaseResponse(shop: string, orderId: string, checkoutToken: string | null | undefined) {
  if (!orderId || !checkoutToken) return;
  const ref = `ref:${String(checkoutToken).split("/").pop()}`.slice(0, 40);
  const pending = await prisma.surveyResponse.findUnique({ where: { shop_orderId: { shop, orderId: ref } } });
  if (!pending) return;
  const already = await prisma.surveyResponse.findUnique({ where: { shop_orderId: { shop, orderId } } });
  if (already) return;
  const abRows = await prisma.experimentOrder.findMany({ where: { shop, orderId } });
  const exps = abRows.length ? await prisma.experiment.findMany({ where: { id: { in: abRows.map((r) => r.experimentId) } }, select: { id: true, key: true } }) : [];
  const ab = abRows.map((r) => `${exps.find((e) => e.id === r.experimentId)?.key}:${r.variant}`).join("|") || pending.ab;
  await prisma.surveyResponse.update({ where: { id: pending.id }, data: { orderId, ab } }).catch(() => {});
}

export async function publicSurvey(shop: string, lang: string, orderId: string) {
  const s = await getSurvey(shop);
  if (!s || !s.enabled) return null;
  const answered = orderId ? await prisma.surveyResponse.findUnique({ where: { shop_orderId: { shop, orderId } } }) : null;
  const copy = parseCopy(s.copy)[lang === "es" ? "es" : "en"];
  return {
    copy: { ...copy, incentive: s.discountEnabled ? copy.incentive.replace(/\{percent\}/g, String(s.discountPercent)) : "" },
    questions: parseQuestions(s.questions).map((q) => ({
      id: q.id,
      type: q.type,
      label: loc(q.label, lang),
      options: (q.options || []).map((o) => loc(o, lang)),
      allowOther: !!q.allowOther,
      required: !!q.required,
      minLength: q.type === "text" && q.minLength ? q.minLength : 0,
      minUnit: q.minUnit === "words" ? "words" : "chars",
    })),
    answered: answered ? { discountCode: answered.discountCode } : null,
    discountPercent: s.discountEnabled ? s.discountPercent : 0,
    discountDays: s.discountEnabled ? s.discountDays : 0,
  };
}

/** Raw answers from the page ({ qid: index | index[] | text | rating, qid__other: text }) -> stored English text. */
function normalizeAnswers(questions: SurveyQuestion[], raw: Record<string, unknown>, strict = false) {
  const out: Record<string, string | string[] | number> = {};
  for (const q of questions) {
    const v = raw[q.id];
    const other = String(raw[`${q.id}__other`] || "").trim().slice(0, 500);
    if (q.type === "text") {
      const t = String(v ?? "").trim().slice(0, 4000);
      // Only blocks pages that know the minimum (they send v >= 2); older blocks keep working as before.
      if (t && strict && q.minLength && textLength(t, q.minUnit) < q.minLength) throw new SurveyError(`short:${q.id}`);
      if (t) out[q.id] = t;
    } else if (q.type === "rating") {
      const n = Math.round(Number(v));
      if (n >= 1 && n <= 5) out[q.id] = n;
    } else {
      const picked = (Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v]).map(String);
      const labels: string[] = [];
      for (const p of picked) {
        if (p === OTHER) {
          if (q.allowOther) labels.push(other ? `Other: ${other}` : "Other");
        } else {
          const opt = (q.options || [])[Number(p)];
          if (opt) labels.push(opt.en);
        }
      }
      const uniq = [...new Set(labels)];
      if (uniq.length) out[q.id] = q.type === "single" ? uniq[0] : uniq;
    }
    if (q.required && out[q.id] === undefined) throw new SurveyError(`missing:${q.id}`);
  }
  return out;
}

export class SurveyError extends Error {}

async function createDiscountCode(shop: string, s: { discountPercent: number; discountDays: number; codePrefix: string }, orderName: string | null) {
  const { admin } = await unauthenticated.admin(shop);
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = `${s.codePrefix}-${randomBytes(4).toString("hex").toUpperCase().slice(0, 6)}`;
    const now = new Date();
    const res = await admin.graphql(
      `mutation SurveyCode($d: DiscountCodeBasicInput!) {
        discountCodeBasicCreate(basicCodeDiscount: $d) { codeDiscountNode { id } userErrors { field message code } }
      }`,
      {
        variables: {
          d: {
            title: `Survey thank-you ${s.discountPercent}%${orderName ? ` (${orderName})` : ""}`,
            code,
            startsAt: now.toISOString(),
            endsAt: new Date(now.getTime() + s.discountDays * 86400000).toISOString(),
            customerSelection: { all: true }, // API 2025-01 (the app's version) has no "context" yet
            customerGets: { value: { percentage: s.discountPercent / 100 }, items: { all: true } },
            appliesOncePerCustomer: true,
            usageLimit: 1,
            recurringCycleLimit: 1,
          },
        },
      },
    );
    const body: any = await res.json();
    const r = body?.data?.discountCodeBasicCreate;
    if (r?.codeDiscountNode?.id) return code;
    const errs = (r?.userErrors || body?.errors || []).map((e: any) => e.message).join("; ");
    if (!/taken|unique|already/i.test(errs)) throw new Error(`Discount code not created: ${errs || "unknown error"}`);
  }
  throw new Error("Discount code not created: no free code after 3 tries");
}

/** POST the response to the Google Sheet's Apps Script web app. Never throws; returns a short status. */
async function sendToSheet(url: string, row: Record<string, unknown>) {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(row),
      redirect: "follow",
    });
    return res.ok ? "sent" : `error ${res.status}`;
  } catch (err: any) {
    return `error ${String(err?.message || err).slice(0, 80)}`;
  }
}

export async function submitResponse(
  shop: string,
  input: {
    orderId: string;
    orderName?: string | null;
    customerId?: string | null;
    email?: string | null;
    language?: string | null;
    answers: Record<string, unknown>;
    /** The page enforces minimum lengths itself (block version 2+). */
    strict?: boolean;
  },
) {
  const s = await getSurvey(shop);
  if (!s || !s.enabled) throw new SurveyError("closed");
  if (!input.orderId) throw new SurveyError("no_order");
  const existing = await prisma.surveyResponse.findUnique({ where: { shop_orderId: { shop, orderId: input.orderId } } });
  if (existing) return { discountCode: existing.discountCode, duplicate: true };

  const questions = parseQuestions(s.questions);
  const answers = normalizeAnswers(questions, input.answers || {}, !!input.strict);
  if (!Object.keys(answers).length) throw new SurveyError("empty");

  // The order's A/B groups, when the order was in a test (same order id as the webhook recorded).
  const abRows = await prisma.experimentOrder.findMany({ where: { shop, orderId: input.orderId } });
  const exps = abRows.length
    ? await prisma.experiment.findMany({ where: { id: { in: abRows.map((r) => r.experimentId) } }, select: { id: true, key: true } })
    : [];
  const ab = abRows.map((r) => `${exps.find((e) => e.id === r.experimentId)?.key}:${r.variant}`).join("|") || null;

  // Reserve the order first (unique), so a double tap can't make two codes.
  let row;
  try {
    row = await prisma.surveyResponse.create({
      data: {
        shop,
        orderId: input.orderId,
        orderName: input.orderName ? String(input.orderName).slice(0, 60) : null,
        customerId: input.customerId ? String(input.customerId).slice(0, 60) : null,
        email: input.email ? String(input.email).slice(0, 190) : null,
        language: input.language ? String(input.language).slice(0, 5) : null,
        answers: JSON.stringify(answers),
        // What was asked, so this answer always shows under its real question even after the survey changes.
        questions: JSON.stringify(questions.map((q) => ({ id: q.id, type: q.type, label: q.label.en }))),
        ab,
      },
    });
  } catch {
    const again = await prisma.surveyResponse.findUnique({ where: { shop_orderId: { shop, orderId: input.orderId } } });
    return { discountCode: again?.discountCode || null, duplicate: true };
  }

  let discountCode: string | null = null;
  if (s.discountEnabled) {
    try {
      discountCode = await createDiscountCode(shop, s, input.orderName || null);
    } catch (err) {
      console.error("[Survey] discount failed", err);
    }
  }
  let sheetsStatus: string | null = null;
  if (s.sheetsWebhookUrl) {
    const flat: Record<string, unknown> = {
      submittedAt: row.createdAt.toISOString(),
      order: input.orderName || input.orderId,
      email: input.email || "",
      language: input.language || "",
      abGroup: ab || "",
      discountCode: discountCode || "",
    };
    for (const q of questions) {
      const v = answers[q.id];
      flat[q.label.en] = Array.isArray(v) ? v.join("; ") : v ?? "";
      if (q.ageBuckets) flat[`${q.label.en} – age brackets`] = v === undefined ? "" : ageBuckets(v).join("; ");
    }
    sheetsStatus = await sendToSheet(s.sheetsWebhookUrl, flat);
  }
  await prisma.surveyResponse.update({ where: { id: row.id }, data: { discountCode, sheetsStatus } });
  return { discountCode, duplicate: false };
}

// ─── admin: responses ───────────────────────────────────────────────────────

/** Every question that has answers: today's questions first, then earlier ones (labelled with what was actually asked). */
type Column = { id: string; type: SurveyQuestion["type"]; label: string; earlier: boolean; ageBuckets?: boolean };

function columnsFor(questions: SurveyQuestion[], archive: QuestionArchive, rows: { answers: string; questions?: string | null }[]): Column[] {
  const cols: Column[] = questions.map((q) => ({ id: q.id, type: q.type, label: q.label.en, earlier: false, ageBuckets: !!q.ageBuckets }));
  const known = new Set(cols.map((c) => c.id));
  const snap = new Map<string, { label: string; type: SurveyQuestion["type"] }>();
  const seen = new Set<string>();
  for (const r of rows) {
    try {
      for (const k of Object.keys(JSON.parse(r.answers) || {})) seen.add(k);
    } catch {}
    if (r.questions) {
      try {
        for (const q of JSON.parse(r.questions) as { id: string; label: string; type: SurveyQuestion["type"] }[]) if (!snap.has(q.id)) snap.set(q.id, q);
      } catch {}
    }
  }
  for (const id of seen) {
    if (known.has(id)) continue;
    const a = archive[id] || snap.get(id);
    cols.push({ id, type: (a?.type as SurveyQuestion["type"]) || "text", label: a?.label || id, earlier: true });
    known.add(id);
  }
  return cols;
}

export async function surveyResults(shop: string, opts: { days?: number; take?: number } = {}) {
  const s = await getSurvey(shop);
  const questions = s ? parseQuestions(s.questions) : [];
  const archive = parseArchive((s as any)?.archive);
  const since = new Date(Date.now() - (opts.days || 3650) * 86400000);
  const [total, recent, all] = await Promise.all([
    prisma.surveyResponse.count({ where: { shop, createdAt: { gte: since } } }),
    prisma.surveyResponse.findMany({ where: { shop, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: opts.take || 50 }),
    prisma.surveyResponse.findMany({ where: { shop, createdAt: { gte: since } }, select: { answers: true, questions: true }, take: 20000 }),
  ]);
  const cols = columnsFor(questions, archive, all);
  // Per question: counts per choice (choice questions, age brackets), average (rating), count (text).
  const summary = cols.map((q) => {
    const counts: Record<string, number> = {};
    let answeredCount = 0;
    let ratingSum = 0;
    for (const r of all) {
      let a: Record<string, unknown> = {};
      try {
        a = JSON.parse(r.answers);
      } catch {}
      const v = a[q.id];
      if (v === undefined) continue;
      answeredCount++;
      if (q.type === "rating") ratingSum += Number(v) || 0;
      const labels = q.type === "single" || q.type === "multi" ? (Array.isArray(v) ? v : [v]).map(String) : q.ageBuckets ? ageBuckets(v) : [];
      for (const label of labels) {
        const key = label.startsWith("Other: ") ? "Other" : label;
        counts[key] = (counts[key] || 0) + 1;
      }
    }
    return {
      id: q.id,
      type: q.type,
      label: q.label,
      earlier: q.earlier,
      answered: answeredCount,
      average: q.type === "rating" && answeredCount ? Math.round((ratingSum / answeredCount) * 10) / 10 : null,
      counts: Object.entries(counts)
        .sort((a, b) => b[1] - a[1])
        .map(([label, count]) => ({ label, count, pct: answeredCount ? Math.round((count / answeredCount) * 1000) / 10 : 0 })),
    };
  }).filter((q) => !q.earlier || q.answered);
  // Orders whose A/B group arrived after the answer (the order is created after the Thank you page shows).
  const missingAb = recent.filter((r) => !r.ab).map((r) => r.orderId);
  const late = missingAb.length ? await prisma.experimentOrder.findMany({ where: { shop, orderId: { in: missingAb } } }) : [];
  const lateExps = late.length ? await prisma.experiment.findMany({ where: { id: { in: late.map((l) => l.experimentId) } }, select: { id: true, key: true } }) : [];
  const lateAb = new Map<string, string>();
  for (const l of late) {
    const k = lateExps.find((e) => e.id === l.experimentId)?.key;
    if (k) lateAb.set(l.orderId, [lateAb.get(l.orderId), `${k}:${l.variant}`].filter(Boolean).join("|"));
  }
  return {
    questions,
    total,
    summary,
    recent: recent.map((r) => ({
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      orderName: r.orderName || r.orderId,
      orderId: r.orderId,
      email: r.email,
      language: r.language,
      ab: r.ab || lateAb.get(r.orderId) || null,
      discountCode: r.discountCode,
      sheetsStatus: r.sheetsStatus,
      answers: (() => {
        try {
          return JSON.parse(r.answers) as Record<string, unknown>;
        } catch {
          return {};
        }
      })(),
    })),
  };
}

export async function surveyCsv(shop: string) {
  const s = await getSurvey(shop);
  const questions = s ? parseQuestions(s.questions) : [];
  const rows = await prisma.surveyResponse.findMany({ where: { shop }, orderBy: { createdAt: "desc" }, take: 50000 });
  const cols = columnsFor(questions, parseArchive((s as any)?.archive), rows);
  const esc = (v: unknown) => {
    const t = String(v ?? "");
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const header = [
    "Submitted at",
    "Order",
    "Email",
    "Language",
    "A/B group",
    "Discount code",
    ...cols.flatMap((q) => (q.ageBuckets ? [q.label, `${q.label} – age brackets`] : [q.earlier ? `${q.label} (earlier question)` : q.label])),
  ];
  const lines = [header.map(esc).join(",")];
  for (const r of rows) {
    let a: Record<string, unknown> = {};
    try {
      a = JSON.parse(r.answers);
    } catch {}
    lines.push(
      [
        r.createdAt.toISOString(),
        r.orderName || r.orderId,
        r.email || "",
        r.language || "",
        r.ab || "",
        r.discountCode || "",
        ...cols.flatMap((q) => {
          const v = a[q.id];
          const text = Array.isArray(v) ? v.join("; ") : v ?? "";
          return q.ageBuckets ? [text, v === undefined ? "" : ageBuckets(v).join("; ")] : [text];
        }),
      ]
        .map(esc)
        .join(","),
    );
  }
  return lines.join("\n");
}
