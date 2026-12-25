import { useState } from "react";
import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useLoaderData, useSearchParams } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { ensureShop } from "../services/shop.server";
import { syncPendingRequestsFromShopify } from "../services/shopify-requests.server";

const ALLOWED_STATUSES = ["ALL", "PENDING", "APPROVED", "DECLINED", "FAILED"] as const;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);

  await syncPendingRequestsFromShopify(shop.id, admin);

  const url = new URL(request.url);
  const rawStatus = (url.searchParams.get("status") || "ALL").toUpperCase();
  const statusFilter = ALLOWED_STATUSES.includes(rawStatus as any) ? rawStatus : "ALL";
  const queryText = (url.searchParams.get("q") || "").trim();

  const where: any = { shopId: shop.id };
  if (statusFilter !== "ALL") {
    where.status = statusFilter;
  }
  if (queryText) {
    where.shopifyOrderName = { contains: queryText };
  }

  const requests = await prisma.orderChangeRequest.findMany({
    where,
    include: { items: true },
    orderBy: { requestedAt: "desc" },
    take: 100,
  });

  return { requests, statusFilter, queryText };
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

export default function RequestsList() {
  const { requests, statusFilter, queryText } = useLoaderData<typeof loader>();
  const [, setSearchParams] = useSearchParams();
  const [searchInput, setSearchInput] = useState(queryText);

  const applyFilter = (nextStatus: string) => {
    const params = new URLSearchParams();
    if (nextStatus !== "ALL") params.set("status", nextStatus);
    if (searchInput.trim()) params.set("q", searchInput.trim());
    setSearchParams(params);
  };

  return (
    <s-page heading="Order Amendment Requests">
      <s-section>
        <s-stack direction="block" gap="base">
          <s-stack direction="inline" gap="small-200" block-alignment="center">
            {ALLOWED_STATUSES.map((st) => (
              <s-button
                key={st}
                variant={statusFilter === st ? "primary" : "secondary"}
                onClick={() => applyFilter(st)}
              >
                {st === "ALL"
                  ? "All"
                  : st.charAt(0) + st.slice(1).toLowerCase()}
              </s-button>
            ))}
          </s-stack>

          <Form method="get">
            {statusFilter !== "ALL" && (
              <input type="hidden" name="status" value={statusFilter} />
            )}
            <s-stack direction="inline" gap="small-200" block-alignment="end">
              <s-text-field
                label="Search by order number"
                name="q"
                value={searchInput}
                placeholder="#1001"
                onInput={(e: any) => setSearchInput(e.target.value)}
              />
              <s-button type="submit" variant="secondary">
                Search
              </s-button>
              {queryText && (
                <s-button
                  variant="tertiary"
                  onClick={() => {
                    setSearchInput("");
                    const params = new URLSearchParams();
                    if (statusFilter !== "ALL") params.set("status", statusFilter);
                    setSearchParams(params);
                  }}
                >
                  Clear
                </s-button>
              )}
            </s-stack>
          </Form>

          {requests.length === 0 ? (
            <s-box padding="base" background="subdued" borderRadius="base">
              <s-text color="subdued">
                No order amendment requests match the current filter.
              </s-text>
            </s-box>
          ) : (
            <s-stack direction="block" gap="small-200">
              {requests.map((req) => (
                <s-box key={req.id} padding="base" border="base" borderRadius="base">
                  <s-stack direction="inline" inline-alignment="space-between" block-alignment="center">
                    <s-stack direction="block" gap="small-100">
                      <s-stack direction="inline" gap="small-200" block-alignment="center">
                        <s-text type="strong">Order {req.shopifyOrderName}</s-text>
                        <s-badge tone={statusTone(req.status)}>{req.status}</s-badge>
                      </s-stack>
                      <s-text color="subdued">
                        Requested: {new Date(req.requestedAt).toLocaleString()}
                      </s-text>
                      <s-text>
                        Items:{" "}
                        {req.items
                          .map(
                            (i) =>
                              `${i.requestedQuantity}× ${i.productTitle}${
                                i.variantTitle ? ` (${i.variantTitle})` : ""
                              }`,
                          )
                          .join(", ")}
                      </s-text>
                      {req.declineReason && (
                        <s-text color="subdued">Decline reason: {req.declineReason}</s-text>
                      )}
                      {req.errorMessage && (
                        <s-text tone="critical">Error: {req.errorMessage}</s-text>
                      )}
                    </s-stack>
                    <s-button variant="primary" href={`/app/requests/${req.id}`}>
                      View details
                    </s-button>
                  </s-stack>
                </s-box>
              ))}
            </s-stack>
          )}
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
