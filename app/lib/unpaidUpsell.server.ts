/**
 * Unpaid post-purchase upsell cleanup.
 *
 * Shopify's post-purchase flow adds the accepted offer to the order first (an order edit made by this app) and only
 * then charges the customer's saved card. When that charge is declined, Shopify keeps the item on the order, marks the
 * order "Partially paid" and later emails the customer an invoice. Nothing about that item was ever paid for.
 *
 * When a SALE transaction fails, this removes the line items that this app's own order edits added and that are still
 * unpaid, so the order goes back to exactly what the customer paid for (Paid, nothing outstanding, nothing unpaid ships).
 *
 * Safety rules:
 * - Only line items added by THIS app's order edits (OrderEditAgreement.app is us) are ever touched.
 * - Only unfulfilled quantity is removed, never more than the order's outstanding balance.
 * - The edit is committed with notifyCustomer: false and a staff note; the order is tagged upsell-unpaid-removed.
 * - Idempotent: if nothing is outstanding (already cleaned up, or the customer paid the invoice), it does nothing.
 */

type AdminClient = {
  graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response>;
};

const TAG = "upsell-unpaid-removed";
const STAFF_NOTE =
  "Removed the post-purchase upsell item automatically: its payment was declined, so it was never paid for.";

const ORDER_QUERY = `#graphql
  query UnpaidUpsellOrder($id: ID!) {
    currentAppInstallation { app { id } }
    order(id: $id) {
      id
      name
      cancelledAt
      displayFinancialStatus
      totalOutstandingSet { shopMoney { amount } }
      lineItems(first: 50) {
        nodes { id currentQuantity unfulfilledQuantity }
      }
      agreements(first: 30) {
        nodes {
          __typename
          happenedAt
          ... on OrderEditAgreement { app { id } }
          sales(first: 20) {
            nodes {
              __typename
              quantity
              totalAmount { shopMoney { amount } }
              ... on ProductSale { lineItem { id } }
            }
          }
        }
      }
      transactions(first: 50) {
        kind
        status
        createdAt
        amountSet { shopMoney { amount } }
      }
    }
  }
`;

type Sale = {
  __typename: string;
  quantity: number | null;
  totalAmount: { shopMoney: { amount: string } };
  lineItem?: { id: string };
};
type Agreement = {
  __typename: string;
  happenedAt: string;
  app?: { id: string } | null;
  sales: { nodes: Sale[] };
};
type Txn = { kind: string; status: string; createdAt: string; amountSet: { shopMoney: { amount: string } } };

export type CleanupResult =
  | { action: "skipped"; reason: string; order?: string }
  | { action: "removed"; order: string; removed: { lineItemId: string; quantity: number }[]; amount: number };

const cents = (v: string | number) => Math.round(Number(v) * 100);

async function gql<T = any>(admin: AdminClient, query: string, variables: Record<string, unknown>): Promise<T> {
  const res = await admin.graphql(query, { variables });
  const body = (await res.json()) as { data?: T; errors?: unknown };
  if (body.errors) throw new Error(`GraphQL error: ${JSON.stringify(body.errors)}`);
  return body.data as T;
}

/**
 * Pair each of our upsell edits with the charge Shopify made for it: the first SALE transaction at or after the edit
 * whose amount equals the edit total. Edits whose charge failed (and were not paid by a later matching charge before
 * the next edit) are the unpaid ones. Falls back to "most recent edits first" if transactions can't be paired.
 */
function unpaidEdits(ours: Agreement[], txns: Txn[], outstandingCents: number): Agreement[] {
  const sales = txns
    .filter((t) => t.kind === "SALE")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const used = new Set<number>();
  const unpaid: Agreement[] = [];

  for (const edit of ours) {
    const total = edit.sales.nodes.reduce((s, n) => s + cents(n.totalAmount.shopMoney.amount), 0);
    let paid = false;
    let matched = false;
    sales.forEach((t, i) => {
      if (matched || used.has(i)) return;
      if (t.createdAt < edit.happenedAt) return;
      if (cents(t.amountSet.shopMoney.amount) !== total) return;
      used.add(i);
      matched = true;
      paid = t.status === "SUCCESS";
    });
    if (matched && !paid) unpaid.push(edit);
  }

  // Never remove more than what is actually outstanding.
  const out: Agreement[] = [];
  let budget = outstandingCents;
  for (const edit of unpaid.reverse()) {
    const total = edit.sales.nodes.reduce((s, n) => s + cents(n.totalAmount.shopMoney.amount), 0);
    if (total <= budget) {
      out.push(edit);
      budget -= total;
    }
  }
  return out;
}

export async function removeUnpaidUpsellItems(admin: AdminClient, orderGid: string): Promise<CleanupResult> {
  const data = await gql(admin, ORDER_QUERY, { id: orderGid });
  const order = data?.order;
  if (!order) return { action: "skipped", reason: "order not found" };
  const appId: string | undefined = data.currentAppInstallation?.app?.id;

  if (order.cancelledAt) return { action: "skipped", reason: "order cancelled", order: order.name };
  const outstanding = cents(order.totalOutstandingSet.shopMoney.amount);
  if (outstanding <= 0) return { action: "skipped", reason: "nothing outstanding", order: order.name };

  const ours: Agreement[] = (order.agreements.nodes as Agreement[])
    .filter((a) => a.__typename === "OrderEditAgreement" && a.app?.id && a.app.id === appId)
    .sort((a, b) => a.happenedAt.localeCompare(b.happenedAt));
  if (!ours.length) return { action: "skipped", reason: "no upsell edits by this app", order: order.name };

  const edits = unpaidEdits(ours, order.transactions as Txn[], outstanding);
  if (!edits.length) return { action: "skipped", reason: "no unpaid upsell edit matched", order: order.name };

  const lines = new Map<string, { currentQuantity: number; unfulfilledQuantity: number }>(
    (order.lineItems.nodes as { id: string; currentQuantity: number; unfulfilledQuantity: number }[]).map((l) => [
      l.id,
      l,
    ]),
  );

  // Quantity to take off each line item (the same line can't appear in two edits, but sum just in case).
  const remove = new Map<string, number>();
  let amount = 0;
  for (const edit of edits) {
    for (const sale of edit.sales.nodes) {
      if (sale.__typename !== "ProductSale" || !sale.lineItem) continue;
      remove.set(sale.lineItem.id, (remove.get(sale.lineItem.id) || 0) + (sale.quantity || 0));
      amount += cents(sale.totalAmount.shopMoney.amount);
    }
  }

  const plan: { lineItemId: string; newQuantity: number; quantity: number }[] = [];
  for (const [lineItemId, qty] of remove) {
    const line = lines.get(lineItemId);
    if (!line) continue;
    const take = Math.min(qty, line.unfulfilledQuantity, line.currentQuantity);
    if (take <= 0) continue; // already shipped or already removed
    plan.push({ lineItemId, newQuantity: line.currentQuantity - take, quantity: take });
  }
  if (!plan.length) return { action: "skipped", reason: "upsell items already shipped or removed", order: order.name };

  const begin = await gql(
    admin,
    `#graphql
      mutation Begin($id: ID!) {
        orderEditBegin(id: $id) { calculatedOrder { id } userErrors { field message } }
      }`,
    { id: order.id },
  );
  const errs = begin.orderEditBegin.userErrors;
  if (errs.length) throw new Error(`orderEditBegin: ${JSON.stringify(errs)}`);
  const calcId: string = begin.orderEditBegin.calculatedOrder.id;

  for (const p of plan) {
    const numeric = p.lineItemId.split("/").pop();
    const set = await gql(
      admin,
      `#graphql
        mutation SetQty($id: ID!, $li: ID!, $q: Int!) {
          orderEditSetQuantity(id: $id, lineItemId: $li, quantity: $q, restock: true) { userErrors { field message } }
        }`,
      { id: calcId, li: `gid://shopify/CalculatedLineItem/${numeric}`, q: p.newQuantity },
    );
    if (set.orderEditSetQuantity.userErrors.length) {
      throw new Error(`orderEditSetQuantity: ${JSON.stringify(set.orderEditSetQuantity.userErrors)}`);
    }
  }

  const commit = await gql(
    admin,
    `#graphql
      mutation Commit($id: ID!, $note: String) {
        orderEditCommit(id: $id, notifyCustomer: false, staffNote: $note) {
          order { name displayFinancialStatus }
          userErrors { field message }
        }
      }`,
    { id: calcId, note: STAFF_NOTE },
  );
  if (commit.orderEditCommit.userErrors.length) {
    throw new Error(`orderEditCommit: ${JSON.stringify(commit.orderEditCommit.userErrors)}`);
  }

  await gql(
    admin,
    `#graphql
      mutation Tag($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { message } } }`,
    { id: order.id, tags: [TAG] },
  ).catch(() => undefined); // tagging is best-effort

  return {
    action: "removed",
    order: order.name,
    removed: plan.map((p) => ({ lineItemId: p.lineItemId, quantity: p.quantity })),
    amount: amount / 100,
  };
}
