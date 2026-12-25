import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import {
  processWebhookIdempotently,
  syncRequestedOrderEditFromWebhook,
} from "../services/webhooks.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload, admin } = await authenticate.webhook(request);
  const webhookId = request.headers.get("X-Shopify-Webhook-Id") || "";

  await processWebhookIdempotently({ shopDomain: shop, webhookId, topic }, async () => {
    await syncRequestedOrderEditFromWebhook(shop, payload as Record<string, any>, admin);
  });

  return new Response(null, { status: 200 });
};
