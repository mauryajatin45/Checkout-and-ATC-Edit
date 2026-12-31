import { useEffect, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json, redirect } from "@remix-run/node";
import { useActionData, useLoaderData, useNavigate, useNavigation, useSubmit } from "@remix-run/react";
import {
  Badge,
  Banner,
  BlockStack,
  Box,
  Link,
  Button,
  Card,
  ChoiceList,
  DataTable,
  InlineGrid,
  InlineStack,
  Layout,
  Page,
  Tabs,
  Text,
  TextField,
} from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import {
  createExperiment,
  deleteExperiment,
  experimentReport,
  getExperiment,
  publishConfig,
  setExperimentStatus,
  setShareLink,
  updateExperiment,
  validateExperiment,
} from "../models/experiments.server";
import { listFunnels } from "../models/postPurchase.server";
import { subSwitchSummary } from "../lib/subSwitch.server";
import { rechargeConfigured } from "../lib/recharge.server";
import { parseJsonArray } from "../lib/postPurchase.shared";
import type { ExperimentInput, VariantInput } from "../lib/experiments.shared";
import { contributionReport } from "../lib/contribution.server";
import { ContributionReport } from "../components/ContributionReport";
import { VerdictBody } from "../components/VerdictCard";
import { testVerdict } from "../lib/testVerdict";

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const funnels = (await listFunnels(session.shop)).map((f) => ({ id: f.id, name: f.name, enabled: f.enabled }));
  if (params.id === "new") {
    return json({ isNew: true, experiment: null, report: null, steps: [], funnels, switches: null, rechargeReady: rechargeConfigured(), shop: session.shop });
  }
  const experiment = await getExperiment(session.shop, params.id!);
  if (!experiment) throw redirect("/app/experiments");
  const [report, switches, contribution] = await Promise.all([
    experimentReport(session.shop, experiment.id),
    subSwitchSummary(session.shop),
    contributionReport(session.shop, experiment.id, {
      period: (["24h", "7d", "30d"].includes(String(new URL(request.url).searchParams.get("period"))) ? new URL(request.url).searchParams.get("period") : "all") as any,
      segment: new URL(request.url).searchParams.get("segment") || null,
    }),
  ]);
  return json({
    isNew: false,
    experiment: {
      id: experiment.id,
      key: experiment.key,
      name: experiment.name,
      type: experiment.type,
      status: experiment.status,
      pages: parseJsonArray<string>(experiment.pages),
      trafficPercent: experiment.trafficPercent,
      notes: experiment.notes || "",
      code: experiment.code || "",
      sampleSizePerArm: experiment.sampleSizePerArm,
      minDays: experiment.minDays,
      orderCap: experiment.orderCap,
      alertPercent: experiment.alertPercent,
      alertText: experiment.alertText,
      capReachedAt: experiment.capReachedAt,
      shareUrl: experiment.shareToken ? `${String(process.env.SHOPIFY_APP_URL || "").replace(/\/+$/, "")}/r/${experiment.shareToken}` : null,
      startedAt: experiment.startedAt,
      endedAt: experiment.endedAt,
      variants: experiment.variants.map((v) => ({ key: v.key, name: v.name, weight: v.weight, funnelIds: parseJsonArray<string>(v.funnelIds) })),
    },
    report: report?.groups || [],
    steps: report?.steps || [],
    contribution,
    funnels,
    switches,
    rechargeReady: rechargeConfigured(),
    shop: session.shop,
  });
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent") || "");
  try {
    if (intent === "save") {
      const data = JSON.parse(String(form.get("payload") || "{}")) as ExperimentInput;
      const err = validateExperiment(data);
      if (err) return json({ error: err }, { status: 400 });
      if (params.id === "new") {
        const e = await createExperiment(session.shop, data);
        return redirect(`/app/experiments/${e.id}`);
      }
      await updateExperiment(session.shop, params.id!, data);
    } else if (intent === "status") {
      await setExperimentStatus(session.shop, params.id!, String(form.get("status")));
    } else if (intent === "share") {
      await setShareLink(session.shop, params.id!, form.get("on") === "1");
      return json({ ok: true });
    } else if (intent === "delete") {
      await deleteExperiment(session.shop, params.id!);
      await publishConfig(session.shop, admin);
      return redirect("/app/experiments");
    }
    const pub = await publishConfig(session.shop, admin);
    return json({ ok: true, warning: pub.ok ? null : `Saved, but the storefront config wasn't updated: ${pub.error}` });
  } catch (err: any) {
    return json({ error: err?.message || "Failed" }, { status: 400 });
  }
};

const money = (n: number) => `$${(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pval = (p: number | null | undefined) => (p === null || p === undefined ? "–" : p < 0.05 ? `p=${p.toFixed(3)} ✓` : `p=${p.toFixed(2)}`);

export default function ExperimentPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>() as any;
  const navigate = useNavigate();
  const submit = useSubmit();
  const busy = useNavigation().state !== "idle";
  const e = data.experiment;
  const started = !!e?.startedAt;

  const [key, setKey] = useState(e?.key || "");
  const [name, setName] = useState(e?.name || "");
  const [type, setType] = useState<string>(e?.type || "post_purchase");
  const [pages, setPages] = useState((e?.pages || []).join("\n"));
  const [traffic, setTraffic] = useState(String(e?.trafficPercent ?? 100));
  const [notes, setNotes] = useState(e?.notes || "");
  const [code, setCode] = useState((e as any)?.code || "");
  const [sampleSize, setSampleSize] = useState(String((e as any)?.sampleSizePerArm ?? ""));
  const [minDays, setMinDays] = useState(String((e as any)?.minDays ?? 14));
  const [orderCap, setOrderCap] = useState(String((e as any)?.orderCap ?? ""));
  const [alertPercent, setAlertPercent] = useState(String((e as any)?.alertPercent ?? ""));
  const [variants, setVariants] = useState<VariantInput[]>(
    e?.variants || [
      { key: "A", name: "Control", weight: 50, funnelIds: [] },
      { key: "B", name: "Variant", weight: 50, funnelIds: [] },
    ],
  );

  const [tab, setTab] = useState(0);
  useEffect(() => {
    if (actionData?.ok) (window as any).shopify?.toast?.show?.("Saved");
  }, [actionData]);

  const setVariant = (i: number, patch: Partial<VariantInput>) => setVariants(variants.map((v, j) => (j === i ? { ...v, ...patch } : v)));
  const post = (fields: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    submit(fd, { method: "post" });
  };
  const save = () =>
    post({
      intent: "save",
      payload: JSON.stringify({
        key,
        name,
        type,
        pages: pages.split(/[\n,]+/).map((p) => p.trim()).filter(Boolean),
        trafficPercent: Number(traffic) || 100,
        notes,
        code,
        sampleSizePerArm: Number(sampleSize) || null,
        minDays: Number(minDays) || 14,
        orderCap: Number(orderCap) || null,
        alertPercent: Number(alertPercent) || null,
        variants,
      }),
    });
  const totalWeight = variants.reduce((a, v) => a + (Number(v.weight) || 0), 0) || 1;
  const funnelOptions = data.funnels.map((f) => ({ label: `${f.name}${f.enabled ? " (also live on its own)" : ""}`, value: f.id }));

  const statusActions = [];
  if (!data.isNew) {
    if (e!.status !== "running" && e!.status !== "ended") statusActions.push({ content: "Start test", onAction: () => post({ intent: "status", status: "running" }) });
    if (e!.status === "running") statusActions.push({ content: "Pause", onAction: () => post({ intent: "status", status: "paused" }) });
    if (e!.status !== "ended" && started) statusActions.push({ content: "End test", destructive: true, onAction: () => post({ intent: "status", status: "ended" }) });
    if (!started) statusActions.push({ content: "Delete", destructive: true, onAction: () => post({ intent: "delete" }) });
  }

  const report = data.report || [];
  const rows = report.map((g: any) => [
    `${g.key} · ${g.name}`,
    g.visitors.toLocaleString(),
    g.orders.toLocaleString(),
    `${g.conversion}%`,
    money(g.revenue),
    `${g.ppAccepts}/${g.ppViews} (${g.takeRate}%)`,
    money(g.upsellRevenue),
    money(g.upsellPerOrder),
    money(g.revenuePerVisitor),
    money(g.aov),
  ]);

  const contribution = (data as any).contribution;
  const verdict = !data.isNew && contribution ? testVerdict(contribution, e!.variants) : null;
  const TABS = [
    { id: "results", content: "Results" },
    { id: "money", content: "Money and funnel" },
    { id: "orders", content: "Orders and subscriptions" },
    { id: "setup", content: "Setup" },
  ];
  const current = data.isNew ? "setup" : TABS[tab].id;
  const statusLabel: Record<string, string> = { running: "Running", paused: "Paused", ended: "Ended", draft: "Draft" };

  const setup = (
    <Layout>
      <Layout.Section>
        <BlockStack gap="400">
            <Card>
              <BlockStack gap="300">
                <InlineGrid columns={2} gap="300">
                  <TextField label="Name" value={name} onChange={setName} autoComplete="off" />
                  <TextField
                    label="Test key"
                    value={key}
                    onChange={setKey}
                    disabled={started}
                    helpText="Short id in cookies and order attributes, e.g. pp-kids-3mo. Locked once started."
                    autoComplete="off"
                  />
                </InlineGrid>
                <ChoiceList
                  title="Type"
                  choices={[
                    { label: "Post-purchase offer (each group gets its own funnel)", value: "post_purchase" },
                    { label: "Product page (the page shows each group its own offer)", value: "pdp" },
                  ]}
                  selected={[type]}
                  onChange={(v) => setType(v[0])}
                  disabled={started}
                />
                <TextField
                  label="Product pages"
                  value={pages}
                  onChange={setPages}
                  multiline={3}
                  helpText="One product handle or URL per line. Visitors are put in a group on these pages; put the EN and ES page in the same test."
                  autoComplete="off"
                />
                <TextField
                  label="Visitors in the test"
                  type="number"
                  suffix="%"
                  value={traffic}
                  onChange={setTraffic}
                  helpText="The rest see the normal page and aren't counted. 100% = everyone on these pages."
                  autoComplete="off"
                />
                <InlineStack gap="300" wrap={false}>
                  <TextField label="Test id (from the brief)" value={code} onChange={setCode} placeholder="ZOY-PP-001" helpText="Tagged on orders and subscriptions with the arm, e.g. ZOY-PP-001:A." autoComplete="off" />
                  <TextField label="Sample size per arm" type="number" value={sampleSize} onChange={setSampleSize} helpText="Pre-registered N (buyers for post-purchase). Empty = estimated from live data." autoComplete="off" />
                  <TextField label="Minimum days" type="number" value={minDays} onChange={setMinDays} autoComplete="off" />
                </InlineStack>
                {type === "pdp" && (
                  <InlineGrid columns={2} gap="300">
                    <TextField label="Stop at" type="number" suffix="orders" value={orderCap} onChange={setOrderCap} helpText="When a test offer gets this many orders the test ends by itself and everyone sees the current offer. Empty = no cap." autoComplete="off" />
                    <TextField label="Warn when worse by" type="number" suffix="%" value={alertPercent} onChange={setAlertPercent} helpText="Conversion lower or CPA higher than the current offer, checked after 100 orders on the test offer. It only warns; it never stops the test." autoComplete="off" />
                  </InlineGrid>
                )}
                <TextField label="Notes" value={notes} onChange={setNotes} multiline={3} autoComplete="off" />
              </BlockStack>
            </Card>

            {variants.map((v, i) => (
              <Card key={i}>
                <BlockStack gap="300">
                  <InlineStack align="space-between">
                    <Text as="h3" variant="headingSm">
                      Group {v.key} · {Math.round(((Number(v.weight) || 0) / totalWeight) * 100)}% of the test's visitors
                    </Text>
                    {!started && variants.length > 2 && (
                      <Button size="micro" tone="critical" onClick={() => setVariants(variants.filter((_, j) => j !== i))}>Remove</Button>
                    )}
                  </InlineStack>
                  <InlineGrid columns={3} gap="300">
                    <TextField label="Key" value={v.key} disabled={started} onChange={(x) => setVariant(i, { key: x.toUpperCase() })} autoComplete="off" />
                    <TextField label="Name" value={v.name} onChange={(x) => setVariant(i, { name: x })} autoComplete="off" />
                    <TextField label="Traffic share" type="number" value={String(v.weight)} onChange={(x) => setVariant(i, { weight: Number(x) || 0 })} autoComplete="off" />
                  </InlineGrid>
                  {type === "post_purchase" ? (
                    <ChoiceList
                      allowMultiple
                      title="Post-purchase funnel(s) for this group (e.g. its EN and ES funnel; the first that fits the order is shown)"
                      choices={funnelOptions}
                      selected={v.funnelIds || []}
                      onChange={(x) => setVariant(i, { funnelIds: x })}
                    />
                  ) : (
                    <Box background="bg-surface-secondary" padding="300" borderRadius="200">
                      <Text as="p" variant="bodySm">
                        On the page: <code>{`<html data-zv-ab-${key || "KEY"}="${v.key}">`}</code> and <code>window.zvAB</code>. Give an element the class{" "}
                        <code>{`zv-ab-${key || "KEY"}-${v.key}`}</code> to show it only to this group (e.g. this group's price cards in GemPages).
                        The price they see must be the price they pay: point the group's cards at its own variants or discount.
                      </Text>
                    </Box>
                  )}
                </BlockStack>
              </Card>
            ))}
            {!started && variants.length < 4 && (
              <InlineStack>
                <Button
                  onClick={() =>
                    setVariants([...variants, { key: String.fromCharCode(65 + variants.length), name: `Variant ${String.fromCharCode(65 + variants.length)}`, weight: 50, funnelIds: [] }])
                  }
                >
                  Add group
                </Button>
              </InlineStack>
            )}
        </BlockStack>
      </Layout.Section>
      <Layout.Section variant="oneThird">
            <Card>
              <BlockStack gap="200">
                <Text as="h2" variant="headingSm">Checklist</Text>
                <Text as="p" variant="bodySm">1. Theme editor → App embeds → turn on “A/B split tests”.</Text>
                <Text as="p" variant="bodySm">2. Post-purchase: check each group's funnel (copy, price, Spanish text) in Post Purchase. Their own on/off switch doesn't matter while the test runs.</Text>
                <Text as="p" variant="bodySm">3. Start the test, then open a test page in a private window: the cart gets <code>_zv_ab</code>.</Text>
                <Text as="p" variant="bodySm">4. Set unit costs (A/B Tests → Costs) and the brief's sample size, then run a 1–2 day A/A test first.</Text>
              </BlockStack>
            </Card>
      </Layout.Section>
    </Layout>
  );

  return (
    <Page
      backAction={{ content: "A/B tests", onAction: () => navigate("/app/experiments") }}
      title={data.isNew ? "New A/B test" : e!.name}
      subtitle={!data.isNew ? [e!.code, e!.startedAt ? `started ${new Date(e!.startedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : "not started"].filter(Boolean).join(" · ") : undefined}
      titleMetadata={!data.isNew ? <Badge tone={e!.status === "running" ? "success" : e!.status === "paused" ? "attention" : "info"}>{statusLabel[e!.status] || e!.status}</Badge> : undefined}
      primaryAction={current === "setup" ? { content: "Save", onAction: save, loading: busy } : undefined}
      secondaryActions={statusActions}
    >
      <TitleBar title={data.isNew ? "New A/B test" : e!.name} />
      <BlockStack gap="400">
        {actionData?.error && <Banner tone="critical">{actionData.error}</Banner>}
        {actionData?.warning && <Banner tone="warning">{actionData.warning}</Banner>}
        {(e as any)?.alertText && <Banner tone="warning" title="The test offer is doing worse">{(e as any).alertText}</Banner>}
        {(e as any)?.capReachedAt && <Banner tone="info">{`The test ended by itself at its cap of ${(e as any).orderCap} orders. Everyone sees the current offer.`}</Banner>}
        {type === "post_purchase" && !data.rechargeReady && (
          <Banner tone="warning">Recharge isn't connected on the server (RECHARGE_API_TOKEN), so accepted 3-month boxes will wait until it is.</Banner>
        )}
        {!data.isNew && (
          <Card padding="0">
            <Tabs tabs={TABS} selected={tab} onSelect={setTab} fitted />
          </Card>
        )}

        {current === "results" && (
          <BlockStack gap="400">
            {e && (
              <Card>
                <BlockStack gap="300">
                  <Text as="h2" variant="headingMd">Results page to share</Text>
                  <Text as="p" tone="subdued">
                    {e!.type === "pdp" ? "Orders, ad spend and CPA for each offer" : "Take rate, extra revenue and profit for each group"}, on its own page outside Shopify. Anyone with the link can read it. It shows totals only, no customer details.
                  </Text>
                  {(e as any).shareUrl && <TextField label="Link" labelHidden value={(e as any).shareUrl} readOnly autoComplete="off" />}
                  <InlineStack gap="200">
                    {(e as any).shareUrl ? (
                      <>
                        <Button
                          variant="primary"
                          onClick={() => {
                            navigator.clipboard
                              .writeText((e as any).shareUrl)
                              .then(() => (window as any).shopify?.toast?.show?.("Link copied"))
                              .catch(() => (window as any).shopify?.toast?.show?.("Select the link and copy it", { isError: true }));
                          }}
                        >
                          Copy link
                        </Button>
                        <Button url={(e as any).shareUrl} target="_blank">Open</Button>
                        <Button loading={busy} onClick={() => post({ intent: "share", on: "1" })}>Make a new link</Button>
                        <Button loading={busy} tone="critical" onClick={() => post({ intent: "share", on: "0" })}>Turn off</Button>
                      </>
                    ) : (
                      <Button variant="primary" loading={busy} onClick={() => post({ intent: "share", on: "1" })}>Create link</Button>
                    )}
                  </InlineStack>
                </BlockStack>
              </Card>
            )}
            {verdict && (
              <Card>
                <BlockStack gap="300">
                  <InlineStack align="space-between" blockAlign="center">
                    <Text as="h2" variant="headingMd">Where it stands</Text>
                    <Text as="span" variant="bodySm" tone="subdued">{`${verdict.orders.toLocaleString()} orders in the test`}</Text>
                  </InlineStack>
                  <VerdictBody v={verdict} />
                </BlockStack>
              </Card>
            )}
            {contribution && <ContributionReport report={contribution} experimentId={e!.id} isPostPurchase={type === "post_purchase"} view="summary" />}
          </BlockStack>
        )}

        {current === "money" && (
          <BlockStack gap="400">
            {contribution && <ContributionReport report={contribution} experimentId={e!.id} isPostPurchase={type === "post_purchase"} view="money" />}
            {(
              <Card>
                <BlockStack gap="300">
                  <InlineStack align="space-between">
                    <Text as="h2" variant="headingMd">Visitors, orders and upsells</Text>
                    <Text as="span" tone="subdued">
                      {e!.startedAt ? `Since ${new Date(e!.startedAt).toLocaleString()}` : "Not started yet"}
                    </Text>
                  </InlineStack>
                  <DataTable
                    columnContentTypes={["text", "numeric", "numeric", "numeric", "numeric", "numeric", "numeric", "numeric", "numeric", "numeric"]}
                    headings={["Group", "Visitors", "Orders", "Conv.", "Order rev.", "Upsell take", "Upsell rev.", "Upsell / order", "Rev. / visitor", "AOV"]}
                    rows={rows}
                  />
                  {report.slice(1).map((g: any) => (
                    <Text as="p" key={g.key} tone="subdued" variant="bodySm">
                      {g.key} vs {report[0].key}: conversion {pval(g.pValueConversion)}, upsell take {pval(g.pValueTake)}
                      {" "}(✓ = unlikely to be chance; needs 30+ per group to show).
                    </Text>
                  ))}
                  <Text as="p" tone="subdued" variant="bodySm">
                    Visitors: first visit to a test page (one per browser). Orders: placed with a test group on the cart, cancelled orders excluded.
                    Upsell take: accepted / shown for offer 1 (the offer under test). Upsell rev.: every post-purchase offer. Rev. / visitor: (order revenue + upsell revenue) / visitors.
                  </Text>
                  {((data as any).steps || []).length > 0 && (
                    <BlockStack gap="200">
                      <Text as="h3" variant="headingSm">Take rate per step and path (EN + ES)</Text>
                      <DataTable
                        columnContentTypes={["text", "text", "text", "numeric", "numeric", "numeric", "numeric", "numeric"]}
                        headings={["Path", "Step", "Group", "Shown", "Accepted", "Declined", "Take rate", "Revenue"]}
                        rows={((data as any).steps as any[]).map((r) => [
                          r.path,
                          `${r.step} · ${r.offer}`,
                          r.group,
                          r.views,
                          r.accepts,
                          r.declines,
                          `${r.takeRate}%`,
                          `$${r.revenue.toFixed(2)}`,
                        ])}
                      />
                    </BlockStack>
                  )}
                </BlockStack>
              </Card>
            )}

          </BlockStack>
        )}

        {current === "orders" && (
          <BlockStack gap="400">
            {contribution && <ContributionReport report={contribution} experimentId={e!.id} isPostPurchase={type === "post_purchase"} view="orders" />}
            {data.switches && (
              <Card>
                <BlockStack gap="200">
                  <Text as="h2" variant="headingSm">Subscription switches (30 days)</Text>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Accepted “3-month box” offers: done = subscription changed, reverted = undone after a declined charge, refund or cancellation.
                  </Text>
                  <InlineStack gap="200" wrap>
                    {Object.entries(data.switches.counts).map(([k, n]) => (
                      <Badge key={k} tone={k === "done" ? "success" : k === "failed" ? "critical" : undefined}>{`${k}: ${n}`}</Badge>
                    ))}
                  </InlineStack>
                  {(data.switches.byGroup || []).length > 0 && (
                    <Box overflowX="scroll">
                      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                        <thead>
                          <tr>
                            {["Group", "Accepted", "Switched", "Waiting", "Failed", "Undone"].map((h) => (
                              <th key={h} style={{ textAlign: h === "Group" ? "left" : "right", padding: "4px 6px", borderBottom: "1px solid #e3e3e3" }}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {data.switches.byGroup.map((g: any) => (
                            <tr key={g.group}>
                              <td style={{ padding: "4px 6px" }}>{g.group}</td>
                              {[g.accepted, g.done || 0, g.pending || 0, g.failed || 0, (g.reverted || 0) + (g.reverting || 0)].map((n: number, i: number) => (
                                <td key={i} style={{ padding: "4px 6px", textAlign: "right" }}>{n}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </Box>
                  )}
                  {data.switches.recent.slice(0, 10).map((r: any) => (
                    <Box key={r.id} padding="200" background="bg-surface-secondary" borderRadius="200">
                      <Text as="p" variant="bodySm" fontWeight="semibold">
                        {r.status} · {r.group || "no test"} · {r.kids || "?"} kid(s) · {new Date(r.createdAt).toLocaleString()}
                      </Text>
                      {r.orderId && (
                        <Text as="p" variant="bodySm">
                          <Link url={`shopify://admin/orders/${String(r.orderId).split("/").pop()}`} target="_top">Open order</Link>
                          {r.rechargeSubscriptionId ? ` · Recharge subscription ${r.rechargeSubscriptionId}` : ""}
                        </Text>
                      )}
                      {r.detail && <Text as="p" variant="bodySm" tone="subdued">{r.detail}</Text>}
                      {r.revertReason && <Text as="p" variant="bodySm" tone="caution">Undone: {r.revertReason}</Text>}
                    </Box>
                  ))}
                </BlockStack>
              </Card>
            )}
          </BlockStack>
        )}

        {current === "setup" && setup}
      </BlockStack>
    </Page>
  );
}
