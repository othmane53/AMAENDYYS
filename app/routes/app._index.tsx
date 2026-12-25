
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";

async function shopifyGraphQL(
  admin: any,
  query: string,
  variables?: Record<string, unknown>,
) {
  const response = await admin.graphql(query, { variables });
  const result = await response.json();

  if (result.errors?.length) {
    throw new Error(result.errors.map((e: any) => e.message).join(", "));
  }

  return result.data;
}

function checkUserErrors(payload: any) {
  if (payload?.userErrors?.length) {
    throw new Error(
      payload.userErrors.map((e: any) => e.message).join(", "),
    );
  }
}

// MERCHANT ACTIONS
export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const formData = await request.formData();

  const intent = String(formData.get("intent") || "");
  const requestId = String(formData.get("requestId") || "");
  const declineNote = String(formData.get("declineNote") || "");

  if (!requestId) {
    return { ok: false, message: "Missing request ID." };
  }

  try {
    // Retrieve the request directly from Shopify.
    const data = await shopifyGraphQL(
      admin,
      `#graphql
        query GetRequestedEdit($id: ID!) {
          node(id: $id) {
            ... on RequestedOrderEdit {
              id
              status
              order {
                id
                name
              }
              lineItems {
                removals(first: 50) {
                  nodes {
                    quantity
                    lineItem {
                      id
                      title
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
      `,
      { id: requestId },
    );

    const edit = data.node;

    if (!edit || edit.status !== "REQUESTED") {
      throw new Error("This request is no longer pending.");
    }

    if (intent === "decline") {
      const result = await shopifyGraphQL(
        admin,
        `#graphql
          mutation DeclineRequestedEdit(
            $input: RequestedOrderEditDeclineInput!
          ) {
            requestedOrderEditDecline(input: $input) {
              requestedOrderEdit {
                id
                status
              }
              userErrors {
                field
                message
              }
            }
          }
        `,
        {
          input: {
            id: requestId,
            declineNote: declineNote.slice(0, 500),
          },
        },
      );

      checkUserErrors(result.requestedOrderEditDecline);

      return {
        ok: true,
        message: "Request declined successfully.",
      };
    }

    if (intent !== "approve") {
      throw new Error("Unknown action.");
    }

    const removals = edit.lineItems.removals.nodes;

    if (!removals.length) {
      throw new Error("This request contains no removable items.");
    }

    // Begin editing the original order.
    const beginData = await shopifyGraphQL(
      admin,
      `#graphql
        mutation BeginOrderEdit($id: ID!) {
          orderEditBegin(id: $id) {
            calculatedOrder {
              id
              lineItems(first: 100) {
                nodes {
                  id
                  title
                  quantity
                  editableQuantity
                  variant {
                    id
                  }
                }
              }
            }
            userErrors {
              field
              message
            }
          }
        }
      `,
      { id: edit.order.id },
    );

    const begin = beginData.orderEditBegin;
    checkUserErrors(begin);

    const calculatedOrder = begin.calculatedOrder;

    if (!calculatedOrder) {
      throw new Error("Shopify could not start the order edit.");
    }

    // Match each requested item to exactly one calculated item.
    const calculatedItems = calculatedOrder.lineItems.nodes;
    const usedIds = new Set<string>();

    for (const removal of removals) {
      const variantId = removal.lineItem.variant?.id;
      const quantity = removal.quantity;

      if (!variantId || !Number.isInteger(quantity) || quantity <= 0) {
        throw new Error(
          `Cannot safely identify ${removal.lineItem.title}.`,
        );
      }

      const matches = calculatedItems.filter(
        (item: any) =>
          item.variant?.id === variantId &&
          !usedIds.has(item.id),
      );

      if (matches.length !== 1) {
        throw new Error(
          `Cannot uniquely identify "${removal.lineItem.title}". No changes were committed. Please review this order manually.`,
        );
      }

      const item = matches[0];

      if (quantity > item.editableQuantity) {
        throw new Error(
          `The requested quantity for "${item.title}" is no longer editable.`,
        );
      }

      const newQuantity = item.quantity - quantity;

      if (newQuantity < 0) {
        throw new Error("Invalid requested quantity.");
      }

      usedIds.add(item.id);

      // Stage the quantity reduction.
      const setData = await shopifyGraphQL(
        admin,
        `#graphql
          mutation SetOrderItemQuantity(
            $id: ID!
            $lineItemId: ID!
            $quantity: Int!
            $restock: Boolean
          ) {
            orderEditSetQuantity(
              id: $id
              lineItemId: $lineItemId
              quantity: $quantity
              restock: $restock
            ) {
              calculatedOrder {
                id
              }
              userErrors {
                field
                message
              }
            }
          }
        `,
        {
          id: calculatedOrder.id,
          lineItemId: item.id,
          quantity: newQuantity,
          restock: true,
        },
      );

      checkUserErrors(setData.orderEditSetQuantity);
    }

    // Commit the actual order changes.
    const commitData = await shopifyGraphQL(
      admin,
      `#graphql
        mutation CommitOrderEdit($id: ID!) {
          orderEditCommit(
            id: $id
            notifyCustomer: true
            staffNote: "Approved through Amend."
          ) {
            order {
              id
              name
            }
            successMessages
            userErrors {
              field
              message
            }
          }
        }
      `,
      { id: calculatedOrder.id },
    );

    const commit = commitData.orderEditCommit;
    checkUserErrors(commit);

    if (!commit.order) {
      throw new Error("Shopify did not confirm the order update.");
    }

    // Mark the buyer's request as resolved only after the edit commits.
    const resolveData = await shopifyGraphQL(
      admin,
      `#graphql
        mutation ResolveRequestedEdit(
          $input: RequestedOrderEditResolveInput!
        ) {
          requestedOrderEditResolve(input: $input) {
            requestedOrderEdit {
              id
              status
            }
            userErrors {
              field
              message
            }
          }
        }
      `,
      { input: { id: requestId } },
    );

    checkUserErrors(resolveData.requestedOrderEditResolve);

    return {
      ok: true,
      message: `${commit.order.name} updated successfully. Request resolved.`,
    };
  } catch (error) {
    console.error("Amend action error:", error);

    return {
      ok: false,
      message:
        error instanceof Error
          ? error.message
          : "Something went wrong.",
    };
  }
};

// LOAD PENDING REQUESTS
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);

  const response = await admin.graphql(`
    #graphql
    query RequestedOrderEdits {
      orders(
        first: 50
        query: "requested_order_edit_status:REQUESTED"
        sortKey: CREATED_AT
        reverse: true
      ) {
        nodes {
          id
          name
          requestedOrderEdits(first: 10) {
            nodes {
              id
              status
              requestedAt
              lineItems {
                removals(first: 20) {
                  nodes {
                    quantity
                    lineItem {
                      title
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  `);

  const result: any = await response.json();

  if (result.errors?.length) {
    console.error("Shopify GraphQL errors:", result.errors);
    throw new Response("Unable to retrieve order requests.", {
      status: 500,
    });
  }

  const orders = result.data?.orders?.nodes ?? [];

  const requests = orders.flatMap((order: any) =>
    order.requestedOrderEdits.nodes
      .filter((edit: any) => edit.status === "REQUESTED")
      .map((edit: any) => ({
        id: edit.id,
        order: order.name,
        requestedAt: edit.requestedAt,
        status: edit.status,
        items: edit.lineItems.removals.nodes.map((removal: any) => ({
          title: removal.lineItem.title,
          quantity: removal.quantity,
        })),
      })),
  );

  return { requests };
};

// MERCHANT DASHBOARD
export default function Index() {
  const { requests } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();

  const busy = fetcher.state !== "idle";

  return (
    <s-page heading="Amend">
      <s-section>
        <s-stack direction="block" gap="small">
          <s-heading>Order change requests</s-heading>
          <s-paragraph>
            Review customer requests to remove items from their orders.
          </s-paragraph>
        </s-stack>
      </s-section>

      {fetcher.data?.message && (
        <s-section>
          <s-banner tone={fetcher.data.ok ? "success" : "critical"}>
            {fetcher.data.message}
          </s-banner>
        </s-section>
      )}

      <s-section heading="Pending requests">
        {requests.length === 0 ? (
          <s-banner tone="info">
            No pending order change requests found.
          </s-banner>
        ) : (
          <s-stack direction="block" gap="base">
            {requests.map((request: any) => (
              <s-box
                key={request.id}
                padding="base"
                border="base"
                borderRadius="base"
              >
                <s-stack direction="block" gap="base">
                  <s-stack direction="inline" gap="base">
                    <s-heading>{request.order}</s-heading>
                    <s-badge tone="warning">Pending</s-badge>
                  </s-stack>

                  <s-text color="subdued">
                    Requested: {new Date(request.requestedAt).toLocaleString()}
                  </s-text>

                  <s-divider />

                  <s-text fontWeight="bold">Requested removals</s-text>

                  {request.items.map((item: any, index: number) => (
                    <s-text key={`${request.id}-${index}`}>
                      {item.title} — Quantity: {item.quantity}
                    </s-text>
                  ))}

                  <s-stack direction="inline" gap="base">
                    <fetcher.Form method="post">
                      <input
                        type="hidden"
                        name="requestId"
                        value={request.id}
                      />
                      <button
                        type="submit"
                        name="intent"
                        value="approve"
                        disabled={busy}
                      >
                        {busy ? "Processing..." : "Approve"}
                      </button>
                    </fetcher.Form>

                    <fetcher.Form method="post">
                      <input
                        type="hidden"
                        name="requestId"
                        value={request.id}
                      />
                      <input
                        type="hidden"
                        name="intent"
                        value="decline"
                      />
                      <input
                        type="hidden"
                        name="declineNote"
                        value="Your requested order change could not be accommodated."
                      />
                      <button type="submit" disabled={busy}>
                        Decline
                      </button>
                    </fetcher.Form>
                  </s-stack>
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
