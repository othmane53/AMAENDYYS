import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { processWebhookIdempotently } from "../services/webhooks.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  const webhookId = request.headers.get("X-Shopify-Webhook-Id") || "";

  await processWebhookIdempotently({ shopDomain: shop, webhookId, topic }, async () => {
    const rawCustomerId = (payload as Record<string, any>)?.customer?.id;
    if (!rawCustomerId) return;

    const customerGid = `gid://shopify/Customer/${rawCustomerId}`;
    const shopRecord = await prisma.shop.findUnique({ where: { shopDomain: shop } });
    if (!shopRecord) return;

    await prisma.orderChangeRequest.updateMany({
      where: { shopId: shopRecord.id, customerId: customerGid },
      data: { customerId: null },
    });
  });

  return new Response(null, { status: 200 });
};
