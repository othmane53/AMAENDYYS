# AMEND — Project Status

**Last Updated:** 2026-12-25
**API Version:** `2026-10` (`ApiVersion.October26`)
**API Scopes:** `read_orders`, `write_orders`, `read_order_edits`, `write_order_edits`, `customer_read_orders`, `customer_write_orders`

## Architecture Summary
- React Router v7 (`@shopify/shopify-app-react-router`) embedded Shopify app
- TypeScript + Polaris Web Components + App Bridge v4
- Customer Account UI Extension (`customer-account.order-status.block.render`) using `@shopify/ui-extensions/preact`
- Prisma ORM (SQLite local dev, PostgreSQL-ready)

## Completed Features
- [x] Phase 1: Research & architecture (`ARCHITECTURE.md`)
- [x] Phase 2: Project initialization, Prisma schema (`prisma/schema.prisma`), and `shopify.app.toml` (`2026-10`)
- [x] Phase 3: Customer Account UI Extension (`extensions/order-status-amend/`)
- [x] Phase 4: Merchant Dashboard (`app._index.tsx`, `app.requests._index.tsx`, `app.requests.$id.tsx`)
- [x] Phase 5: Approval & Decline Workflows (`order-amendment.server.ts`)
- [x] Phase 6: Webhooks, Idempotency, & GDPR Compliance (`webhooks.server.ts`, `webhooks.*.tsx`)
- [x] Phase 7: Billing & Monetization (`billing.server.ts`, `app.billing.tsx`)
- [x] Phase 8: Automated Tests (`tests/*.test.ts`), Documentation, & Production Build Verification

## Current State
- `npm run typecheck`: Passed (0 errors)
- `npx vitest run`: Passed (2 files, 10/10 tests)
- `npm run build`: Passed (client + SSR bundles built)

## Known Issues / Pending Manual Verification
- Live Shopify Development Store end-to-end testing (`NOT VERIFIED`) requires Shopify Partner CLI login (`npm run config:link` and `npm run dev`) and a Development Store with Customer Accounts enabled.
