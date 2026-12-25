import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { redirect, useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import { ensureShop } from "../services/shop.server";
import {
  cancelBillingSubscription,
  createBillingSubscription,
  getBillingPlanConfig,
  syncActiveSubscriptions,
} from "../services/billing.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const plan = getBillingPlanConfig();

  let activeSubscription = null;
  let syncError: string | null = null;
  try {
    activeSubscription = await syncActiveSubscriptions(shop.id, admin);
  } catch (err: any) {
    syncError = err?.message || "Unable to verify subscription status with Shopify.";
  }

  return { plan, activeSubscription, syncError };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = await ensureShop(session.shop);
  const formData = await request.formData();
  const intent = String(formData.get("intent") || "");

  if (intent === "subscribe") {
    const url = new URL(request.url);
    const returnUrl = `${url.origin}/app/billing`;
    const { confirmationUrl } = await createBillingSubscription(shop.id, admin, returnUrl);
    return redirect(confirmationUrl);
  }

  if (intent === "cancel") {
    const subscriptionId = String(formData.get("subscriptionId") || "");
    if (!subscriptionId) {
      return { ok: false, error: "Missing subscription ID." };
    }
    await cancelBillingSubscription(shop.id, subscriptionId, admin);
    return { ok: true, message: "Subscription cancelled." };
  }

  return { ok: false, error: "Invalid billing action." };
};

export default function BillingPage() {
  const { plan, activeSubscription, syncError } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const isSubmitting = fetcher.state !== "idle";

  return (
    <s-page heading="Billing &amp; Plan">
      {syncError && <s-banner tone="warning">{syncError}</s-banner>}
      {fetcher.data && "error" in fetcher.data && fetcher.data.error && (
        <s-banner tone="critical">{fetcher.data.error}</s-banner>
      )}
      {fetcher.data && "message" in fetcher.data && fetcher.data.message && (
        <s-banner tone="success">{fetcher.data.message}</s-banner>
      )}

      <s-section heading={plan.name}>
        <s-stack direction="block" gap="base">
          <s-text>
            <strong>
              ${plan.priceAmount.toFixed(2)} {plan.currencyCode} / month
            </strong>{" "}
            — includes a {plan.trialDays}-day free trial.
          </s-text>
          <s-text color="subdued">
            Full access to customer order amendment requests, merchant approval &amp; decline
            workflows, audit history, and automated Shopify order editing.
          </s-text>

          {activeSubscription ? (
            <s-box padding="base" border="base" borderRadius="base">
              <s-stack direction="block" gap="small-200">
                <s-stack direction="inline" gap="small-200" block-alignment="center">
                  <s-text type="strong">Current status:</s-text>
                  <s-badge tone="success">{activeSubscription.status}</s-badge>
                  {activeSubscription.test && <s-badge tone="info">Test Mode</s-badge>}
                </s-stack>
                {activeSubscription.trialEndsAt && (
                  <s-text color="subdued">
                    Trial ends: {new Date(activeSubscription.trialEndsAt).toLocaleDateString()}
                  </s-text>
                )}
                {activeSubscription.currentPeriodEnd && (
                  <s-text color="subdued">
                    Current billing period ends:{" "}
                    {new Date(activeSubscription.currentPeriodEnd).toLocaleDateString()}
                  </s-text>
                )}
                <s-button
                  variant="secondary"
                  tone="critical"
                  loading={isSubmitting}
                  disabled={isSubmitting}
                  onClick={() =>
                    fetcher.submit(
                      {
                        intent: "cancel",
                        subscriptionId: activeSubscription.shopifySubscriptionId,
                      },
                      { method: "post" },
                    )
                  }
                >
                  Cancel subscription
                </s-button>
              </s-stack>
            </s-box>
          ) : (
            <s-stack direction="inline" gap="base">
              <s-button
                variant="primary"
                loading={isSubmitting}
                disabled={isSubmitting}
                onClick={() => fetcher.submit({ intent: "subscribe" }, { method: "post" })}
              >
                Start {plan.trialDays}-day free trial
              </s-button>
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
