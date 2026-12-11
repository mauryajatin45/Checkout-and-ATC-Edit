import { Fragment } from "react";
import type { LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { useLoaderData, useSearchParams } from "@remix-run/react";
import { Badge, BlockStack, Box, Button, ButtonGroup, Card, DataTable, InlineStack, Layout, Page, Text } from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import { funnelPerformance, type Period } from "../lib/funnelPerformance.server";

const PERIODS: Array<[Period, string]> = [
  ["24h", "Last 24 hours"],
  ["7d", "Last 7 days"],
  ["30d", "Last 30 days"],
  ["90d", "Last 90 days"],
  ["all", "All time"],
];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const p = new URL(request.url).searchParams.get("period") as Period;
  const period: Period = PERIODS.some(([k]) => k === p) ? p : "30d";
  return json({ perf: await funnelPerformance(session.shop, period) });
};

const money = (v: number) => `${v < 0 ? "−" : ""}$${Math.abs(v).toFixed(2)}`;
const outcome = (o: Record<string, number> | null) =>
  o && Object.keys(o).length ? Object.entries(o).map(([k, n]) => `${k} ${n}`).join(", ") : "–";

export default function FunnelPerformance() {
  const { perf } = useLoaderData<typeof loader>();
  const [params, setParams] = useSearchParams();
  const period = (perf?.period || "30d") as Period;
  if (!perf) return <Page title="Funnel performance"><Text as="p">No data yet.</Text></Page>;
  return (
    <Page
      backAction={{ url: "/app/post-purchase" }}
      title="Funnel performance"
      subtitle="Every post-purchase funnel and offer, for the period you pick."
      secondaryActions={[
        {
          content: "Export events (CSV)",
          onAction: async () => {
            const res = await fetch(`/app/post-purchase/performance/export?period=${period}`);
            const url = URL.createObjectURL(await res.blob());
            const a = document.createElement("a");
            a.href = url;
            a.download = `post-purchase-events-${period}.csv`;
            a.click();
            URL.revokeObjectURL(url);
          },
        },
      ]}
    >
      <TitleBar title="Funnel performance" />
      <Layout>
        <Layout.Section>
          <BlockStack gap="400">
            <ButtonGroup variant="segmented">
              {PERIODS.map(([k, label]) => (
                <Button key={k} pressed={period === k} onClick={() => setParams(new URLSearchParams({ period: k }))}>
                  {label}
                </Button>
              ))}
            </ButtonGroup>
            <Card>
              <InlineStack gap="800" wrap>
                {[
                  ["Pages shown", String(perf.total.pages)],
                  ["Offers accepted", String(perf.total.accepts)],
                  ["Accept rate (per page)", perf.total.pages ? `${Math.round((perf.total.accepts / perf.total.pages) * 1000) / 10}%` : "–"],
                  ["Upsell revenue", money(perf.total.revenue)],
                  ["Est. upsell contribution", money(perf.total.contribution)],
                ].map(([l, v]) => (
                  <BlockStack key={l} gap="100">
                    <Text as="span" tone="subdued" variant="bodySm">{l}</Text>
                    <Text as="span" variant="headingLg">{v}</Text>
                  </BlockStack>
                ))}
              </InlineStack>
            </Card>
            <Card padding="0">
              <DataTable
                columnContentTypes={["text", "text", "numeric", "numeric", "numeric", "numeric", "numeric", "numeric", "numeric", "numeric"]}
                headings={["Funnel", "Status", "Pages", "Accepts", "Declines", "Accept rate", "Revenue", "Rev / page", "Est. contribution", "Charge errors"]}
                rows={perf.funnels.map((f: any) => [
                  f.name,
                  f.enabled ? <Badge tone="success">Live</Badge> : <Badge>Paused</Badge>,
                  f.pages,
                  f.accepts,
                  f.declines,
                  `${f.acceptRate}%`,
                  money(f.revenue),
                  money(f.revenuePerPage),
                  money(f.contribution),
                  f.errors,
                ])}
              />
            </Card>
            {perf.funnels
              .filter((f: any) => f.views || f.enabled)
              .map((f: any) => (
                <Card key={f.id}>
                  <BlockStack gap="300">
                    <InlineStack align="space-between" blockAlign="center">
                      <Text as="h2" variant="headingSm">{f.name}</Text>
                      <Button variant="plain" url={`/app/post-purchase/${f.id}`}>Edit</Button>
                    </InlineStack>
                    <DataTable
                      columnContentTypes={["text", "text", "numeric", "numeric", "numeric", "numeric", "numeric", "numeric", "text"]}
                      headings={["Offer", "Type", "Views", "Accepts", "Declines", "Accept rate", "Revenue", "Est. contribution", "Next box / 3-month box"]}
                      rows={f.offers.map((o: any) => [
                        `${o.step}. ${o.product}${o.variant ? ` · ${o.variant}` : ""}`,
                        o.type === "next_box" ? "Next box ($0 today)" : "Charged now",
                        o.views,
                        o.accepts,
                        o.declines,
                        `${o.acceptRate}%`,
                        money(o.revenue),
                        money(o.contribution),
                        o.nextBox ? outcome(o.nextBox) : o.boxSwitch ? outcome(o.boxSwitch) : "–",
                      ])}
                    />
                    {f.daily.length > 1 && (
                      <Box>
                        <Text as="p" variant="bodySm" tone="subdued">By day (views · accepts · revenue)</Text>
                        <Text as="p" variant="bodySm">
                          {f.daily.map((d: any, i: number) => (
                            <Fragment key={d.day}>
                              {i ? " | " : ""}
                              {d.day.slice(5)}: {d.views} · {d.accepts} · {money(d.revenue)}
                            </Fragment>
                          ))}
                        </Text>
                      </Box>
                    )}
                  </BlockStack>
                </Card>
              ))}
            <Text as="p" variant="bodySm" tone="subdued">
              Est. contribution = upsell revenue − product cost − extra pick/pack per bag − card fee per charge (it ships in the same box, so no extra postage). "Next box" offers charge $0 today; their revenue comes with the next subscription charge. Costs: A/B Tests → Costs.
            </Text>
          </BlockStack>
        </Layout.Section>
      </Layout>
    </Page>
  );
}
