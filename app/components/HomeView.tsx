import { Badge, Banner, BlockStack, Box, Button, Card, Divider, InlineGrid, InlineStack, Layout, Page, Text } from "@shopify/polaris";
import type { Verdict } from "../lib/testVerdict";
import { VerdictBody } from "./VerdictCard";

export type Attention = { tone: "critical" | "warning"; title: string; detail: string; url: string; action: string };
export type TestSummary = { id: string; name: string; code: string; live: string; verdict: Verdict };
export type Feature = { name: string; what: string; status: "Live" | "Off" | "Partly live"; detail: string; url: string };
export type HomeData = {
  attention: Attention[];
  money: { label: string; value: string; sub: string }[];
  tests: TestSummary[];
  features: Feature[];
};

const STATUS_TONE: Record<Feature["status"], "success" | "attention" | undefined> = { Live: "success", "Partly live": "attention", Off: undefined };

/** The app home: is everything running, what did it make, and does anything need me? Pure view so it can be previewed. */
export function HomeView({ data, go }: { data: HomeData; go: (url: string) => void }) {
  const first = data.attention[0];
  return (
    <Page title="Overview" subtitle="Your checkout and post-purchase tools at a glance">
      <Layout>
        {/* 1. Needs attention: one banner, the rest listed inside it. */}
        <Layout.Section>
          {first ? (
            <Banner
              tone={first.tone}
              title={data.attention.length === 1 ? first.title : `${data.attention.length} things need a look`}
              action={{ content: first.action, onAction: () => go(first.url) }}
            >
              {data.attention.length === 1 ? (
                <p>{first.detail}</p>
              ) : (
                <BlockStack gap="100">
                  {data.attention.map((a, i) => (
                    <Text as="p" key={i}>
                      <Text as="span" fontWeight="semibold">{a.title}</Text> — {a.detail}
                    </Text>
                  ))}
                </BlockStack>
              )}
            </Banner>
          ) : (
            <Card>
              <InlineStack gap="300" blockAlign="center" wrap={false}>
                <span style={{ whiteSpace: "nowrap" }}><Badge tone="success">All good</Badge></span>
                <Text as="p" tone="subdued">No failed subscription switches, no checkout extension errors and no test health warnings.</Text>
              </InlineStack>
            </Card>
          )}
        </Layout.Section>

        {/* 2. Money row */}
        <Layout.Section>
          <InlineGrid columns={{ xs: 1, sm: 2, md: data.money.length }} gap="400">
            {data.money.map((m) => (
              <Card key={m.label}>
                <BlockStack gap="100">
                  <Text as="p" variant="bodySm" tone="subdued">{m.label}</Text>
                  <Text as="p" variant="headingXl">{m.value}</Text>
                  <Text as="p" variant="bodySm" tone="subdued">{m.sub}</Text>
                </BlockStack>
              </Card>
            ))}
          </InlineGrid>
        </Layout.Section>

        {/* 3. Running tests with a plain-language verdict */}
        <Layout.Section>
          <Card>
            <BlockStack gap="400">
              <InlineStack align="space-between" blockAlign="center">
                <Text as="h2" variant="headingMd">Running A/B tests</Text>
                <Button variant="plain" onClick={() => go("/app/experiments")}>All tests</Button>
              </InlineStack>
              {data.tests.length === 0 && <Text as="p" tone="subdued">No test is running right now.</Text>}
              {data.tests.map((t, i) => (
                <BlockStack gap="300" key={t.id}>
                  {i > 0 && <Divider />}
                  <InlineStack align="space-between" blockAlign="start" gap="200">
                    <BlockStack gap="050">
                      <Text as="h3" variant="headingSm">{t.name}</Text>
                      <Text as="p" variant="bodySm" tone="subdued">{`${t.code} · live ${t.live} · ${t.verdict.orders.toLocaleString()} orders`}</Text>
                    </BlockStack>
                    <Button onClick={() => go(`/app/experiments/${t.id}`)}>Open results</Button>
                  </InlineStack>
                  <VerdictBody v={t.verdict} />
                </BlockStack>
              ))}
            </BlockStack>
          </Card>
        </Layout.Section>

        {/* 4. Every tool and whether it's on */}
        <Layout.Section>
          <Card padding="0">
            <Box padding="400">
              <Text as="h2" variant="headingMd">Your tools</Text>
            </Box>
            {data.features.map((f, i) => (
              <div key={f.name}>
                <Divider />
                <div role="button" tabIndex={0} onClick={() => go(f.url)} onKeyDown={(e) => e.key === "Enter" && go(f.url)} style={{ cursor: "pointer" }}>
                  <Box paddingInline="400" paddingBlock="300">
                    <InlineStack align="space-between" blockAlign="center" wrap={false} gap="400">
                      <BlockStack gap="050">
                        <Text as="span" variant="bodyMd" fontWeight="semibold">{f.name}</Text>
                        <Text as="span" variant="bodySm" tone="subdued">{f.what}</Text>
                        <Text as="span" variant="bodySm">{f.detail}</Text>
                      </BlockStack>
                      <span style={{ whiteSpace: "nowrap" }}><Badge tone={STATUS_TONE[f.status]}>{f.status}</Badge></span>
                    </InlineStack>
                  </Box>
                </div>
              </div>
            ))}
          </Card>
        </Layout.Section>
        <Layout.Section>
          <Box paddingBlockEnd="800" />
        </Layout.Section>
      </Layout>
    </Page>
  );
}
