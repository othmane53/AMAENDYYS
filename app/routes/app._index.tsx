import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { ensureShop } from "../services/shop.server";
import { syncPendingRequestsFromShopify } from "../services/shopify-requests.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);

  await syncPendingRequestsFromShopify(shop.id, admin);

  const [pendingCount, approvedCount, declinedCount, failedCount, attentionRequests, recentHistory] =
    await Promise.all([
      prisma.orderChangeRequest.count({ where: { shopId: shop.id, status: "PENDING" } }),
      prisma.orderChangeRequest.count({ where: { shopId: shop.id, status: "APPROVED" } }),
      prisma.orderChangeRequest.count({ where: { shopId: shop.id, status: "DECLINED" } }),
      prisma.orderChangeRequest.count({ where: { shopId: shop.id, status: "FAILED" } }),
      prisma.orderChangeRequest.findMany({
        where: { shopId: shop.id, status: { in: ["PENDING", "FAILED"] } },
        include: { items: true },
        orderBy: { requestedAt: "desc" },
        take: 10,
      }),
      prisma.requestHistory.findMany({
        where: { request: { shopId: shop.id } },
        include: {
          request: {
            select: { id: true, shopifyOrderName: true },
          },
        },
        orderBy: { createdAt: "desc" },
        take: 10,
      }),
    ]);

  return {
    counts: {
      pending: pendingCount,
      approved: approvedCount,
      declined: declinedCount,
      failed: failedCount,
    },
    attentionRequests,
    recentHistory,
  };
};

function statusTone(status: string): "warning" | "success" | "critical" | "info" {
  switch (status) {
    case "APPROVED":
      return "success";
    case "DECLINED":
    case "FAILED":
      return "critical";
    case "PENDING":
      return "warning";
    default:
      return "info";
  }
}

export default function Dashboard() {
  const { counts, attentionRequests, recentHistory } = useLoaderData<typeof loader>();

  return (
    <s-page heading="AMEND Dashboard">
      <s-button slot="primary-action" href="/app/requests">
        View all requests
      </s-button>

      <s-section heading="Overview">
        <s-stack direction="inline" gap="base">
          <s-box padding="base" border="base" borderRadius="base" min-inline-size="160px">
            <s-stack direction="block" gap="small-100">
              <s-text color="subdued">Pending requests</s-text>
              <s-heading>{counts.pending}</s-heading>
            </s-stack>
          </s-box>
          <s-box padding="base" border="base" borderRadius="base" min-inline-size="160px">
            <s-stack direction="block" gap="small-100">
              <s-text color="subdued">Approved requests</s-text>
              <s-heading>{counts.approved}</s-heading>
            </s-stack>
          </s-box>
          <s-box padding="base" border="base" borderRadius="base" min-inline-size="160px">
            <s-stack direction="block" gap="small-100">
              <s-text color="subdued">Declined requests</s-text>
              <s-heading>{counts.declined}</s-heading>
            </s-stack>
          </s-box>
          {counts.failed > 0 && (
            <s-box padding="base" border="base" borderRadius="base" min-inline-size="160px">
              <s-stack direction="block" gap="small-100">
                <s-text color="subdued">Failed / Needs review</s-text>
                <s-heading>{counts.failed}</s-heading>
              </s-stack>
            </s-box>
          )}
        </s-stack>
      </s-section>

      <s-section heading="Requests requiring attention">
        {attentionRequests.length === 0 ? (
          <s-box padding="base" background="subdued" borderRadius="base">
            <s-text color="subdued">
              No pending order amendment requests right now. New customer requests will appear here automatically.
            </s-text>
          </s-box>
        ) : (
          <s-stack direction="block" gap="small-200">
            {attentionRequests.map((req) => (
              <s-box key={req.id} padding="base" border="base" borderRadius="base">
                <s-stack direction="inline" inline-alignment="space-between" block-alignment="center">
                  <s-stack direction="block" gap="small-100">
                    <s-stack direction="inline" gap="small-200" block-alignment="center">
                      <s-text type="strong">Order {req.shopifyOrderName}</s-text>
                      <s-badge tone={statusTone(req.status)}>{req.status}</s-badge>
                    </s-stack>
                    <s-text color="subdued">
                      Requested {new Date(req.requestedAt).toLocaleString()} •{" "}
                      {req.items.map((i) => `${i.requestedQuantity}× ${i.productTitle}`).join(", ")}
                    </s-text>
                    {req.errorMessage && (
                      <s-text tone="critical">{req.errorMessage}</s-text>
                    )}
                  </s-stack>
                  <s-button variant="primary" href={`/app/requests/${req.id}`}>
                    Review
                  </s-button>
                </s-stack>
              </s-box>
            ))}
          </s-stack>
        )}
      </s-section>

      <s-section slot="aside" heading="Recent activity">
        {recentHistory.length === 0 ? (
          <s-text color="subdued">No activity recorded yet.</s-text>
        ) : (
          <s-stack direction="block" gap="small-200">
            {recentHistory.map((entry) => (
              <s-box key={entry.id} padding="small-200" background="subdued" borderRadius="small-100">
                <s-stack direction="block" gap="small-100">
                  <s-text type="strong">
                    {entry.request.shopifyOrderName} — {entry.action}
                  </s-text>
                  <s-text color="subdued">
                    {entry.actorType} • {new Date(entry.createdAt).toLocaleString()}
                  </s-text>
                  {entry.reason && <s-text color="subdued">{entry.reason}</s-text>}
                </s-stack>
              </s-box>
            ))}
          </s-stack>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
