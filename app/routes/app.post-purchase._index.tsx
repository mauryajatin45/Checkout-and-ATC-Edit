import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { useLoaderData, useNavigate, useSubmit, useNavigation, useActionData, useSearchParams } from "@remix-run/react";
import { ImportExportCard } from "../components/ImportExportCard";
import { PostPurchaseResults, RESULT_PERIODS } from "../components/PostPurchaseResults";
import { SetupTip } from "../components/SetupTip";
import { useState } from "react";
import {
  Page,
  Card,
  IndexTable,
  Text,
  Badge,
  Button,
  InlineStack,
  BlockStack,
  EmptyState,
  Box,
  Banner,
  Thumbnail,
  Tabs,
  List,
} from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import {
  ensureStore,
  listFunnels,
  setFunnelEnabled,
  deleteFunnel,
  duplicateFunnel,
  nextBoxSummary,
  getFunnel,
  createFunnel,
  updateFunnel,
  validateFunnel,
} from "../models/postPurchase.server";
import { rechargeConfigured } from "../lib/recharge.server";
import { funnelPerformance, type Period } from "../lib/funnelPerformance.server";
import { offerResults } from "../lib/offerResults";
import {
  parseJsonArray,
  type TriggerProduct,
} from "../lib/postPurchase.shared";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  await ensureStore(session.shop, session.accessToken || undefined);
  const since = new Date(Date.now() - 48 * 3600000);
  const p = new URL(request.url).searchParams.get("period");
  const period = (RESULT_PERIODS.some(([k]) => k === p) ? p : "7d") as Period;
  const [funnels, perf, callGroups, recentCalls, nextBox] = await Promise.all([
    listFunnels(session.shop),
    funnelPerformance(session.shop, period),
    prisma.extensionLog.groupBy({
      by: ["path", "status"],
      where: { createdAt: { gte: since }, path: { startsWith: "/api/post-purchase" } },
      _count: { _all: true },
      _max: { createdAt: true },
    }),
    prisma.extensionLog.findMany({
      where: { OR: [{ path: { startsWith: "/api/post-purchase" } }, { path: "/api/thank-you/three-month" }], NOT: { method: "OPTIONS" } },
      orderBy: { createdAt: "desc" },
      take: 80,
      select: { path: true, method: true, status: true, detail: true, createdAt: true },
    }),
    nextBoxSummary(session.shop),
  ]);
  return json({
    funnels,
    byFunnel: Object.fromEntries((perf?.funnels || []).map((f) => [f.id, { saw: f.pages, took: f.takers, rate: f.takeRate, revenue: f.revenue, inTest: f.inTest }])),
    results: {
      period,
      saw: perf?.total.pages || 0,
      took: perf?.total.takers || 0,
      revenue: perf?.total.revenue || 0,
      previous: perf?.previous || null,
      offers: offerResults((perf?.funnels || []) as Parameters<typeof offerResults>[0]),
    },
    shop: session.shop,
    callGroups,
    recentCalls,
    nextBox,
    rechargeReady: rechargeConfigured(),
  });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent") || "");
  const id = String(form.get("id") || "");
  if (intent === "import") {
    try {
      const list = JSON.parse(String(form.get("payload") || "[]"));
      if (!Array.isArray(list)) throw new Error("Expected a JSON array of funnels");
      // Validate everything first, so a bad entry doesn't leave a half-imported set.
      for (const [i, f] of list.entries()) {
        const problem = validateFunnel(f);
        if (problem) throw new Error(`Funnel ${i + 1} (${f?.name || "no name"}): ${problem}`);
      }
      for (const f of list) {
        if (f.id && (await getFunnel(session.shop, String(f.id)))) await updateFunnel(session.shop, String(f.id), f);
        else await createFunnel(session.shop, f);
      }
      return json({ ok: true, message: `Imported ${list.length} funnel(s)` });
    } catch (err: any) {
      return json({ error: `Import failed: ${err.message}` }, { status: 400 });
    }
  }
  if (intent === "retry_next_box") {
    // Failed "add to my next box" requests go back in the queue with their offer's current Recharge subscription variant.
    // Failed rows, plus pending rows stuck from a time the server had no Recharge token.
    const failed = await prisma.nextBoxRequest.findMany({
      where: {
        shop: session.shop,
        OR: [{ status: "failed" }, { status: "pending", detail: { startsWith: "Waiting for RECHARGE_API_TOKEN" } }],
      },
    });
    const offers = await prisma.postPurchaseOffer.findMany({
      where: { id: { in: [...new Set(failed.map((r) => r.offerId))] } },
      select: { id: true, subVariantId: true },
    });
    const sub = new Map(offers.map((o) => [o.id, o.subVariantId]));
    let n = 0;
    for (const r of failed) {
      const subVariantId = sub.get(r.offerId) || null;
      if (!subVariantId) continue; // retrying without the fix would fail the same way
      await prisma.nextBoxRequest.update({
        where: { id: r.id },
        data: { status: "pending", attempts: 0, createdAt: new Date(), nextAttemptAt: new Date(), subVariantId, detail: "Retried" },
      });
      n++;
    }
    return json({ ok: true, message: n ? `${n} request(s) back in the queue` : "Nothing to retry: set a Recharge subscription variant on the offer first" });
  }
  if (!id) return json({ error: "Missing id" }, { status: 400 });
  try {
    if (intent === "toggle") await setFunnelEnabled(session.shop, id, form.get("enabled") === "true");
    else if (intent === "delete") await deleteFunnel(session.shop, id);
    else if (intent === "duplicate") await duplicateFunnel(session.shop, id);
    else return json({ error: "Unknown action" }, { status: 400 });
    return json({ ok: true });
  } catch (err: any) {
    return json({ error: err.message }, { status: 500 });
  }
};

const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function PostPurchaseIndex() {
  const { funnels, byFunnel, results, shop, callGroups, recentCalls, nextBox, rechargeReady } = useLoaderData<typeof loader>();
  const importResult = useActionData<typeof action>() as any;
  const exportJson = JSON.stringify(
    funnels.map((f: any) => ({
      id: f.id,
      name: f.name,
      enabled: f.enabled,
      priority: f.priority,
      triggerType: f.triggerType,
      triggerProducts: parseJsonArray(f.triggerProducts),
      buyerType: f.buyerType,
      includeVariants: parseJsonArray(f.includeVariants),
      excludeVariants: parseJsonArray(f.excludeVariants),
      timerMinutes: f.timerMinutes,
      steps: f.steps.map(({ id: _id, funnelId: _f, createdAt: _c, updatedAt: _u, position: _p, bullets, ...rest }: any) => ({
        ...rest,
        bullets: parseJsonArray(bullets),
      })),
    })),
    null,
    2,
  );
  const navigate = useNavigate();
  const submit = useSubmit();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";
  const [tab, setTab] = useState(0);
  const [, setParams] = useSearchParams();
  const periodName = RESULT_PERIODS.find(([k]) => k === results.period)?.[1] || "";

  const storeHandle = shop.replace(".myshopify.com", "");

  const post = (intent: string, id: string, extra: Record<string, string> = {}) => {
    const fd = new FormData();
    fd.append("intent", intent);
    fd.append("id", id);
    for (const [k, v] of Object.entries(extra)) fd.append(k, v);
    submit(fd, { method: "post" });
  };

  const rows = funnels.map((f, index) => {
    const s = byFunnel[f.id] || { saw: 0, took: 0, rate: 0, revenue: 0, inTest: false };
    const triggers = parseJsonArray<TriggerProduct>(f.triggerProducts);
    const first = f.steps[0];
    return (
      <IndexTable.Row id={f.id} key={f.id} position={index} onClick={() => navigate(`/app/post-purchase/${f.id}`)}>
        <IndexTable.Cell>
          <InlineStack gap="300" blockAlign="center" wrap={false}>
            <Thumbnail size="small" alt="" source={first?.imageUrl || "https://cdn.shopify.com/s/files/1/0757/9955/files/empty-state.svg"} />
            <BlockStack gap="050">
              <Text as="span" variant="bodyMd" fontWeight="semibold">{f.name}</Text>
              <Text as="span" variant="bodySm" tone="subdued">
                {f.steps.length} offer{f.steps.length === 1 ? "" : "s"} · {first?.productTitle || "—"}
              </Text>
            </BlockStack>
          </InlineStack>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Badge tone={f.enabled ? "success" : s.inTest ? "info" : undefined}>{f.enabled ? "Live" : s.inTest ? "In A/B test" : "Paused"}</Badge>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text as="span" variant="bodySm">
            {f.triggerType === "all" ? "All orders" : triggers.map((t) => t.title).join(", ") || "—"}
          </Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <BlockStack gap="050" inlineAlign="end">
            <Text as="span" numeric fontWeight="semibold">{s.saw ? `${s.rate.toFixed(1)}%` : "–"}</Text>
            <Text as="span" variant="bodySm" tone="subdued" numeric>{`${s.took.toLocaleString()} of ${s.saw.toLocaleString()}`}</Text>
          </BlockStack>
        </IndexTable.Cell>
        <IndexTable.Cell><Text as="span" numeric fontWeight="semibold">{money(s.revenue)}</Text></IndexTable.Cell>
        <IndexTable.Cell>
          <div onClick={(e) => e.stopPropagation()}>
            <InlineStack gap="200" align="end" wrap={false}>
              <Button size="slim" disabled={busy} onClick={() => post("toggle", f.id, { enabled: String(!f.enabled) })}>
                {f.enabled ? "Pause" : "Go live"}
              </Button>
              <Button size="slim" variant="tertiary" disabled={busy} onClick={() => post("duplicate", f.id)}>Duplicate</Button>
              <Button
                size="slim"
                variant="tertiary"
                tone="critical"
                disabled={busy}
                onClick={() => {
                  if (confirm(`Delete "${f.name}"? Its stats are deleted too.`)) post("delete", f.id);
                }}
              >
                Delete
              </Button>
            </InlineStack>
          </div>
        </IndexTable.Cell>
      </IndexTable.Row>
    );
  });

  const errorCalls = callGroups.filter((g) => g.status >= 400).reduce((x, g) => x + g._count._all, 0);
  const toFix = (nextBox.counts.failed || 0) + (nextBox.stuck || 0) + (errorCalls ? 1 : 0);
  const TABS = [
    { id: "results", content: "Results" },
    { id: "funnels", content: `Funnels (${funnels.length})` },
    { id: "health", content: toFix ? `Health checks · ${toFix} to look at` : "Health checks" },
    { id: "import", content: "Import / export" },
  ];

  return (
    <Page
      title="Post-purchase offers"
      subtitle="One-click offers shown right after payment, before the thank-you page. Charged to the same card."
      primaryAction={{ content: "Create funnel", onAction: () => navigate("/app/post-purchase/new") }}
      secondaryActions={[{ content: "Every number", onAction: () => navigate(`/app/post-purchase/performance?period=${results.period}`) }]}
    >
      <TitleBar title="Post-purchase offers" />
      <BlockStack gap="400">
        <Card padding="0">
          <Tabs tabs={TABS} selected={tab} onSelect={setTab} />
        </Card>

        {tab === 0 && (
          <PostPurchaseResults
            data={results}
            onPeriod={(k) => setParams(new URLSearchParams({ period: k }), { preventScrollReset: true })}
          />
        )}

        {tab === 1 && (
          <BlockStack gap="400">
          <Card padding="0">
              {funnels.length === 0 ? (
                <Box padding="500">
                  <EmptyState
                    heading="Create your first post-purchase funnel"
                    action={{ content: "Create funnel", onAction: () => navigate("/app/post-purchase/new") }}
                    image="https://cdn.shopify.com/s/files/1/0262/4071/2726/files/emptystate-files.png"
                  >
                    <p>Pick which orders it shows on, the product to offer and the discount. Up to 3 offers per order.</p>
                  </EmptyState>
                </Box>
              ) : (
                <IndexTable
                  resourceName={{ singular: "funnel", plural: "funnels" }}
                  itemCount={funnels.length}
                  selectable={false}
                  headings={[
                    { title: "Funnel" },
                    { title: "Status" },
                    { title: "Shows on orders with" },
                    { title: `Take rate, ${periodName.toLowerCase()}`, alignment: "end" },
                    { title: "Extra revenue", alignment: "end" },
                    { title: "", alignment: "end" },
                  ]}
                >
                  {rows}
                </IndexTable>
              )}
            </Card>
            <SetupTip id="post-purchase" title="Setup and how a funnel is picked">
              <BlockStack gap="200">
                <Text as="p">
                  Shopify runs one post-purchase app at a time: Settings → Checkout → Post-purchase page → pick “Checkout and ATC”.
                  Until then funnels are saved but not shown.
                </Text>
                <InlineStack>
                  <Button url={`https://admin.shopify.com/store/${storeHandle}/settings/checkout#post-purchase`} target="_blank">Open checkout settings</Button>
                </InlineStack>
              <List>
                <List.Item>Only live funnels are used. When several match an order, the highest priority wins. Priority 100 with &quot;includes these variants&quot; also wins over A/B tests.</List.Item>
                <List.Item>Shopify shows the page only for online-store orders with a shipping address, $0.50 or more.</List.Item>
                <List.Item>An offer is skipped if the order already contains that product (you can turn this off per offer).</List.Item>
                <List.Item>Take rate = customers who took an offer ÷ customers who saw one. Each customer counts once. Revenue is what they were charged.</List.Item>
              </List>
              </BlockStack>
            </SetupTip>
          </BlockStack>
        )}

        {tab === 2 && (
          <BlockStack gap="400">
          <Card>
            <BlockStack gap="200">
              <Text as="h2" variant="headingSm">“Add to my next box” subscriptions (last 30 days)</Text>
              {!rechargeReady && (
                <Banner tone="warning">
                  RECHARGE_API_TOKEN isn't set on the server, so accepted offers wait in the queue until it is.
                </Banner>
              )}
              <Text as="p" variant="bodySm" tone="subdued">
                Accepted offers are added to the customer's Recharge subscriptions within a few minutes, on the same date as
                their next box, then moved to the recurring price after the first delivery is charged.
              </Text>
              <InlineStack gap="300">
                {["pending", "created", "done", "skipped", "failed"].map((k) => (
                  <Badge key={k} tone={k === "failed" ? "critical" : k === "done" || k === "created" ? "success" : undefined}>
                    {`${k}: ${nextBox.counts[k] || 0}`}
                  </Badge>
                ))}
              </InlineStack>
              {(nextBox.counts.failed || 0) + (nextBox.stuck || 0) > 0 && (
                <InlineStack>
                  <Button
                    onClick={() => {
                      const fd = new FormData();
                      fd.append("intent", "retry_next_box");
                      submit(fd, { method: "post" });
                    }}
                  >
                    {`Retry ${(nextBox.counts.failed || 0) + (nextBox.stuck || 0)} (${nextBox.counts.failed || 0} failed, ${nextBox.stuck || 0} stuck): adds them to the customers' next box now`}
                  </Button>
                </InlineStack>
              )}
              {nextBox.recent.map((r) => (
                <Text as="p" variant="bodySm" key={r.id}>
                  {`${new Date(r.createdAt).toLocaleString()} · ${r.status}${r.customerId ? ` · customer ${r.customerId}` : ""} · ${r.firstPrice} first, then ${r.recurringPrice}${r.detail ? ` · ${r.detail}` : ""} · last checked ${new Date(r.updatedAt).toLocaleString()}`}
                </Text>
              ))}
            </BlockStack>
          </Card>
          <Card>
            <BlockStack gap="200">
              <Text as="h2" variant="headingSm">Checkout connection (last 48 hours)</Text>
              <Text as="p" variant="bodySm" tone="subdued">
                Every call Shopify's post-purchase page makes to this app. No calls after real card orders means Shopify isn't
                running the page at all (app access or the Settings → Checkout choice); non-200 statuses mean it runs but our server
                refuses it.
              </Text>
              {callGroups.length === 0 ? (
                <Text as="p" fontWeight="semibold">No calls yet.</Text>
              ) : (
                <List>
                  {callGroups.map((g) => (
                    <List.Item key={g.path + g.status}>
                      {`${g.path} · status ${g.status} · ${g._count._all} calls · last ${g._max.createdAt ? new Date(g._max.createdAt).toLocaleString() : "—"}`}
                    </List.Item>
                  ))}
                </List>
              )}
              {recentCalls.length > 0 && (
                <BlockStack gap="050">
                  <Text as="p" variant="bodySm" tone="subdued">Latest calls (80, newest first)</Text>
                  <div style={{ maxHeight: 360, overflowY: "auto" }}>
                  {recentCalls.map((c, i) => (
                    <Text as="p" variant="bodySm" key={i}>
                      {`${new Date(c.createdAt).toLocaleString()} · ${c.method} ${c.path} · ${c.status}${c.detail ? ` · ${c.detail}` : ""}`}
                    </Text>
                  ))}
                  </div>
                </BlockStack>
              )}
            </BlockStack>
          </Card>
          </BlockStack>
        )}

        {tab === 3 && (
          <ImportExportCard
            what="funnels"
            exportJson={exportJson}
            error={importResult?.error || importResult?.message || null}
            onImport={(text) => {
              const fd = new FormData();
              fd.append("intent", "import");
              fd.append("payload", text);
              submit(fd, { method: "post" });
            }}
          />
        )}
      </BlockStack>
    </Page>
  );
}
