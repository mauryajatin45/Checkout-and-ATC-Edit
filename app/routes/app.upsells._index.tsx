import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { useLoaderData, useSubmit, Link, useNavigate, useActionData, useNavigation } from "@remix-run/react";
import { ImportExportCard } from "../components/ImportExportCard";
import {
  Page,
  Layout,
  Card,
  IndexTable,
  Text,
  Badge,
  Button,
  InlineStack,
  BlockStack,
  EmptyState,
  Box,
} from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import {
  getUpsellCampaigns,
  getUpsellCampaign,
  createUpsellCampaign,
  updateUpsellCampaign,
  deleteUpsellCampaign,
  toggleUpsellCampaign,
} from "../models/checkoutUpsell.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const campaigns = await getUpsellCampaigns(session.shop);
  return json({ campaigns });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const formData = await request.formData();
  const actionType = formData.get("action");
  const id = formData.get("id") as string;

  if (actionType === "import") {
    try {
      const list = JSON.parse(String(formData.get("payload") || "[]"));
      if (!Array.isArray(list)) throw new Error("Expected a JSON array of campaigns");
      let n = 0;
      for (const c of list) {
        if (!c || !c.name || !Array.isArray(c.items)) throw new Error("Each campaign needs a name and items");
        const data = { ...c, sourcePage: String(c.sourcePage || "*"), items: c.items };
        if (c.id && (await getUpsellCampaign(session.shop, String(c.id)))) await updateUpsellCampaign(session.shop, String(c.id), data);
        else await createUpsellCampaign(session.shop, data);
        n++;
      }
      return json({ success: true, message: `Imported ${n} campaign(s)` });
    } catch (err: any) {
      return json({ error: `Import failed: ${err.message}` }, { status: 400 });
    }
  }

  if (!id) {
    return json({ error: "Missing campaign id" }, { status: 400 });
  }

  try {
    if (actionType === "delete") {
      await deleteUpsellCampaign(session.shop, id);
      return json({ success: true, message: "Campaign deleted" });
    } else if (actionType === "toggle") {
      const enabled = formData.get("enabled") === "true";
      await toggleUpsellCampaign(session.shop, id, enabled);
      return json({ success: true, message: "Status updated" });
    }
    return json({ error: "Unknown action" }, { status: 400 });
  } catch (err: any) {
    return json({ error: err.message }, { status: 500 });
  }
};

function safeParse(raw: string | null) {
  try {
    const v = JSON.parse(raw || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export default function UpsellsIndex() {
  const { campaigns } = useLoaderData<typeof loader>();
  const submit = useSubmit();
  const actionData = useActionData<typeof action>() as any;
  const importing = useNavigation().formData?.get("action") === "import";
  const exportJson = JSON.stringify(
    campaigns.map((c: any) => ({
      id: c.id,
      name: c.name,
      enabled: c.enabled,
      sourcePage: c.sourcePage,
      headline: c.headline,
      description: c.description,
      buttonColor: c.buttonColor,
      buttonTextColor: c.buttonTextColor,
      priority: c.priority,
      items: c.items.map((it: any) => ({
        shopifyProductId: it.shopifyProductId,
        shopifyVariantId: it.shopifyVariantId,
        customTitle: it.customTitle,
        customDescription: it.customDescription,
        strikethroughPrice: it.strikethroughPrice,
        price: it.price,
        imageUrl: it.imageUrl,
        headline: it.headline,
        subtext: it.subtext,
        buttonLabel: it.buttonLabel,
        showIfVariants: safeParse(it.showIfVariants),
        hideIfVariants: safeParse(it.hideIfVariants),
      })),
    })),
    null,
    2,
  );
  const navigate = useNavigate();

  const handleToggle = (id: string, currentEnabled: boolean) => {
    const formData = new FormData();
    formData.append("action", "toggle");
    formData.append("id", id);
    formData.append("enabled", String(!currentEnabled));
    submit(formData, { method: "post" });
  };

  const handleDelete = (id: string, name: string) => {
    if (confirm(`Are you sure you want to delete campaign "${name}"?`)) {
      const formData = new FormData();
      formData.append("action", "delete");
      formData.append("id", id);
      submit(formData, { method: "post" });
    }
  };

  const resourceName = {
    singular: "upsell campaign",
    plural: "upsell campaigns",
  };

  const rowMarkup = campaigns.map(
    ({ id, name, enabled, sourcePage, headline, items }, index) => (
      <IndexTable.Row id={id} key={id} position={index} onClick={() => navigate(`/app/upsells/${id}`)}>
        <IndexTable.Cell>
          <BlockStack gap="050">
            <Text variant="bodyMd" fontWeight="semibold" as="span">{name}</Text>
            <Text variant="bodySm" tone="subdued" as="span" truncate>{headline || "No headline set"}</Text>
          </BlockStack>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Badge tone={enabled ? "success" : undefined}>{enabled ? "Live" : "Paused"}</Badge>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text variant="bodySm" as="span">{!sourcePage || sourcePage === "*" ? "All pages" : sourcePage}</Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <Text as="span" numeric>{items.length}</Text>
        </IndexTable.Cell>
        <IndexTable.Cell>
          <div onClick={(e) => e.stopPropagation()}>
          <InlineStack gap="200" align="end" wrap={false}>
            <Button size="slim" onClick={() => handleToggle(id, enabled)}>
              {enabled ? "Pause" : "Go live"}
            </Button>
            <Button
              size="slim"
              variant="tertiary"
              tone="critical"
              onClick={() => handleDelete(id, name)}
            >
              Delete
            </Button>
          </InlineStack>
          </div>
        </IndexTable.Cell>
      </IndexTable.Row>
    )
  );

  return (
    <Page
      title="Checkout upsells"
      subtitle="Product offers inside checkout, matched to the page the customer came from."
      primaryAction={{
        content: "Create campaign",
        onAction: () => navigate("/app/upsells/new"),
      }}
    >
      <TitleBar title="Checkout upsells" />
      <Layout>
        <Layout.Section>
          <Card padding="0">
            {campaigns.length === 0 ? (
              <Box padding="500">
                <EmptyState
                  heading="Create your first checkout upsell"
                  action={{
                    content: "Create campaign",
                    onAction: () => navigate("/app/upsells/new"),
                  }}
                  image="https://cdn.shopify.com/s/files/1/0262/4071/2726/files/emptystate-files.png"
                >
                  <p>
                    Target specific landing pages or product pages to display one-click add-to-cart upsells
                    above the checkout contact section.
                  </p>
                </EmptyState>
              </Box>
            ) : (
              <IndexTable
                resourceName={resourceName}
                itemCount={campaigns.length}
                headings={[
                  { title: "Campaign" },
                  { title: "Status" },
                  { title: "Shows for visitors from" },
                  { title: "Products", alignment: "end" },
                  { title: "", alignment: "end" },
                ]}
                selectable={false}
              >
                {rowMarkup}
              </IndexTable>
            )}
          </Card>
        </Layout.Section>
        <Layout.Section>
          <ImportExportCard
            what="campaigns"
            exportJson={exportJson}
            busy={importing}
            error={actionData?.error || (actionData?.message && !actionData?.error ? actionData.message : null)}
            onImport={(text) => {
              const fd = new FormData();
              fd.append("action", "import");
              fd.append("id", "import");
              fd.append("payload", text);
              submit(fd, { method: "post" });
            }}
          />
        </Layout.Section>
      </Layout>
    </Page>
  );
}
