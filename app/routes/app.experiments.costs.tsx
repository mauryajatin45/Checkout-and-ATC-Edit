import { useEffect, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { useActionData, useLoaderData, useNavigation, useSubmit } from "@remix-run/react";
import { BlockStack, Card, InlineGrid, Layout, Page, Text, TextField } from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import { randomBytes } from "node:crypto";
import prisma from "../db.server";
import { metaTokenReady, parseAccountIds, syncMetaSpend } from "../lib/metaSpend.server";
import { backfillTestOrderCleanup, recentTestOrderCleanups } from "../lib/testOrderCleanup.server";

const FIELDS = [
  { key: "kidsBagCogs", label: "Landed cost per kids bag", prefix: "$", help: "Manufacturing + freight + duty." },
  { key: "adultBagCogs", label: "Landed cost per adult bag", prefix: "$", help: "" },
  { key: "pickFirst", label: "Pick/pack, first item", prefix: "$", help: "3PL fee for the first bag in an order." },
  { key: "pickExtra", label: "Pick/pack, each extra item", prefix: "$", help: "Each additional bag in the same box." },
  { key: "insertPerOrder", label: "Insert per order", prefix: "$", help: "" },
  { key: "feePercent", label: "Payment processor %", suffix: "%", help: "Shopify Payments, per charge." },
  { key: "feeFixed", label: "Processor fixed fee per charge", prefix: "$", help: "Each post-purchase upsell is its own charge." },
  { key: "installmentsPercent", label: "Shop Pay Installments %", suffix: "%", help: "Used instead of the processor % on installment orders." },
  { key: "subFeePercent", label: "Subscription app %", suffix: "%", help: "Recharge, on subscription orders (first + renewals)." },
  { key: "subFeeFixed", label: "Subscription app fixed fee", prefix: "$", help: "Per subscription order." },
  { key: "chargebackFee", label: "Chargeback fee", prefix: "$", help: "Added to the disputed amount." },
] as const;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  let c = await prisma.experimentCosts.findUnique({ where: { shop: session.shop } });
  if (!c?.reportKey) {
    const reportKey = randomBytes(24).toString("hex");
    c = await prisma.experimentCosts.upsert({ where: { shop: session.shop }, create: { shop: session.shop, reportKey }, update: { reportKey } });
  }
  const cleanups = await recentTestOrderCleanups(session.shop);
  return json({ costs: c, cleanups, metaReady: metaTokenReady() });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const data: Record<string, any> = {};
  for (const f of FIELDS) {
    const v = Number(form.get(f.key));
    data[f.key] = Number.isFinite(v) && v >= 0 ? v : 0;
  }
  data.postageTiers = String(form.get("postageTiers") || "").slice(0, 500) || null;
  data.internalEmails = String(form.get("internalEmails") || "").slice(0, 4000) || null;
  data.internalTags = String(form.get("internalTags") || "").slice(0, 1000) || null;
  data.freeTestCustomerIds = String(form.get("freeTestCustomerIds") || "").replace(/[^0-9,\s]/g, "").slice(0, 1000) || null;
  data.autoCancelEmails = String(form.get("autoCancelEmails") || "").slice(0, 2000) || null;
  const delay = Math.round(Number(form.get("autoCancelDelayMin")));
  data.autoCancelDelayMin = Number.isFinite(delay) && delay >= 0 ? Math.min(delay, 1440) : 30;
  const accounts = parseAccountIds(String(form.get("metaAccountIds") || "").slice(0, 1000));
  const before = await prisma.experimentCosts.findUnique({ where: { shop: session.shop }, select: { metaAccountIds: true } });
  const accountsChanged = accounts.join(",") !== parseAccountIds(before?.metaAccountIds).join(",");
  data.metaAccountIds = accounts.join(", ") || null;
  if (accountsChanged) Object.assign(data, { metaSyncedAt: null, metaSyncError: null });
  await prisma.experimentCosts.upsert({ where: { shop: session.shop }, create: { shop: session.shop, ...data }, update: data });
  if (accountsChanged) {
    // Spend from an account that was taken out no longer counts. A new one is read right away.
    await prisma.adSpendDay.deleteMany({ where: { shop: session.shop, accountId: { notIn: accounts } } });
    if (accounts.length && metaTokenReady()) await syncMetaSpend(session.shop).catch((err) => console.error("[MetaSpend] sync failed:", err));
  }
  // Open orders from the auto-cancel emails in the last 7 days get queued too.
  const queued = data.autoCancelEmails
    ? await backfillTestOrderCleanup(session.shop).catch((err) => {
        console.error("[TestCleanup] backfill failed:", err);
        return 0;
      })
    : 0;
  return json({ ok: true, queued });
};

export default function Costs() {
  const { costs, cleanups, metaReady } = useLoaderData<typeof loader>();
  const saved = useActionData<typeof action>();
  const submit = useSubmit();
  const busy = useNavigation().state !== "idle";
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries(FIELDS.map((f) => [f.key, costs ? String((costs as any)[f.key] ?? "") : ""])),
  );
  const [tiers, setTiers] = useState((costs as any)?.postageTiers || "");
  const [emails, setEmails] = useState(costs?.internalEmails || "");
  const [tags, setTags] = useState(costs?.internalTags || "test, internal");
  const [testIds, setTestIds] = useState((costs as any)?.freeTestCustomerIds || "");
  const [cancelEmails, setCancelEmails] = useState((costs as any)?.autoCancelEmails || "");
  const [metaAccounts, setMetaAccounts] = useState((costs as any)?.metaAccountIds || "");
  const [cancelDelay, setCancelDelay] = useState(String((costs as any)?.autoCancelDelayMin ?? 30));
  useEffect(() => {
    if (saved?.ok) (window as any).shopify?.toast?.show?.("Saved");
  }, [saved]);
  const save = () => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(values)) fd.append(k, v);
    fd.append("postageTiers", tiers);
    fd.append("internalEmails", emails);
    fd.append("internalTags", tags);
    fd.append("freeTestCustomerIds", testIds);
    fd.append("autoCancelEmails", cancelEmails);
    fd.append("metaAccountIds", metaAccounts);
    fd.append("autoCancelDelayMin", cancelDelay);
    submit(fd, { method: "post" });
  };
  return (
    <Page backAction={{ url: "/app/experiments" }} title="Contribution costs" primaryAction={{ content: "Save", onAction: save, loading: busy }}>
      <TitleBar title="Contribution costs" />
      <Layout>
        <Layout.Section>
          <Card>
            <BlockStack gap="400">
              <Text as="p" tone="subdued">
                Used by every A/B test report: contribution = net revenue − refunds − chargebacks − COGS − pick/pack, insert and postage − processor and subscription app fees. Changes apply to past orders too (the report recalculates).
              </Text>
              <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                {FIELDS.map((f) => (
                  <TextField
                    key={f.key}
                    label={f.label}
                    type="number"
                    prefix={(f as any).prefix}
                    suffix={(f as any).suffix}
                    value={values[f.key]}
                    onChange={(v) => setValues({ ...values, [f.key]: v })}
                    helpText={f.help}
                    autoComplete="off"
                  />
                ))}
              </InlineGrid>
              <TextField
                label="Postage by bags in the box"
                value={tiers}
                onChange={setTiers}
                placeholder="1:4.40, 3:5.71, 5:5.82"
                helpText="Up to N bags : postage. E.g. 1:4.40, 3:5.71, 5:5.82 = 1 bag $4.40, 2–3 bags $5.71, 4–5 bags $5.82 (more uses the last)."
                autoComplete="off"
              />
            </BlockStack>
          </Card>
        </Layout.Section>
        <Layout.Section>
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">Internal and test orders</Text>
              <Text as="p" tone="subdued">Left out of every number (Shopify test orders always are).</Text>
              <TextField label="Emails" value={emails} onChange={setEmails} multiline={2} helpText="Comma separated. @domain.com excludes a whole domain." autoComplete="off" />
              <TextField label="Order tags" value={tags} onChange={setTags} helpText="Comma separated, e.g. test, internal." autoComplete="off" />
              <TextField
                label="Free post-purchase upsells for these customer ids"
                value={testIds}
                onChange={setTestIds}
                helpText="Shopify customer ids (numbers, comma separated). Their upsells are charged $0, for test orders. Their orders should also be in the emails above so they stay out of the report."
                autoComplete="off"
              />
            </BlockStack>
          </Card>
        </Layout.Section>
        <Layout.Section>
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">Meta ad spend</Text>
              <Text as="p" tone="subdued">
                Read every hour and matched to each offer's visitors, for CPA on the shared results page. We only read spend; nothing in the ad account can be changed from here.
              </Text>
              <TextField
                label="Ad account IDs"
                value={metaAccounts}
                onChange={setMetaAccounts}
                placeholder="1234567890, 9876543210"
                helpText="Comma separated. In Ads Manager, the number after act= in the address."
                autoComplete="off"
              />
              <Text as="p" tone={(costs as any)?.metaSyncError || !metaReady ? "critical" : "subdued"}>
                {!metaReady
                  ? "Not connected: add META_ADS_TOKEN (a system user token with ads_read) to the server's environment."
                  : (costs as any)?.metaSyncError
                    ? (costs as any).metaSyncError
                    : (costs as any)?.metaSyncedAt
                      ? `Last read ${new Date((costs as any).metaSyncedAt).toLocaleString()}. Days follow ${(costs as any).metaTimezone || "the ad account's time zone"}.`
                      : "Connected. Add the ad account IDs and save."}
              </Text>
            </BlockStack>
          </Card>
        </Layout.Section>
        <Layout.Section>
          <Card>
            <BlockStack gap="200">
              <Text as="h2" variant="headingMd">
                Daily report
              </Text>
              <Text as="p" tone="subdued">
                The 7 PM IST Slack update reads GET /api/report/daily?shop={"{shop}"}&key={"{key}"} (add &format=text for the message only). Keep the key private.
              </Text>
              <TextField label="Daily report key" value={(costs as any)?.reportKey || ""} readOnly autoComplete="off" />
            </BlockStack>
          </Card>
        </Layout.Section>
        <Layout.Section>
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">
                Auto-cancel test orders
              </Text>
              <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                <TextField
                  label="Auto-cancel orders from these emails"
                  value={cancelEmails}
                  onChange={setCancelEmails}
                  helpText="Comma separated. The Shopify order is cancelled (refunded, restocked, no customer email) and the Recharge subscription it started is cancelled. Fulfilled orders are left alone. Saving also queues these emails' open orders from the last 7 days."
                  autoComplete="off"
                />
                <TextField
                  label="Wait before cancelling"
                  type="number"
                  suffix="minutes"
                  value={cancelDelay}
                  onChange={setCancelDelay}
                  helpText="Time to test post-purchase, thank-you page and survey first."
                  autoComplete="off"
                />
              </InlineGrid>
              {cleanups?.length ? (
                <BlockStack gap="100">
                  {cleanups.map((c: any) => (
                    <Text as="p" key={c.id} tone={c.status === "failed" ? "critical" : "subdued"}>
                      {c.orderName || c.orderId}: {c.status}
                      {c.status === "pending" ? ` (from ${new Date(c.cancelAfter).toLocaleString()})` : ""}
                      {c.subsCancelled && c.subsCancelled !== "none" ? ` · subscriptions ${c.subsCancelled}` : ""}
                      {c.detail ? ` · ${c.detail}` : ""}
                    </Text>
                  ))}
                </BlockStack>
              ) : null}
            </BlockStack>
          </Card>
        </Layout.Section>
      </Layout>
    </Page>
  );
}
