# AMEND — Changelog

## 2026-12-25 — Initial Complete Implementation (MVP + Billing + App Store Prep)

### Added
- `ARCHITECTURE.md`: Full system architecture using Shopify API `2026-10`.
- `prisma/schema.prisma`: Multi-tenant database schema (`Session`, `Shop`, `OrderChangeRequest`, `RequestedItem`, `RequestHistory`, `WebhookEvent`, `AppSubscription`).
- `shopify.app.toml`: App configuration for `2026-10`, required order/edit/customer scopes, and webhook subscriptions (`requested_order_edit/*`, `orders/updated`, `app/uninstalled`, GDPR compliance topics).
- `extensions/order-status-amend/`: Customer Account UI Extension (`customer-account.order-status.block.render`) built with Preact & Polaris Web Components, calling Customer Account API `orderRequestEdit` with `@idempotent`.
- `app/services/shop.server.ts`: Multi-tenant shop registration and uninstall cleanup.
- `app/services/shopify-requests.server.ts`: GraphQL Admin API `RequestedOrderEdit` synchronization.
- `app/services/order-amendment.server.ts`: Concurrency-safe merchant approval (`orderEditBegin` -> `orderEditSetQuantity` -> `orderEditCommit` -> `requestedOrderEditResolve`) and decline (`requestedOrderEditDecline`) workflows.
- `app/services/webhooks.server.ts`: Idempotent webhook processor with authoritative Shopify state re-reading.
- `app/services/billing.server.ts`: Configurable Shopify App Billing ($29/mo, 14-day trial).
- `app/routes/app._index.tsx`, `app.requests._index.tsx`, `app.requests.$id.tsx`, `app.billing.tsx`: Merchant embedded dashboard, request list/filters, request detail & actions, and billing management.
- `app/routes/webhooks.*.tsx`: Webhook handlers for `requested_order_edit/created`, `requested_order_edit/resolved`, `requested_order_edit/declined`, `orders/updated`, `app/uninstalled`, and mandatory GDPR topics.
- `tests/amendLogic.test.ts` & `tests/orderAmendment.test.ts`: Automated Vitest test suites.
- `PROJECT_STATUS.md`, `TESTING.md`, `README.md`, `APP_STORE_PREP.md`, `.env.example`.

### Modified
- `tsconfig.json`: Excluded `extensions` directory from root React TypeScript config (extension uses Preact JSX).
- `app/routes/app.tsx`: Updated embedded navigation for AMEND (`Dashboard`, `Requests`, `Billing`).
