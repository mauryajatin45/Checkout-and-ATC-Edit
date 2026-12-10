import { useEffect, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { useActionData, useLoaderData, useNavigation, useSubmit } from "@remix-run/react";
import { BlockStack, Card, InlineGrid, Layout, Page, Text, TextField } from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";

const FIELDS = [
  { key: "kidsBagCogs", label: "Landed cost per kids bag", prefix: "$", help: "Manufacturing + freight + duty." },
  { key: "adultBagCogs", label: "Landed cost per adult bag", prefix: "$", help: "" },
  { key: "shipPerOrder", label: "Ship + 3PL per order", prefix: "$", help: "Pick/pack + postage for a 1-bag order." },
  { key: "shipPerExtraBag", label: "Extra per added bag", prefix: "$", help: "Weight difference + extra pick per bag in the same box." },
  { key: "feePercent", label: "Payment fee", suffix: "%", help: "Processor % of each charge." },
  { key: "feeFixed", label: "Fixed fee per charge", prefix: "$", help: "Each post-purchase upsell is its own charge." },
  { key: "chargebackFee", label: "Chargeback fee", prefix: "$", help: "Added to the disputed amount." },
] as const;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const c = await prisma.experimentCosts.findUnique({ where: { shop: session.shop } });
  return json({ costs: c });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const data: Record<string, any> = {};
  for (const f of FIELDS) {
    const v = Number(form.get(f.key));
    data[f.key] = Number.isFinite(v) && v >= 0 ? v : 0;
  }
  data.internalEmails = String(form.get("internalEmails") || "").slice(0, 4000) || null;
  data.internalTags = String(form.get("internalTags") || "").slice(0, 1000) || null;
  await prisma.experimentCosts.upsert({ where: { shop: session.shop }, create: { shop: session.shop, ...data }, update: data });
  return json({ ok: true });
};

export default function Costs() {
  const { costs } = useLoaderData<typeof loader>();
  const saved = useActionData<typeof action>();
  const submit = useSubmit();
  const busy = useNavigation().state !== "idle";
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries(FIELDS.map((f) => [f.key, costs ? String((costs as any)[f.key] ?? "") : ""])),
  );
  const [emails, setEmails] = useState(costs?.internalEmails || "");
  const [tags, setTags] = useState(costs?.internalTags || "test, internal");
  useEffect(() => {
    if (saved?.ok) (window as any).shopify?.toast?.show?.("Saved");
  }, [saved]);
  const save = () => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(values)) fd.append(k, v);
    fd.append("internalEmails", emails);
    fd.append("internalTags", tags);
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
                Used by every A/B test report: contribution = net revenue − refunds − chargebacks − COGS − ship + 3PL − payment fees. Changes apply to past orders too (the report recalculates).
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
            </BlockStack>
          </Card>
        </Layout.Section>
      </Layout>
    </Page>
  );
}
