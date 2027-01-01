import { Fragment, useEffect, useState } from "react";
import type { HeadersFunction, LinksFunction, LoaderFunctionArgs, MetaFunction } from "@remix-run/node";
import { json } from "@remix-run/node";
import { Link, isRouteErrorResponse, useLoaderData, useNavigation, useRevalidator, useRouteError } from "@remix-run/react";
import resultsStyles from "../styles/results.css?url";
import { DailyChart, dayLabel } from "../components/results/DailyChart";
import { COLORS, count, diffText, money, money0, pct } from "../components/results/format";
import { UpsellResults } from "../components/results/UpsellResults";
import { offerReport, type PageFilter, type Period } from "../lib/offerReport.server";
import { upsellReport } from "../lib/upsellReport.server";

/*
 * Private results page for one test (product page offers, or after-checkout offers): /r/<token>. No Shopify login; whoever has the link can read it, so it holds
 * totals only (no customer data). The link is made and switched off in A/B Tests -> the test.
 */

const HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};
const PERIOD_LABELS: Array<[Period, string]> = [["all", "Whole test"], ["7d", "7 days"], ["yesterday", "Yesterday"], ["today", "Today"]];
const PAGE_LABELS: Array<[PageFilter, string]> = [["all", "Both pages"], ["en", "English"], ["es", "Spanish"]];

export const links: LinksFunction = () => [
  { rel: "preconnect", href: "https://fonts.googleapis.com" },
  { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
  { rel: "stylesheet", href: "https://fonts.googleapis.com/css2?family=Figtree:wght@400..800&display=swap" },
  { rel: "stylesheet", href: resultsStyles },
];
export const meta: MetaFunction<typeof loader> = ({ data }) => [
  { title: data ? `${data.test.name}: results` : "Results" },
  { name: "robots", content: "noindex, nofollow" },
];
export const headers: HeadersFunction = () => HEADERS;

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const q = new URL(request.url).searchParams;
  const period = PERIOD_LABELS.find(([k]) => k === q.get("period"))?.[0] || "all";
  const page = PAGE_LABELS.find(([k]) => k === q.get("page"))?.[0] || "all";
  const token = String(params.token || "");
  const report = (await offerReport(token, { period, page })) || (await upsellReport(token, { period, page }));
  if (!report) throw new Response("Not found", { status: 404, headers: HEADERS });
  return json(report, { headers: HEADERS });
};

type Report = Exclude<ReturnType<typeof useLoaderData<typeof loader>>, { kind: "upsell" }>;
type Offer = Report["offers"][number];

function Tile({ title, offers, color, value, better, challenger, control, note }: {
  title: string;
  offers: Offer[];
  color: (k: string) => string;
  value: (o: Offer) => string | null;
  better: { raw: (o: Offer) => number | null; dir: "up" | "down" };
  challenger: string;
  control: string;
  note?: string;
}) {
  const t = offers.find((o) => o.key === challenger)!;
  const c = offers.find((o) => o.key === control)!;
  const d = diffText(better.raw(t), better.raw(c), better.dir);
  return (
    <section className="card zr-tile">
      <h2>{title}</h2>
      <div className="rows">
        {offers.map((o) => (
          <div className="row" key={o.key}>
            <span className="zr-key dot" style={{ background: color(o.key) }} />
            <span className="lab">{o.name}</span>
            <span className="v num">{value(o) ?? "–"}</span>
          </div>
        ))}
      </div>
      <p className={`zr-delta ${d?.tone || "none"}`}>{d ? `${d.text}${d.dir ? ` ${d.dir} on the test offer` : ""}` : note || "Not enough data yet"}</p>
    </section>
  );
}

const ORDINAL = ["", "1st", "2nd", "3rd"];

/** Who still subscribes and who paid their renewals. Always the whole test: the date filter doesn't apply. */
function RetentionCard({ r, color }: { r: Report; color: (k: string) => string }) {
  const name = (k: string) => r.offers.find((o) => o.key === k)!.name;
  const t = r.retention.find((x) => x.key === r.challenger)!;
  const c = r.retention.find((x) => x.key === r.control)!;
  const days = Math.max(...r.retention.map((x) => x.curve.length));
  const points = Array.from({ length: days }, (_, d) => ({ day: String(d), partial: false, values: Object.fromEntries(r.retention.map((x) => [x.key, x.curve[d] ?? null])) }));
  const share = (a: number, b: number) => (b ? a / b : null);
  type Kept = typeof t;
  const rows: Array<{ label: string; hint?: string; get: (x: Kept) => string; raw?: (x: Kept) => number | null }> = [
    { label: "Subscribers", get: (x) => count(x.subscribers) },
    { label: "Still subscribed today", get: (x) => (x.subscribers ? pct(x.active / x.subscribers, 1) : "–"), raw: (x) => share(x.active, x.subscribers) },
    ...t.cycles.map((_, i) => ({
      label: `Paid the ${ORDINAL[i + 1]} renewal`,
      hint: i ? undefined : "Out of everyone whose renewal is due",
      get: (x: Kept) => {
        const k = x.cycles[i];
        if (k.due) return `${pct(k.paid / k.due, 1)} of ${count(k.due)}`;
        return k.early ? `${count(k.early)} paid so far` : k.readyAt ? `From ${k.readyAt}` : "–";
      },
      raw: (x: Kept) => share(x.cycles[i].paid, x.cycles[i].due),
    })),
  ];
  return (
    <section className="card">
      <h2>Retention</h2>
      <p className="muted">
        All buyers of the test{r.filters.page === "all" ? "" : r.filters.page === "es" ? ", Spanish page" : ", English page"}. We keep tracking them after the test ends.
      </p>
      {days > 1 && (
        <>
          <div className="zr-legend" style={{ marginTop: 12 }}>
            {r.retention.map((x) => (
              <span key={x.key}>
                <i style={{ background: color(x.key) }} />
                {name(x.key)}
              </span>
            ))}
            <span>Still subscribed, by days since the first order</span>
          </div>
          <DailyChart
            series={r.retention.map((x) => ({ key: x.key, name: name(x.key), color: color(x.key) }))}
            points={points}
            format={(n) => pct(n, n === 0 || n === 1 ? 0 : 1)}
            label="Still subscribed"
            dayText={(d, long) => (long ? `${d} day${d === "1" ? "" : "s"} after ordering` : `Day ${d}`)}
            by="days since the first order"
          />
        </>
      )}
      <div className="zr-scroll zr-keep">
        <table>
          <thead>
            <tr>
              <th scope="col">
                <span className="muted">Whole test</span>
              </th>
              {r.retention.map((x) => (
                <th key={x.key} scope="col">
                  <span className="zr-key" style={{ background: color(x.key) }} />
                  {name(x.key)}
                </th>
              ))}
              <th scope="col" className="d-col">
                Difference
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const d = row.raw ? diffText(row.raw(t), row.raw(c), "up") : null;
              return (
                <tr key={row.label}>
                  <th scope="row">
                    {row.label}
                    {row.hint && <small>{row.hint}</small>}
                  </th>
                  {r.retention.map((x) => (
                    <td key={x.key}>
                      {row.get(x)}
                      {x.key === r.challenger && d && <small className={`d-sm ${d.tone}`}>{d.text}</small>}
                    </td>
                  ))}
                  <td className={`d-col ${d?.tone || ""}`}>{d ? d.text : ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const METRICS = {
  cpa: { label: "CPA", title: "Ad spend per order", format: money0, needsSpend: true },
  conversion: { label: "Conversion", title: "Visitors who ordered", format: (n: number) => pct(n, 1), needsSpend: false },
  orders: { label: "Orders", title: "Orders", format: count, needsSpend: false },
  spend: { label: "Ad spend", title: "Ad spend", format: money0, needsSpend: true },
  profit: { label: "Profit", title: "Profit", format: money0, needsSpend: false }, // drawn per 100 visitors, so 70/30 compares fairly
} as const;
type Metric = keyof typeof METRICS;

export default function Results() {
  const r = useLoaderData<typeof loader>();
  return r.kind === "upsell" ? <UpsellResults r={r} /> : <OfferResults r={r} />;
}

function OfferResults({ r }: { r: Report }) {
  const nav = useNavigation();
  const { revalidate } = useRevalidator();
  const ready = r.data.spendReady;
  const [metric, setMetric] = useState<Metric>(ready ? "cpa" : "conversion");
  const [table, setTable] = useState(false);
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && revalidate(), 5 * 60000);
    return () => clearInterval(t);
  }, [revalidate]);

  const color = (k: string) => COLORS[r.offers.findIndex((o) => o.key === k)] || COLORS[0];
  const t = r.offers.find((o) => o.key === r.challenger)!;
  const c = r.offers.find((o) => o.key === r.control)!;
  const zone = r.timeZone.split("/").pop()!.replace(/_/g, " ");
  const at = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: r.timeZone });
  const url = (period: Period, page: PageFilter) => {
    const q = new URLSearchParams();
    if (period !== "all") q.set("period", period);
    if (page !== "all") q.set("page", page);
    return `?${q}`;
  };
  const pBeat = r.compare.perVisitor.pBeat;
  const status = { running: "Running", paused: "Paused", ended: "Ended", draft: "Not started" }[r.test.status] || r.test.status;
  const m = METRICS[metric];
  const profitTitle = `Profit ${ready ? "after" : "before"} ads per 100 visitors`;
  const dayValue = (x: Report["daily"][number]["offers"][string]) => (metric === "profit" ? (x.visitors ? (x.profit / x.visitors) * 100 : null) : x[metric]);
  const points = r.daily.map((d) => ({ day: d.day, partial: d.partial, values: Object.fromEntries(r.offers.map((o) => [o.key, dayValue(d.offers[o.key])])) }));

  const filtersOff = r.filters.period === "all" && r.filters.page === "all";
  const warnings = [
    r.test.alert,
    r.test.capReached && `The test ended by itself when the test offer reached ${r.test.orderCap} orders.`,
    !ready && (r.data.accounts ? "Ad spend hasn't come in yet, so CPA is empty. It fills in by itself within the hour." : "Meta isn't connected yet, so ad spend and CPA are empty."),
    ready && r.data.spendProblem && `Meta didn't answer the last time we asked. Ad spend is from ${r.data.spendSyncedAt ? at(r.data.spendSyncedAt) : "an earlier read"}.`,
    !r.data.splitOk && `Visitors are splitting ${r.data.checkedSplit.map((x) => `${x}%`).join(" / ")} instead of ${r.test.weights.map((x) => `${x}%`).join(" / ")}.`,
    ready && r.data.taggedShare !== null && r.data.taggedShare < 60 && `Only ${r.data.taggedShare}% of visitors carry an ad campaign tag, so CPA per offer is a rough figure.`,
    !r.data.costsReady && "Product and shipping costs aren't filled in, so profit is too high.",
  ].filter(Boolean) as string[];

  type Row = { label: string; hint?: string; get: (o: Offer) => string | null; raw?: (o: Offer) => number | null; better?: "up" | "down" | null };
  const share = (a: number, b: number) => (b ? a / b : null);
  const groups: Array<{ title: string; rows: Row[] }> = [
    {
      title: "On the page",
      rows: [
        { label: "Visitors", get: (o) => count(o.visitors) },
        { label: "Added to cart", get: (o) => (o.visitors ? pct(o.addToCarts / o.visitors, 1) : null), raw: (o) => share(o.addToCarts, o.visitors), better: "up" },
        ...(c.checkouts !== null ? [{ label: "Reached checkout", get: (o: Offer) => (o.visitors ? pct((o.checkouts || 0) / o.visitors, 1) : null), raw: (o: Offer) => share(o.checkouts || 0, o.visitors), better: "up" as const }] : []),
        { label: "Orders", get: (o) => count(o.orders) },
        { label: "Conversion rate", get: (o) => (o.conversion === null ? null : pct(o.conversion)), raw: (o) => o.conversion, better: "up" },
      ],
    },
    {
      title: "Ads",
      rows: [
        { label: "Ad spend", hint: "Split by where each campaign's visitors landed", get: (o) => (ready ? money(o.adSpend) : null) },
        { label: "CPA", hint: "Ad spend ÷ all orders", get: (o) => (o.cpa === null ? null : money(o.cpa)), raw: (o) => o.cpa, better: "down" },
        { label: "CPA, ad orders only", hint: "Orders we can trace to a campaign", get: (o) => (o.adCpa === null ? null : money(o.adCpa)), raw: (o) => o.adCpa, better: "down" },
      ],
    },
    {
      title: "First order",
      rows: [
        { label: "Average order", hint: "With add-ons, before tax", get: (o) => (o.aov === null ? null : money(o.aov)), raw: (o) => o.aov, better: "up" },
        { label: "Profit per order", hint: "Before ads", get: (o) => (o.profitPerOrder === null ? null : money(o.profitPerOrder)), raw: (o) => o.profitPerOrder, better: "up" },
        { label: "Profit per visitor", hint: "Before ads", get: (o) => (o.profitPerVisitor === null ? null : money(o.profitPerVisitor)), raw: (o) => o.profitPerVisitor, better: "up" },
        { label: "Profit after ads", hint: "Total, first orders only", get: (o) => (o.profitAfterAds === null ? null : money0(o.profitAfterAds)) },
        { label: "Refunded or cancelled", get: (o) => (o.orders ? pct(o.refunds / o.orders, 1) : null), raw: (o) => share(o.refunds, o.orders), better: "down" },
        { label: "Chargebacks", get: (o) => count(o.chargebacks) },
      ],
    },
    {
      title: "Renewals",
      rows: [
        { label: "Subscriptions cancelled", get: (o) => (o.subscribers ? pct(o.cancelled / o.subscribers, 1) : null), raw: (o) => share(o.cancelled, o.subscribers), better: "down" },
        { label: "Renewal profit so far", hint: "Before ads", get: (o) => money0(o.renewalProfit) },
      ],
    },
  ];
  const counted = r.campaigns.filter((x) => x.counted);
  const left = r.campaigns.filter((x) => !x.counted);
  const loading = nav.state === "loading";

  return (
    <main className="zr">
      <header className="zr-head">
        <h1>{r.test.name}</h1>
        <div className="zr-meta">
          <span className="zr-status">{status}</span>
          {r.test.startedAt && <span>{r.test.status === "ended" ? `Ran ${r.test.day} days from ${at(r.test.startedAt)}` : r.test.day <= r.test.minDays ? `Day ${r.test.day} of at least ${r.test.minDays}` : `Day ${r.test.day}`}</span>}
          {r.test.orderCap && !r.test.capReached && filtersOff && <span>{`${count(t.orders)} of ${count(r.test.orderCap)} orders on the test offer`}</span>}
          <span>
            Updated {at(r.generatedAt)}, {zone} time
          </span>
        </div>
        <div className="zr-split">
          {r.offers.map((o, i) => (
            <div key={o.key} style={{ flexGrow: Math.max(1, r.data.split[i] ?? r.test.weights[i]) }}>
              <div className="bar" style={{ background: color(o.key) }} />
              <div className="who">
                <b>{o.name}</b>
                <span className="num">{r.data.split[i] === null ? `${r.test.weights[i]}% planned` : `${Math.round(r.data.split[i]!)}% of visitors`}</span>
              </div>
            </div>
          ))}
        </div>
      </header>

      {warnings.length > 0 && (
        <div className="zr-warn" role="note">
          {warnings.map((w) => (
            <p key={w}>{w}</p>
          ))}
        </div>
      )}

      <section className="card zr-verdict">
        <div>
          <p className="title">{r.verdict.title}</p>
          <p className="text">{r.verdict.text}</p>
          {r.compare.needConversion !== null && r.compare.testConversion !== null && r.verdict.state !== "split" && (
            <p className="text muted num">
              To earn as much per visitor as {c.name}, {t.name} needs a {pct(r.compare.needConversion)} conversion rate. It's at {pct(r.compare.testConversion)}.
            </p>
          )}
        </div>
        {pBeat !== null && r.verdict.state !== "split" && (
          <div className="zr-odds" role="img" aria-label={`${Math.round(pBeat * 100)}% chance that ${t.name} earns more per visitor than ${c.name}`}>
            <h2>Chance the test offer earns more per visitor</h2>
            <p className="muted">{r.compare.withRenewals ? "First renewals included" : "First orders only, renewals aren't in yet"}</p>
            <div className="track">
              <div className="zone l" />
              <div className="zone r" />
              <span className="val num" style={{ left: `${Math.min(95, Math.max(5, pBeat * 100))}%` }}>
                {Math.min(99, Math.max(1, Math.round(pBeat * 100)))}%
              </span>
              <span className="pin" style={{ left: `${Math.min(98.5, Math.max(1.5, pBeat * 100))}%` }} />
            </div>
            <div className="ends">
              <span>Under 5%: {c.name} wins</span>
              <span>Over 95%: {t.name} wins</span>
            </div>
          </div>
        )}
      </section>

      <nav className="zr-filters" aria-label="Filters">
        <div className="zr-seg">
          {PERIOD_LABELS.map(([k, l]) => (
            <Link key={k} to={url(k, r.filters.page)} preventScrollReset replace aria-current={r.filters.period === k ? "true" : undefined}>
              {l}
            </Link>
          ))}
        </div>
        <div className="zr-seg">
          {PAGE_LABELS.map(([k, l]) => (
            <Link key={k} to={url(r.filters.period, k)} preventScrollReset replace aria-current={r.filters.page === k ? "true" : undefined}>
              {l}
            </Link>
          ))}
        </div>
      </nav>

      <div className={`zr-tiles${loading ? " busy" : ""}`}>
        <Tile title="CPA" offers={r.offers} color={color} control={r.control} challenger={r.challenger} value={(o) => (o.cpa === null ? null : money(o.cpa))} better={{ raw: (o) => o.cpa, dir: "down" }} note={ready ? undefined : "Needs Meta ad spend"} />
        <Tile title="Conversion rate" offers={r.offers} color={color} control={r.control} challenger={r.challenger} value={(o) => (o.conversion === null ? null : pct(o.conversion))} better={{ raw: (o) => o.conversion, dir: "up" }} />
        <Tile title="Average order" offers={r.offers} color={color} control={r.control} challenger={r.challenger} value={(o) => (o.aov === null ? null : money(o.aov))} better={{ raw: (o) => o.aov, dir: "up" }} />
        <Tile title="Profit per visitor, before ads" offers={r.offers} color={color} control={r.control} challenger={r.challenger} value={(o) => (o.profitPerVisitor === null ? null : money(o.profitPerVisitor))} better={{ raw: (o) => o.profitPerVisitor, dir: "up" }} />
      </div>

      <section className={`card${loading ? " busy" : ""}`}>
        <div className="zr-chart-head">
          <h2>{metric === "profit" ? profitTitle : m.title}, day by day</h2>
          <div className="zr-seg metrics">
            {(Object.keys(METRICS) as Metric[])
              .filter((k) => ready || !METRICS[k].needsSpend)
              .map((k) => (
                <button key={k} type="button" aria-pressed={metric === k} onClick={() => setMetric(k)}>
                  {METRICS[k].label}
                </button>
              ))}
          </div>
        </div>
        <div className="zr-legend">
          {r.offers.map((o) => (
            <span key={o.key}>
              <i style={{ background: color(o.key) }} />
              {o.name}
            </span>
          ))}
          {(metric === "orders" || metric === "spend") && <span>Totals follow the traffic split, so compare CPA and conversion instead.</span>}
        </div>
        {table ? (
          <div className="zr-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Day</th>
                  {r.offers.map((o) => (
                    <th key={o.key} scope="col">
                      {o.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...points].reverse().map((p) => (
                  <tr key={p.day}>
                    <th scope="row">
                      {dayLabel(p.day, true)}
                      {p.partial ? " (so far)" : ""}
                    </th>
                    {r.offers.map((o) => (
                      <td key={o.key}>{p.values[o.key] === null ? "–" : m.format(p.values[o.key]!)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <DailyChart series={r.offers.map((o) => ({ key: o.key, name: o.name, color: color(o.key) }))} points={points} format={m.format} label={metric === "profit" ? profitTitle : m.title} />
        )}
        <div className="zr-seg" style={{ marginTop: 12 }}>
          <button type="button" aria-pressed={!table} onClick={() => setTable(false)}>
            Chart
          </button>
          <button type="button" aria-pressed={table} onClick={() => setTable(true)}>
            Table
          </button>
        </div>
      </section>

      <section className={`card${loading ? " busy" : ""}`}>
        <h2>All the numbers</h2>
        <div className="zr-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">
                  <span className="muted">{PERIOD_LABELS.find(([k]) => k === r.filters.period)![1]}, {PAGE_LABELS.find(([k]) => k === r.filters.page)![1].toLowerCase()}</span>
                </th>
                {r.offers.map((o) => (
                  <th key={o.key} scope="col">
                    <span className="zr-key" style={{ background: color(o.key) }} />
                    {o.name}
                  </th>
                ))}
                <th scope="col" className="d-col">
                  Difference
                </th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g.title}>
                  <tr className="group">
                    <th scope="colgroup" colSpan={r.offers.length + 2}>
                      {g.title}
                    </th>
                  </tr>
                  {g.rows.map((row) => {
                    const d = row.raw ? diffText(row.raw(t), row.raw(c), row.better ?? null) : null;
                    return (
                      <tr key={row.label}>
                        <th scope="row">
                          {row.label}
                          {row.hint && <small>{row.hint}</small>}
                        </th>
                        {r.offers.map((o) => (
                          <td key={o.key}>
                            {row.get(o) ?? "–"}
                            {o.key === r.challenger && d && <small className={`d-sm ${d.tone}`}>{d.text}</small>}
                          </td>
                        ))}
                        <td className={`d-col ${d?.tone || ""}`}>{d ? d.text : ""}</td>
                      </tr>
                    );
                  })}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <RetentionCard r={r} color={color} />

      {ready && (
        <section className={`card${loading ? " busy" : ""}`}>
          <h2>By campaign</h2>
          {counted.length ? (
            <div className="zr-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Campaign</th>
                    <th scope="col" className="d-col">
                      Ad spend
                    </th>
                    {r.offers.map((o) => (
                      <th key={o.key} scope="col">
                        <span className="zr-key" style={{ background: color(o.key) }} />
                        {o.name}
                        <small>CPA</small>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {counted.slice(0, 25).map((x) => (
                    <tr key={x.id}>
                      <th scope="row">
                        {x.name}
                        <small className="d-sm">{money0(x.spend)} spent</small>
                      </th>
                      <td className="d-col">{money0(x.spend)}</td>
                      {r.offers.map((o) => (
                        <td key={o.key}>
                          {x.offers[o.key].cpa === null ? "–" : money(x.offers[o.key].cpa!)}
                          <small>{count(x.offers[o.key].orders)} orders</small>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="zr-empty">No campaign has sent visitors to the test in this period.</p>
          )}
          {left.length > 0 && (
            <details style={{ marginTop: 14 }}>
              <summary>
                {left.length} campaign{left.length === 1 ? "" : "s"} left out ({money0(r.data.spendLeftOut)}), advertising other pages
              </summary>
              <div className="zr-scroll">
                <table>
                  <tbody>
                    {left.slice(0, 60).map((x) => (
                      <tr key={x.id}>
                        <th scope="row">{x.name}</th>
                        <td>{money0(x.spend)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </section>
      )}

      <details>
        <summary>How these numbers are worked out</summary>
        <dl>
          <div>
            <dt>Ad spend per offer</dt>
            <dd>Both offers get their visitors from the same ads, so Meta can't report them separately. We take each campaign's daily spend from Meta and split it by how many of its visitors saw each offer. Days follow the ad account's time zone, so they match Ads Manager.</dd>
          </div>
          <div>
            <dt>Profit</dt>
            <dd>What's left of the order after discounts, refunds, chargebacks, product cost, shipping and payment fees. Ad spend comes off only where it says "after ads".</dd>
          </div>
          <div>
            <dt>When there's a winner</dt>
            <dd>After at least {r.test.minDays} days and 100 orders on each offer, and only if there's a 95% chance the gap is real. A win on first orders is confirmed once the first renewals are in, because the two offers renew at different prices.</dd>
          </div>
          <div>
            <dt>Retention</dt>
            <dd>Every subscriber counts from the day of the first order. A renewal counts as due a week after its date, so a failed card has time to be retried; the share is out of everyone who was due, cancelled or not. Buyers who switched to the 3-month box renew every 12 weeks, so they're counted later. Cancellations are checked several times a day.</dd>
          </div>
          <div>
            <dt>Test orders</dt>
            <dd>Our own test orders are left out.</dd>
          </div>
        </dl>
      </details>
    </main>
  );
}

export function ErrorBoundary() {
  const err = useRouteError();
  const missing = isRouteErrorResponse(err) && err.status === 404;
  return (
    <main className="zr">
      <h1>{missing ? "This results link is off" : "The results didn't load"}</h1>
      <p className="muted">{missing ? "Ask for a new link." : "Reload the page in a minute."}</p>
    </main>
  );
}
