import { useState, useEffect } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { useLoaderData, useSubmit, useActionData, useNavigation } from "@remix-run/react";
import {
  Page,
  Layout,
  Card,
  BlockStack,
  Text,
  TextField,
  Checkbox,
  Select,
  Button,
  InlineStack,
  ColorPicker,
  Badge,
  Banner,
  hsbToHex,
} from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import { getCheckoutTimerSettings, updateCheckoutTimerSettings } from "../models/checkoutTimer.server";

// Helper for ColorPicker
const hexToHsb = (hex: string) => {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!result) return { hue: 0, saturation: 0, brightness: 1 };
  
  const r = parseInt(result[1], 16) / 255;
  const g = parseInt(result[2], 16) / 255;
  const b = parseInt(result[3], 16) / 255;
  
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0, v = max;
  const d = max - min;
  
  s = max === 0 ? 0 : d / max;
  if (max !== min) {
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      case b: h = (r - g) / d + 4; break;
    }
    h /= 6;
  }
  return { hue: h * 360, saturation: s, brightness: v };
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const settings = await getCheckoutTimerSettings(session.shop);
  return json({ settings });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const formData = await request.formData();

  try {
    await updateCheckoutTimerSettings(session.shop, {
      enabled: formData.get("enabled") === "true",
      text: formData.get("text"),
      timerMinutes: parseInt(formData.get("timerMinutes") as string, 10),
      backgroundColor: formData.get("backgroundColor"),
      textColor: formData.get("textColor"),
      iconEnabled: formData.get("iconEnabled") === "true",
      fontSize: formData.get("fontSize") || "base",
    });
    return json({ success: true });
  } catch (error: any) {
    return json({ success: false, error: error.message }, { status: 400 });
  }
};

export default function CheckoutTimer() {
  const { settings } = useLoaderData<typeof loader>();
  const submit = useSubmit();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isSaving = navigation.state === "submitting" || navigation.state === "loading";

  const [enabled, setEnabled] = useState(settings?.enabled ?? true);
  const [text, setText] = useState(settings?.text || "Due to high demand your order is reserved for:");
  const [timerMinutes, setTimerMinutes] = useState(String(settings?.timerMinutes || 10));
  
  const [backgroundColor, setBackgroundColor] = useState(settings?.backgroundColor || "#e8f8e8");
  const [textColor, setTextColor] = useState(settings?.textColor || "#000000");
  const [iconEnabled, setIconEnabled] = useState(settings?.iconEnabled ?? true);
  const [fontSize, setFontSize] = useState(settings?.fontSize || "base");

  const [bgColorHsb, setBgColorHsb] = useState(hexToHsb(backgroundColor));
  const [textColorHsb, setTextColorHsb] = useState(hexToHsb(textColor));

  useEffect(() => {
    setBackgroundColor(hsbToHex(bgColorHsb));
  }, [bgColorHsb]);

  useEffect(() => {
    setTextColor(hsbToHex(textColorHsb));
  }, [textColorHsb]);

  useEffect(() => {
    if (actionData) {
      if (actionData.success) {
        shopify.toast.show("Timer settings saved");
      } else {
        shopify.toast.show("Error saving settings", { isError: true });
      }
    }
  }, [actionData]);

  const handleSave = () => {
    submit(
      {
        enabled: String(enabled),
        text,
        timerMinutes,
        backgroundColor,
        textColor,
        iconEnabled: String(iconEnabled),
        fontSize,
      },
      { method: "post" }
    );
  };

  const fontOptions = [
    { label: "Small", value: "small" },
    { label: "Medium", value: "base" },
    { label: "Large", value: "large" },
    { label: "Extra large", value: "extraLarge" },
  ];

  const mm = String(Math.max(0, Number(timerMinutes) || 0)).padStart(2, "0");
  return (
    <Page
      title="Checkout timer"
      subtitle="A “your order is reserved for…” countdown at the top of checkout."
      titleMetadata={<Badge tone={enabled ? "success" : undefined}>{enabled ? "Live" : "Off"}</Badge>}
      primaryAction={{ content: "Save", onAction: handleSave, loading: isSaving }}
    >
      <TitleBar title="Checkout timer" />
      <Layout>
        <Layout.Section>
          <BlockStack gap="400">
            <Card>
              <BlockStack gap="400">
                <Text variant="headingMd" as="h2">Timer</Text>
                <Checkbox
                  label="Show the timer in checkout"
                  checked={enabled}
                  onChange={setEnabled}
                  helpText="Turn off and save to hide it."
                />
                <TextField label="Text" value={text} onChange={setText} autoComplete="off" disabled={!enabled} />
                <InlineStack gap="400" wrap>
                  <div style={{ minWidth: 160 }}>
                    <TextField label="Countdown" type="number" suffix="minutes" value={timerMinutes} onChange={setTimerMinutes} autoComplete="off" disabled={!enabled} />
                  </div>
                  <div style={{ minWidth: 200 }}>
                    <Select label="Text size" options={fontOptions} onChange={setFontSize} value={fontSize} disabled={!enabled} />
                  </div>
                </InlineStack>
                <Checkbox label="Show the check-mark icon" checked={iconEnabled} onChange={setIconEnabled} disabled={!enabled} />
              </BlockStack>
            </Card>
            <Card>
              <BlockStack gap="300">
                <Text variant="headingMd" as="h2">Colours</Text>
                <Text as="p" variant="bodySm" tone="subdued">Shopify's checkout uses its own banner colours, so these mostly affect the preview.</Text>
                <InlineStack gap="600" wrap>
                  <BlockStack gap="200">
                    <Text as="span" variant="bodyMd">Background</Text>
                    <ColorPicker onChange={setBgColorHsb} color={bgColorHsb} />
                    <TextField label="Hex" labelHidden value={backgroundColor} onChange={setBackgroundColor} autoComplete="off" disabled={!enabled} />
                  </BlockStack>
                  <BlockStack gap="200">
                    <Text as="span" variant="bodyMd">Text</Text>
                    <ColorPicker onChange={setTextColorHsb} color={textColorHsb} />
                    <TextField label="Hex" labelHidden value={textColor} onChange={setTextColor} autoComplete="off" disabled={!enabled} />
                  </BlockStack>
                </InlineStack>
              </BlockStack>
            </Card>
          </BlockStack>
        </Layout.Section>
        <Layout.Section variant="oneThird">
          <div style={{ position: "sticky", top: 16 }}>
            <Card>
              <BlockStack gap="300">
                <Text variant="headingSm" as="h2">Preview</Text>
                <div style={{ padding: "16px", backgroundColor, color: textColor, borderRadius: "8px", border: "1px solid #ccc", opacity: enabled ? 1 : 0.4 }}>
                  <InlineStack gap="200" align="start" wrap={false}>
                    {iconEnabled && (
                      <svg viewBox="0 0 20 20" width="20" height="20" fill={textColor}>
                        <path d="M10 2a8 8 0 100 16 8 8 0 000-16zM8 13.5l-3.5-3.5 1.41-1.41L8 10.67l6.09-6.09L15.5 6 8 13.5z" />
                      </svg>
                    )}
                    <BlockStack>
                      <Text as="span" variant="bodyMd">{text}</Text>
                      <Text as="span" variant="headingMd" fontWeight="bold">{`${mm}:00`}</Text>
                    </BlockStack>
                  </InlineStack>
                </div>
                {!enabled && <Text as="p" variant="bodySm" tone="subdued">The timer is off, so customers don't see it.</Text>}
              </BlockStack>
            </Card>
          </div>
        </Layout.Section>
      </Layout>
    </Page>
  );
}
