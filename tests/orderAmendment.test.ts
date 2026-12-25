import { describe, it, expect, beforeEach } from "vitest";
import prisma from "../app/db.server";
import { ensureShop } from "../app/services/shop.server";
import {
  approveOrderChangeRequest,
  declineOrderChangeRequest,
} from "../app/services/order-amendment.server";
import { processWebhookIdempotently } from "../app/services/webhooks.server";
import type { AdminGraphqlClient } from "../app/services/shopify-requests.server";

function mockJsonResponse(data: any): Response {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Order Amendment Approval, Decline & Webhook Idempotency", () => {
  let shopId: string;
  let requestId: string;

  beforeEach(async () => {
    await prisma.webhookEvent.deleteMany();
    await prisma.requestHistory.deleteMany();
    await prisma.requestedItem.deleteMany();
    await prisma.orderChangeRequest.deleteMany();
    await prisma.shop.deleteMany();

    const shop = await ensureShop("test-store.myshopify.com");
    shopId = shop.id;

    const req = await prisma.orderChangeRequest.create({
      data: {
        shopId: shop.id,
        shopifyOrderId: "gid://shopify/Order/1001",
        shopifyOrderName: "#1001",
        shopifyRequestedEditId: "gid://shopify/RequestedOrderEdit/5001",
        status: "PENDING",
        processingState: "IDLE",
        requestedAt: new Date(),
        items: {
          create: [
            {
              shopifyLineItemId: "gid://shopify/LineItem/2001",
              productTitle: "Canvas Sneakers",
              variantTitle: "White / 42",
              requestedQuantity: 1,
              originalQuantity: 2,
            },
          ],
        },
        history: {
          create: {
            previousStatus: null,
            newStatus: "PENDING",
            action: "CREATED",
            actorType: "CUSTOMER",
          },
        },
      },
    });
    requestId = req.id;
  });

  it("approves a valid pending request, commits order edit, resolves request, and prevents duplicate approval", async () => {
    const calls: string[] = [];
    const mockAdmin: AdminGraphqlClient = {
      graphql: async (query: string) => {
        if (query.includes("GetOrderAndRequestedEdit")) {
          calls.push("GetOrderAndRequestedEdit");
          return mockJsonResponse({
            order: {
              id: "gid://shopify/Order/1001",
              name: "#1001",
              cancelledAt: null,
              merchantEditable: true,
              merchantEditableErrors: [],
            },
            node: {
              id: "gid://shopify/RequestedOrderEdit/5001",
              status: "REQUESTED",
              lineItems: {
                removals: {
                  nodes: [
                    {
                      id: "gid://shopify/RequestedOrderEditLineItem/7001",
                      quantity: 1,
                      lineItem: { id: "gid://shopify/LineItem/2001", title: "Canvas Sneakers" },
                    },
                  ],
                },
              },
            },
          });
        }
        if (query.includes("OrderEditBegin")) {
          calls.push("OrderEditBegin");
          return mockJsonResponse({
            orderEditBegin: {
              calculatedOrder: {
                id: "gid://shopify/CalculatedOrder/9001",
                lineItems: {
                  nodes: [
                    {
                      id: "gid://shopify/CalculatedLineItem/2001",
                      quantity: 2,
                      editableQuantity: 2,
                    },
                  ],
                },
              },
              userErrors: [],
            },
          });
        }
        if (query.includes("OrderEditSetQuantity")) {
          calls.push("OrderEditSetQuantity");
          return mockJsonResponse({
            orderEditSetQuantity: {
              calculatedOrder: { id: "gid://shopify/CalculatedOrder/9001" },
              userErrors: [],
            },
          });
        }
        if (query.includes("OrderEditCommit")) {
          calls.push("OrderEditCommit");
          return mockJsonResponse({
            orderEditCommit: { order: { id: "gid://shopify/Order/1001" }, userErrors: [] },
          });
        }
        if (query.includes("RequestedOrderEditResolve")) {
          calls.push("RequestedOrderEditResolve");
          return mockJsonResponse({
            requestedOrderEditResolve: {
              requestedOrderEdit: {
                id: "gid://shopify/RequestedOrderEdit/5001",
                status: "RESOLVED",
                requestResolvedAt: new Date().toISOString(),
              },
              userErrors: [],
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };

    const result = await approveOrderChangeRequest(shopId, requestId, mockAdmin);
    expect(result.ok).toBe(true);
    expect(result.status).toBe("APPROVED");
    expect(calls).toEqual([
      "GetOrderAndRequestedEdit",
      "OrderEditBegin",
      "OrderEditSetQuantity",
      "OrderEditCommit",
      "RequestedOrderEditResolve",
    ]);

    const updated = await prisma.orderChangeRequest.findUnique({
      where: { id: requestId },
      include: { history: true },
    });
    expect(updated?.status).toBe("APPROVED");
    expect(updated?.history.some((h) => h.action === "APPROVED")).toBe(true);

    // Duplicate approval attempt must be blocked
    const dup = await approveOrderChangeRequest(shopId, requestId, mockAdmin);
    expect(dup.ok).toBe(false);
    expect(dup.status).toBe("CONFLICT");
  });

  it("aborts before orderEditCommit if orderEditSetQuantity returns userErrors", async () => {
    let committed = false;
    const mockAdmin: AdminGraphqlClient = {
      graphql: async (query: string) => {
        if (query.includes("GetOrderAndRequestedEdit")) {
          return mockJsonResponse({
            order: { id: "gid://shopify/Order/1001", cancelledAt: null, merchantEditable: true },
            node: {
              id: "gid://shopify/RequestedOrderEdit/5001",
              status: "REQUESTED",
              lineItems: {
                removals: {
                  nodes: [
                    {
                      quantity: 1,
                      lineItem: { id: "gid://shopify/LineItem/2001", title: "Canvas Sneakers" },
                    },
                  ],
                },
              },
            },
          });
        }
        if (query.includes("OrderEditBegin")) {
          return mockJsonResponse({
            orderEditBegin: {
              calculatedOrder: {
                id: "gid://shopify/CalculatedOrder/9001",
                lineItems: {
                  nodes: [
                    {
                      id: "gid://shopify/CalculatedLineItem/2001",
                      quantity: 2,
                      editableQuantity: 2,
                    },
                  ],
                },
              },
              userErrors: [],
            },
          });
        }
        if (query.includes("OrderEditSetQuantity")) {
          return mockJsonResponse({
            orderEditSetQuantity: {
              calculatedOrder: null,
              userErrors: [{ field: ["quantity"], message: "Cannot reduce quantity below fulfilled amount." }],
            },
          });
        }
        if (query.includes("OrderEditCommit")) {
          committed = true;
          return mockJsonResponse({});
        }
        return mockJsonResponse({});
      },
    };

    const result = await approveOrderChangeRequest(shopId, requestId, mockAdmin);
    expect(result.ok).toBe(false);
    expect(result.status).toBe("FAILED");
    expect(committed).toBe(false);
  });

  it("declines a pending request and preserves decline reason in audit history", async () => {
    const mockAdmin: AdminGraphqlClient = {
      graphql: async (query: string) => {
        if (query.includes("RequestedOrderEditDecline")) {
          return mockJsonResponse({
            requestedOrderEditDecline: {
              requestedOrderEdit: {
                id: "gid://shopify/RequestedOrderEdit/5001",
                status: "DECLINED",
                requestDeclinedAt: new Date().toISOString(),
              },
              userErrors: [],
            },
          });
        }
        throw new Error(`Unexpected query: ${query}`);
      },
    };

    const result = await declineOrderChangeRequest(
      shopId,
      requestId,
      mockAdmin,
      "Item already packed for shipping",
    );
    expect(result.ok).toBe(true);
    expect(result.status).toBe("DECLINED");

    const updated = await prisma.orderChangeRequest.findUnique({
      where: { id: requestId },
      include: { history: true },
    });
    expect(updated?.declineReason).toBe("Item already packed for shipping");
    expect(updated?.history.some((h) => h.action === "DECLINED")).toBe(true);
  });

  it("deduplicates webhook deliveries with identical X-Shopify-Webhook-Id", async () => {
    let executions = 0;
    const first = await processWebhookIdempotently(
      {
        shopDomain: "test-store.myshopify.com",
        webhookId: "wh-12345",
        topic: "requested_order_edit/created",
      },
      async () => {
        executions += 1;
      },
    );
    const second = await processWebhookIdempotently(
      {
        shopDomain: "test-store.myshopify.com",
        webhookId: "wh-12345",
        topic: "requested_order_edit/created",
      },
      async () => {
        executions += 1;
      },
    );

    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(executions).toBe(1);
  });
});
