import { useState } from "react";
import { Badge, BlockStack, Box, Button, ButtonGroup, Card, Collapsible, Divider, InlineStack, Text, Thumbnail } from "@shopify/polaris";
import { MIN_SAW, rate, sortOffers, winner, type OfferResult, type SortBy } from "../lib/offerResults";
import { SetupTip } from "./SetupTip";

export type ResultsData = {
  period: string;
  saw: number;
  took: number;
  revenue: number;
  previous: { saw: number; took: number; revenue: number } | null;
  offers: OfferResult[];
};

export const RESULT_PERIODS: Array<[string, string, string]> = [
  ["24h", "24 hours", "the 24 hours before"],
  ["7d", "7 days", "the 7 days before"],
  ["30d", "30 days", "the 30 days before"],
  ["90d", "90 days", "the 90 days before"],
  ["all", "All time", ""],
];

const SORTS: Array<[SortBy, string]> = [
  ["rate", "Take rate"],
  ["took", "Times taken"],
  ["per100", "Money per 100 customers"],
];

const n = (x: number) => x.toLocaleString("en-US");
const usd = (x: number) => `$${x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const usd0 = (x: number) => `$${Math.round(x).toLocaleString("en-US")}`;
const pc = (x: number) => `${x.toFixed(1)}%`;
const EMPTY_IMAGE = "https://cdn.shopify.com/s/files/1/0757/9955/files/empty-state.svg";

const CSS = `
.ppr-flow{display:grid;grid-template-columns:1fr auto 1fr auto 1fr;align-items:center;gap:var(--p-space-400)}
.ppr-arrow{color:var(--p-color-text-disabled);font-size:22px;line-height:1}
.ppr-big{font-size:34px;line-height:40px;font-weight:650;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.ppr-row{display:grid;grid-template-columns:28px 44px minmax(180px,1.2fr) minmax(200px,1.3fr) 170px;gap:var(--p-space-400);align-items:center}
.ppr-track{height:12px;border-radius:6px;background:var(--p-color-bg-surface-tertiary);overflow:hidden}
.ppr-fill{height:100%;border-radius:6px;background:var(--p-color-bg-fill-inverse)}
.ppr-fill.top{background:var(--p-color-bg-fill-success)}
.ppr-fill.few{background:var(--p-color-border)}
.ppr-num{font-variant-numeric:tabular-nums}
.ppr-end{text-align:right}
.ppr-place{display:grid;grid-template-columns:1fr auto auto;gap:var(--p-space-400)}
@media (max-width:720px){
 .ppr-flow{grid-template-columns:1fr}.ppr-arrow{display:none}
 .ppr-row{grid-template-columns:20px 40px 1fr}
 .ppr-row>.ppr-bar,.ppr-row>.ppr-end{grid-column:3;text-align:left}
}`;

function Change({ now, before, unit, label }: { now: number; before: number; unit: "pts" | "%"; label: string }) {
  const diff = unit === "pts" ? Math.round((now - before) * 10) / 10 : before ? Math.round(((now - before) / before) * 100) : 0;
  if (!before) return null;
  if (!diff) return <Text as="span" variant="bodySm" tone="subdued">{`Same as ${label}`}</Text>;
  return (
    <Text as="span" variant="bodySm" tone={diff > 0 ? "success" : "critical"}>
      {`${diff > 0 ? "▲" : "▼"} ${Math.abs(diff)}${unit === "pts" ? " points" : "%"} vs ${label}`}
    </Text>
  );
}

/** The answer in one sentence, for whichever ranking is picked. */
function Answer({ sort, win, first }: { sort: SortBy; win: ReturnType<typeof winner>; first?: OfferResult }) {
  if (!win || !first) return <Text as="p">{`No winner yet. An offer needs at least ${MIN_SAW} customers before its take rate means much.`}</Text>;
  const bold = (t: string) => <Text as="span" fontWeight="semibold">{t}</Text>;
  if (sort === "took") return <Text as="p">{bold(first.name)}{` was taken the most: ${n(first.took)} times. Offers shown to more customers have a head start, so check the take rate too.`}</Text>;
  if (sort === "per100") return <Text as="p">{bold(first.name)}{` earns the most: ${usd0(first.per100)} for every 100 customers who saw it.`}</Text>;
  const { offer, next, clear } = win;
  return (
    <Text as="p">
      {bold(offer.name)}
      {` has the best take rate: ${pc(offer.rate)} of customers who saw it took it.`}
      {next && (clear ? ` Clearly ahead of ${next.name} (${pc(next.rate)}).` : ` ${next.name} is close behind (${pc(next.rate)}), so it's too early to call a winner.`)}
    </Text>
  );
}

/** Post-purchase results: the take rate, then every offer ranked. Pure view so it can be previewed. */
export function PostPurchaseResults({ data, onPeriod }: { data: ResultsData; onPeriod: (p: string) => void }) {
  const [sort, setSort] = useState<SortBy>("rate");
  const [open, setOpen] = useState<string | null>(null);
  const { saw, took, revenue, previous, offers } = data;
  const before = RESULT_PERIODS.find(([k]) => k === data.period)?.[2] || "";
  const list = sortOffers(offers, sort);
  const ready = list.filter((o) => o.enough);
  const max = Math.max(...(ready.length ? ready : list).map((o) => o[sort]), 0) || 1;
  const win = winner(offers);
  const firstFew = list.findIndex((o) => !o.enough);

  return (
    <BlockStack gap="400">
      <style>{CSS}</style>
      <InlineStack align="space-between" blockAlign="center" gap="300">
        <ButtonGroup variant="segmented">
          {RESULT_PERIODS.map(([k, label]) => (
            <Button key={k} pressed={data.period === k} onClick={() => onPeriod(k)}>{label}</Button>
          ))}
        </ButtonGroup>
      </InlineStack>

      {/* 1. The answer: saw it -> took it -> money */}
      <Card>
        <div className="ppr-flow">
          <BlockStack gap="050">
            <Text as="p" variant="bodyMd" tone="subdued">Customers who saw an offer</Text>
            <span className="ppr-big">{n(saw)}</span>
            {previous && <Change now={saw} before={previous.saw} unit="%" label={before} />}
          </BlockStack>
          <span className="ppr-arrow" aria-hidden>→</span>
          <BlockStack gap="050">
            <Text as="p" variant="bodyMd" tone="subdued">Take rate</Text>
            <InlineStack gap="200" blockAlign="baseline">
              <span className="ppr-big">{saw ? pc(rate(took, saw)) : "–"}</span>
              <Text as="span" variant="bodyMd">{`${n(took)} took one`}</Text>
            </InlineStack>
            {previous && <Change now={rate(took, saw)} before={rate(previous.took, previous.saw)} unit="pts" label={before} />}
          </BlockStack>
          <span className="ppr-arrow" aria-hidden>→</span>
          <BlockStack gap="050">
            <Text as="p" variant="bodyMd" tone="subdued">Extra revenue</Text>
            <span className="ppr-big">{usd0(revenue)}</span>
            {previous && <Change now={revenue} before={previous.revenue} unit="%" label={before} />}
          </BlockStack>
        </div>
      </Card>

      {/* 2. Which offer is taken most */}
      <Card padding="0">
        <Box padding="400">
          <BlockStack gap="300">
            <InlineStack align="space-between" blockAlign="center" gap="300">
              <Text as="h2" variant="headingMd">Which offer is taken most</Text>
              <InlineStack gap="200" blockAlign="center">
                <Text as="span" variant="bodySm" tone="subdued">Rank by</Text>
                <ButtonGroup variant="segmented">
                  {SORTS.map(([k, label]) => (
                    <Button key={k} size="slim" pressed={sort === k} onClick={() => setSort(k)}>{label}</Button>
                  ))}
                </ButtonGroup>
              </InlineStack>
            </InlineStack>
            <Box background={sort !== "rate" || win?.clear ? "bg-surface-success" : "bg-surface-secondary"} padding="300" borderRadius="200">
              <Answer sort={sort} win={win} first={ready[0]} />
            </Box>
          </BlockStack>
        </Box>
        {list.length === 0 && (
          <>
            <Divider />
            <Box padding="400"><Text as="p" tone="subdued">No offers were shown in this period.</Text></Box>
          </>
        )}
        {list.map((o, i) => {
          const top = i === 0 && o.enough && o[sort] > 0 && (sort !== "rate" || !!win?.clear);
          const value = sort === "rate" ? pc(o.rate) : sort === "took" ? n(o.took) : o.paidLater ? "Paid later" : usd0(o.per100);
          return (
            <div key={o.key}>
              <Divider />
              {i === firstFew && (
                <Box paddingInline="400" paddingBlock="200" background="bg-surface-secondary">
                  <Text as="p" variant="bodySm" tone="subdued">{`Too early to compare (fewer than ${MIN_SAW} customers saw these)`}</Text>
                </Box>
              )}
              <Box paddingInline="400" paddingBlock="300">
                <div className="ppr-row">
                  <Text as="span" variant="headingMd" tone={o.enough ? undefined : "subdued"}>{o.enough ? i + 1 : "–"}</Text>
                  <Thumbnail size="small" alt="" source={o.image || EMPTY_IMAGE} />
                  <BlockStack gap="050">
                    <InlineStack gap="200" blockAlign="center">
                      <Text as="span" variant="bodyMd" fontWeight="semibold">{o.name}</Text>
                      {o.spanish && <Badge tone="info">Spanish</Badge>}
                      {!o.live && <Badge>Paused</Badge>}
                    </InlineStack>
                    <Text as="span" variant="bodySm" tone="subdued">{o.detail}</Text>
                    {o.places.length > 0 && (
                      <InlineStack>
                        <Button variant="plain" size="slim" disclosure={open === o.key ? "up" : "down"} onClick={() => setOpen(open === o.key ? null : o.key)}>
                          {`Shown in ${o.places.length} funnel${o.places.length === 1 ? "" : "s"}`}
                        </Button>
                      </InlineStack>
                    )}
                  </BlockStack>
                  <div className="ppr-bar">
                    <BlockStack gap="150">
                      <InlineStack align="space-between" blockAlign="baseline">
                        <span className="ppr-num"><Text as="span" variant="headingLg">{value}</Text></span>
                        <span className="ppr-num"><Text as="span" variant="bodySm" tone="subdued">{`${n(o.took)} of ${n(o.saw)} took it`}</Text></span>
                      </InlineStack>
                      <div className="ppr-track">
                        <div className={`ppr-fill${top ? " top" : ""}${o.enough ? "" : " few"}`} style={{ width: `${Math.min(100, (o[sort] / max) * 100)}%` }} />
                      </div>
                    </BlockStack>
                  </div>
                  <div className="ppr-end ppr-num">
                    <Text as="p" variant="bodyMd" fontWeight="semibold">{o.paidLater ? "Paid later" : usd(o.revenue)}</Text>
                    <Text as="p" variant="bodySm" tone="subdued">{o.paidLater ? "with their next box" : `${usd0(o.per100)} per 100 customers`}</Text>
                  </div>
                </div>
                <Collapsible id={`places-${i}`} open={open === o.key}>
                  <Box paddingBlockStart="300" paddingInlineStart="1000">
                    <BlockStack gap="100">
                      {o.places.map((p) => (
                        <div className="ppr-place" key={p.funnelId + p.step}>
                          <Button variant="plain" textAlign="left" url={`/app/post-purchase/${p.funnelId}`}>{`${p.funnel} · offer ${p.step}${p.live ? "" : " (paused)"}`}</Button>
                          <span className="ppr-num"><Text as="span" variant="bodySm" tone="subdued">{`${n(p.took)} of ${n(p.saw)}`}</Text></span>
                          <span className="ppr-num"><Text as="span" variant="bodySm" fontWeight="semibold">{pc(p.rate)}</Text></span>
                        </div>
                      ))}
                    </BlockStack>
                  </Box>
                </Collapsible>
              </Box>
            </div>
          );
        })}
      </Card>

      <SetupTip id="pp-results" title="How to read this">
        <BlockStack gap="100">
          <Text as="p"><Text as="span" fontWeight="semibold">Take rate</Text>: out of every 100 customers who saw the offer, how many said yes.</Text>
          <Text as="p"><Text as="span" fontWeight="semibold">Money per 100 customers</Text>: a cheap offer can be taken more often and still earn less. Check this before picking a winner.</Text>
          <Text as="p"><Text as="span" fontWeight="semibold">Paid later</Text>: nothing is charged today; it's added to the customer's next subscription box.</Text>
        </BlockStack>
      </SetupTip>
    </BlockStack>
  );
}
