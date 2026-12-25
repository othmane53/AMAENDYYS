import prisma from "../db.server";
import { ensureShop } from "./shop.server";
import {
  type AdminGraphqlClient,
  GET_ORDER_AND_REQUEST_QUERY,
  upsertRequestedEditFromShopify,
} from "./shopify-requests.server";

export function toGid(resource: "Order" | "RequestedOrderEdit", rawId: string | number): string {
  const str = String(rawId);
  if (str.startsWith("gid://")) return str;
  return `gid://shopify/${resource}/${str}`;
}

/**
 * Checks if a webhook delivery has already been processed (idempotency).
 * If not, executes the handler and records the delivery in WebhookEvent.
 */
export async function processWebhookIdempotently(
  params: {
    shopDomain: string;
    webhookId: string;
    topic: string;
    eventTimestamp?: Date | null;
  },
  handler: () => Promise<void>,
): Promise<{ duplicate: boolean }> {
  const { shopDomain, webhookId, topic, eventTimestamp } = params;

  if (webhookId) {
    const existing = await prisma.webhookEvent.findUnique({
      where: {
        shopDomain_webhookId: {
          shopDomain,
          webhookId,
        },
      },
    });
    if (existing?.status === "PROCESSED") {
      return { duplicate: true };
    }
  }

  try {
    await handler();

    if (webhookId) {
      await prisma.webhookEvent.upsert({
        where: {
          shopDomain_webhookId: {
            shopDomain,
            webhookId,
          },
        },
        update: {
          status: "PROCESSED",
          errorMessage: null,
        },
        create: {
          shopDomain,
          webhookId,
          topic,
          eventTimestamp: eventTimestamp ?? new Date(),
          status: "PROCESSED",
        },
      });
    }

    return { duplicate: false };
  } catch (err: any) {
    const msg = err?.message || "Webhook processing failed";
    console.error(`[AMEND] Webhook ${topic} (${webhookId}) failed for ${shopDomain}:`, err);

    if (webhookId) {
      await prisma.webhookEvent.upsert({
        where: {
          shopDomain_webhookId: {
            shopDomain,
            webhookId,
          },
        },
        update: {
          status: "FAILED",
          errorMessage: msg,
        },
        create: {
          shopDomain,
          webhookId,
          topic,
          eventTimestamp: eventTimestamp ?? new Date(),
          status: "FAILED",
          errorMessage: msg,
        },
      });
    }

    throw err;
  }
}

/**
 * Re-reads authoritative RequestedOrderEdit & Order state from Shopify Admin API
 * and syncs it to our local database. Never trusts webhook payload alone.
 */
export async function syncRequestedOrderEditFromWebhook(
  shopDomain: string,
  payload: Record<string, any>,
  admin: AdminGraphqlClient | undefined,
): Promise<void> {
  if (!admin) {
    throw new Error("Missing offline Admin API client for webhook sync.");
  }

  const rawEditId = payload?.id ?? payload?.admin_graphql_api_id;
  const rawOrderId = payload?.order_id;
  if (!rawEditId || !rawOrderId) {
    throw new Error("Webhook payload missing requested order edit ID or order_id.");
  }

  const requestedEditId = toGid("RequestedOrderEdit", rawEditId);
  const orderId = toGid("Order", rawOrderId);

  const shop = await ensureShop(shopDomain);

  const res = await admin.graphql(GET_ORDER_AND_REQUEST_QUERY, {
    variables: { orderId, requestedEditId },
  });
  if (!res.ok) {
    throw new Error(`Shopify API returned HTTP ${res.status} during webhook verification.`);
  }

  const json = await res.json();
  const order = json.data?.order;
  const edit = json.data?.node;

  if (!order || !edit) {
    throw new Error(`Authoritative order (${orderId}) or edit (${requestedEditId}) not found.`);
  }

  await upsertRequestedEditFromShopify(shop.id, {
    shopifyOrderId: order.id,
    shopifyOrderName: order.name,
    customerId: order.customer?.id ?? null,
    shopifyRequestedEditId: edit.id,
    shopifyStatus: edit.status,
    requestedAt: edit.requestedAt ? new Date(edit.requestedAt) : new Date(),
    resolvedAt: edit.requestResolvedAt ? new Date(edit.requestResolvedAt) : null,
    declinedAt: edit.requestDeclinedAt ? new Date(edit.requestDeclinedAt) : null,
    actorType: "WEBHOOK",
    removals: (edit.lineItems?.removals?.nodes ?? []).map((r: any) => ({
      shopifyRequestedEditLineItemId: r.id,
      shopifyLineItemId: r.lineItem?.id ?? "",
      shopifyProductId: r.lineItem?.product?.id ?? null,
      shopifyVariantId: r.lineItem?.variant?.id ?? null,
      productTitle: r.lineItem?.title ?? "Unknown item",
      variantTitle: r.lineItem?.variantTitle ?? null,
      requestedQuantity: r.quantity ?? 0,
      originalQuantity: r.lineItem?.quantity ?? null,
      resolvedQuantity: r.resolvedQuantity ?? 0,
    })),
  });
}
