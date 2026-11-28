# ShelfSpace — Complete Project Guide

A learning guide to the whole codebase: what the product does, how it is built, why it is built that
way, and how to find your way around. Read it top to bottom once, then use it as a map.

> **One-sentence summary:** ShelfSpace is a multi-tenant SaaS for small online sellers to manage
> products, stock across several warehouses, sales orders, suppliers and purchase orders, with
> role-based access, Stripe subscription billing, a public read-only API, outbound webhooks, and
> reporting/forecasting.

**Contents**

1. [Product overview](#1-product-overview)
2. [Tech stack and why](#2-tech-stack-and-why)
3. [Repository map](#3-repository-map)
4. [Architecture](#4-architecture)
5. [Core concepts](#5-core-concepts) ← the most valuable section
6. [Data model](#6-data-model)
7. [Feature walkthroughs](#7-feature-walkthroughs)
8. [API reference](#8-api-reference)
9. [Frontend guide](#9-frontend-guide)
10. [Testing guide](#10-testing-guide)
11. [Run it locally](#11-run-it-locally)
12. [Configuration reference](#12-configuration-reference)
13. [Troubleshooting](#13-troubleshooting)
14. [Known limitations](#14-known-limitations)
15. [Exercises and extension ideas](#15-exercises-and-extension-ideas)
16. [Glossary](#16-glossary)

---

## 1. Product overview

**Who uses it:** small businesses that sell online (Etsy/Instagram-style shops) and need to know what
they have, where it is, what has been ordered, and what to reorder.

**Multi-tenant** means many businesses ("organizations") share one running application and one
database, but each only ever sees its own data. Signing up creates a new organization and makes you
its **owner**.

| Area | What you can do |
|---|---|
| Accounts | Sign up, log in, verify email, reset password, invite teammates |
| Products | CRUD, SKU uniqueness, low-stock thresholds, bulk CSV import, CSV export |
| Orders | Create orders (server computes totals and deducts stock), change status, export CSV |
| Inventory | Multiple locations (warehouses), per-location stock, manual adjustments, transfers with an *in transit* state |
| Purchasing | Suppliers, purchase orders (draft → sent → partially received → received), receiving adds stock, auto-suggested draft POs on low stock |
| Team & roles | `owner`, `admin`, `staff`, `accountant`; staff can be limited to one location or made view-only |
| Billing | Free plan (25 products) vs Pro; Stripe Checkout and webhooks |
| Reporting | Revenue dashboard, P&L by date range (CSV export), sell-through, days-of-stock, reorder forecast |
| Integrations | API keys + read-only public API; signed, retried outbound webhooks (`order.created`, `order.fulfilled`, `stock.low`) |
| Audit | Append-only log of important actions |

---

## 2. Tech stack and why

| Layer | Choice | Why it is here |
|---|---|---|
| Frontend | React 19 + TypeScript, Vite | Fast dev loop, typed UI |
| Data fetching | TanStack Query | Caching, loading/error states, optimistic updates |
| Routing | React Router 7 | Client-side routes |
| UI bits | Recharts (charts), cmdk (command palette), sonner (toasts), lucide-react (icons) | Small focused libraries |
| Backend | Node.js, Express 4, TypeScript | Simple, explicit REST API |
| ORM | Prisma 5 | Typed queries and migrations |
| Database | PostgreSQL 16 | Relational integrity (FKs, transactions, row locks) |
| Queue / realtime | Redis + BullMQ + ioredis (**optional**) | Durable background jobs; pub/sub for live events |
| Auth | Hand-rolled JWT + bcrypt | Learn the mechanics instead of hiding them behind a library |
| Payments | Stripe (Checkout, Billing, webhooks) | Subscription billing |
| Security middleware | helmet, cors, express-rate-limit, cookie-parser | Headers, CORS, brute-force protection |
| Tests | Vitest + Supertest (API), Playwright (browser) | Fast integration tests plus real-browser flows |
| Tooling | npm workspaces, Docker Compose, GitHub Actions | Monorepo, local infra, CI |

---

## 3. Repository map

```
ShelfSpace/
├── apps/
│   ├── api/                     Express + Prisma backend
│   │   └── src/
│   │       ├── index.ts         entry point: loads .env, starts the server (+ in-process worker)
│   │       ├── app.ts           builds the Express app: middleware order, route mounting
│   │       ├── db.ts            Prisma client + scopedPrisma (tenant isolation, soft deletes)
│   │       ├── worker.ts        background jobs: email, Stripe events, CSV import, low-stock, webhooks
│   │       ├── lib/             access.ts (location scoping), queue.ts, redis.ts, stripe.ts
│   │       ├── middleware/      tenant.ts (JWT auth), role.ts (RBAC), apiKey.ts (API-key auth)
│   │       ├── routes/          one file per resource (see §8)
│   │       ├── services/        audit.ts, email.ts, webhooks.ts
│   │       └── test/            Vitest + Supertest suites
│   └── web/                     React + Vite frontend
│       ├── src/pages/           one file per screen
│       ├── src/components/      layout, command palette, shared widgets
│       ├── src/lib/             api.ts (auth-aware fetch), http.ts (helpers), query keys
│       └── tests/               Playwright end-to-end specs
├── packages/shared-types/       shared TS interfaces
├── prisma/
│   ├── schema.prisma            the data model
│   ├── migrations/              SQL history (applied with `prisma migrate deploy`)
│   └── seed.ts                  demo data (wipes the DB — never run in production)
├── docs/                        this guide + DEPLOYMENT.md
├── docker-compose.yml           Postgres + Redis + API for local dev
├── render.yaml                  Render Blueprint (one-click deploy)
└── .github/workflows/ci.yml     lint + tests on every push/PR
```

---

## 4. Architecture

```
 Browser (React SPA)
    │  fetch  Authorization: Bearer <access JWT>      ┌───────────────┐
    │         Cookie: refreshToken (httpOnly)         │ Stripe        │
    ▼                                                 └──────▲───┬────┘
┌──────────────────────────────────────────────────┐   checkout│   │webhook events
│ Express API                                      │          │   ▼
│  helmet → (SPA/static) → rate limit → CORS →     │   POST /billing/webhook
│  body parsers → routers                          │
│                                                  │      ┌───────────────────┐
│  requireAuth ─► req.orgId + req.db (scoped)      │      │ Customer servers  │
│  requireApiKey ► same, for /public/v1            │◄─────│ (read via API key)│
│  requireRole / requireAnyRole                    │─────►│ signed webhooks   │
│                                                  │      └───────────────────┘
│  routes ──► scoped Prisma ──► PostgreSQL         │
│     │                                            │
│     └─ enqueueJob ─► BullMQ/Redis ─► worker      │   (no Redis? jobs run in-process)
└──────────────────────────────────────────────────┘
```

**Request lifecycle (e.g. `POST /orders`):** helmet adds security headers → rate limiter counts the
request → CORS → JSON body is parsed → `requireAuth` verifies the JWT and attaches `req.orgId` and a
tenant-scoped Prisma client `req.db` → the handler validates input, runs a database transaction →
side effects (webhooks, SSE, low-stock jobs) are fired *after* the transaction commits → JSON response.

**Single-origin deployment.** The API accepts every route both at the root (`/products`) and under an
`/api` prefix (`/api/products`). In production the API can also serve the built React app
(`SERVE_WEB=true`). One origin means the refresh-token cookie is first-party, there is no CORS
problem, and Stripe/webhook URLs are simple. Non-API `GET`s return `index.html`, so browser routes like
`/reports` reload correctly.

---

## 5. Core concepts

### 5.1 Multi-tenancy and `scopedPrisma` (`apps/api/src/db.ts`)

Every tenant table has an `org_id`. The danger in a multi-tenant app is forgetting
`where: { org_id }` once. ShelfSpace makes that **structurally impossible**:

```ts
const db = scopedPrisma(orgId);          // created by requireAuth / requireApiKey
await db.product.findMany();             // → WHERE org_id = <your org> is injected automatically
await db.product.create({ data: {...}}); // → org_id is forced (a forged org_id is overwritten)
```

How: a Prisma Client Extension (`$extends` → `$allOperations`) rewrites the arguments of every query.
Some models have no `org_id` of their own (`OrderItem`, `InventoryLevel`, `PurchaseOrderItem`); for those
the extension filters through the parent (`order.org_id`, `product.org_id`, `purchase_order.org_id`) and,
for by-id operations, pre-checks ownership and throws on a cross-tenant id. Filters are combined with
`AND: [...]` so a caller's own filter can never overwrite the tenant filter.

Tests prove it: log in as org A, try to read/update/delete org B's resources → 404, never leaked data
(`tenant.test.ts`, plus cross-tenant cases in nearly every suite).

### 5.2 Soft deletes

`Product` and `Order` have `deleted_at`. Deleting sets it; `scopedPrisma` automatically hides deleted
rows from reads (unless `includeDeleted: true`). This keeps historical orders intact. A *partial unique
index* on `(org_id, sku) WHERE deleted_at IS NULL` lets a SKU be reused after a product is deleted
(Prisma cannot express partial indexes, so it lives in a migration — see the comment in `schema.prisma`).

### 5.3 Authentication (`routes/auth.ts`, `middleware/tenant.ts`)

- **Passwords:** bcrypt, cost 12.
- **Access token:** JWT, 15 minutes, sent as `Authorization: Bearer …`. Contains `userId`, `orgId`, `role`.
- **Refresh token:** JWT, 7 days, stored in an **httpOnly** cookie (JavaScript cannot read it → XSS can't
  steal it). Each refresh token has a `jti` recorded in the `refresh_tokens` table so it can be
  **revoked** (logout) and **rotated** (a new one is issued on refresh).
- **Silent refresh:** `web/src/lib/api.ts` wraps `fetch`; on a 401 it calls `/auth/refresh` once (even if
  many requests fail at the same time) and retries.
- **Email verification / password reset:** single-use tokens signed with `JWT_SECRET + user.password_hash`.
  Changing the password therefore invalidates outstanding tokens automatically.
- **Anti-enumeration:** signup/reset responses are identical whether or not the email exists.
- **Rate limiting:** a stricter limiter on `/auth/*` plus a global limiter.

### 5.4 Roles and permissions (`middleware/role.ts`)

| Role | Weight | Intended use |
|---|---|---|
| owner | 3 | Everything, including billing, deleting products/users, audit log |
| admin | 2 | Manage suppliers, purchase orders, locations, team invites, integrations, reports |
| staff | 1 | Daily work: products, orders, stock adjustments/transfers, receiving |
| accountant | 0 | **Read-only**: dashboard, reports, audit log, lists |

- `requireRole(min)` — hierarchy check (`owner > admin > staff`). The role is **re-read from the database
  on every call**, so demoting someone takes effect immediately instead of when their JWT expires.
- `requireAnyRole([...])` — explicit allow-list for non-hierarchical cases (e.g. audit log = owner +
  accountant).
- Staff extras (`lib/access.ts`): a staff user can be tied to one `location_id` (only sees/fulfils orders
  at that warehouse) and can have `can_fulfill_orders = false` (view-only).

Permission matrix (✓ allowed):

| Capability | owner | admin | staff | accountant |
|---|:-:|:-:|:-:|:-:|
| View products/orders/stock/suppliers/POs | ✓ | ✓ | ✓ | ✓ |
| Create/update products, create orders | ✓ | ✓ | ✓ | ✗ |
| Adjust/transfer stock, receive POs | ✓ | ✓ | ✓ | ✗ |
| Create suppliers/POs/locations, invite users | ✓ | ✓ | ✗ | ✗ |
| API keys & webhooks | ✓ | ✓ | ✗ | ✗ |
| Reports & forecast | ✓ | ✓ | ✗ | ✓ |
| Audit log | ✓ | ✗ | ✗ | ✓ |
| Delete product/user, billing | ✓ | ✗ | ✗ | ✗ |

### 5.5 Never trust the client with money or stock

`POST /orders` accepts only `customer_name` and `items: [{product_id, qty}]`. The server loads the real
product prices, picks a location with enough stock, computes the total, and stores `unit_price` on each
line (so later price changes don't rewrite history). Client-sent totals are ignored.

### 5.6 Concurrency: how overselling is prevented

Two shoppers ordering the last unit at the same instant must not both succeed. Techniques used:

1. **Conditional atomic update** — `update({ where: { id, stock_qty: { gte: qty } }, data: { stock_qty: { decrement: qty } } })`.
   If another request already took the stock, the `where` no longer matches (Prisma error `P2025`) and the
   request fails cleanly. Used for orders and transfers.
2. **Transactions** — multi-step changes (decrement + create order + audit entry) commit or roll back together.
3. **Row locks** — `SELECT … FOR UPDATE` on the organization row serialises "check the plan limit, then
   insert a product", closing the time-of-check/time-of-use gap on the 25-product free cap.
4. **Locking the order row** (`SELECT … FOR UPDATE`) inside the transaction for cancel/delete, so two
   concurrent cancellations can't both restock the same items.

### 5.7 Idempotency keys

Clients may send `Idempotency-Key: <uuid>` on order creation and bulk import. The first request stores a
row in `idempotency_records` (primary key `(org_id, key)`); a retry with the same key returns the stored
response instead of creating a duplicate. This protects against double-clicks and network retries.

### 5.8 Audit log (`services/audit.ts`)

`createAuditEntry(tx, …)` writes an `audit_logs` row *inside the same transaction* as the change it
describes — either both happen or neither. Actions include `USER_INVITED`, `ORDER_CANCELLED`,
`STOCK_UPDATED`, `PO_RECEIVED`, `STOCK_TRANSFER_INITIATED`, … Visible to owners and accountants.

### 5.9 Background jobs (`lib/queue.ts`, `worker.ts`)

Slow or fallible work is moved off the request path: emails, Stripe webhook processing, CSV imports,
low-stock handling, outbound webhook delivery.

- **Redis configured** (`REDIS_URL`): jobs go to a BullMQ queue; the worker (started inside the API
  process) consumes them with retries/backoff. Redis pub/sub also powers live SSE events.
- **No Redis:** jobs run in-process (fire-and-forget with simple in-memory retry). Fine for demos and small
  deployments; not durable across restarts.
- **Tests:** jobs are processed synchronously so assertions can follow immediately.

### 5.10 Stripe billing (`routes/billing.ts`)

`POST /billing/create-checkout-session` → Stripe Checkout. Stripe then calls `POST /billing/webhook`
(raw body, **signature verified**). Handled events: `checkout.session.completed` (→ plan `pro`),
`invoice.paid` (→ active), `invoice.payment_failed` (→ `past_due`, shows a banner),
`customer.subscription.deleted` (→ back to `free`). The free-plan cap is enforced **on the server**.
Downgrade policy: existing products are kept; only *new* products are blocked above the cap.
Without Stripe keys the app still boots and billing replies `503 Billing is not configured`.

### 5.11 Outbound webhooks (`services/webhooks.ts`)

Admins register an HTTPS URL and choose events. When something happens, a `webhook_deliveries` row is
created and a job delivers it:

- Body: `{ id, event, created_at, data }`.
- Headers: `X-ShelfSpace-Event`, `X-ShelfSpace-Delivery`, and
  `X-ShelfSpace-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">` using the endpoint's secret.
- Failures are retried (up to 5 attempts, exponential backoff); each attempt updates the delivery row.
- Safety: 10-second timeout, no redirects followed, and in production only public `https` URLs are accepted
  (basic SSRF protection). The secret is shown once at creation.

Verifying a signature on the receiving side (Node):

```js
const [t, v1] = header.split(',').map(p => p.split('=')[1]);
const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
const ok = crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(expected));
// also reject if |now - t| is too large, to stop replays
```

### 5.12 API keys and the public API (`middleware/apiKey.ts`, `routes/public.ts`)

For server-to-server use. Keys look like `ss_live_<48 hex>`; only a **SHA-256 hash** is stored (a database
leak doesn't leak working keys) and the plaintext is displayed once. They are separate from user JWTs
and cannot reach management routes. The public API is read-only:
`GET /public/v1/products | products/:id | orders | orders/:id | inventory`, rate-limited per key.

### 5.13 Reporting and forecasting (`routes/reports.ts`)

For each product over a sales window (default 30 days; cancelled orders excluded):

```
avg_daily_sales   = units_sold / window_days
sell_through_rate = units_sold / (units_sold + stock_on_hand)
days_of_stock     = stock_on_hand / avg_daily_sales          (null if nothing sold)
reorder_point     = ceil(avg_daily_sales × (lead_time_days + safety_days))
needs_reorder     = avg_daily_sales > 0  AND  stock_on_hand ≤ reorder_point
suggested_qty     = ceil(avg_daily_sales × (lead + safety + cover_days)) − stock_on_hand
```

The **P&L** report (`/reports/pnl`) returns revenue, fulfilled revenue, cancelled value, order counts,
average order value, purchases received, and an *estimated margin* (revenue − PO value received in range).
ShelfSpace does not store a per-unit cost, so this is a cash-basis estimate, not accounting COGS — the
response says so in `notes`. CSV export neutralises spreadsheet formula injection (cells starting with
`= + - @` are prefixed).

### 5.14 Live events (SSE)

`GET /events` keeps an HTTP connection open and streams `data: {...}` messages for your organization
(low stock, order status changes, import progress) using Redis pub/sub. Without Redis it just
acknowledges and closes.

---

## 6. Data model

(`prisma/schema.prisma`; every tenant table is indexed on `org_id`.)

```
Organization ─┬─< User ─< RefreshToken
              ├─< Product ─< InventoryLevel >─ Location
              │       └──── (optional) Supplier
              ├─< Order ─< OrderItem >─ Product / Location
              ├─< Supplier ─< PurchaseOrder ─< PurchaseOrderItem >─ Product / Location
              ├─< InventoryTransfer (product, from_location, to_location, qty, status)
              ├─< AuditLog
              ├─< IdempotencyRecord  (PK: org_id + key)
              ├─< ApiKey
              └─< WebhookEndpoint ─< WebhookDelivery
```

| Table | Notes |
|---|---|
| `organizations` | `plan` (free/pro), `subscription_status`, `stripe_customer_id` |
| `users` | `role`, `email_verified`, optional `location_id`, `can_fulfill_orders` |
| `products` | `price` in **cents**, `deleted_at`, optional `supplier_id`, full-text `search_vector` |
| `inventory_levels` | **stock lives here**, one row per (product, location), plus `low_stock_threshold` |
| `orders` / `order_items` | `total` in cents; each line records the `location_id` it was fulfilled from and the `unit_price` at order time |
| `inventory_transfers` | status `in_transit` → `completed` or `cancelled` |
| `purchase_orders` / `_items` | status `draft` → `sent` → `partially_received` → `received`; per-line `qty_ordered`/`qty_received` |
| `api_keys` | `key_hash` (SHA-256), `key_prefix` for display, `scopes`, `revoked_at` |
| `webhook_endpoints` / `webhook_deliveries` | secret, subscribed events, per-attempt delivery history |

Money is always an integer number of cents, never a float.

---

## 7. Feature walkthroughs

### 7.1 An order's journey

1. Staff submits `{ customer_name, items: [{product_id, qty}] }`.
2. `requireAuth` → tenant-scoped client. Accountant? → 403. View-only staff? → 403.
3. In one transaction, for each line: load the product → find a location with `stock_qty ≥ qty`
   (largest stock first; staff scoped to a location only look there) → conditional atomic decrement →
   record `location_id` and `unit_price`.
4. Compute the total server-side; create the order and items; store the idempotency response if a key was sent.
5. *After* commit: enqueue `lowStockAlert` for any level at/below its threshold; emit the `order.created`
   webhook.
6. `lowStockAlert` job: log notifications for owners/admins, **auto-create a draft purchase order** if the
   product has a supplier and no open PO exists, push an SSE event, emit the `stock.low` webhook.
7. Later `PATCH /orders/:id/status`: `pending → fulfilled` (emits `order.fulfilled`), or `→ cancelled`
   (restocks every line in the same transaction and writes an audit entry). A fulfilled order cannot go back to pending.

### 7.2 Stock transfer

`POST /inventory/transfer` decrements the source (conditional, atomic) and creates an `in_transit`
transfer. `…/receive` credits the destination and marks it `completed`; `…/cancel` returns stock to the
source. Stock "in the truck" is therefore in neither warehouse, which is exactly what in-transit means.

### 7.3 Purchase order

Create draft (admin) → send (admin) → receive (staff+): each receive call sends deltas
`[{ id: <po-item-id>, qty_received: n }]`, capped at what is still outstanding. Inventory is
`upsert`ed at the line's location; the PO becomes `partially_received` until every line is complete.

### 7.4 Bulk CSV import

`POST /products/bulk` (≤ 1000 rows) validates the file for duplicate SKUs, then enqueues a job and
returns **202**. The job inserts valid rows individually, skips duplicates and rows beyond the free-plan
cap, and reports `created_count`, `failed_count`, and `failed_rows: [{ row, sku, reason }]` — one bad row
never rolls back the rest.

---

## 8. API reference

Base URL: `/api` (or root in local dev). All JSON. Auth = `Authorization: Bearer <access token>` unless noted.

| Method & path | Min role | Purpose |
|---|---|---|
| `GET /health` | none | Liveness probe |
| `POST /auth/signup` · `login` · `refresh` · `logout` | none | Account lifecycle |
| `POST /auth/verify-email` · `request-reset` · `reset-password` · `accept-invite` | none | Token-based flows |
| `GET /auth/me` | any | Current user |
| `GET/POST /products`, `GET/PUT /products/:id` | read: any · write: staff | Products |
| `DELETE /products/:id` | owner | Soft delete |
| `POST /products/bulk`, `GET /products/export` | staff / any | CSV import / export |
| `GET/POST /orders`, `GET /orders/:id`, `GET /orders/export` | read: any · create: staff | Orders |
| `PATCH /orders/:id/status`, `DELETE /orders/:id` | staff | Status / soft delete |
| `GET/POST /locations` | read: any · create: admin | Warehouses |
| `GET /inventory/:productId`, `GET /inventory/transfers` | any | Stock views |
| `POST /inventory/adjust` · `transfer` · `transfers/:id/receive` · `…/cancel` | staff | Stock operations |
| `GET/POST/PUT/DELETE /suppliers` | read: any · write: admin | Suppliers |
| `GET /purchase-orders[/:id]` | any | Purchase orders |
| `POST /purchase-orders` · `/:id/send` | admin | Create / send |
| `POST /purchase-orders/:id/receive` | staff | Receive stock |
| `GET /dashboard/metrics` | any | Revenue, low stock, plan, daily revenue |
| `GET /reports/forecast`, `GET /reports/pnl[?format=csv]` | owner/admin/accountant | Reporting |
| `GET /audit-logs` | owner/accountant | Audit trail (paginated) |
| `GET /users`, `POST /users/invite`, `PATCH /users/:id`, `DELETE /users/:id` | list: any · invite/edit: admin · delete: owner | Team |
| `POST /billing/create-checkout-session`, `GET /billing/subscription` | owner | Billing |
| `POST /billing/webhook` | Stripe signature | Stripe events |
| `GET/POST/DELETE /api-keys` | admin | Manage API keys |
| `GET/POST/PATCH/DELETE /webhooks`, `GET /webhooks/:id/deliveries`, `POST /webhooks/:id/test`, `GET /webhooks/events` | admin | Manage outbound webhooks |
| `GET /public/v1/products` · `orders` · `inventory` (+ `/:id`) | API key (`read`) | Public read-only API |
| `GET /events` | any | Server-sent events stream |

Try the public API:

```bash
curl -H "Authorization: Bearer ss_live_xxxxxxxx" https://YOUR-APP/api/public/v1/products?limit=10
```

---

## 9. Frontend guide

| Route | File | Purpose |
|---|---|---|
| `/login`, `/signup` (`?invite=` joins a team), `/verify-email`, `/forgot-password`, `/reset-password` | `pages/*` | Public auth screens |
| `/dashboard` | `Dashboard.tsx` | Revenue chart, low-stock list, subscription banner |
| `/products` | `Products.tsx` | Table, search/sort, inline stock edit, CSV import/export |
| `/orders` | `Orders.tsx` | Create orders, status workflow, CSV export |
| `/inventory` | `Inventory.tsx` | Locations, stock grid, adjustments, transfers |
| `/purchasing` | `Purchasing.tsx` | Suppliers and purchase orders |
| `/reports` | `Reports.tsx` | P&L, daily revenue, reorder forecast, CSV export |
| `/integrations` | `Integrations.tsx` | API keys and webhooks (+ delivery log) |
| `/settings` | `Settings.tsx` | Team, invites, audit log, plan, theme |

Patterns worth studying:

- `lib/api.ts` — the only place that knows about access tokens, refreshing and `credentials: 'include'`.
- `lib/http.ts` — `getJson` / `sendJson` / `downloadFile` turn error responses into thrown `Error`s so
  TanStack Query surfaces them.
- Pages use `useQuery` for reads and `useMutation` + `invalidateQueries` for writes. `Products.tsx` also
  shows an **optimistic update** with rollback.
- `components/AppLayout.tsx` — the shell: sidebar nav (a single `NAV_ITEMS` array), session check, `⌘K`
  command palette.
- `VITE_API_URL` selects the API base: `http://localhost:3000` in dev, `/api` in production builds
  (`apps/web/.env.production`).

---

## 10. Testing guide

**API (Vitest + Supertest)** — `apps/api/src/test/`, run against a real Postgres database:

| File | What it proves |
|---|---|
| `auth.test.ts` | signup, login, refresh, expiry, verification, reset |
| `tenant.test.ts` | cross-tenant isolation at the Prisma-extension level |
| `crud.test.ts`, `products.test.ts` | product/order rules, server-side totals, stock limits |
| `roles.test.ts`, `granular-roles-and-location-scoping.test.ts` | RBAC, invites, accountant, location scoping |
| `suppliers-and-purchase-orders.test.ts` | PO lifecycle and stock increments |
| `inventory-transfers.test.ts` | atomic transfers, concurrency, in-transit |
| `bulk-csv-and-audit.test.ts` | partial imports, audit trail |
| `billing.test.ts` | Stripe webhook → plan/status changes, free cap |
| `dashboard.test.ts`, `events.test.ts` | metrics, SSE |
| `public-api-webhooks-reports.test.ts` | API keys, signed webhook delivery/retry state, forecasting math on seeded history, P&L, CSV, accountant read-only |

Key testing ideas to notice: tests **seed known history** (e.g. "60 units sold in 30 days, 10 on hand ⇒ 5 days
of stock") so formulas are verified against hand-computed values; the Stripe SDK and `fetch` are
mocked; jobs run synchronously under `NODE_ENV=test`.

**Browser (Playwright)** — `apps/web/tests/`: `e2e.spec.ts` (signup → product → order → dashboard →
upgrade redirect), `past_due_banner.spec.ts`, and `new_modules.spec.ts` (inventory transfer, purchase
order lifecycle, reports, API key + webhook creation).

```bash
npm test -w apps/api                       # all API tests (sequential: they share one database)
npx vitest run src/test/tenant.test.ts     # one file (run from apps/api)
cd apps/web && npx playwright test         # browser tests (starts API + web dev servers itself)
```

> The API tests wipe tables (`deleteMany`) — point `DATABASE_URL` at a development database, never production.

---

## 11. Run it locally

```bash
git clone https://github.com/Sairaj-creator/ShelfSpace.git && cd ShelfSpace
npm install
cp .env.example .env            # then edit DATABASE_URL / JWT_SECRET
docker compose up -d postgres redis      # or use your own Postgres (+ optional Redis)
npx prisma migrate deploy       # create tables
npx prisma db seed              # optional demo data (owner@artisan.com / password123)
npm run dev                     # API :3000 + web :5173
```

Open http://localhost:5173. With no `RESEND_API_KEY`, verification emails are **printed in the API
console** (the link is in the log); set `AUTO_VERIFY_EMAIL=true` to skip verification locally.

Everything in Docker: `docker compose up` (Postgres + Redis + API). Stripe locally:
`stripe listen --forward-to localhost:3000/billing/webhook` and put the printed `whsec_…` in `.env`.

---

## 12. Configuration reference

| Variable | Required | Meaning |
|---|---|---|
| `DATABASE_URL` | ✓ | Postgres connection string |
| `JWT_SECRET` | ✓ | Signs all tokens — long and random in production |
| `PORT` | | Default 3000 |
| `REDIS_URL` | | Enables BullMQ queue + SSE pub/sub; absent ⇒ in-process jobs |
| `SERVE_WEB` | | `true` ⇒ API also serves the built React app |
| `FRONTEND_URL` | | CORS origin for a separately hosted frontend |
| `APP_URL` | | Public app URL used in email links |
| `AUTO_VERIFY_EMAIL` | | `true` ⇒ skip email confirmation (demos) |
| `RESEND_API_KEY`, `EMAIL_FROM` | | Real email delivery via Resend |
| `TRUST_PROXY` | | Proxy hops in front of the API (default 1 in production) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRO_PRICE_ID` | | Billing |

---

## 13. Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Vitest reports **"No test suite found"** for every file | A stale generated Prisma client. Run `npx prisma generate` and retry. |
| `P2021`/"table does not exist" | Run `npx prisma migrate deploy` |
| Can't log in after signup | Email not verified: click the link from the API log/email, or set `AUTO_VERIFY_EMAIL=true` |
| `429 Too Many Requests` locally | Rate limiter; wait, or restart the API |
| Webhook shows `pending` with attempts | The endpoint failed; it is retried with backoff (see `last_error`) |
| Order fails "Insufficient stock at any single location" | Orders are fulfilled from **one** location per line; consolidate stock with a transfer |
| Billing says "not configured" | Set the three `STRIPE_*` variables |
| `oxlint` can't load a native binding | Reinstall web dependencies for your platform (`npm install` in `apps/web`) |

---

## 14. Known limitations

Honest notes — good topics for "what would you improve":

- **Email is unique across the whole system** (`users.email @unique`), so one address cannot belong to
  two organizations (a per-organization unique constraint was an original goal).
- **P&L is cash-basis** — no per-unit cost, so margin = revenue − purchases received.
- **Public API is read-only**; order creation by API key is not implemented.
- **In-process job fallback is not durable** (use Redis in production for guaranteed delivery/retries).
- Webhook SSRF protection is hostname-based; it does not resolve DNS to block hostnames that point at
  private IPs.
- Free Render Postgres expires after 30 days (see `docs/DEPLOYMENT.md`).

---

## 15. Exercises and extension ideas

1. **Trace a request:** put a breakpoint in `routes/orders.ts` `POST /` and follow an order from the browser
   to the database. Which queries ran? Which ones were rewritten by `scopedPrisma`?
2. **Break tenant isolation on purpose:** remove the `AND` filter in `db.ts` for `OrderItem`, run
   `tenant.test.ts`, and see which tests catch it.
3. **Add a role:** introduce `viewer` — what must change in `Role`, `ROLE_WEIGHT`, the migration, the
   invite whitelist, and the UI?
4. **Per-organization email uniqueness:** change `User.email` to `@@unique([org_id, email])`; what
   breaks in login (hint: login looks users up by email alone)?
5. **Order creation via API key:** extract the order-creation transaction into a service and expose
   `POST /public/v1/orders` with a `write` scope.
6. **Cost price & real COGS:** add `cost` to `Product`, snapshot it onto `OrderItem`, and upgrade the P&L.
7. **Webhook replay:** add `POST /webhooks/deliveries/:id/redeliver`.
8. **Rate-limit by plan:** make the public API limit depend on `organization.plan`.

---

## 16. Glossary

- **Tenant / organization** — one customer business; all its rows share an `org_id`.
- **SKU** — stock-keeping unit; the seller's unique code for a product.
- **PO (purchase order)** — a request to a supplier to deliver stock.
- **In transit** — stock that left one location but has not arrived at another.
- **Idempotency** — repeating a request has the same effect as sending it once.
- **TOCTOU** — time-of-check/time-of-use race (checking a condition, then acting after it changed).
- **RBAC** — role-based access control.
- **SSE** — server-sent events, one-way streaming from server to browser over HTTP.
- **HMAC** — keyed hash used to prove a message came from someone holding the secret.
- **SSRF** — tricking a server into calling internal addresses; why webhook URLs are validated.
- **Sell-through rate** — share of available units that actually sold.
- **Reorder point** — stock level at which you should reorder to avoid running out during lead time.
