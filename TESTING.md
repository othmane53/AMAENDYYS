# AMEND — Testing Strategy & Verification Report

## 1. Automated Test Suite (Vitest)

Run all automated tests with:
```bash
npx vitest run
```

### Customer Extension Logic (`tests/amendLogic.test.ts`)
| Test Case | Expected Result | Status |
|---|---|---|
| Quantity clamping (`clampRemovalQuantity`) | Clamps within `[1, eligibleQuantity]`, returns `0` if `eligibleQuantity <= 0` | Covered |
| Selection toggling & removal (`setSelectionQuantity`, `removeSelectionItem`) | Adds, updates, and removes line items cleanly | Covered |
| Empty submission validation (`validateSelection`) | Rejects empty selection with clear error message | Covered |
| Exceeding eligible quantity | Rejects quantity `> eligibleQuantity` | Covered |
| Ineligible line item ID | Rejects unknown/ineligible line items | Covered |
| Valid multi-item selection | Returns valid `removals` array for `orderRequestEdit` | Covered |

### Merchant Approval, Decline & Webhook Reliability (`tests/orderAmendment.test.ts`)
| Test Case | Expected Result | Status |
|---|---|---|
| Approve valid pending request | Executes `orderEditBegin` -> `orderEditSetQuantity` -> `orderEditCommit` -> `requestedOrderEditResolve`, sets `APPROVED`, logs `RequestHistory` | Covered |
| Duplicate approval attempt | Concurrency lock rejects second attempt with `CONFLICT` | Covered |
| `orderEditSetQuantity` returns `userErrors` | Aborts before `orderEditCommit` (no partial edit committed), marks `FAILED` | Covered |
| Decline pending request with reason | Calls `requestedOrderEditDecline`, sets `DECLINED`, stores reason & `RequestHistory` | Covered |
| Duplicate webhook delivery (`X-Shopify-Webhook-Id`) | Second delivery with same ID is deduplicated (`duplicate: true`) | Covered |

---

## 2. Manual Integration Tests (Shopify Development Store)

> **Status:** `NOT VERIFIED` (Requires Shopify Partner CLI authentication, linked app Client ID, and a Development Store with Customer Accounts enabled).

### Procedure to Verify Live on a Development Store
1. Link the app: `npm run config:link`
2. Start dev server: `npm run dev`
3. Install the app on your Development Store and place a test order (unfulfilled, qty >= 2).
4. **Customer Flow:**
   - Sign in to Customer Accounts -> open the test order -> verify **Amend your order** block renders.
   - Select an item, set removal quantity <= eligible quantity, review, and submit.
   - Verify Shopify creates a `RequestedOrderEdit` (`REQUESTED`) and shows confirmation.
5. **Merchant Approval Flow:**
   - Open AMEND in Shopify Admin -> verify pending request appears on Dashboard & `/app/requests`.
   - Open request details -> click **Approve request** -> confirm.
   - Verify Shopify order is edited, financial/refund totals are updated by Shopify, and status becomes `APPROVED`.
6. **Merchant Decline Flow:**
   - Submit another request -> open in AMEND -> click **Decline request** -> enter reason -> confirm.
   - Verify status becomes `DECLINED` in both AMEND and Customer Account Order Status page.
7. **Edge Cases to Verify Manually:**
   - Fulfill an order before approving -> verify AMEND blocks approval and surfaces Shopify's `merchantEditableErrors`.
   - Cancel an order -> verify AMEND shows cancellation banner and prevents approval.
   - Billing flow -> open `/app/billing` -> click **Start 14-day free trial** -> verify Shopify test charge approval screen appears.
