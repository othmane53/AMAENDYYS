import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useEffect, useState, useCallback } from "preact/hooks";
import {
  type EditableLineItem,
  type ExistingRequestedEdit,
  type SelectionMap,
  setSelectionQuantity,
  removeSelectionItem,
  validateSelection,
  createIdempotencyKey,
} from "./amendLogic";

const CUSTOMER_API_URL = "shopify://customer-account/api/2026-10/graphql.json";

const GET_ORDER_EDIT_INFO_QUERY = `#graphql
  query GetOrderEditInfo($orderId: ID!) {
    order(id: $orderId) {
      id
      name
      processedAt
      cancelledAt
      fulfillmentStatus
      requestedEditInformation {
        editableLineItems(first: 50) {
          edges {
            node {
              quantity
              lineItem {
                id
                title
                variantTitle
                quantity
                currentTotalPrice {
                  amount
                  currencyCode
                }
              }
            }
          }
        }
      }
      requestedOrderEdits(first: 10) {
        edges {
          node {
            id
            status
            requestedAt
            lineItems {
              removals(first: 20) {
                edges {
                  node {
                    quantity
                    lineItem {
                      id
                      title
                      variantTitle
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

const ORDER_REQUEST_EDIT_MUTATION = `#graphql
  mutation OrderRequestEdit($input: OrderRequestEditInput!, $idempotencyKey: String!) @idempotent(key: $idempotencyKey) {
    orderRequestEdit(input: $input) {
      requestedOrderEdit {
        id
        status
        requestedAt
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

export default async () => {
  render(<AmendOrderExtension />, document.body);
};

type ViewStep = "select" | "review" | "submitted";

function AmendOrderExtension() {
  const orderSummary = shopify.order.value;

  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState<boolean>(false);

  const [fulfillmentStatus, setFulfillmentStatus] = useState<string>("");
  const [eligibleItems, setEligibleItems] = useState<EditableLineItem[]>([]);
  const [existingRequests, setExistingRequests] = useState<ExistingRequestedEdit[]>([]);
  const [selection, setSelection] = useState<SelectionMap>({});
  const [step, setStep] = useState<ViewStep>("select");
  const [submittedRequestId, setSubmittedRequestId] = useState<string | null>(null);

  const loadOrderData = useCallback(async () => {
    if (!orderSummary?.id) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMessage(null);
    setSessionExpired(false);

    try {
      const response = await fetch(CUSTOMER_API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: GET_ORDER_EDIT_INFO_QUERY,
          variables: { orderId: orderSummary.id },
        }),
      });

      if (response.status === 401 || response.status === 403) {
        setSessionExpired(true);
        setLoading(false);
        return;
      }

      if (!response.ok) {
        throw new Error(`Unable to load order details (HTTP ${response.status}).`);
      }

      const json = await response.json();
      if (json.errors?.length) {
        throw new Error(json.errors[0].message || "Failed to load order details.");
      }

      const orderData = json.data?.order;
      if (!orderData) {
        throw new Error("Order details could not be retrieved.");
      }

      setFulfillmentStatus(orderData.fulfillmentStatus || "");

      const editableEdges = orderData.requestedEditInformation?.editableLineItems?.edges ?? [];
      const items: EditableLineItem[] = editableEdges
        .map((edge: any) => {
          const node = edge?.node;
          const li = node?.lineItem;
          if (!li?.id || !node?.quantity || node.quantity <= 0) return null;
          return {
            lineItemId: li.id,
            title: li.title || "Item",
            variantTitle: li.variantTitle || null,
            orderedQuantity: li.quantity ?? node.quantity,
            eligibleQuantity: node.quantity,
            unitPriceFormatted: li.currentTotalPrice
              ? `${li.currentTotalPrice.amount} ${li.currentTotalPrice.currencyCode}`
              : undefined,
          };
        })
        .filter(Boolean);

      setEligibleItems(items);

      const reqEdges = orderData.requestedOrderEdits?.edges ?? [];
      const requests: ExistingRequestedEdit[] = reqEdges.map((edge: any) => {
        const node = edge.node;
        const removalEdges = node.lineItems?.removals?.edges ?? [];
        return {
          id: node.id,
          status: node.status,
          requestedAt: node.requestedAt,
          removals: removalEdges.map((r: any) => ({
            lineItemId: r.node.lineItem?.id || "",
            title: r.node.lineItem?.title || "Item",
            variantTitle: r.node.lineItem?.variantTitle || null,
            quantity: r.node.quantity,
          })),
        };
      });

      setExistingRequests(requests);
    } catch (err: any) {
      setErrorMessage(
        err?.message || "A network error occurred while loading your order. Please try again.",
      );
    } finally {
      setLoading(false);
    }
  }, [orderSummary?.id]);

  useEffect(() => {
    void loadOrderData();
  }, [loadOrderData]);

  const handleToggleItem = (item: EditableLineItem) => {
    setErrorMessage(null);
    if (selection[item.lineItemId]) {
      setSelection((prev) => removeSelectionItem(prev, item.lineItemId));
    } else {
      setSelection((prev) => setSelectionQuantity(prev, item, 1));
    }
  };

  const handleAdjustQuantity = (item: EditableLineItem, delta: number) => {
    setErrorMessage(null);
    const currentQty = selection[item.lineItemId] ?? 0;
    const nextQty = currentQty + delta;
    setSelection((prev) => setSelectionQuantity(prev, item, nextQty));
  };

  const handleProceedToReview = () => {
    const check = validateSelection(selection, eligibleItems);
    if (!check.valid) {
      setErrorMessage(check.error || "Please select valid items to amend.");
      return;
    }
    setErrorMessage(null);
    setStep("review");
  };

  const handleSubmitRequest = async () => {
    if (submitting || !orderSummary?.id) return;

    const check = validateSelection(selection, eligibleItems);
    if (!check.valid) {
      setErrorMessage(check.error || "Invalid selection.");
      setStep("select");
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);

    try {
      const idempotencyKey = createIdempotencyKey(orderSummary.id);
      const response = await fetch(CUSTOMER_API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: ORDER_REQUEST_EDIT_MUTATION,
          variables: {
            idempotencyKey,
            input: {
              orderId: orderSummary.id,
              lineItems: {
                removals: check.removals,
              },
            },
          },
        }),
      });

      if (response.status === 401 || response.status === 403) {
        setSessionExpired(true);
        setSubmitting(false);
        return;
      }

      if (!response.ok) {
        throw new Error(`Submission failed (HTTP ${response.status}). Please try again.`);
      }

      const json = await response.json();
      if (json.errors?.length) {
        throw new Error(json.errors[0].message || "Unable to submit your request.");
      }

      const payload = json.data?.orderRequestEdit;
      if (payload?.userErrors?.length) {
        throw new Error(payload.userErrors.map((e: any) => e.message).join(" "));
      }

      if (!payload?.requestedOrderEdit?.id) {
        throw new Error("Shopify did not confirm the request. Please try again.");
      }

      setSubmittedRequestId(payload.requestedOrderEdit.id);
      setSelection({});
      setStep("submitted");
      await loadOrderData();
    } catch (err: any) {
      setErrorMessage(
        err?.message || "A network error occurred while submitting your request. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (!orderSummary) {
    return (
      <s-box padding="base" border="base" borderRadius="base">
        <s-text>Loading order details…</s-text>
      </s-box>
    );
  }

  const orderPlacedDate = orderSummary.processedAt
    ? new Date(orderSummary.processedAt).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : "";

  const pendingRequest = existingRequests.find((r) => r.status === "REQUESTED");

  return (
    <s-box padding="base" border="base" borderRadius="base">
      <s-stack direction="block" gap="base">
        <s-stack direction="block" gap="small-200">
          <s-heading>Amend your order</s-heading>
          <s-text color="subdued">
            Order {orderSummary.name}
            {orderPlacedDate ? ` • Placed ${orderPlacedDate}` : ""}
            {fulfillmentStatus ? ` • ${fulfillmentStatus.replace(/_/g, " ")}` : ""}
          </s-text>
          <s-banner tone="info">
            Your order will not be changed until the merchant reviews your request.
          </s-banner>
        </s-stack>

        {sessionExpired && (
          <s-banner tone="warning">
            Your session has expired or requires authentication. Please refresh the page and sign in to your account to request an order amendment.
          </s-banner>
        )}

        {errorMessage && (
          <s-banner tone="critical">
            {errorMessage}
          </s-banner>
        )}

        {loading ? (
          <s-stack direction="inline" gap="small-200" block-alignment="center">
            <s-spinner />
            <s-text>Checking eligible items…</s-text>
          </s-stack>
        ) : orderSummary.cancelledAt ? (
          <s-banner tone="warning">
            This order has been cancelled and is no longer eligible for amendments.
          </s-banner>
        ) : step === "submitted" ? (
          <s-stack direction="block" gap="base">
            <s-banner tone="success">
              Your amendment request has been submitted{submittedRequestId ? "" : ""}. The merchant will review it shortly. Your order has not been changed yet.
            </s-banner>
            {eligibleItems.length > 0 && (
              <s-button variant="secondary" onClick={() => setStep("select")}>
                Submit another request
              </s-button>
            )}
          </s-stack>
        ) : (
          <s-stack direction="block" gap="base">
            {pendingRequest && (
              <s-box padding="small-200" background="subdued" borderRadius="small-100">
                <s-stack direction="block" gap="small-100">
                  <s-text type="strong">Pending amendment request</s-text>
                  <s-text color="subdued">
                    Submitted on{" "}
                    {new Date(pendingRequest.requestedAt).toLocaleDateString()} — awaiting merchant review.
                  </s-text>
                  {pendingRequest.removals.map((r) => (
                    <s-text key={r.lineItemId}>
                      • Remove {r.quantity} × {r.title}
                      {r.variantTitle ? ` (${r.variantTitle})` : ""}
                    </s-text>
                  ))}
                </s-stack>
              </s-box>
            )}

            {eligibleItems.length === 0 ? (
              <s-box padding="small-200" background="subdued" borderRadius="small-100">
                <s-text color="subdued">
                  No items in this order are currently eligible for amendment. Items that have already been fulfilled or have pending requests cannot be modified.
                </s-text>
              </s-box>
            ) : step === "review" ? (
              <s-stack direction="block" gap="base">
                <s-text type="strong">Review your amendment request</s-text>
                <s-stack direction="block" gap="small-200">
                  {Object.entries(selection).map(([lineItemId, qty]) => {
                    const item = eligibleItems.find((i) => i.lineItemId === lineItemId);
                    if (!item) return null;
                    return (
                      <s-box
                        key={lineItemId}
                        padding="small-200"
                        border="base"
                        borderRadius="small-100"
                      >
                        <s-stack direction="inline" inline-alignment="space-between" block-alignment="center">
                          <s-stack direction="block" gap="small-100">
                            <s-text type="strong">{item.title}</s-text>
                            {item.variantTitle && (
                              <s-text color="subdued">{item.variantTitle}</s-text>
                            )}
                            <s-text>Quantity to remove: {qty}</s-text>
                          </s-stack>
                          <s-button
                            variant="tertiary"
                            disabled={submitting}
                            onClick={() => {
                              const next = removeSelectionItem(selection, lineItemId);
                              setSelection(next);
                              if (Object.keys(next).length === 0) {
                                setStep("select");
                              }
                            }}
                          >
                            Remove
                          </s-button>
                        </s-stack>
                      </s-box>
                    );
                  })}
                </s-stack>

                <s-stack direction="inline" gap="base">
                  <s-button
                    variant="primary"
                    loading={submitting}
                    disabled={submitting}
                    onClick={handleSubmitRequest}
                  >
                    Submit request
                  </s-button>
                  <s-button
                    variant="secondary"
                    disabled={submitting}
                    onClick={() => setStep("select")}
                  >
                    Back to edit
                  </s-button>
                </s-stack>
              </s-stack>
            ) : (
              <s-stack direction="block" gap="base">
                <s-text type="strong">Select items to remove</s-text>
                <s-stack direction="block" gap="small-200">
                  {eligibleItems.map((item) => {
                    const selectedQty = selection[item.lineItemId] ?? 0;
                    const isSelected = selectedQty > 0;

                    return (
                      <s-box
                        key={item.lineItemId}
                        padding="small-200"
                        border="base"
                        borderRadius="small-100"
                      >
                        <s-stack direction="block" gap="small-200">
                          <s-stack direction="inline" inline-alignment="space-between" block-alignment="center">
                            <s-stack direction="block" gap="small-100">
                              <s-text type="strong">{item.title}</s-text>
                              {item.variantTitle && (
                                <s-text color="subdued">{item.variantTitle}</s-text>
                              )}
                              <s-text color="subdued">
                                Eligible quantity: {item.eligibleQuantity}
                              </s-text>
                            </s-stack>
                            <s-button
                              variant={isSelected ? "secondary" : "primary"}
                              onClick={() => handleToggleItem(item)}
                            >
                              {isSelected ? "Deselect" : "Select to remove"}
                            </s-button>
                          </s-stack>

                          {isSelected && (
                            <s-stack direction="inline" gap="small-200" block-alignment="center">
                              <s-text>Remove quantity:</s-text>
                              <s-button
                                variant="secondary"
                                disabled={selectedQty <= 1}
                                onClick={() => handleAdjustQuantity(item, -1)}
                              >
                                -
                              </s-button>
                              <s-text type="strong">{selectedQty}</s-text>
                              <s-button
                                variant="secondary"
                                disabled={selectedQty >= item.eligibleQuantity}
                                onClick={() => handleAdjustQuantity(item, 1)}
                              >
                                +
                              </s-button>
                            </s-stack>
                          )}
                        </s-stack>
                      </s-box>
                    );
                  })}
                </s-stack>

                <s-stack direction="inline" gap="base">
                  <s-button
                    variant="primary"
                    disabled={Object.keys(selection).length === 0}
                    onClick={handleProceedToReview}
                  >
                    Review request
                  </s-button>
                  {Object.keys(selection).length > 0 && (
                    <s-button
                      variant="tertiary"
                      onClick={() => setSelection({})}
                    >
                      Clear selection
                    </s-button>
                  )}
                </s-stack>
              </s-stack>
            )}
          </s-stack>
        )}
      </s-stack>
    </s-box>
  );
}
