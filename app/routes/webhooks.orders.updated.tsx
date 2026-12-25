import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { ensureShop } from "../services/shop.server";
import { upsertRequestedEditFromShopify } from "../services/shopify-requests.server";
import { processWebhookIdempotently, toGid } from "../services/webhooks.server";

const ORDER_EDITS_BY_ORDER_QUERY = `#graphql
  query OrderEditsByOrder($orderId: ID!) {
    order(id: $orderId) {
      id
      name
      customer {
        id
      }
      requestedOrderEdits(first: 20) {
        nodes {
          id
          status
          requestedAt
          requestResolvedAt
          requestDeclinedAt
          lineItems {
            removals(first: 25) {
              nodes {
                id
                quantity
                resolvedQuantity
                lineItem {
                  id
                  title
                  variantTitle
                  quantity
                  product {
                    id
                  }
                  variant {
                    id
                  }
                }
              }
            }
          }
        }
      }
    }
  }
`;

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload, admin } = await authenticate.webhook(request);
  const webhookId = request.headers.get("X-Shopify-Webhook-Id") || "";

  await processWebhookIdempotently({ shopDomain: shop, webhookId, topic }, async () => {
    const rawOrderId = (payload as Record<string, any>)?.id;
    if (!rawOrderId || !admin) return;

    const shopRecord = await ensureShop(shop);
    const orderId = toGid("Order", rawOrderId);

    // Only query Shopify if we are tracking any request on this order
    const trackedCount = await prisma.orderChangeRequest.count({
      where: { shopId: shopRecord.id, shopifyOrderId: orderId },
    });
    if (trackedCount === 0) return;

    const res = await admin.graphql(ORDER_EDITS_BY_ORDER_QUERY, {
      variables: { orderId },
    });
    if (!res.ok) return;

    const json = await res.json();
    const order = json.data?.order;
    if (!order) return;

    for (const edit of order.requestedOrderEdits?.nodes ?? []) {
      await upsertRequestedEditFromShopify(shopRecord.id, {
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
  });

  return new Response(null, { status: 200 });
};
