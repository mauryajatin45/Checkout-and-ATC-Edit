import { useEffect, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { useActionData, useLoaderData, useNavigation, useSubmit } from "@remix-run/react";
import {
  Badge,
  Banner,
  BlockStack,
  Box,
  Button,
  Card,
  Checkbox,
  DataTable,
  InlineGrid,
  InlineStack,
  Layout,
  Page,
  ProgressBar,
  Select,
  Tabs,
  Text,
  TextField,
} from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import { getSurvey, saveSurvey, surveyForEditor, surveyResults, validateSurvey, type SurveyInput } from "../models/survey.server";
import { DEFAULT_QUESTIONS, MAX_QUESTIONS, type Localized, type QuestionType, type SurveyQuestion } from "../lib/survey.shared";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const survey = await getSurvey(session.shop);
  const results = await surveyResults(session.shop, { take: 50 });
  return json({ saved: !!survey, settings: surveyForEditor(survey), results, shop: session.shop });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  try {
    const data = JSON.parse(String(form.get("payload") || "{}")) as SurveyInput;
    const err = validateSurvey(data);
    if (err) return json({ error: err }, { status: 400 });
    await saveSurvey(session.shop, data);
    return json({ ok: true });
  } catch (e: any) {
    return json({ error: e?.message || "Could not save" }, { status: 500 });
  }
};

const TYPE_OPTIONS = [
  { label: "One choice", value: "single" },
  { label: "Several choices", value: "multi" },
  { label: "Free text", value: "text" },
  { label: "Rating 1–5", value: "rating" },
];

const SHEETS_SCRIPT = `function doPost(e) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  var row = JSON.parse(e.postData.contents);
  var headers = sheet.getLastRow() ? sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0] : [];
  Object.keys(row).forEach(function (k) {
    if (headers.indexOf(k) === -1) { headers.push(k); sheet.getRange(1, headers.length).setValue(k); }
  });
  sheet.appendRow(headers.map(function (h) { return row[h] === undefined ? "" : row[h]; }));
  return ContentService.createTextOutput("ok");
}`;

function LocalizedFields({ label, value, onChange, multiline }: { label: string; value: Localized; onChange: (v: Localized) => void; multiline?: boolean }) {
  return (
    <InlineGrid columns={2} gap="200">
      <TextField label={`${label} (English)`} value={value.en} onChange={(en) => onChange({ ...value, en })} multiline={multiline ? 2 : undefined} autoComplete="off" />
      <TextField
        label={`${label} (Spanish)`}
        value={value.es || ""}
        onChange={(es) => onChange({ ...value, es })}
        multiline={multiline ? 2 : undefined}
        placeholder="Falls back to English"
        autoComplete="off"
      />
    </InlineGrid>
  );
}

export default function SurveyPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>() as any;
  const submit = useSubmit();
  const saving = useNavigation().state === "submitting";
  const [tab, setTab] = useState(data.results.total > 0 ? 0 : 1);
  const [s, setS] = useState<SurveyInput>(data.settings as SurveyInput);

  useEffect(() => {
    if (actionData?.ok) (window as any).shopify?.toast?.show?.("Survey saved");
  }, [actionData]);

  const setQ = (i: number, patch: Partial<SurveyQuestion>) => setS({ ...s, questions: s.questions.map((q, j) => (j === i ? { ...q, ...patch } : q)) });
  const moveQ = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= s.questions.length) return;
    const qs = [...s.questions];
    [qs[i], qs[j]] = [qs[j], qs[i]];
    setS({ ...s, questions: qs });
  };
  const save = () => {
    const fd = new FormData();
    fd.append("payload", JSON.stringify(s));
    submit(fd, { method: "post" });
  };
  const exportCsv = async () => {
    const res = await fetch("/app/survey/export");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `survey-responses-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const storeHandle = data.shop.replace(".myshopify.com", "");
  const r = data.results;

  return (
    <Page
      title="Customer survey"
      titleMetadata={<Badge tone={s.enabled && data.saved ? "success" : undefined}>{s.enabled && data.saved ? "Live" : "Off"}</Badge>}
      subtitle="Why customers buy and what made them buy, asked on the Thank you and Order status pages."
      primaryAction={{ content: "Save", onAction: save, loading: saving }}
      secondaryActions={[{ content: "Export CSV", onAction: exportCsv, disabled: !r.total }]}
    >
      <TitleBar title="Customer survey" />
      <BlockStack gap="400">
        {actionData?.error && <Banner tone="critical">{actionData.error}</Banner>}
        <Tabs
          tabs={[
            { id: "responses", content: `Responses (${r.total})` },
            { id: "settings", content: "Questions & settings" },
          ]}
          selected={tab}
          onSelect={setTab}
        />

        {tab === 0 && (
          <Layout>
            <Layout.Section>
              <BlockStack gap="400">
                {r.summary.map((q: any, i: number) => (
                  <BlockStack key={q.id} gap="400">
                  {q.earlier && !r.summary[i - 1]?.earlier && (
                    <Box paddingBlockStart="400">
                      <Text as="h2" variant="headingMd">Earlier questions</Text>
                      <Text as="p" tone="subdued">Answers to questions that were asked before the current set, under the wording customers actually saw.</Text>
                    </Box>
                  )}
                  <Card>
                    <BlockStack gap="300">
                      <InlineStack align="space-between">
                        <InlineStack gap="200" blockAlign="center">
                          <Text as="h3" variant="headingSm">{q.label}</Text>
                          {q.earlier && <Badge>Earlier question</Badge>}
                        </InlineStack>
                        <Text as="span" tone="subdued">{q.answered} answers{q.average !== null ? ` · average ${q.average}/5` : ""}</Text>
                      </InlineStack>
                      {q.counts.map((c: any) => (
                        <BlockStack key={c.label} gap="100">
                          <InlineStack align="space-between">
                            <Text as="span">{c.label}</Text>
                            <Text as="span" tone="subdued">{c.count} · {c.pct}%</Text>
                          </InlineStack>
                          <ProgressBar progress={c.pct} size="small" />
                        </BlockStack>
                      ))}
                      {q.type === "text" &&
                        r.recent
                          .filter((x: any) => x.answers[q.id])
                          .slice(0, 8)
                          .map((x: any) => (
                            <Box key={x.id} padding="200" background="bg-surface-secondary" borderRadius="200">
                              <Text as="p" variant="bodySm">“{String(x.answers[q.id])}” <Text as="span" tone="subdued">· {x.orderName}</Text></Text>
                            </Box>
                          ))}
                    </BlockStack>
                  </Card>
                  </BlockStack>
                ))}
                {!r.total && (
                  <Card>
                    <Text as="p" tone="subdued">No responses yet. Turn the survey on, then add the “Customer Survey” block to the Thank you and Order status pages in the checkout editor.</Text>
                  </Card>
                )}
              </BlockStack>
            </Layout.Section>
            <Layout.Section variant="oneThird">
              <Card>
                <BlockStack gap="200">
                  <Text as="h2" variant="headingSm">Latest</Text>
                  <DataTable
                    columnContentTypes={["text", "text", "text"]}
                    headings={["Order", "When", "Code"]}
                    rows={r.recent.slice(0, 15).map((x: any) => [x.orderName, new Date(x.createdAt).toLocaleDateString(), x.discountCode || "–"])}
                  />
                </BlockStack>
              </Card>
            </Layout.Section>
          </Layout>
        )}

        {tab === 1 && (
          <Layout>
            <Layout.Section>
              <BlockStack gap="400">
                <Card>
                  <BlockStack gap="300">
                    <Checkbox label="Show the survey" checked={s.enabled} onChange={(enabled) => setS({ ...s, enabled })} />
                    <InlineStack>
                      <Button url={`https://admin.shopify.com/store/${storeHandle}/settings/checkout/editor`} target="_blank">
                        Open checkout editor
                      </Button>
                    </InlineStack>
                    <Text as="p" variant="bodySm" tone="subdued">
                      In the checkout editor, add the “Customer Survey” block to the Thank you page and the Order status page.
                    </Text>
                  </BlockStack>
                </Card>

                {s.questions.map((q, i) => (
                  <Card key={i}>
                    <BlockStack gap="300">
                      <InlineStack align="space-between" blockAlign="center">
                        <Text as="h3" variant="headingSm">Question {i + 1}</Text>
                        <InlineStack gap="100">
                          <Button size="micro" disabled={i === 0} onClick={() => moveQ(i, -1)}>Up</Button>
                          <Button size="micro" disabled={i === s.questions.length - 1} onClick={() => moveQ(i, 1)}>Down</Button>
                          <Button size="micro" tone="critical" onClick={() => setS({ ...s, questions: s.questions.filter((_, j) => j !== i) })}>Remove</Button>
                        </InlineStack>
                      </InlineStack>
                      <InlineGrid columns={2} gap="300">
                        <Select label="Type" options={TYPE_OPTIONS} value={q.type} onChange={(v) => setQ(i, { type: v as QuestionType, options: q.options || [] })} />
                        <Box paddingBlockStart="600">
                          <Checkbox label="Required" checked={!!q.required} onChange={(required) => setQ(i, { required })} />
                        </Box>
                      </InlineGrid>
                      <LocalizedFields label="Question" value={q.label} onChange={(label) => setQ(i, { label })} />
                      {q.type === "text" && (
                        <InlineGrid columns={3} gap="200" alignItems="end">
                          <TextField
                            label="Minimum answer length"
                            type="number"
                            min={0}
                            value={String(q.minLength || 0)}
                            onChange={(v) => setQ(i, { minLength: Math.max(0, Number(v) || 0) })}
                            helpText="0 = no minimum. Only applies when they answer."
                            autoComplete="off"
                          />
                          <Select
                            label="Counted in"
                            options={[
                              { label: "Characters", value: "chars" },
                              { label: "Words", value: "words" },
                            ]}
                            value={q.minUnit || "chars"}
                            onChange={(v) => setQ(i, { minUnit: v as "chars" | "words" })}
                          />
                          <Checkbox label="Answer is an age (show age brackets)" checked={!!q.ageBuckets} onChange={(ageBuckets) => setQ(i, { ageBuckets })} />
                        </InlineGrid>
                      )}
                      {(q.type === "single" || q.type === "multi") && (
                        <BlockStack gap="200">
                          {(q.options || []).map((o, k) => (
                            <InlineGrid key={k} columns="1fr auto" gap="200" alignItems="end">
                              <LocalizedFields
                                label={`Choice ${k + 1}`}
                                value={o}
                                onChange={(v) => setQ(i, { options: (q.options || []).map((x, j) => (j === k ? v : x)) })}
                              />
                              <Button size="micro" onClick={() => setQ(i, { options: (q.options || []).filter((_, j) => j !== k) })}>✕</Button>
                            </InlineGrid>
                          ))}
                          <InlineStack gap="300" blockAlign="center">
                            <Button size="slim" onClick={() => setQ(i, { options: [...(q.options || []), { en: "", es: "" }] })}>Add choice</Button>
                            <Checkbox label="Add an “Other” choice with a text box" checked={!!q.allowOther} onChange={(allowOther) => setQ(i, { allowOther })} />
                          </InlineStack>
                        </BlockStack>
                      )}
                    </BlockStack>
                  </Card>
                ))}
                <Text as="p" variant="bodySm" tone="subdued">
                  Changing a question's English wording or type starts it fresh: earlier answers stay under the old wording (Responses → Earlier questions), so
                  reports and the CSV never mix two different questions. Spanish-only edits keep the answers together.
                </Text>
                {s.questions.length < MAX_QUESTIONS && (
                  <InlineStack>
                    <Button
                      onClick={() =>
                        setS({ ...s, questions: [...s.questions, { id: `q${Date.now().toString(36)}`, type: "single", label: { en: "", es: "" }, options: [{ en: "", es: "" }], required: false }] })
                      }
                    >
                      Add question
                    </Button>
                  </InlineStack>
                )}
                {JSON.stringify(s.questions) !== JSON.stringify(DEFAULT_QUESTIONS) && (
                  <InlineStack>
                    <Button variant="plain" onClick={() => setS({ ...s, questions: JSON.parse(JSON.stringify(DEFAULT_QUESTIONS)) })}>
                      Replace with Shan's approved questions (then Save)
                    </Button>
                  </InlineStack>
                )}
              </BlockStack>
            </Layout.Section>

            <Layout.Section variant="oneThird">
              <BlockStack gap="400">
                <Card>
                  <BlockStack gap="300">
                    <Text as="h2" variant="headingSm">Text on the page</Text>
                    {(["en", "es"] as const).map((lang) => (
                      <BlockStack key={lang} gap="200">
                        <Text as="p" fontWeight="semibold">{lang === "en" ? "English" : "Spanish"}</Text>
                        {(["title", "intro", "incentive", "submitLabel", "thanks"] as const).map((f) => (
                          <TextField
                            key={f}
                            label={{ title: "Title", intro: "Intro", incentive: "Reward line ({percent})", submitLabel: "Button", thanks: "Thank-you message" }[f]}
                            value={s.copy[lang][f]}
                            onChange={(v) => setS({ ...s, copy: { ...s.copy, [lang]: { ...s.copy[lang], [f]: v } } })}
                            autoComplete="off"
                          />
                        ))}
                      </BlockStack>
                    ))}
                  </BlockStack>
                </Card>
                <Card>
                  <BlockStack gap="300">
                    <Text as="h2" variant="headingSm">Reward</Text>
                    <Checkbox
                      label="Give a one-time discount code for answering"
                      checked={s.discountEnabled}
                      onChange={(discountEnabled) => setS({ ...s, discountEnabled })}
                    />
                    {s.discountEnabled && (
                      <InlineGrid columns={3} gap="200">
                        <TextField label="% off" type="number" value={String(s.discountPercent)} onChange={(v) => setS({ ...s, discountPercent: Number(v) || 0 })} autoComplete="off" />
                        <TextField label="Valid (days)" type="number" value={String(s.discountDays)} onChange={(v) => setS({ ...s, discountDays: Number(v) || 60 })} autoComplete="off" />
                        <TextField label="Code prefix" value={s.codePrefix} onChange={(v) => setS({ ...s, codePrefix: v })} autoComplete="off" />
                      </InlineGrid>
                    )}
                    <Text as="p" variant="bodySm" tone="subdued">Each code works once, on one order, on the first charge of a subscription.</Text>
                  </BlockStack>
                </Card>
                <Card>
                  <BlockStack gap="300">
                    <Text as="h2" variant="headingSm">Google Sheets (optional)</Text>
                    <TextField
                      label="Apps Script web app URL"
                      value={s.sheetsWebhookUrl || ""}
                      onChange={(sheetsWebhookUrl) => setS({ ...s, sheetsWebhookUrl })}
                      placeholder="https://script.google.com/macros/s/.../exec"
                      autoComplete="off"
                    />
                    <Text as="p" variant="bodySm" tone="subdued">
                      In the Sheet: Extensions → Apps Script, paste this, then Deploy → New deployment → Web app (execute as you, access: anyone) and paste the URL above.
                      Every response becomes a row; new questions add columns.
                    </Text>
                    <Box padding="200" background="bg-surface-secondary" borderRadius="200">
                      <pre style={{ whiteSpace: "pre-wrap", fontSize: 11, margin: 0 }}>{SHEETS_SCRIPT}</pre>
                    </Box>
                  </BlockStack>
                </Card>
              </BlockStack>
            </Layout.Section>
          </Layout>
        )}
      </BlockStack>
    </Page>
  );
}
