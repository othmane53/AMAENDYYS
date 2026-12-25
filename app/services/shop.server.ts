import prisma from "../db.server";

/**
 * Ensures a Shop record exists and is marked installed.
 */
export async function ensureShop(shopDomain: string) {
  return prisma.shop.upsert({
    where: { shopDomain },
    update: { installed: true, uninstalledAt: null },
    create: { shopDomain, installed: true },
  });
}

/**
 * Marks a shop as uninstalled and clears its active sessions.
 */
export async function markShopUninstalled(shopDomain: string) {
  await prisma.$transaction([
    prisma.shop.updateMany({
      where: { shopDomain },
      data: { installed: false, uninstalledAt: new Date() },
    }),
    prisma.session.deleteMany({
      where: { shop: shopDomain },
    }),
  ]);
}
