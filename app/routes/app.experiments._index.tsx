import { useEffect } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json, redirect } from "@remix-run/node";
import { useActionData, useLoaderData, useNavigate, useNavigation, useSubmit } from "@remix-run/react";
import { useState } from "react";
import { Badge, Banner, BlockStack, Button, Card, EmptyState, IndexTable, InlineStack, List, Page, Tabs, Text } from "@shopify/polaris";
import { SetupTip } from "../components/SetupTip";
import { TitleBar } from "@shopify/app-bridge-react";
import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { listExperiments, publishConfig, setExperimentStatus } from "../models/experiments.server";
import { AA_TEST_KEY, createKidsAATest, createKidsThreeMonthTest, KIDS_TEST_KEY } from "../lib/abTemplates.server";
import { parseJsonArray } from "../lib/postPurchase.shared";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const tests = await listExperiments(session.shop);
  const ids = tests.map((t) => t.id);
  const [visitors, orders] = await Promise.all([
    prisma.experimentVisitor.groupBy({ by: ["experimentId"], where: { experimentId: { in: ids } }, _count: { _all: true } }),
    prisma.experimentOrder.groupBy({ by: ["experimentId"], where: { experimentId: { in: ids }, cancelled: false, kind: "first", excluded: false }, _count: { _all: true } }),
  ]);
  return json({
    shop: session.shop,
    hasKidsTest: tests.some((t) => t.key === KIDS_TEST_KEY),
    kidsTestRebuildable: tests.some((t) => t.key === KIDS_TEST_KEY && !t.startedAt),
    hasAATest: tests.some((t) => t.key === AA_TEST_KEY),
    tests: tests.map((t) => ({
      id: t.id,
      key: t.key,
      name: t.name,
      type: t.type,
      status: t.status,
      pages: parseJsonArray<string>(t.pages),
      groups: t.variants.map((v) => `${v.key} ${v.weight}%`).join(" / "),
      visitors: visitors.find((v) => v.experimentId === t.id)?._count._all || 0,
      orders: orders.find((v) => v.experimentId === t.id)?._count._all || 0,
      startedAt: t.startedAt,
    })),
  });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent") || "");
  try {
    if (intent === "template-kids") {
      const r = await createKidsThreeMonthTest(session.shop, admin, { rebuild: form.get("rebuild") === "1" });
      return redirect(`/app/experiments/${r.id}`);
    }
    if (intent === "template-aa") {
      const r = await createKidsAATest(session.shop);
      return redirect(`/app/experiments/${r.id}`);
    }
    if (intent === "status") {
      await setExperimentStatus(session.shop, String(form.get("id")), String(form.get("status")));
      const pub = await publishConfig(session.shop, admin);
      return json({ ok: true, warning: pub.ok ? null : `Saved, but the storefront config wasn't updated: ${pub.error}` });
    }
    return json({ error: "Unknown action" }, { status: 400 });
  } catch (err: any) {
    return json({ error: err?.message || "Failed" }, { status: 400 });
  }
};

const STATUS_TONE: Record<string, any> = { running: "success", paused: "attention", ended: undefined, draft: "info" };
const STATUS_LABEL: Record<string, string> = { running: "Running", paused: "Paused", ended: "Ended", draft: "Draft" };
const VIEWS = [
  { id: "active", content: "Running and drafts", match: (s: string) => s !== "ended" },
  { id: "ended", content: "Ended", match: (s: string) => s === "ended" },
  { id: "all", content: "All", match: () => true },
];

export default function ExperimentsIndex() {
  const { tests, hasKidsTest, kidsTestRebuildable, hasAATest } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>() as any;
  const navigate = useNavigate();
  const submit = useSubmit();
  const busy = useNavigation().state !== "idle";
  const [view, setView] = useState(0);

  useEffect(() => {
    if (actionData?.ok) (window as any).shopify?.toast?.show?.("Updated");
  }, [actionData]);

  const act = (data: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(data)) fd.append(k, v);
    submit(fd, { method: "post" });
  };

  const shown = tests
    .filter((t) => VIEWS[view].match(t.status))
    .sort((a, b) => (a.status === "running" ? 0 : 1) - (b.status === "running" ? 0 : 1));

  return (
    <Page
      title="A/B tests"
      subtitle="Split visitors into groups and compare offers by profit per order."
      primaryAction={{ content: "New test", onAction: () => navigate("/app/experiments/new") }}
      secondaryActions={[
        { content: "Unit costs", onAction: () => navigate("/app/experiments/costs") },
        ...(!hasKidsTest
          ? [{ content: "Create the kids 3-month box test", loading: busy, onAction: () => act({ intent: "template-kids" }) }]
          : kidsTestRebuildable
            ? [{ content: "Rebuild the kids test (not started yet)", loading: busy, onAction: () => act({ intent: "template-kids", rebuild: "1" }) }]
            : []),
        ...(hasKidsTest && !hasAATest ? [{ content: "Create the A/A check", loading: busy, onAction: () => act({ intent: "template-aa" }) }] : []),
      ]}
    >
      <TitleBar title="A/B tests" />
      <BlockStack gap="400">
        {actionData?.error && <Banner tone="critical">{actionData.error}</Banner>}
        {actionData?.warning && <Banner tone="warning">{actionData.warning}</Banner>}
        <Card padding="0">
          {tests.length === 0 ? (
            <EmptyState
              heading="No tests yet"
              action={{ content: "New test", onAction: () => navigate("/app/experiments/new") }}
              image="https://cdn.shopify.com/s/files/1/0262/4071/2726/files/emptystate-files.png"
            >
              <p>Post-purchase tests send each group to its own funnel. Product page tests tag the page so each group sees its own offer.</p>
            </EmptyState>
          ) : (
            <>
              <Tabs tabs={VIEWS.map((v) => ({ id: v.id, content: `${v.content} (${tests.filter((t) => v.match(t.status)).length})` }))} selected={view} onSelect={setView} />
              <IndexTable
                resourceName={{ singular: "test", plural: "tests" }}
                itemCount={shown.length}
                selectable={false}
                emptyState={<div style={{ padding: 24 }}><Text as="p" tone="subdued" alignment="center">Nothing here.</Text></div>}
                headings={[{ title: "Test" }, { title: "Status" }, { title: "Groups" }, { title: "Visitors", alignment: "end" }, { title: "Orders", alignment: "end" }, { title: "" }]}
              >
                {shown.map((t, i) => (
                  <IndexTable.Row id={t.id} key={t.id} position={i} onClick={() => navigate(`/app/experiments/${t.id}`)}>
                    <IndexTable.Cell>
                      <BlockStack gap="050">
                        <Text as="span" fontWeight="semibold">{t.name}</Text>
                        <Text as="span" tone="subdued" variant="bodySm">{`${t.type === "pdp" ? "Product page" : "Post-purchase"} · ${t.pages.join(", ")}`}</Text>
                      </BlockStack>
                    </IndexTable.Cell>
                    <IndexTable.Cell>
                      <Badge tone={STATUS_TONE[t.status]}>{STATUS_LABEL[t.status] || t.status}</Badge>
                    </IndexTable.Cell>
                    <IndexTable.Cell>{t.groups}</IndexTable.Cell>
                    <IndexTable.Cell><Text as="span" alignment="end" numeric>{t.visitors.toLocaleString()}</Text></IndexTable.Cell>
                    <IndexTable.Cell><Text as="span" alignment="end" numeric>{t.orders.toLocaleString()}</Text></IndexTable.Cell>
                    <IndexTable.Cell>
                      <div onClick={(ev) => ev.stopPropagation()}>
                        <InlineStack gap="100" align="end">
                          {t.status !== "running" && t.status !== "ended" && (
                            <Button size="slim" onClick={() => act({ intent: "status", id: t.id, status: "running" })}>Start</Button>
                          )}
                          {t.status === "running" && <Button size="slim" variant="tertiary" onClick={() => act({ intent: "status", id: t.id, status: "paused" })}>Pause</Button>}
                        </InlineStack>
                      </div>
                    </IndexTable.Cell>
                  </IndexTable.Row>
                ))}
              </IndexTable>
            </>
          )}
        </Card>
        <SetupTip id="ab-tests" title="How A/B tests work">
          <List>
            <List.Item>Turn on the “A/B split tests” app embed in the theme editor (once).</List.Item>
            <List.Item>A visitor gets a group on their first visit to a test page and keeps it (same browser), on the EN and ES page alike.</List.Item>
            <List.Item>The group rides on the cart, so the order and the post-purchase page know it.</List.Item>
            <List.Item>Run one test at a time on the same traffic, and agree the number of orders per group before reading results.</List.Item>
          </List>
        </SetupTip>
      </BlockStack>
    </Page>
  );
}
