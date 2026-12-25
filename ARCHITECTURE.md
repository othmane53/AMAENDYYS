# AMEND — Architecture Documentation

## 1. Overview

**AMEND** is a Shopify embedded application that enables customers to request post-checkout order modifications (removing unfulfilled line items or reducing quantities) via a Customer Account UI Extension, while giving merchants full control to review, approve, or decline those requests inside the Shopify Admin.

AMEND is built on Shopify's official **2026-10** API surface, leveraging Shopify's native `RequestedOrderEdit` resource in both the Customer Account API and GraphQL Admin API.

---

## 2. Technology Stack

- **Framework:** React Router v7 (`@shopify/shopify-app-react-router`)
- **Language:** TypeScript (strict)
- **Runtime:** Node.js 22+
- **Merchant UI:** Shopify App Bridge v4 + Polaris Web Components (`<s-page>`, `<s-section>`, `<s-table>`, etc.)
- **Customer UI:** Shopify Customer Account UI Extension (`@shopify/ui-extensions/preact`, Preact + Polaris Web Components)
- **Database & ORM:** Prisma ORM (SQLite for local development, PostgreSQL-compatible schema for production)
- **Shopify API Version:** `2026-10` (`ApiVersion.October26`)
- **Testing:** Vitest

---

## 3. Shopify Integrations

### 3.1 API Scopes (`shopify.app.toml`)
- `read_orders`, `write_orders` — Query orders, `RequestedOrderEdit` objects, and resolve/decline requests.
- `read_order_edits`, `write_order_edits` — Execute `orderEditBegin`, `orderEditSetQuantity`, and `orderEditCommit` upon merchant approval.
- `customer_read_orders`, `customer_write_orders` — Customer Account UI Extension access to read order details and submit `orderRequestEdit` mutations.

### 3.2 Customer Account UI Extension
- **Target:** `customer-account.order-status.block.render`
- **Placement:** Order Status Page inside Customer Accounts (Note: `customer-account.order-status.block.render` renders on the Order Status page, not the Checkout Thank You page).
- **Workflow:**
  1. Queries the Customer Account API (`order` query) for order details, fulfillment status, and unfulfilled/editable line items + existing `requestedOrderEdits`.
  2. Allows the customer to select eligible line items and quantities to remove (strictly bounded by editable quantity).
  3. Previews the financial impact (when supported) and requires customer confirmation that the order will not change until the merchant reviews the request.
  4. Submits the request via the Customer Account API `orderRequestEdit` mutation with `@idempotent` key protection.

### 3.3 Merchant Embedded Application
- **Dashboard (`/app`):** Displays pending, approved, and declined request counts, requests requiring attention, and recent activity.
- **Requests List (`/app/requests`):** Filterable by status (`All`, `Pending`, `Approved`, `Declined`, `Failed`) and searchable by order number.
- **Request Detail (`/app/requests/$id`):** Displays original order details, customer request, items requested for removal, current order state, fulfillment restrictions, audit history, and **Approve** / **Decline** actions with confirmation modals.
- **Billing (`/app/billing`):** Manages the configurable $29/month plan with 14-day free trial via Shopify's App Billing API (`appSubscriptionCreate`).

### 3.4 Critical Order Edit Approval & Decline Workflow
1. **Concurrency Lock:** Atomically acquires a `PROCESSING` lock on `OrderChangeRequest` in Prisma (`processingState: 'IDLE' -> 'PROCESSING'`).
2. **Authoritative Verification:** Queries Shopify Admin GraphQL API for the `RequestedOrderEdit` and `Order`:
   - Verifies `RequestedOrderEdit.status === 'REQUESTED'`.
   - Verifies order is not canceled (`cancelledAt === null`) and `merchantEditable === true`.
   - Matches line items by Shopify `LineItem` GID (never by title) and verifies `requestedQuantity <= editableQuantity`.
3. **Order Edit Execution:**
   - Calls `orderEditBegin(id: orderId)` to create a `CalculatedOrder`.
   - Calls `orderEditSetQuantity` for each requested line item removal (`newQuantity = currentQuantity - requestedQuantity`).
   - If any `userErrors` occur, aborts without calling `orderEditCommit` (preventing partial/incomplete edits).
   - Calls `orderEditCommit(id: calculatedOrderId, notifyCustomer: true, staffNote: ...)`. Shopify computes all authoritative taxes, discounts, and refunds.
4. **Request Resolution:**
   - Calls `requestedOrderEditResolve` to mark the `RequestedOrderEdit` as resolved in Shopify.
5. **Decline Flow:**
   - Acquires concurrency lock, verifies `REQUESTED` status, calls `requestedOrderEditDecline` in Shopify, records decline reason and `RequestHistory` audit entry.

---

## 4. Database Architecture (`prisma/schema.prisma`)

- `Session`: Shopify OAuth & session storage (`PrismaSessionStorage`).
- `Shop`: Multi-tenant shop registry (`shopDomain`, installation status).
- `OrderChangeRequest`: Tracks each buyer request per shop (`@@unique([shopId, shopifyRequestedEditId])`, `status`, `processingState`, error tracking).
- `RequestedItem`: Line item snapshots & quantities (`@@unique([requestId, shopifyLineItemId])`).
- `RequestHistory`: Immutable audit trail of status transitions, actor types (`CUSTOMER`, `MERCHANT`, `SYSTEM`, `WEBHOOK`), reasons, and errors.
- `WebhookEvent`: Idempotency log keyed by `(shopDomain, webhookId)` to prevent duplicate webhook processing.
- `AppSubscription`: Tracks merchant billing state and trial periods.

---

## 5. Webhooks & Reliability

Subscribed topics (`2026-10`):
- `requested_order_edit/created` — Syncs new buyer requests into the local database.
- `requested_order_edit/resolved` — Reconciles externally resolved requests.
- `requested_order_edit/declined` — Reconciles externally declined requests.
- `orders/updated` — Reconciles order cancellations or fulfillment changes against pending requests.
- `app/uninstalled` — Marks shop uninstalled and cleans up sessions.
- `app/scopes_update` — Updates session scopes.
- Mandatory GDPR compliance webhooks: `customers/data_request`, `customers/redact`, `shop/redact`.

All webhook routes use `authenticate.webhook(request)` for HMAC verification, record `X-Shopify-Webhook-Id` in `WebhookEvent` for idempotency, and re-read authoritative Shopify state rather than blindly trusting webhook payloads.

---

## 6. Security

- Shopify OAuth + App Bridge session token verification on every `/app/*` loader and action.
- Shop-level data isolation: every database query filters by `shopId` / `session.shop` derived from the verified Shopify session.
- Server-side input validation on all actions.
- No sensitive customer PII stored unnecessarily; no secrets committed to Git.
