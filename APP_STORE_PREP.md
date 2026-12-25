# AMEND — App Store Preparation & Market Validation

## 1. App Store Listing Draft
- **App Name:** AMEND — Post-Checkout Order Edits
- **Tagline:** Let customers request order item removals before fulfillment — you approve or decline in one click.
- **Target Merchant:** Apparel, footwear, accessories, made-to-order, and pre-order brands (300–10,000 orders/month, 2+ day fulfillment window).
- **Pricing:** $29/month with a 14-day free trial (configurable via environment variables).

## 2. Compliance & Review Checklist
- [x] **OAuth & Session Management:** `@shopify/shopify-app-react-router` + `PrismaSessionStorage`
- [x] **Mandatory Privacy Webhooks:** `customers/data_request`, `customers/redact`, `shop/redact` implemented in `app/routes/webhooks.*.tsx` and declared in `shopify.app.toml`.
- [x] **Minimal Data Storage:** Only Shopify GIDs, order numbers, line item snapshots, and audit history are stored; no customer emails, names, or addresses are persisted locally.
- [x] **Shopify Billing API:** Uses `appSubscriptionCreate` with `test` flag in non-production environments.
- [ ] **Support Contact & Legal URLs:** Add your production support email, Privacy Policy URL, and Terms of Service URL in the Shopify Partner Dashboard before submission.
- [ ] **Screenshots & Demo Video:** Capture screenshots of the Customer Account Order Status block and the Merchant Dashboard after running `shopify app dev` on a Development Store.

## 3. Commercial Differentiation
Existing post-checkout edit apps often:
1. Modify orders **without** merchant approval, causing warehouse/3PL sync conflicts when pick-lists are already generated.
2. Rely on brittle custom storefront scripts instead of Shopify's native `RequestedOrderEdit` lifecycle.

**AMEND** is built natively on Shopify's `2026-10` `RequestedOrderEdit` API, keeping ERP/WMS/fulfillment integrations aware of `REQUESTED` edits and requiring explicit merchant approval before any `OrderEdit` is committed.
