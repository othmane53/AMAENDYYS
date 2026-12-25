import prisma from "../db.server";

export interface AdminGraphqlClient {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
}

const SYNC_PENDING_REQUESTS_QUERY = `#graphql
  query SyncPendingRequestedEdits {
    orders(first: 25, sortKey: UPDATED_AT, reverse: true, query: "requested_order_edit_status:requested") {
      nodes {
        id
        name
        customer {
          id
        }
        requestedOrderEdits(first: 10) {
          nodes {
            id
            status
            requestedAt
            resolvedAt: requestResolvedAt
            declinedAt: requestDeclinedAt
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
  }
`;

export const GET_ORDER_AND_REQUEST_QUERY = `#graphql
  query GetOrderAndRequestedEdit($orderId: ID!, $requestedEditId: ID!) {
    order(id: $orderId) {
      id
      name
      cancelledAt
      cancelReason
      displayFinancialStatus
      displayFulfillmentStatus
      merchantEditable
      merchantEditableErrors
      currentTotalPriceSet {
        shopMoney {
          amount
          currencyCode
        }
      }
      customer {
        id
        displayName
        email
      }
      lineItems(first: 50) {
        nodes {
          id
          title
          variantTitle
          quantity
          currentQuantity
          fulfillableQuantity
          fulfillmentStatus
          product {
            id
          }
          variant {
            id
          }
          originalUnitPriceSet {
            shopMoney {
              amount
              currencyCode
            }
          }
        }
      }
    }
    node(id: $requestedEditId) {
      ... on RequestedOrderEdit {
        id
        status
        requestedAt
        requestResolvedAt
        requestDeclinedAt
        lineItems {
          removals(first: 50) {
            nodes {
              id
              quantity
              resolvedQuantity
              lineItem {
                id
                title
                variantTitle
                quantity
                currentQuantity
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
`;

export function mapShopifyRequestStatus(shopifyStatus: string): string {
  switch (shopifyStatus) {
    case "REQUESTED":
      return "PENDING";
    case "RESOLVED":
      return "APPROVED";
    case "DECLINED":
      return "DECLINED";
    default:
      return "PENDING";
  }
}

export async function syncPendingRequestsFromShopify(
  shopId: string,
  admin: AdminGraphqlClient,
): Promise<void> {
  try {
    const response = await admin.graphql(SYNC_PENDING_REQUESTS_QUERY);
    if (!response.ok) return;
    const json = await response.json();
    const orders = json?.data?.orders?.nodes ?? [];

    for (const order of orders) {
      const edits = order?.requestedOrderEdits?.nodes ?? [];
      for (const edit of edits) {
        await upsertRequestedEditFromShopify(shopId, {
          shopifyOrderId: order.id,
          shopifyOrderName: order.name,
          customerId: order.customer?.id ?? null,
          shopifyRequestedEditId: edit.id,
          shopifyStatus: edit.status,
          requestedAt: edit.requestedAt ? new Date(edit.requestedAt) : new Date(),
          resolvedAt: edit.resolvedAt ? new Date(edit.resolvedAt) : null,
          declinedAt: edit.declinedAt ? new Date(edit.declinedAt) : null,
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
    }
  } catch (err) {
    console.error("[AMEND] Failed to sync pending requests from Shopify:", err);
  }
}

export interface UpsertRequestedEditInput {
  shopifyOrderId: string;
  shopifyOrderName: string;
  customerId: string | null;
  shopifyRequestedEditId: string;
  shopifyStatus: string;
  requestedAt: Date;
  resolvedAt?: Date | null;
  declinedAt?: Date | null;
  removals: Array<{
    shopifyRequestedEditLineItemId?: string | null;
    shopifyLineItemId: string;
    shopifyProductId?: string | null;
    shopifyVariantId?: string | null;
    productTitle: string;
    variantTitle?: string | null;
    requestedQuantity: number;
    originalQuantity?: number | null;
    resolvedQuantity?: number;
  }>;
  actorType?: "CUSTOMER" | "WEBHOOK" | "SYSTEM";
}

export async function upsertRequestedEditFromShopify(
  shopId: string,
  input: UpsertRequestedEditInput,
) {
  const mappedStatus = mapShopifyRequestStatus(input.shopifyStatus);
  const existing = await prisma.orderChangeRequest.findUnique({
    where: {
      shopId_shopifyRequestedEditId: {
        shopId,
        shopifyRequestedEditId: input.shopifyRequestedEditId,
      },
    },
  });

  if (!existing) {
    const created = await prisma.orderChangeRequest.create({
      data: {
        shopId,
        shopifyOrderId: input.shopifyOrderId,
        shopifyOrderName: input.shopifyOrderName,
        shopifyRequestedEditId: input.shopifyRequestedEditId,
        customerId: input.customerId,
        status: mappedStatus,
        processingState: mappedStatus === "PENDING" ? "IDLE" : "COMPLETED",
        requestedAt: input.requestedAt,
        resolvedAt: input.resolvedAt ?? null,
        declinedAt: input.declinedAt ?? null,
        items: {
          create: input.removals
            .filter((r) => Boolean(r.shopifyLineItemId))
            .map((r) => ({
              shopifyRequestedEditLineItemId: r.shopifyRequestedEditLineItemId ?? null,
              shopifyLineItemId: r.shopifyLineItemId,
              shopifyProductId: r.shopifyProductId ?? null,
              shopifyVariantId: r.shopifyVariantId ?? null,
              productTitle: r.productTitle,
              variantTitle: r.variantTitle ?? null,
              requestedQuantity: r.requestedQuantity,
              originalQuantity: r.originalQuantity ?? null,
              resolvedQuantity: r.resolvedQuantity ?? 0,
            })),
        },
        history: {
          create: {
            previousStatus: null,
            newStatus: mappedStatus,
            action: "CREATED",
            actorType: input.actorType ?? "CUSTOMER",
            reason: "Synced from Shopify RequestedOrderEdit",
          },
        },
      },
    });
    return created;
  }

  // Reconcile status if Shopify state changed externally
  if (existing.status !== mappedStatus && existing.processingState !== "PROCESSING") {
    const updated = await prisma.orderChangeRequest.update({
      where: { id: existing.id },
      data: {
        status: mappedStatus,
        processingState: mappedStatus === "PENDING" ? "IDLE" : "COMPLETED",
        resolvedAt: input.resolvedAt ?? existing.resolvedAt,
        declinedAt: input.declinedAt ?? existing.declinedAt,
        history: {
          create: {
            previousStatus: existing.status,
            newStatus: mappedStatus,
            action: "SYNCED",
            actorType: input.actorType ?? "WEBHOOK",
            reason: `Status reconciled from Shopify (${input.shopifyStatus})`,
          },
        },
      },
    });
    return updated;
  }

  return existing;
}
