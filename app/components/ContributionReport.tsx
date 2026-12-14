import { useState } from "react";
import { useSearchParams } from "@remix-run/react";
import { Badge, Banner, BlockStack, Box, Button, ButtonGroup, Card, DataTable, InlineStack, Select, Text } from "@shopify/polaris";

/* Net contribution scorecard, funnel by arm, guardrails, retention and cuts for one A/B test. */

const money = (v: number | null | undefined) => (v === null || v === undefined ? "–" : `${v < 0 ? "−" : ""}$${Math.abs(v).toFixed(2)}`);
const signed = (v: number | null | undefined) => (v === null || v === undefined ? "–" : `${v >= 0 ? "+" : "−"}$${Math.abs(v).toFixed(2)}`);
const pct = (v: number | null | undefined) => (v === null || v === undefined ? "–" : `${v}%`);
const WINDOWS = ["0", "30", "90", "180"];

const PNL_ROWS: Array<[string, string, "money" | "num" | "pct"]> = [
  ["Buyers (first orders)", "buyers", "num"],
  ["Renewal orders", "renewals", "num"],
  ["Gross sales (before discounts)", "grossSales", "money"],
  ["Discounts", "discounts", "money"],
  ["Shipping charged", "shippingCharged", "money"],
  ["Tax collected", "tax", "money"],
  ["Total charged", "totalCharged", "money"],
  ["Net revenue", "netRevenue", "money"],
  ["  of which post-purchase upsells", "upsellRevenue", "money"],
  ["  of which renewals", "renewalRevenue", "money"],
  ["Refunds", "refunds", "money"],
  ["Chargebacks (incl. fees)", "chargebacks", "money"],
  ["COGS", "cogs", "money"],
  ["Pick/pack, insert, postage", "fulfilment", "money"],
  ["Payment processor fees", "paymentFees", "money"],
  ["Subscription app fees", "subscriptionAppFees", "money"],
  ["Contribution", "contribution", "money"],
  ["Contribution margin", "marginPct", "pct"],
  ["Contribution per buyer", "contributionPerBuyer", "money"],
  ["AOV (first order, net)", "aov", "money"],
  ["Cancelled first orders", "cancelled", "num"],
];

export type ReportView = "summary" | "money" | "orders";

export function ContributionReport({ report, experimentId, isPostPurchase, view }: { report: any; experimentId: string; isPostPurchase: boolean; view?: ReportView }) {
  const show = (v: ReportView) => !view || view === v;
  const [showRules, setShowRules] = useState(false);
  const [params, setParams] = useSearchParams();
  const period = params.get("period") || "all";
  const segment = params.get("segment") || "";
  const setFilter = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (!v || v === "all") next.delete(k);
    else next.set(k, v);
    setParams(next, { preventScrollReset: true });
  };
  const segOptions = [
    { label: "All visitors and buyers", value: "" },
    ...(report.segments?.device || []).map((d: string) => ({ label: `Device: ${d}`, value: `device:${d}` })),
    { label: "New visitors", value: "returning:new" },
    { label: "Returning visitors", value: "returning:returning" },
    { label: "English page", value: "lang:en" },
    { label: "Spanish page", value: "lang:es" },
    ...(report.segments?.campaign || []).map((c: string) => ({ label: `Campaign: ${c}`, value: `campaign:${c}` })),
  ];
  const [win, setWin] = useState("0");
  const [cut, setCut] = useState(0);
  if (!report) return null;
  const { arms, control, scorecard, sample, funnel, retention, guardrails, cuts } = report;
  const breaches = guardrails.filter((g: any) => g.breach);

  const scoreRows = scorecard.map((r: any) => {
    const w = r.windows[win];
    const isControl = r.arm === control;
    return [
      `${r.arm} · ${r.name}`,
      r.visitors,
      r.buyers,
      w.n,
      money(w.perBuyer),
      isControl ? "control" : w.diff === null ? "–" : `${signed(w.diff)} (${w.lift ?? "–"}%)`,
      isControl ? "" : w.low === null ? "–" : `${signed(w.low)} to ${signed(w.high)}`,
      isControl ? "" : pct(w.pBeat),
      money(r.perVisitor),
    ];
  });

  const steps = funnel[0]?.steps.map((s: any) => s.step) || [];
  const funnelRows = steps.map((name: string, i: number) => [
    name,
    ...funnel.map((f: any) => {
      const s = f.steps[i];
      const prev = i > 0 ? f.steps[i - 1].count : null;
      const of = s.of !== undefined ? ` of ${s.of}` : "";
      const rate = s.of !== undefined ? (s.of ? ` (${Math.round((s.count / s.of) * 1000) / 10}%)` : "") : prev ? ` (${Math.round((s.count / prev) * 1000) / 10}%)` : "";
      return `${s.count}${of}${rate}`;
    }),
  ]);

  const retRows = ["28", "56", "84", "112", "180"].map((d) => [
    `Day ${d}`,
    ...retention.map((r: any) => {
      const x = r.days[d];
      return x.n ? `${x.active}% active · ${x.renewed}% renewed (n ${x.n})` : "–";
    }),
  ]);

  const c = cuts[cut];
  const cutRows = (c?.rows || []).map((r: any) => [r.value, ...arms.map((a: string) => `${money(r.arms[a].perBuyer)} (${r.arms[a].n})`)]);

  return (
    <Card>
      <BlockStack gap="400">
        <InlineStack align="space-between" blockAlign="center">
          <Text as="h2" variant="headingMd">{view === "money" ? "Money and funnel" : view === "orders" ? "Orders in this test" : "Profit by group"}</Text>
          <InlineStack gap="200">
            <Button url="/app/experiments/costs" variant="plain">Costs</Button>
            <Button
              variant="plain"
              onClick={async () => {
                const res = await fetch(`/app/experiments/${experimentId}/export?${params.toString()}`);
                const url = URL.createObjectURL(await res.blob());
                const a = document.createElement("a");
                a.href = url;
                a.download = `ab-test-orders-${new Date().toISOString().slice(0, 10)}.csv`;
                a.click();
                URL.revokeObjectURL(url);
              }}
            >
              Export orders (CSV)
            </Button>
          </InlineStack>
        </InlineStack>
        <InlineStack gap="300" blockAlign="center" wrap>
          <ButtonGroup variant="segmented">
            {[
              ["all", "Since start"],
              ["24h", "Last 24 hours"],
              ["7d", "Last 7 days"],
              ["30d", "Last 30 days"],
            ].map(([k, label]) => (
              <Button key={k} pressed={period === k} onClick={() => setFilter("period", k)}>
                {label}
              </Button>
            ))}
          </ButtonGroup>
          <div style={{ minWidth: 220 }}>
            <Select label="Segment" labelHidden options={segOptions} value={segment} onChange={(v) => setFilter("segment", v)} />
          </div>
          {report.filters?.applied && (
            <Text as="span" variant="bodySm" tone="subdued">
              Filtered view. The decision and sample size always use the whole test.
            </Text>
          )}
        </InlineStack>
        {!report.costsReady && (
          <Banner tone="warning">Unit costs aren't set yet, so contribution is revenue only. Add them under Costs.</Banner>
        )}
        {!view && breaches.length > 0 && (
          <Banner tone="critical" title="Health check needs a look">
            {breaches.map((g: any) => g.name).join(" · ")}
          </Banner>
        )}

        {show("summary") && (<>
        {report.decision && (
          <Box background="bg-surface-secondary" padding="300" borderRadius="200">
            <BlockStack gap="150">
              <InlineStack gap="200" blockAlign="center">
                <Text as="h3" variant="headingSm">Decision rule · {report.decision.stage}</Text>
                <Badge>{`Stage 1 = day-30 contribution · bar ${report.decision.shipBar}%`}</Badge>
              </InlineStack>
              {report.decision.arms.map((d: any) => (
                <Text as="p" variant="bodySm" key={d.arm}>
                  <b>{d.arm}</b>: {d.status}
                  {d.pBeat !== null ? ` · ${d.pBeat}% chance it beats the current flow` : ""}
                </Text>
              ))}
              {report.decision.pick ? (
                <Text as="p" variant="bodySm">
                  <b>Pick: {report.decision.pick}</b> · {report.decision.pickWhy}
                </Text>
              ) : (
                <Text as="p" variant="bodySm" tone="subdued">
                  No call yet. Looks at 33% / 66% / 100% of the sample; before full sample an arm stops only at ≥ 99.5% or on a guardrail breach.
                </Text>
              )}
            </BlockStack>
          </Box>
        )}

        <InlineStack gap="300" blockAlign="center">
          <ButtonGroup variant="segmented">
            {WINDOWS.map((w) => (
              <Button key={w} pressed={win === w} onClick={() => setWin(w)}>
                {w === "0" ? "Day 0" : `Day ${w}`}
              </Button>
            ))}
          </ButtonGroup>
          <Text as="span" tone="subdued" variant="bodySm">
            {isPostPurchase ? "Decision: contribution per buyer." : "Decision: contribution per visitor."} Day 30+ counts only buyers old enough, with their renewals.
          </Text>
        </InlineStack>
        <DataTable
          columnContentTypes={["text", "numeric", "numeric", "numeric", "numeric", "numeric", "numeric", "numeric", "numeric"]}
          headings={["Group", "Visitors", "Buyers", "Counted", "Profit per buyer", "vs current flow", "Likely range", "Chance it beats current", "Profit per visitor"]}
          rows={scoreRows}
        />
        <InlineStack gap="400">
          <Text as="span" variant="bodySm">
            Sample: {sample.minBuyers} of {sample.targetN ?? "–"} buyers per arm{sample.reachedPct !== null ? ` (${sample.reachedPct}%)` : ""}
            {sample.preRegistered ? " · pre-registered" : " · estimated for a 10% change"}
          </Text>
          <Text as="span" variant="bodySm">
            Days run: {sample.daysRun} of at least {sample.minDays}
          </Text>
          {report.excludedOrders > 0 && <Text as="span" variant="bodySm" tone="subdued">{report.excludedOrders} internal/test orders left out</Text>}
        </InlineStack>
        <Button variant="plain" onClick={() => setShowRules(!showRules)}>{showRules ? "Hide how the call is made" : "How the call is made"}</Button>
        {showRules && <Text as="p" tone="subdued" variant="bodySm">
          Ship at full sample if P(beats control) ≥ 95% with no guardrail breach (≥ 99.5% at the 33% / 66% looks); kill at ≥ 90% worse or any breach; both arms win → higher contribution per buyer, too close → A; flat → keep control. Top 1% of buyers capped. Daily checks are for guardrails only.
        </Text>}

        <Box>
          <BlockStack gap="200">
            <Text as="h3" variant="headingSm">Health checks</Text>
            <DataTable
              columnContentTypes={["text", "text", "text"]}
              headings={["Check", "Value", ""]}
              rows={guardrails.map((g: any) => [g.name, g.value, g.breach ? <Badge tone="critical">Needs a look</Badge> : <Badge tone="success">OK</Badge>])}
            />
          </BlockStack>
        </Box>

        </>)}
        {show("money") && (<>
        {Array.isArray(report.pnl) && report.pnl.length > 0 && (
          <Box>
            <BlockStack gap="200">
              <Text as="h3" variant="headingSm">Profit and loss by group (to date, first orders + renewals)</Text>
              <DataTable
                columnContentTypes={["text", ...arms.map(() => "numeric" as const)]}
                headings={["", ...arms]}
                rows={PNL_ROWS.map(([label, key, kind]) => [
                  label,
                  ...arms.map((a: string) => {
                    const v = report.pnl.find((p: any) => p.arm === a)?.[key];
                    return kind === "money" ? money(v) : kind === "pct" ? (v === null || v === undefined ? "–" : `${v}%`) : String(v ?? "–");
                  }),
                ])}
              />
              <Text as="p" variant="bodySm" tone="subdued">
                Net revenue = charged − tax (after discounts, incl. shipping charged and upsells). Contribution = net revenue − refunds − chargebacks (+ fee) − COGS − pick/pack, insert, postage − payment and subscription app fees. Per-order detail: Export orders (CSV).
              </Text>
            </BlockStack>
          </Box>
        )}

        </>)}
        {show("orders") && (<>
        {Array.isArray(report.orders) && report.orders.length > 0 && (
          <Box>
            <BlockStack gap="200">
              <Text as="h3" variant="headingSm">Orders in this test (newest {report.orders.length})</Text>
              <div style={{ overflowX: "auto" }}>
                <DataTable
                  columnContentTypes={["text", "text", "text", "numeric", "text", "text", "text", "text"]}
                  headings={["Order", "Group", "Placed (IST)", "Charged", "Post-purchase", "Renews as", "Next charge", "Status"]}
                  rows={report.orders.map((o: any) => [
                    <a key={o.orderId} href={`shopify://admin/orders/${o.orderId}`} target="_top">{o.name || o.orderId}</a>,
                    `${o.arm}${o.lang === "es" ? " · ES" : " · EN"}`,
                    new Date(o.createdAt).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
                    money(o.charged),
                    o.offerTaken.length
                      ? `Took: ${o.offerTaken.map((t: any) => `${t.name} ${money(t.revenue)}`).join(", ")}`
                      : o.offerShown.length
                        ? `Shown, declined: ${o.offerShown.join(", ")}`
                        : "Not shown",
                    o.sub ? `${o.sub.variant || "–"}${o.sub.quantity > 1 ? ` ×${o.sub.quantity}` : ""} · ${money(o.sub.price)} every ${o.sub.everyDays ?? "–"} days` : "No subscription found yet",
                    o.sub?.nextCharge || "–",
                    o.cancelled ? "Cancelled" : o.refunded > 0 ? `Refunded ${money(o.refunded)}` : o.sub?.status || "Paid",
                  ])}
                />
              </div>
              <Text as="p" variant="bodySm" tone="subdued">
                Subscription details come from Recharge and refresh every 6 hours. "Not shown" usually means the buyer paid with PayPal / Apple Pay / Shop Pay Installments, where Shopify skips the post-purchase page.
              </Text>
            </BlockStack>
          </Box>
        )}

        </>)}
        {show("money") && (<>
        <Box>
          <BlockStack gap="200">
            <Text as="h3" variant="headingSm">Funnel by group</Text>
            <DataTable columnContentTypes={["text", ...arms.map(() => "numeric" as const)]} headings={["Step", ...arms]} rows={funnelRows} />
          </BlockStack>
        </Box>

        <Box>
          <BlockStack gap="200">
            <Text as="h3" variant="headingSm">Retention by group</Text>
            <DataTable columnContentTypes={["text", ...arms.map(() => "text" as const)]} headings={["", ...arms.map((a: string) => `${a} (${retention.find((r: any) => r.arm === a)?.subscribers ?? 0} subs)`)]} rows={retRows} />
          </BlockStack>
        </Box>

        <Box>
          <BlockStack gap="200">
            <InlineStack gap="300" blockAlign="center">
              <Text as="h3" variant="headingSm">Breakdowns (day-0 profit per buyer)</Text>
              <ButtonGroup variant="segmented">
                {cuts.map((x: any, i: number) => (
                  <Button key={x.dim} size="slim" pressed={cut === i} onClick={() => setCut(i)}>
                    {x.dim}
                  </Button>
                ))}
              </ButtonGroup>
            </InlineStack>
            <DataTable columnContentTypes={["text", ...arms.map(() => "numeric" as const)]} headings={[c?.dim || "", ...arms]} rows={cutRows} />
            <Text as="p" tone="subdued" variant="bodySm">For learning, not for picking a winner.</Text>
          </BlockStack>
        </Box>
        </>)}
      </BlockStack>
    </Card>
  );
}
