import '@shopify/ui-extensions/preact';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';

const API_VERSION = '2026-10';

/**
 * @typedef {{
 *   quantity: number;
 *   lineItem: {
 *     id: string;
 *     title: string;
 *   };
 * }} EditableLineItemNode
 */

/**
 * @typedef {{
 *   id: string;
 *   status: string;
 * }} RequestedOrderEdit
 */

const ORDER_QUERY = `
  query OrderEditableItems($orderId: ID!) {
    order(id: $orderId) {
      id
      requestedEditInformation {
        hasEditableLineItems
        editableLineItems(first: 50) {
          nodes {
            quantity
            lineItem {
              id
              title
            }
          }
        }
      }
    }
  }
`;

const REQUEST_MUTATION = `
  mutation OrderRequestEdit(
    $orderId: ID!,
    $lineItems: RequestedOrderEditLineItemsInput!
  ) {
    orderRequestEdit(
      orderId: $orderId,
      lineItems: $lineItems
    ) {
      requestedOrderEdit {
        id
        status
        lineItems {
          removals(first: 50) {
            nodes {
              quantity
              lineItem {
                id
                title
              }
            }
          }
        }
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
  render(<Extension />, document.body);
};

function Extension() {
  const order = shopify.order.value;
  const orderId = order?.id;

  const [editableItems, setEditableItems] = useState(
    /** @type {EditableLineItemNode[]} */ ([])
  );
  const [selectedQuantities, setSelectedQuantities] = useState(
    /** @type {Record<string, number>} */ ({})
  );
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [submittedRequest, setSubmittedRequest] = useState(
    /** @type {RequestedOrderEdit | null} */ (null)
  );

  useEffect(() => {
    if (!orderId) return;

    let active = true;

    async function loadEditableItems() {
      setLoading(true);
      setError('');

      try {
        const response = await fetch(
          `shopify://customer-account/api/${API_VERSION}/graphql.json`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              query: ORDER_QUERY,
              variables: { orderId },
            }),
          }
        );

        const result = await response.json();

        if (result.errors?.length) {
          throw new Error(
            result.errors
              .map((/** @type {{ message: string }} */ e) => e.message)
              .join(', ')
          );
        }

        if (!result.data?.order) {
          throw new Error('Shopify did not return this order.');
        }

        if (active) {
          setEditableItems(
            result.data.order.requestedEditInformation
              ?.editableLineItems?.nodes ?? []
          );
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : 'Unable to retrieve eligible items.'
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    loadEditableItems();

    return () => {
      active = false;
    };
  }, [orderId]);

  /** @param {EditableLineItemNode} item */
  function addItem(item) {
    setSelectedQuantities((previous) => ({
      ...previous,
      [item.lineItem.id]: 1,
    }));
  }

  /**
   * @param {EditableLineItemNode} item
   * @param {number} amount
   */
  function changeQuantity(item, amount) {
    const id = item.lineItem.id;
    const current = selectedQuantities[id] || 0;
    const next = Math.min(item.quantity, Math.max(1, current + amount));

    setSelectedQuantities((previous) => ({
      ...previous,
      [id]: next,
    }));
  }

  /** @param {EditableLineItemNode} item */
  function removeItem(item) {
    const id = item.lineItem.id;

    setSelectedQuantities((previous) => {
      const updated = { ...previous };
      delete updated[id];
      return updated;
    });
  }

  async function submitRequest() {
    const removals = Object.entries(selectedQuantities)
      .filter(([, quantity]) => quantity > 0)
      .map(([lineItemId, quantity]) => ({
        lineItemId,
        quantity,
      }));

    if (removals.length === 0 || submitting) return;

    setSubmitting(true);
    setError('');

    try {
      const response = await fetch(
        `shopify://customer-account/api/${API_VERSION}/graphql.json`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            query: REQUEST_MUTATION,
            variables: {
              orderId,
              lineItems: { removals },
            },
          }),
        }
      );

      const result = await response.json();

      if (result.errors?.length) {
        throw new Error(
          result.errors
            .map((/** @type {{ message: string }} */ e) => e.message)
            .join(', ')
        );
      }

      const payload = result.data?.orderRequestEdit;

      if (payload?.userErrors?.length) {
        throw new Error(
          payload.userErrors
            .map((/** @type {{ message: string }} */ e) => e.message)
            .join(', ')
        );
      }

      if (!payload?.requestedOrderEdit) {
        throw new Error('Shopify did not create the request.');
      }

      setSubmittedRequest(payload.requestedOrderEdit);
      setSelectedQuantities({});
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to submit your request.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (!order) {
    return <s-text>Loading order...</s-text>;
  }

  const selectedCount = Object.values(selectedQuantities).filter(
    (quantity) => quantity > 0
  ).length;

  return (
    <s-section>
      <s-stack direction="block" gap="base">
        <s-heading>Amend your order</s-heading>

        <s-text color="subdued">Order {order.name}</s-text>

        <s-divider />

        {submittedRequest ? (
          <s-banner tone="success">
            Your request has been submitted successfully. Request status:{' '}
            {submittedRequest.status}. Your merchant will review your request.
          </s-banner>
        ) : (
          <>
            <s-heading>Request item removal</s-heading>

            <s-text color="subdued">
              Select the items and quantities you want removed. Your order will
              not be changed until the merchant reviews your request.
            </s-text>

            {loading && <s-text>Checking eligible items...</s-text>}

            {error && <s-banner tone="critical">{error}</s-banner>}

            {!loading && !error && editableItems.length === 0 && (
              <s-banner tone="warning">
                No items are currently eligible for removal.
              </s-banner>
            )}

            {editableItems.map((item) => {
              const id = item.lineItem.id;
              const quantity = selectedQuantities[id] || 0;

              return (
                <s-box
                  key={id}
                  padding="base"
                  border="base"
                  borderRadius="base"
                >
                  <s-stack direction="block" gap="small">
                    <s-heading>{item.lineItem.title}</s-heading>

                    <s-text color="subdued">
                      Available quantity: {item.quantity}
                    </s-text>

                    {quantity === 0 ? (
                      <s-button
                        variant="secondary"
                        onClick={() => addItem(item)}
                      >
                        Select item
                      </s-button>
                    ) : (
                      <>
                        <s-text>Quantity to remove: {quantity}</s-text>

                        <s-stack direction="inline" gap="small">
                          <s-button
                            variant="secondary"
                            disabled={quantity <= 1}
                            onClick={() => changeQuantity(item, -1)}
                          >
                            -
                          </s-button>

                          <s-button
                            variant="secondary"
                            disabled={quantity >= item.quantity}
                            onClick={() => changeQuantity(item, 1)}
                          >
                            +
                          </s-button>

                          <s-button
                            variant="auto"
                            onClick={() => removeItem(item)}
                          >
                            Remove selection
                          </s-button>
                        </s-stack>
                      </>
                    )}
                  </s-stack>
                </s-box>
              );
            })}

            {!loading && editableItems.length > 0 && (
              <s-button
                variant="primary"
                disabled={selectedCount === 0 || submitting}
                onClick={submitRequest}
              >
                {submitting
                  ? 'Submitting request...'
                  : `Submit removal request (${selectedCount})`}
              </s-button>
            )}
          </>
        )}
      </s-stack>
    </s-section>
  );
}
