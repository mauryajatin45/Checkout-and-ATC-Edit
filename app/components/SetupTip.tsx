import { useEffect, useState, type ReactNode } from "react";
import { BlockStack, Button, Card, InlineStack, Text } from "@shopify/polaris";

/** One-time setup help. Hidden once the merchant clicks "Hide" (remembered per browser); a small link brings it back. */
export function SetupTip({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const key = `zv-tip-${id}`;
  const [open, setOpen] = useState(true);
  useEffect(() => {
    try {
      if (localStorage.getItem(key) === "hidden") setOpen(false);
    } catch {}
  }, [key]);
  const set = (v: boolean) => {
    setOpen(v);
    try {
      if (v) localStorage.removeItem(key);
      else localStorage.setItem(key, "hidden");
    } catch {}
  };
  if (!open)
    return (
      <InlineStack align="center">
        <Button variant="plain" onClick={() => set(true)}>{`Show: ${title.toLowerCase()}`}</Button>
      </InlineStack>
    );
  return (
    <Card>
      <BlockStack gap="200">
        <InlineStack align="space-between" blockAlign="center">
          <Text as="h2" variant="headingSm">{title}</Text>
          <Button variant="plain" onClick={() => set(false)}>Hide</Button>
        </InlineStack>
        {children}
      </BlockStack>
    </Card>
  );
}

/** Row of headline numbers at the top of a list page. */
export function StatRow({ items }: { items: Array<{ label: string; value: string; sub?: string }> }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: `repeat(auto-fit, minmax(180px, 1fr))`, gap: "var(--p-space-400)" }}>
      {items.map((m) => (
        <Card key={m.label}>
          <BlockStack gap="100">
            <Text as="p" variant="bodySm" tone="subdued">{m.label}</Text>
            <Text as="p" variant="headingLg">{m.value}</Text>
            {m.sub && <Text as="p" variant="bodySm" tone="subdued">{m.sub}</Text>}
          </BlockStack>
        </Card>
      ))}
    </div>
  );
}
