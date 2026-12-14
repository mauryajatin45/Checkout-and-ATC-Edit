import { Badge, Banner, BlockStack, Box, Button, Card, Divider, InlineGrid, InlineStack, Layout, Page, ProgressBar, Text } from "@shopify/polaris";

export type Attention = { tone: "critical" | "warning"; title: string; detail: string; url: string; action: string };
export type TestSummary = {
  id: string;
  name: string;
  code: string;
  live: string;
  orders: number;
  samplePct: number | null;
  verdict: string;
  verdictTone: "success" | "attention" | "info";
  groups: Array<{ label: string; perOrder: string; vsControl: string | null; tone?: "success" | "critical" }>;
  health: string | null;
};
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
                      <Text as="p" variant="bodySm" tone="subdued">{`${t.code} · live ${t.live} · ${t.orders.toLocaleString()} orders`}</Text>
                    </BlockStack>
                    <Button onClick={() => go(`/app/experiments/${t.id}`)}>Open results</Button>
                  </InlineStack>
                  <Box background={t.verdictTone === "success" ? "bg-surface-success" : t.verdictTone === "attention" ? "bg-surface-warning" : "bg-surface-secondary"} padding="300" borderRadius="200">
                    <Text as="p" fontWeight="semibold">{t.verdict}</Text>
                  </Box>
                  <InlineGrid columns={{ xs: 1, sm: t.groups.length }} gap="300">
                    {t.groups.map((g) => (
                      <Box key={g.label} borderColor="border" borderWidth="025" borderRadius="200" padding="300">
                        <BlockStack gap="050">
                          <Text as="p" variant="bodySm" tone="subdued">{g.label}</Text>
                          <Text as="p" variant="headingLg">{g.perOrder}</Text>
                          <Text as="p" variant="bodySm" tone={g.tone === "success" ? "success" : g.tone === "critical" ? "critical" : "subdued"}>
                            {g.vsControl ?? "profit per order (baseline)"}
                          </Text>
                        </BlockStack>
                      </Box>
                    ))}
                  </InlineGrid>
                  {t.samplePct !== null && (
                    <BlockStack gap="100">
                      <InlineStack align="space-between">
                        <Text as="p" variant="bodySm" tone="subdued">Progress to a reliable answer</Text>
                        <Text as="p" variant="bodySm" tone="subdued">{`${t.samplePct}%`}</Text>
                      </InlineStack>
                      <ProgressBar progress={t.samplePct} size="small" />
                    </BlockStack>
                  )}
                  {t.health && <Text as="p" variant="bodySm" tone="caution">{`⚠ ${t.health}`}</Text>}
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
