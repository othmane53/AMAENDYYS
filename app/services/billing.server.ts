import prisma from "../db.server";
import type { AdminGraphqlClient } from "./shopify-requests.server";

export interface BillingPlanConfig {
  name: string;
  priceAmount: number;
  currencyCode: string;
  trialDays: number;
}

export function getBillingPlanConfig(): BillingPlanConfig {
  const priceRaw = Number(process.env.AMEND_PLAN_PRICE || "29.00");
  const trialRaw = Number(process.env.AMEND_TRIAL_DAYS || "14");
  return {
    name: process.env.AMEND_PLAN_NAME || "AMEND Pro",
    priceAmount: Number.isFinite(priceRaw) && priceRaw > 0 ? priceRaw : 29.0,
    currencyCode: process.env.AMEND_PLAN_CURRENCY || "USD",
    trialDays: Number.isInteger(trialRaw) && trialRaw >= 0 ? trialRaw : 14,
  };
}

const ACTIVE_SUBSCRIPTIONS_QUERY = `#graphql
  query ActiveAppSubscriptions {
    currentAppInstallation {
      activeSubscriptions {
        id
        name
        status
        test
        trialDays
        currentPeriodEnd
        createdAt
      }
    }
  }
`;

const APP_SUBSCRIPTION_CREATE_MUTATION = `#graphql
  mutation AppSubscriptionCreate(
    $name: String!
    $returnUrl: URL!
    $trialDays: Int
    $test: Boolean
    $lineItems: [AppSubscriptionLineItemInput!]!
  ) {
    appSubscriptionCreate(
      name: $name
      returnUrl: $returnUrl
      trialDays: $trialDays
      test: $test
      lineItems: $lineItems
    ) {
      appSubscription {
        id
        status
        trialDays
        currentPeriodEnd
      }
      confirmationUrl
      userErrors {
        field
        message
      }
    }
  }
`;

const APP_SUBSCRIPTION_CANCEL_MUTATION = `#graphql
  mutation AppSubscriptionCancel($id: ID!) {
    appSubscriptionCancel(id: $id) {
      appSubscription {
        id
        status
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export async function syncActiveSubscriptions(
  shopId: string,
  admin: AdminGraphqlClient,
) {
  const plan = getBillingPlanConfig();
  const res = await admin.graphql(ACTIVE_SUBSCRIPTIONS_QUERY);
  if (!res.ok) {
    throw new Error(`Shopify returned HTTP ${res.status} querying subscriptions.`);
  }
  const json = await res.json();
  const activeSubs: any[] = json.data?.currentAppInstallation?.activeSubscriptions ?? [];

  for (const sub of activeSubs) {
    const trialEndsAt =
      sub.trialDays && sub.createdAt
        ? new Date(new Date(sub.createdAt).getTime() + sub.trialDays * 86400_000)
        : null;

    await prisma.appSubscription.upsert({
      where: { shopifySubscriptionId: sub.id },
      update: {
        status: sub.status,
        currentPeriodEnd: sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : null,
        test: Boolean(sub.test),
      },
      create: {
        shopId,
        shopifySubscriptionId: sub.id,
        name: sub.name || plan.name,
        status: sub.status,
        priceAmount: plan.priceAmount,
        currencyCode: plan.currencyCode,
        trialDays: sub.trialDays ?? plan.trialDays,
        trialEndsAt,
        currentPeriodEnd: sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : null,
        test: Boolean(sub.test),
      },
    });
  }

  return prisma.appSubscription.findFirst({
    where: { shopId, status: "ACTIVE" },
    orderBy: { createdAt: "desc" },
  });
}

export async function createBillingSubscription(
  shopId: string,
  admin: AdminGraphqlClient,
  returnUrl: string,
  testMode = process.env.NODE_ENV !== "production",
): Promise<{ confirmationUrl: string; subscriptionId: string }> {
  const plan = getBillingPlanConfig();

  const res = await admin.graphql(APP_SUBSCRIPTION_CREATE_MUTATION, {
    variables: {
      name: plan.name,
      returnUrl,
      trialDays: plan.trialDays,
      test: testMode,
      lineItems: [
        {
          plan: {
            appRecurringPricingDetails: {
              price: {
                amount: plan.priceAmount,
                currencyCode: plan.currencyCode,
              },
              interval: "EVERY_30_DAYS",
            },
          },
        },
      ],
    },
  });

  if (!res.ok) {
    throw new Error(`Shopify returned HTTP ${res.status} creating subscription.`);
  }

  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(json.errors[0].message || "GraphQL error creating subscription.");
  }

  const payload = json.data?.appSubscriptionCreate;
  if (payload?.userErrors?.length) {
    throw new Error(payload.userErrors.map((e: any) => e.message).join(" "));
  }

  if (!payload?.confirmationUrl || !payload?.appSubscription?.id) {
    throw new Error("Shopify did not return a subscription confirmation URL.");
  }

  await prisma.appSubscription.upsert({
    where: { shopifySubscriptionId: payload.appSubscription.id },
    update: { status: payload.appSubscription.status || "PENDING" },
    create: {
      shopId,
      shopifySubscriptionId: payload.appSubscription.id,
      name: plan.name,
      status: payload.appSubscription.status || "PENDING",
      priceAmount: plan.priceAmount,
      currencyCode: plan.currencyCode,
      trialDays: plan.trialDays,
      test: testMode,
    },
  });

  return {
    confirmationUrl: payload.confirmationUrl,
    subscriptionId: payload.appSubscription.id,
  };
}

export async function cancelBillingSubscription(
  shopId: string,
  shopifySubscriptionId: string,
  admin: AdminGraphqlClient,
) {
  const existing = await prisma.appSubscription.findFirst({
    where: { shopId, shopifySubscriptionId },
  });
  if (!existing) {
    throw new Error("Subscription not found for this shop.");
  }

  const res = await admin.graphql(APP_SUBSCRIPTION_CANCEL_MUTATION, {
    variables: { id: shopifySubscriptionId },
  });
  const json = await res.json();
  const errors = json.data?.appSubscriptionCancel?.userErrors ?? [];
  if (errors.length > 0) {
    throw new Error(errors.map((e: any) => e.message).join(" "));
  }

  return prisma.appSubscription.update({
    where: { id: existing.id },
    data: { status: "CANCELLED" },
  });
}
