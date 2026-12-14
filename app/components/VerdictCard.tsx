import { BlockStack, Box, InlineGrid, InlineStack, ProgressBar, Text } from "@shopify/polaris";
import type { Verdict } from "../lib/testVerdict";

/** The answer first: verdict line, profit per order per group, progress to a reliable result, health warning. */
export function VerdictBody({ v }: { v: Verdict }) {
  return (
    <BlockStack gap="300">
      <Box background={v.tone === "success" ? "bg-surface-success" : v.tone === "attention" ? "bg-surface-warning" : "bg-surface-secondary"} padding="300" borderRadius="200">
        <Text as="p" fontWeight="semibold">{v.text}</Text>
      </Box>
      <InlineGrid columns={{ xs: 1, sm: Math.max(1, v.groups.length) }} gap="300">
        {v.groups.map((g) => (
          <Box key={g.key} borderColor="border" borderWidth="025" borderRadius="200" padding="300">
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
      {v.samplePct !== null && (
        <BlockStack gap="100">
          <InlineStack align="space-between">
            <Text as="p" variant="bodySm" tone="subdued">Progress to a reliable answer</Text>
            <Text as="p" variant="bodySm" tone="subdued">{`${v.samplePct}%`}</Text>
          </InlineStack>
          <ProgressBar progress={v.samplePct} size="small" />
        </BlockStack>
      )}
      {v.health && <Text as="p" variant="bodySm" tone="caution">{`⚠ ${v.health}`}</Text>}
    </BlockStack>
  );
}
