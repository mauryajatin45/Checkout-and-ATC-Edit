import { Fragment, useEffect, useState } from "react";
import { Link, useNavigation, useRevalidator } from "@remix-run/react";
import type { SerializeFrom } from "@remix-run/node";
import type { UpsellReport } from "../../lib/upsellReport.server";
import { DailyChart, dayLabel } from "./DailyChart";
import { COLORS, count, diffText, money, pct } from "./format";

/* Shared results page for an after-checkout test: same look as the offer test page, compared per order. */

type Report = SerializeFrom<UpsellReport>;
type Offer = Report["offers"][number];
const PERIODS = [["all", "Whole test"], ["7d", "7 days"], ["yesterday", "Yesterday"], ["today", "Today"]] as const;
const PAGES = [["all", "Both languages"], ["en", "English"], ["es", "Spanish"]] as const;
const share = (a: number, b: number) => (b ? a / b : null);
const opt = (n: number | null, f: (n: number) => string) => (n === null ? null : f(n));
const signed = (n: number) => `${n >= 0 ? "+" : "−"}${money(Math.abs(n))}`;

const METRICS = {
  take: { label: "Take rate", title: "Buyers who took an offer", format: (n: number) => pct(n, 1) },
  upsell: { label: "Extra revenue", title: "Extra revenue per order", format: money },
  aov: { label: "Average order", title: "Average order", format: money },
  profit: { label: "Profit", title: "Profit per order", format: money },
  orders: { label: "Orders", title: "Orders", format: count },
} as const;
type Metric = keyof typeof METRICS;

function Tile({ title, hint, offers, color, raw, format }: { title: string; hint: string; offers: Offer[]; color: (k: string) => string; raw: (o: Offer) => number | null; format: (n: number) => string }) {
  const c = offers.find((o) => o.isControl)!;
  return (
    <section className="card zr-tile zr-tile3">
      <h2>{title}</h2>
      <p className="muted hint">{hint}</p>
      <div className="rows">
        {offers.map((o) => {
          const d = o.isControl ? null : diffText(raw(o), raw(c), "up");
          return (
            <div className="row" key={o.key}>
              <span className="zr-key dot" style={{ background: color(o.key) }} />
              <span className="lab">{o.name}</span>
              <span className="v num">{opt(raw(o), format) ?? "–"}</span>
              {d && <span className={`zr-delta ${d.tone}`}>{d.text}</span>}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function UpsellResults({ r }: { r: Report }) {
  const nav = useNavigation();
  const { revalidate } = useRevalidator();
  const [metric, setMetric] = useState<Metric>("take");
  const [table, setTable] = useState(false);
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && revalidate(), 5 * 60000);
    return () => clearInterval(t);
  }, [revalidate]);

  const color = (k: string) => COLORS[r.offers.findIndex((o) => o.key === k)] || COLORS[0];
  const c = r.offers.find((o) => o.isControl)!;
  const zone = r.timeZone.split("/").pop()!.replace(/_/g, " ");
  const at = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: r.timeZone });
  const url = (period: string, page: string) => {
    const q = new URLSearchParams();
    if (period !== "all") q.set("period", period);
    if (page !== "all") q.set("page", page);
    return `?${q}`;
  };
  const status = { running: "Running", paused: "Paused", ended: "Ended", draft: "Not started" }[r.test.status] || r.test.status;
  const loading = nav.state === "loading";
  const m = METRICS[metric];
  const points = r.daily.map((d) => ({ day: d.day, partial: d.partial, values: Object.fromEntries(r.offers.map((o) => [o.key, d.offers[o.key][metric]])) }));
  const orders = r.offers.reduce((x, o) => x + o.orders, 0);
  const sawPage = r.offers.reduce((x, o) => x + o.sawPage, 0);

  const warnings = [
    !r.data.splitOk && `Orders are splitting ${r.data.split.map((x) => `${x}%`).join(" / ")} instead of ${r.test.weights.map((x) => `${x}%`).join(" / ")}.`,
    !r.data.costsReady && "Product and shipping costs aren't filled in, so profit is too high.",
  ].filter(Boolean) as string[];

  type Row = { label: string; hint?: string; get: (o: Offer) => string | null; raw?: (o: Offer) => number | null; better?: "up" | "down" | null };
  const groups: Array<{ title: string; rows: Row[] }> = [
    {
      title: "Orders",
      rows: [
        { label: "Orders", get: (o) => count(o.orders) },
        { label: "Saw the offer page", hint: "Shopify skips it for Apple Pay and some others", get: (o) => opt(share(o.sawPage, o.orders), (n) => pct(n, 0)) },
      ],
    },
    {
      title: "After-checkout offers",
      rows: [
        { label: "Took an offer", hint: "Of buyers who saw the offer page", get: (o) => opt(share(o.tookOnPage, o.sawPage), (n) => pct(n, 1)), raw: (o) => share(o.tookOnPage, o.sawPage), better: "up" },
        { label: "Thank-you page offer taken", hint: "3-month box, for buyers who skipped the offer page", get: (o) => (o.cards ? `${count(o.cardOrders)} of ${count(o.cards)}` : "Not offered") },
        { label: "Extra revenue per order", hint: "Spread over every order in the group", get: (o) => opt(o.upsellPerOrder, money), raw: (o) => o.upsellPerOrder, better: "up" },
        { label: "Extra revenue", hint: "Total", get: (o) => money(o.upsell) },
      ],
    },
    {
      title: "Money",
      rows: [
        { label: "Average order", hint: "With add-ons, before tax", get: (o) => opt(o.aov, money), raw: (o) => o.aov, better: "up" },
        { label: "Profit per order today", hint: "Before ads, renewals not counted", get: (o) => opt(o.profitPerOrder, money), raw: (o) => o.profitPerOrder, better: "up" },
        { label: `Profit per order after ${r.basis.windowDays} days`, hint: "First renewal counted, before ads", get: (o) => (o.profit30 === null ? "Not yet" : money(o.profit30)), raw: (o) => o.profit30, better: "up" },
        { label: `Orders at least ${r.basis.windowDays} days old`, get: (o) => count(o.matured) },
      ],
    },
    {
      title: "Risk",
      rows: [
        { label: "Refunded or cancelled", get: (o) => opt(share(o.refunds, o.orders), (n) => pct(n, 1)), raw: (o) => share(o.refunds, o.orders), better: "down" },
        { label: "Subscriptions cancelled", get: (o) => opt(share(o.cancelled, o.subscribers), (n) => pct(n, 1)), raw: (o) => share(o.cancelled, o.subscribers), better: "down" },
        { label: "Chargebacks", get: (o) => count(o.chargebacks) },
        { label: "Extra charge declined by the bank", get: (o) => count(o.declines) },
      ],
    },
  ];

  const head = (first: string) => (
    <thead>
      <tr>
        <th scope="col">
          <span className="muted">{first}</span>
        </th>
        {r.offers.map((o) => (
          <th key={o.key} scope="col">
            <span className="zr-key" style={{ background: color(o.key) }} />
            {o.name}
          </th>
        ))}
      </tr>
    </thead>
  );
  const scope = `${PERIODS.find(([k]) => k === r.filters.period)![1]}, ${PAGES.find(([k]) => k === r.filters.page)![1].toLowerCase()}`;

  return (
    <main className="zr zr3">
      <header className="zr-head">
        <h1>{r.test.name}</h1>
        <div className="zr-meta">
          <span className="zr-status">{status}</span>
          {r.test.startedAt && <span>{r.test.day <= r.test.minDays ? `Day ${r.test.day} of at least ${r.test.minDays}` : `Day ${r.test.day}`}</span>}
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
                <span className="num">{r.data.split[i] === null ? `${r.test.weights[i]}% planned` : `${Math.round(r.data.split[i]!)}% of orders`}</span>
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
          {!r.basis.mature && r.verdict.state === "collecting" && (
            <p className="text muted">Profit today favours a 3-month box, because it charges for extra bags up front and then skips the next renewals.</p>
          )}
        </div>
        {r.verdict.state !== "split" && r.compare.some((x) => x.pBeat !== null) && (
          <div className="zr-odds many">
            <h2>Chance of more profit per order than {c.name}</h2>
            <p className="muted">{r.basis.mature ? "First renewal counted" : "First orders only, renewals aren't in yet"}</p>
            {r.compare.map((x) =>
              x.pBeat === null ? null : (
                <div key={x.key} className="one" role="img" aria-label={`${Math.round(x.pBeat * 100)}% chance that ${x.name} makes more profit per order than ${c.name}`}>
                  <div className="who">
                    <span>
                      <span className="zr-key dot" style={{ background: color(x.key) }} /> {x.name}
                    </span>
                    <b className="num">{Math.min(99, Math.max(1, Math.round(x.pBeat * 100)))}%</b>
                  </div>
                  <div className="track">
                    <div className="zone l" />
                    <div className="zone r" />
                    <span className="pin" style={{ left: `${Math.min(98.5, Math.max(1.5, x.pBeat * 100))}%` }} />
                  </div>
                  {x.diff !== null && (
                    <p className="muted num">
                      {signed(x.diff)} per order, likely between {signed(x.low!)} and {signed(x.high!)}
                    </p>
                  )}
                </div>
              ),
            )}
          </div>
        )}
      </section>

      <nav className="zr-filters" aria-label="Filters">
        <div className="zr-seg">
          {PERIODS.map(([k, l]) => (
            <Link key={k} to={url(k, r.filters.page)} preventScrollReset replace aria-current={r.filters.period === k ? "true" : undefined}>
              {l}
            </Link>
          ))}
        </div>
        <div className="zr-seg">
          {PAGES.map(([k, l]) => (
            <Link key={k} to={url(r.filters.period, k)} preventScrollReset replace aria-current={r.filters.page === k ? "true" : undefined}>
              {l}
            </Link>
          ))}
        </div>
      </nav>

      <div className={`zr-tiles${loading ? " busy" : ""}`}>
        <Tile title="Take rate" hint="Of buyers who saw an offer" offers={r.offers} color={color} raw={(o) => share(o.tookOnPage, o.sawPage)} format={(n) => pct(n, 1)} />
        <Tile title="Extra revenue" hint="Per order" offers={r.offers} color={color} raw={(o) => o.upsellPerOrder} format={money} />
        <Tile title="Average order" hint="With add-ons" offers={r.offers} color={color} raw={(o) => o.aov} format={money} />
        <Tile title="Profit today" hint="Per order, before ads" offers={r.offers} color={color} raw={(o) => o.profitPerOrder} format={money} />
      </div>

      <section className={`card${loading ? " busy" : ""}`}>
        <div className="zr-chart-head">
          <h2>{m.title}, day by day</h2>
          <div className="zr-seg metrics">
            {(Object.keys(METRICS) as Metric[]).map((k) => (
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
        </div>
        {table ? (
          <div className="zr-scroll">
            <table>
              {head("Day")}
              <tbody>
                {[...points].reverse().map((p) => (
                  <tr key={p.day}>
                    <th scope="row">
                      {dayLabel(p.day, true)}
                      {p.partial ? " (so far)" : ""}
                    </th>
                    {r.offers.map((o) => (
                      <td key={o.key}>{opt(p.values[o.key], m.format) ?? "–"}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <DailyChart series={r.offers.map((o) => ({ key: o.key, name: o.name, color: color(o.key) }))} points={points} format={m.format} label={m.title} />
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
        <h2>Offer by offer</h2>
        <div className="zr-scroll">
          <table>
            {head("Taken, of buyers who saw it")}
            <tbody>
              {r.byOffer.map((x) => (
                <tr key={x.name}>
                  <th scope="row">{x.name}</th>
                  {r.offers.map((o) => {
                    const s = x.offers[o.key];
                    return (
                      <td key={o.key}>
                        {s.shown ? pct(s.taken / s.shown, 1) : "Not shown"}
                        {s.shown > 0 && (
                          <small>
                            {count(s.taken)} of {count(s.shown)} · {money(s.revenue)}
                          </small>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className={`card${loading ? " busy" : ""}`}>
        <h2>All the numbers</h2>
        <div className="zr-scroll">
          <table>
            {head(scope)}
            <tbody>
              {groups.map((g) => (
                <Fragment key={g.title}>
                  <tr className="group">
                    <th scope="colgroup" colSpan={r.offers.length + 1}>
                      {g.title}
                    </th>
                  </tr>
                  {g.rows.map((row) => (
                    <tr key={row.label}>
                      <th scope="row">
                        {row.label}
                        {row.hint && <small>{row.hint}</small>}
                      </th>
                      {r.offers.map((o) => {
                        const d = row.raw && !o.isControl ? diffText(row.raw(o), row.raw(c), row.better ?? null) : null;
                        return (
                          <td key={o.key}>
                            {row.get(o) ?? "–"}
                            {d && <small className={`dt ${d.tone}`}>{d.text}</small>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <details>
        <summary>How these numbers are worked out</summary>
        <dl>
          <div>
            <dt>Who sees the offer page</dt>
            <dd>
              Shopify skips it for Apple Pay and a few other ways to pay. {orders ? `${pct(sawPage / orders, 0)} of these orders saw it. ` : ""}Take rate counts only buyers who saw it. Everything per order counts every order, so the groups stay comparable.
            </dd>
          </div>
          <div>
            <dt>Profit</dt>
            <dd>What's left of the order after discounts, refunds, chargebacks, product cost, shipping and payment fees. Ad spend isn't taken off: every group gets the same visitors.</dd>
          </div>
          <div>
            <dt>When there's a winner</dt>
            <dd>
              When every group has enough orders that are at least {r.basis.windowDays} days old{r.basis.targetN ? ` (${count(r.basis.targetN)} each)` : ""}, and there's a 95% chance the gap is real. A 3-month box skips the next renewals, so its first order alone looks better than it is.
            </dd>
          </div>
          <div>
            <dt>Orders left out</dt>
            <dd>
              Our own test orders, and orders from the new offer in a product page test, because those buyers can get a different after-checkout offer{r.data.leftOut ? ` (${count(r.data.leftOut)} in this period)` : ""}.
            </dd>
          </div>
        </dl>
      </details>
    </main>
  );
}
