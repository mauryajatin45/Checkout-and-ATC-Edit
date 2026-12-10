import { useEffect } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json, redirect } from "@remix-run/node";
import { useActionData, useLoaderData, useNavigate, useNavigation, useSubmit } from "@remix-run/react";
import { Badge, Banner, BlockStack, Button, Card, EmptyState, IndexTable, InlineStack, Layout, List, Page, Text } from "@shopify/polaris";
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

export default function ExperimentsIndex() {
  const { tests, hasKidsTest, kidsTestRebuildable, hasAATest } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>() as any;
  const navigate = useNavigate();
  const submit = useSubmit();
  const busy = useNavigation().state !== "idle";

  useEffect(() => {
    if (actionData?.ok) (window as any).shopify?.toast?.show?.("Updated");
  }, [actionData]);

  const act = (data: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(data)) fd.append(k, v);
    submit(fd, { method: "post" });
  };

  return (
    <Page
      title="A/B Tests"
      subtitle="Split visitors into groups that stay put, then compare conversion, upsell take rate and revenue per visitor."
      primaryAction={{ content: "New test", onAction: () => navigate("/app/experiments/new") }}
      secondaryActions={[
        ...(!hasKidsTest
          ? [{ content: "Create the kids 3-month box test", loading: busy, onAction: () => act({ intent: "template-kids" }) }]
          : kidsTestRebuildable
            ? [{ content: "Rebuild the kids test (not started yet)", loading: busy, onAction: () => act({ intent: "template-kids", rebuild: "1" }) }]
            : []),
        ...(hasKidsTest && !hasAATest ? [{ content: "Create the A/A check", loading: busy, onAction: () => act({ intent: "template-aa" }) }] : []),
        { content: "Costs", onAction: () => navigate("/app/experiments/costs") },
      ]}
    >
      <TitleBar title="A/B Tests" />
      <Layout>
        <Layout.Section>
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
                  <p>Post-purchase tests send each group to its own funnel. PDP tests tag the page so each group sees its own offer.</p>
                </EmptyState>
              ) : (
                <IndexTable
                  resourceName={{ singular: "test", plural: "tests" }}
                  itemCount={tests.length}
                  selectable={false}
                  headings={[{ title: "Test" }, { title: "Type" }, { title: "Status" }, { title: "Groups" }, { title: "Visitors" }, { title: "Orders" }, { title: "" }]}
                >
                  {tests.map((t, i) => (
                    <IndexTable.Row id={t.id} key={t.id} position={i} onClick={() => navigate(`/app/experiments/${t.id}`)}>
                      <IndexTable.Cell>
                        <BlockStack gap="050">
                          <Text as="span" fontWeight="semibold">{t.name}</Text>
                          <Text as="span" tone="subdued" variant="bodySm">{t.key} · {t.pages.join(", ")}</Text>
                        </BlockStack>
                      </IndexTable.Cell>
                      <IndexTable.Cell>{t.type === "pdp" ? "PDP" : "Post-purchase"}</IndexTable.Cell>
                      <IndexTable.Cell>
                        <Badge tone={STATUS_TONE[t.status]}>{t.status}</Badge>
                      </IndexTable.Cell>
                      <IndexTable.Cell>{t.groups}</IndexTable.Cell>
                      <IndexTable.Cell>{t.visitors.toLocaleString()}</IndexTable.Cell>
                      <IndexTable.Cell>{t.orders.toLocaleString()}</IndexTable.Cell>
                      <IndexTable.Cell>
                        <InlineStack gap="100">
                          {t.status !== "running" && t.status !== "ended" && (
                            <Button size="micro" variant="primary" onClick={() => act({ intent: "status", id: t.id, status: "running" })}>Start</Button>
                          )}
                          {t.status === "running" && <Button size="micro" onClick={() => act({ intent: "status", id: t.id, status: "paused" })}>Pause</Button>}
                        </InlineStack>
                      </IndexTable.Cell>
                    </IndexTable.Row>
                  ))}
                </IndexTable>
              )}
            </Card>
          </BlockStack>
        </Layout.Section>
        <Layout.Section variant="oneThird">
          <Card>
            <BlockStack gap="200">
              <Text as="h2" variant="headingSm">How it works</Text>
              <List>
                <List.Item>Turn on the “A/B split tests” app embed in the theme editor (once).</List.Item>
                <List.Item>A visitor gets a group on their first visit to a test page and keeps it (same browser), on the EN and ES page alike.</List.Item>
                <List.Item>The group rides on the cart, so the order and the post-purchase page know it.</List.Item>
                <List.Item>Run one test at a time on the same traffic, and agree the number of orders per group before reading results.</List.Item>
              </List>
            </BlockStack>
          </Card>
        </Layout.Section>
      </Layout>
    </Page>
  );
}
