import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { processWebhookIdempotently } from "../services/webhooks.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await authenticate.webhook(request);
  const webhookId = request.headers.get("X-Shopify-Webhook-Id") || "";

  await processWebhookIdempotently({ shopDomain: shop, webhookId, topic }, async () => {
    await prisma.$transaction([
      prisma.shop.deleteMany({ where: { shopDomain: shop } }),
      prisma.session.deleteMany({ where: { shop } }),
    ]);
  });

  return new Response(null, { status: 200 });
};
