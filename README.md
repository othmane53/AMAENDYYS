# AMEND — Post-Checkout Order Amendment App for Shopify

AMEND enables customers to request changes (item removal / quantity reduction) to unfulfilled orders directly from their Shopify Customer Account Order Status page, while giving merchants full control to review, approve, or decline each request in Shopify Admin.

## Prerequisites
- Node.js `>= 22.20.0`
- Shopify Partner account & Development Store (with Customer Accounts enabled)
- Shopify CLI (`npm run shopify`)

## Setup

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure environment variables:**
   Copy `.env.example` to `.env` and fill in your Shopify App credentials (or link via Shopify CLI):
   ```bash
   cp .env.example .env
   ```

3. **Initialize database:**
   ```bash
   npx prisma generate
   npx prisma db push
   ```

4. **Link to your Shopify Partner app:**
   ```bash
   npm run config:link
   ```

## Development Commands

- **Start local dev server & tunnel:** `npm run dev`
- **Typecheck:** `npm run typecheck`
- **Run automated tests:** `npx vitest run`
- **Build for production:** `npm run build`
- **Deploy app & extension:** `npm run deploy`

## Production Deployment

1. Switch `datasource db` provider in `prisma/schema.prisma` from `"sqlite"` to `"postgresql"` and set `DATABASE_URL` in your production environment.
2. Run `npm run setup` (`prisma generate && prisma migrate deploy`).
3. Set `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_APP_URL`, and `SCOPES` in your hosting environment.
4. Start the server with `npm run start`.
