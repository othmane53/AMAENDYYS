import prisma from "../db.server";
import {
  type AdminGraphqlClient,
  GET_ORDER_AND_REQUEST_QUERY,
  mapShopifyRequestStatus,
} from "./shopify-requests.server";

const ORDER_EDIT_BEGIN_MUTATION = `#graphql
  mutation OrderEditBegin($id: ID!) {
    orderEditBegin(id: $id) {
      calculatedOrder {
        id
        lineItems(first: 50) {
          nodes {
            id
            quantity
            editableQuantity
            editableQuantityBeforeChanges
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
`;

const ORDER_EDIT_SET_QUANTITY_MUTATION = `#graphql
  mutation OrderEditSetQuantity($id: ID!, $lineItemId: ID!, $quantity: Int!, $restock: Boolean) {
    orderEditSetQuantity(id: $id, lineItemId: $lineItemId, quantity: $quantity, restock: $restock) {
      calculatedOrder {
        id
        lineItems(first: 50) {
          nodes {
            id
            quantity
          }
        }
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const ORDER_EDIT_COMMIT_MUTATION = `#graphql
  mutation OrderEditCommit($id: ID!, $notifyCustomer: Boolean, $staffNote: String) {
    orderEditCommit(id: $id, notifyCustomer: $notifyCustomer, staffNote: $staffNote) {
      order {
        id
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const REQUESTED_ORDER_EDIT_RESOLVE_MUTATION = `#graphql
  mutation RequestedOrderEditResolve($input: RequestedOrderEditResolveInput!) {
    requestedOrderEditResolve(input: $input) {
      requestedOrderEdit {
        id
        status
        requestResolvedAt
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

const REQUESTED_ORDER_EDIT_DECLINE_MUTATION = `#graphql
  mutation RequestedOrderEditDecline($input: RequestedOrderEditDeclineInput!) {
    requestedOrderEditDecline(input: $input) {
      requestedOrderEdit {
        id
        status
        requestDeclinedAt
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

export interface AmendmentActionResult {
  ok: boolean;
  status: string;
  message: string;
  error?: string;
}

const STALE_LOCK_MS = 5 * 60 * 1000;

/**
 * Extracts numeric ID from a Shopify GID (e.g. "gid://shopify/LineItem/123" -> "123").
 */
export function extractNumericId(gid: string): string {
  const parts = gid.split("/");
  return parts[parts.length - 1] || gid;
}

/**
 * Acquires an exclusive processing lock on a PENDING OrderChangeRequest.
 */
async function acquireProcessingLock(requestId: string, shopId: string) {
  const staleBefore = new Date(Date.now() - STALE_LOCK_MS);
  const result = await prisma.orderChangeRequest.updateMany({
    where: {
      id: requestId,
      shopId,
      status: "PENDING",
      OR: [
        { processingState: { in: ["IDLE", "FAILED"] } },
        { processingState: "PROCESSING", processingLockAt: { lt: staleBefore } },
      ],
    },
    data: {
      processingState: "PROCESSING",
      processingLockAt: new Date(),
      errorMessage: null,
    },
  });

  return result.count === 1;
}

async function markRequestFailed(
  requestId: string,
  previousStatus: string,
  errorMessage: string,
) {
  await prisma.orderChangeRequest.update({
    where: { id: requestId },
    data: {
      status: "FAILED",
      processingState: "FAILED",
      processingLockAt: null,
      errorMessage,
      history: {
        create: {
          previousStatus,
          newStatus: "FAILED",
          action: "FAILED",
          actorType: "SYSTEM",
          errorDetail: errorMessage,
        },
      },
    },
  });
}

async function releaseLockToPending(requestId: string, errorMessage: string) {
  await prisma.orderChangeRequest.update({
    where: { id: requestId },
    data: {
      processingState: "IDLE",
      processingLockAt: null,
      errorMessage,
    },
  });
}

/**
 * Approves a pending OrderChangeRequest:
 * 1. Acquires concurrency lock
 * 2. Fetches authoritative RequestedOrderEdit & Order from Shopify
 * 3. Validates order is editable, not cancelled, and requested quantities are within editable bounds
 * 4. Runs orderEditBegin -> orderEditSetQuantity (for each item) -> orderEditCommit
 * 5. Calls requestedOrderEditResolve in Shopify
 * 6. Updates local DB & appends RequestHistory
 */
export async function approveOrderChangeRequest(
  shopId: string,
  requestId: string,
  admin: AdminGraphqlClient,
): Promise<AmendmentActionResult> {
  const locked = await acquireProcessingLock(requestId, shopId);
  if (!locked) {
    return {
      ok: false,
      status: "CONFLICT",
      message: "This request is already being processed or has already been finalized.",
      error: "Duplicate or concurrent processing prevented.",
    };
  }

  const req = await prisma.orderChangeRequest.findFirst({
    where: { id: requestId, shopId },
    include: { items: true },
  });

  if (!req) {
    return {
      ok: false,
      status: "NOT_FOUND",
      message: "Order change request not found.",
    };
  }

  try {
    // Step 1: Fetch authoritative Shopify state
    const stateRes = await admin.graphql(GET_ORDER_AND_REQUEST_QUERY, {
      variables: {
        orderId: req.shopifyOrderId,
        requestedEditId: req.shopifyRequestedEditId,
      },
    });

    if (!stateRes.ok) {
      throw new Error(`Shopify API returned HTTP ${stateRes.status} while verifying request.`);
    }

    const stateJson = await stateRes.json();
    if (stateJson.errors?.length) {
      throw new Error(stateJson.errors[0].message || "GraphQL error verifying order state.");
    }

    const order = stateJson.data?.order;
    const shopifyEdit = stateJson.data?.node;

    if (!order || !shopifyEdit) {
      throw new Error("Order or requested edit could not be found in Shopify.");
    }

    if (shopifyEdit.status !== "REQUESTED") {
      const reconciled = mapShopifyRequestStatus(shopifyEdit.status);
      await prisma.orderChangeRequest.update({
        where: { id: req.id },
        data: {
          status: reconciled,
          processingState: "COMPLETED",
          processingLockAt: null,
          resolvedAt: shopifyEdit.requestResolvedAt ? new Date(shopifyEdit.requestResolvedAt) : null,
          declinedAt: shopifyEdit.requestDeclinedAt ? new Date(shopifyEdit.requestDeclinedAt) : null,
          history: {
            create: {
              previousStatus: req.status,
              newStatus: reconciled,
              action: "SYNCED",
              actorType: "SYSTEM",
              reason: `Shopify request already in status ${shopifyEdit.status}`,
            },
          },
        },
      });
      return {
        ok: false,
        status: reconciled,
        message: `Request was already ${shopifyEdit.status.toLowerCase()} in Shopify. Status has been synchronized.`,
      };
    }

    if (order.cancelledAt) {
      await releaseLockToPending(req.id, "Order has been cancelled and cannot be edited.");
      return {
        ok: false,
        status: "PENDING",
        message: "Order has been cancelled and cannot be edited. Please decline this request.",
      };
    }

    if (!order.merchantEditable) {
      const reason =
        order.merchantEditableErrors?.join(" ") ||
        "Order is not currently editable (e.g., fulfillment in progress or payment restriction).";
      await releaseLockToPending(req.id, reason);
      return {
        ok: false,
        status: "PENDING",
        message: reason,
      };
    }

    const authoritativeRemovals: Array<{ lineItemId: string; quantity: number; title: string }> =
      (shopifyEdit.lineItems?.removals?.nodes ?? []).map((n: any) => ({
        lineItemId: n.lineItem?.id ?? "",
        quantity: n.quantity ?? 0,
        title: n.lineItem?.title ?? "Item",
      }));

    if (authoritativeRemovals.length === 0) {
      throw new Error("No line item removals found on the Shopify requested edit.");
    }

    // Step 2: Begin Order Edit session
    const beginRes = await admin.graphql(ORDER_EDIT_BEGIN_MUTATION, {
      variables: { id: req.shopifyOrderId },
    });
    const beginJson = await beginRes.json();
    if (beginJson.errors?.length) {
      throw new Error(beginJson.errors[0].message || "Failed to begin order edit.");
    }
    const beginPayload = beginJson.data?.orderEditBegin;
    if (beginPayload?.userErrors?.length) {
      throw new Error(beginPayload.userErrors.map((e: any) => e.message).join(" "));
    }

    const calculatedOrder = beginPayload?.calculatedOrder;
    if (!calculatedOrder?.id) {
      throw new Error("Shopify did not return a CalculatedOrder ID.");
    }

    // Map CalculatedLineItems by numeric LineItem ID (safe for duplicate variants & split lines)
    const calcLineItems: Array<{
      id: string;
      quantity: number;
      editableQuantity: number;
    }> = calculatedOrder.lineItems?.nodes ?? [];

    const calcByNumericId = new Map<string, { id: string; quantity: number; editableQuantity: number }>();
    for (const cli of calcLineItems) {
      calcByNumericId.set(extractNumericId(cli.id), cli);
    }

    // Step 3: Validate and stage each removal BEFORE committing anything
    for (const removal of authoritativeRemovals) {
      const numericId = extractNumericId(removal.lineItemId);
      const calcItem = calcByNumericId.get(numericId);

      if (!calcItem) {
        throw new Error(
          `Line item ${removal.title} (${removal.lineItemId}) was not found in the active order edit session.`,
        );
      }

      if (removal.quantity <= 0 || removal.quantity > calcItem.editableQuantity) {
        throw new Error(
          `Cannot remove ${removal.quantity} of ${removal.title}; only ${calcItem.editableQuantity} unit(s) remain editable.`,
        );
      }

      const newQuantity = calcItem.quantity - removal.quantity;
      if (newQuantity < 0) {
        throw new Error(
          `Computed negative quantity for ${removal.title}; aborting edit to prevent inconsistency.`,
        );
      }

      const setQtyRes = await admin.graphql(ORDER_EDIT_SET_QUANTITY_MUTATION, {
        variables: {
          id: calculatedOrder.id,
          lineItemId: calcItem.id,
          quantity: newQuantity,
          restock: true,
        },
      });
      const setQtyJson = await setQtyRes.json();
      if (setQtyJson.errors?.length) {
        throw new Error(setQtyJson.errors[0].message || "Failed to update line item quantity.");
      }
      const setQtyErrors = setQtyJson.data?.orderEditSetQuantity?.userErrors ?? [];
      if (setQtyErrors.length > 0) {
        throw new Error(setQtyErrors.map((e: any) => e.message).join(" "));
      }
    }

    // Step 4: Commit the Order Edit (Shopify handles authoritative financial & refund calculations)
    const commitRes = await admin.graphql(ORDER_EDIT_COMMIT_MUTATION, {
      variables: {
        id: calculatedOrder.id,
        notifyCustomer: true,
        staffNote: `Approved customer amendment request via AMEND (${req.shopifyRequestedEditId})`,
      },
    });
    const commitJson = await commitRes.json();
    if (commitJson.errors?.length) {
      throw new Error(commitJson.errors[0].message || "Failed to commit order edit.");
    }
    const commitErrors = commitJson.data?.orderEditCommit?.userErrors ?? [];
    if (commitErrors.length > 0) {
      throw new Error(commitErrors.map((e: any) => e.message).join(" "));
    }

    // Step 5: Resolve the RequestedOrderEdit in Shopify
    const resolveRes = await admin.graphql(REQUESTED_ORDER_EDIT_RESOLVE_MUTATION, {
      variables: {
        input: { id: req.shopifyRequestedEditId },
      },
    });
    const resolveJson = await resolveRes.json();
    if (resolveJson.errors?.length) {
      throw new Error(resolveJson.errors[0].message || "Order edit committed, but failed to resolve request.");
    }
    const resolveErrors = resolveJson.data?.requestedOrderEditResolve?.userErrors ?? [];
    if (resolveErrors.length > 0) {
      throw new Error(resolveErrors.map((e: any) => e.message).join(" "));
    }

    // Step 6: Persist APPROVED status and audit history
    const resolvedAt = resolveJson.data?.requestedOrderEditResolve?.requestedOrderEdit?.requestResolvedAt
      ? new Date(resolveJson.data.requestedOrderEditResolve.requestedOrderEdit.requestResolvedAt)
      : new Date();

    await prisma.orderChangeRequest.update({
      where: { id: req.id },
      data: {
        status: "APPROVED",
        processingState: "COMPLETED",
        processingLockAt: null,
        resolvedAt,
        errorMessage: null,
        history: {
          create: {
            previousStatus: req.status,
            newStatus: "APPROVED",
            action: "APPROVED",
            actorType: "MERCHANT",
            reason: "Order edit committed and requested order edit resolved in Shopify.",
          },
        },
      },
    });

    return {
      ok: true,
      status: "APPROVED",
      message: "Request approved and order updated in Shopify.",
    };
  } catch (err: any) {
    const msg = err?.message || "Unexpected error approving request.";
    await markRequestFailed(req.id, req.status, msg);
    return {
      ok: false,
      status: "FAILED",
      message: msg,
      error: msg,
    };
  }
}

/**
 * Declines a pending OrderChangeRequest in Shopify and records audit history.
 */
export async function declineOrderChangeRequest(
  shopId: string,
  requestId: string,
  admin: AdminGraphqlClient,
  reason?: string,
): Promise<AmendmentActionResult> {
  const locked = await acquireProcessingLock(requestId, shopId);
  if (!locked) {
    return {
      ok: false,
      status: "CONFLICT",
      message: "This request is already being processed or has already been finalized.",
    };
  }

  const req = await prisma.orderChangeRequest.findFirst({
    where: { id: requestId, shopId },
  });

  if (!req) {
    return {
      ok: false,
      status: "NOT_FOUND",
      message: "Order change request not found.",
    };
  }

  try {
    const declineRes = await admin.graphql(REQUESTED_ORDER_EDIT_DECLINE_MUTATION, {
      variables: {
        input: { id: req.shopifyRequestedEditId },
      },
    });

    if (!declineRes.ok) {
      throw new Error(`Shopify API returned HTTP ${declineRes.status} while declining request.`);
    }

    const declineJson = await declineRes.json();
    if (declineJson.errors?.length) {
      throw new Error(declineJson.errors[0].message || "GraphQL error declining request.");
    }

    const declineErrors = declineJson.data?.requestedOrderEditDecline?.userErrors ?? [];
    if (declineErrors.length > 0) {
      throw new Error(declineErrors.map((e: any) => e.message).join(" "));
    }

    const declinedAt = declineJson.data?.requestedOrderEditDecline?.requestedOrderEdit?.requestDeclinedAt
      ? new Date(declineJson.data.requestedOrderEditDecline.requestedOrderEdit.requestDeclinedAt)
      : new Date();

    const cleanReason = reason?.trim() || null;

    await prisma.orderChangeRequest.update({
      where: { id: req.id },
      data: {
        status: "DECLINED",
        processingState: "COMPLETED",
        processingLockAt: null,
        declinedAt,
        declineReason: cleanReason,
        errorMessage: null,
        history: {
          create: {
            previousStatus: req.status,
            newStatus: "DECLINED",
            action: "DECLINED",
            actorType: "MERCHANT",
            reason: cleanReason || "Declined by merchant",
          },
        },
      },
    });

    return {
      ok: true,
      status: "DECLINED",
      message: "Request declined in Shopify.",
    };
  } catch (err: any) {
    const msg = err?.message || "Unexpected error declining request.";
    await markRequestFailed(req.id, req.status, msg);
    return {
      ok: false,
      status: "FAILED",
      message: msg,
      error: msg,
    };
  }
}
