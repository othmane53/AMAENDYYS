import { useEffect, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { ensureShop } from "../services/shop.server";
import { GET_ORDER_AND_REQUEST_QUERY } from "../services/shopify-requests.server";
import {
  approveOrderChangeRequest,
  declineOrderChangeRequest,
} from "../services/order-amendment.server";

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);

  const reqRecord = await prisma.orderChangeRequest.findFirst({
    where: { id: params.id, shopId: shop.id },
    include: {
      items: true,
      history: { orderBy: { createdAt: "desc" } },
    },
  });

  if (!reqRecord) {
    throw new Response("Request not found", { status: 404 });
  }

  let liveOrder: any = null;
  let liveRequestedEdit: any = null;
  let liveFetchError: string | null = null;

  try {
    const res = await admin.graphql(GET_ORDER_AND_REQUEST_QUERY, {
      variables: {
        orderId: reqRecord.shopifyOrderId,
        requestedEditId: reqRecord.shopifyRequestedEditId,
      },
    });
    if (res.ok) {
      const json = await res.json();
      liveOrder = json.data?.order ?? null;
      liveRequestedEdit = json.data?.node ?? null;
    } else {
      liveFetchError = `Shopify returned HTTP ${res.status}`;
    }
  } catch (err: any) {
    liveFetchError = err?.message || "Unable to fetch live Shopify order state.";
  }

  return { reqRecord, liveOrder, liveRequestedEdit, liveFetchError };
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const requestId = params.id;

  if (!requestId) {
    return { ok: false, status: "BAD_REQUEST", message: "Missing request ID." };
  }

  const formData = await request.formData();
  const intent = String(formData.get("intent") || "");

  if (intent === "approve") {
    return approveOrderChangeRequest(shop.id, requestId, admin);
  }

  if (intent === "decline") {
    const reason = String(formData.get("reason") || "");
    return declineOrderChangeRequest(shop.id, requestId, admin, reason);
  }

  return { ok: false, status: "BAD_REQUEST", message: "Unsupported action." };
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

export default function RequestDetail() {
  const { reqRecord, liveOrder, liveRequestedEdit, liveFetchError } =
    useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();

  const [confirmMode, setConfirmMode] = useState<"none" | "approve" | "decline">("none");
  const [declineReason, setDeclineReason] = useState("");

  const isSubmitting = fetcher.state !== "idle";

  useEffect(() => {
    if (fetcher.data?.message) {
      shopify.toast.show(fetcher.data.message);
      if (fetcher.data.ok) {
        setConfirmMode("none");
      }
    }
  }, [fetcher.data, shopify]);

  const canAct =
    reqRecord.status === "PENDING" &&
    reqRecord.processingState !== "PROCESSING" &&
    !liveOrder?.cancelledAt &&
    (liveOrder ? liveOrder.merchantEditable : true);

  const handleConfirmApprove = () => {
    if (isSubmitting) return;
    fetcher.submit({ intent: "approve" }, { method: "post" });
  };

  const handleConfirmDecline = () => {
    if (isSubmitting) return;
    fetcher.submit({ intent: "decline", reason: declineReason }, { method: "post" });
  };

  return (
    <s-page heading={`Request for Order ${reqRecord.shopifyOrderName}`}>
      <s-button slot="secondary-actions" href="/app/requests">
        Back to requests
      </s-button>

      {fetcher.data && !fetcher.data.ok && (
        <s-banner tone="critical">{fetcher.data.message}</s-banner>
      )}

      {liveFetchError && (
        <s-banner tone="warning">
          Could not refresh live Shopify order state: {liveFetchError}
        </s-banner>
      )}

      {liveOrder?.cancelledAt && (
        <s-banner tone="critical">
          This order was cancelled on {new Date(liveOrder.cancelledAt).toLocaleString()}.
          You cannot approve an amendment on a cancelled order.
        </s-banner>
      )}

      {liveOrder && !liveOrder.cancelledAt && !liveOrder.merchantEditable && (
        <s-banner tone="warning">
          Shopify reports this order is not currently editable:{" "}
          {liveOrder.merchantEditableErrors?.join(" ") || "Fulfillment or payment restrictions apply."}
        </s-banner>
      )}

      <s-section heading="Request summary">
        <s-stack direction="block" gap="small-200">
          <s-stack direction="inline" gap="small-200" block-alignment="center">
            <s-text type="strong">Status:</s-text>
            <s-badge tone={statusTone(reqRecord.status)}>{reqRecord.status}</s-badge>
            {liveRequestedEdit?.status && (
              <s-text color="subdued">
                (Shopify state: {liveRequestedEdit.status})
              </s-text>
            )}
          </s-stack>
          <s-text>
            Requested at: {new Date(reqRecord.requestedAt).toLocaleString()}
          </s-text>
          {reqRecord.resolvedAt && (
            <s-text>
              Resolved at: {new Date(reqRecord.resolvedAt).toLocaleString()}
            </s-text>
          )}
          {reqRecord.declinedAt && (
            <s-text>
              Declined at: {new Date(reqRecord.declinedAt).toLocaleString()}
            </s-text>
          )}
          {reqRecord.declineReason && (
            <s-text>Decline reason: {reqRecord.declineReason}</s-text>
          )}
          {reqRecord.errorMessage && (
            <s-text tone="critical">Last error: {reqRecord.errorMessage}</s-text>
          )}
        </s-stack>
      </s-section>

      <s-section heading="Items requested for removal">
        <s-stack direction="block" gap="small-200">
          {reqRecord.items.map((item) => {
            const liveLine = liveOrder?.lineItems?.nodes?.find(
              (li: any) => li.id === item.shopifyLineItemId,
            );
            return (
              <s-box key={item.id} padding="base" border="base" borderRadius="base">
                <s-stack direction="block" gap="small-100">
                  <s-text type="strong">{item.productTitle}</s-text>
                  {item.variantTitle && (
                    <s-text color="subdued">Variant: {item.variantTitle}</s-text>
                  )}
                  <s-text>
                    Requested removal quantity: <strong>{item.requestedQuantity}</strong>
                  </s-text>
                  {liveLine && (
                    <s-text color="subdued">
                      Current order quantity: {liveLine.currentQuantity} • Fulfillable:{" "}
                      {liveLine.fulfillableQuantity} • Status: {liveLine.fulfillmentStatus}
                    </s-text>
                  )}
                </s-stack>
              </s-box>
            );
          })}
        </s-stack>
      </s-section>

      {reqRecord.status === "PENDING" && (
        <s-section heading="Merchant actions">
          {confirmMode === "none" ? (
            <s-stack direction="inline" gap="base">
              <s-button
                variant="primary"
                disabled={!canAct || isSubmitting}
                onClick={() => setConfirmMode("approve")}
              >
                Approve request
              </s-button>
              <s-button
                variant="secondary"
                tone="critical"
                disabled={isSubmitting}
                onClick={() => setConfirmMode("decline")}
              >
                Decline request
              </s-button>
            </s-stack>
          ) : confirmMode === "approve" ? (
            <s-box padding="base" border="base" borderRadius="base">
              <s-stack direction="block" gap="base">
                <s-text type="strong">
                  Confirm approval
                </s-text>
                <s-text>
                  Approving this request will edit Order {reqRecord.shopifyOrderName} in Shopify,
                  reduce the requested line item quantities, and let Shopify calculate any
                  applicable refund or balance adjustment.
                </s-text>
                <s-stack direction="inline" gap="base">
                  <s-button
                    variant="primary"
                    loading={isSubmitting}
                    disabled={isSubmitting}
                    onClick={handleConfirmApprove}
                  >
                    Confirm &amp; Apply Order Edit
                  </s-button>
                  <s-button
                    variant="secondary"
                    disabled={isSubmitting}
                    onClick={() => setConfirmMode("none")}
                  >
                    Cancel
                  </s-button>
                </s-stack>
              </s-stack>
            </s-box>
          ) : (
            <s-box padding="base" border="base" borderRadius="base">
              <s-stack direction="block" gap="base">
                <s-text type="strong">
                  Confirm decline
                </s-text>
                <s-text-field
                  label="Reason for declining (optional)"
                  value={declineReason}
                  placeholder="e.g., Order has already entered fulfillment"
                  onInput={(e: any) => setDeclineReason(e.target.value)}
                />
                <s-stack direction="inline" gap="base">
                  <s-button
                    variant="primary"
                    tone="critical"
                    loading={isSubmitting}
                    disabled={isSubmitting}
                    onClick={handleConfirmDecline}
                  >
                    Confirm Decline
                  </s-button>
                  <s-button
                    variant="secondary"
                    disabled={isSubmitting}
                    onClick={() => setConfirmMode("none")}
                  >
                    Cancel
                  </s-button>
                </s-stack>
              </s-stack>
            </s-box>
          )}
        </s-section>
      )}

      <s-section slot="aside" heading="Order details">
        {liveOrder ? (
          <s-stack direction="block" gap="small-100">
            <s-text type="strong">{liveOrder.name}</s-text>
            {liveOrder.customer?.displayName && (
              <s-text>Customer: {liveOrder.customer.displayName}</s-text>
            )}
            <s-text>Financial: {liveOrder.displayFinancialStatus}</s-text>
            <s-text>Fulfillment: {liveOrder.displayFulfillmentStatus}</s-text>
            {liveOrder.currentTotalPriceSet?.shopMoney && (
              <s-text>
                Current total: {liveOrder.currentTotalPriceSet.shopMoney.amount}{" "}
                {liveOrder.currentTotalPriceSet.shopMoney.currencyCode}
              </s-text>
            )}
          </s-stack>
        ) : (
          <s-text color="subdued">Live order details unavailable.</s-text>
        )}
      </s-section>

      <s-section slot="aside" heading="Request history">
        <s-stack direction="block" gap="small-200">
          {reqRecord.history.map((h) => (
            <s-box key={h.id} padding="small-200" background="subdued" borderRadius="small-100">
              <s-stack direction="block" gap="small-100">
                <s-text type="strong">
                  {h.action} ({h.newStatus})
                </s-text>
                <s-text color="subdued">
                  {h.actorType} • {new Date(h.createdAt).toLocaleString()}
                </s-text>
                {h.reason && <s-text color="subdued">{h.reason}</s-text>}
                {h.errorDetail && <s-text tone="critical">{h.errorDetail}</s-text>}
              </s-stack>
            </s-box>
          ))}
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
