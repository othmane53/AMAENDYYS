import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { processWebhookIdempotently } from "../services/webhooks.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await authenticate.webhook(request);
  const webhookId = request.headers.get("X-Shopify-Webhook-Id") || "";

  await processWebhookIdempotently({ shopDomain: shop, webhookId, topic }, async () => {
    // AMEND stores only Shopify GIDs (no customer names, emails, or addresses).
    // Compliance request acknowledged cleanly.
  });

  return new Response(null, { status: 200 });
};
