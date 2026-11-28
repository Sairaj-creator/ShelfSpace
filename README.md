# 📦 ShelfSpace

> **Multi-tenant inventory, order and purchasing platform for small online sellers**

![Node.js](https://img.shields.io/badge/Node.js-v20%2B-green?logo=nodedotjs)
![TypeScript](https://img.shields.io/badge/TypeScript-5-blue?logo=typescript)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react)
![Express](https://img.shields.io/badge/Express-4-000000?logo=express)
![Prisma](https://img.shields.io/badge/Prisma-5.22-2D3748?logo=prisma)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql)
![Tests](https://img.shields.io/badge/API_tests-125_passing-success?logo=vitest)
![License](https://img.shields.io/badge/License-MIT-purple)

---

## 🚀 Overview

ShelfSpace lets a small business track **products, stock across multiple warehouses, sales orders,
suppliers and purchase orders**, with team roles, Stripe subscription billing, a public API, outbound
webhooks and reporting. Every business is an isolated tenant: the data layer enforces `org_id` scoping
on every query so one customer can never see another's data.

📚 **New to the codebase?** Start with the [Project Guide](docs/PROJECT_GUIDE.md).
🚢 **Deploying?** See [Deployment](docs/DEPLOYMENT.md) (one-click Render Blueprint included).

---

## ✨ Features

| Area | Highlights |
|---|---|
| 🔒 **Multi-tenancy** | `scopedPrisma(orgId)` injects tenant filters on every query; cross-tenant access tests in every suite |
| 🔑 **Auth** | JWT access tokens (15 min) + rotating httpOnly refresh cookies (7 d), email verification, password reset, team invites |
| 🛡️ **Roles** | `owner`, `admin`, `staff`, `accountant` (read-only); staff can be limited to one location or made view-only |
| 📦 **Products & orders** | CRUD, soft deletes, SKU rules, server-side totals, bulk CSV import (per-row results), CSV export, idempotency keys |
| 🏭 **Inventory** | Multiple locations, per-location stock, adjustments, atomic transfers with an *in transit* state |
| 🧾 **Purchasing** | Suppliers, purchase orders (draft → sent → partially received → received), auto-suggested draft POs on low stock |
| 📊 **Reporting** | Revenue dashboard, P&L by date range (+CSV), sell-through, days-of-stock, reorder-point forecasting |
| 🔌 **Integrations** | API keys + read-only public API (`/public/v1`); HMAC-signed, retried outbound webhooks (`order.created`, `order.fulfilled`, `stock.low`) |
| 💳 **Billing** | Stripe Checkout + signature-verified webhooks; free plan capped at 25 products, enforced server-side |
| 🧾 **Audit & realtime** | Transactional audit log; live updates over server-sent events |
| ⚡ **Ops** | Rate limiting, helmet, BullMQ background jobs (Redis optional), Docker Compose, GitHub Actions CI |

---

## 🏗️ Repository layout

```text
ShelfSpace/
├── apps/
│   ├── api/             Express + Prisma API, background worker, Vitest suites
│   └── web/             React + Vite SPA, Playwright specs
├── packages/shared-types/
├── prisma/              schema.prisma, migrations/, seed.ts
├── docs/                PROJECT_GUIDE.md, DEPLOYMENT.md
├── docker-compose.yml   Postgres + Redis + API for local dev
├── render.yaml          Render Blueprint (API + web + Postgres + Redis)
└── .github/workflows/   CI
```

---

## 🛠️ Quick start

**Prerequisites:** Node.js 20.19+ (22 recommended), npm 9+, PostgreSQL 15+ (or Docker). Redis is optional.

```bash
git clone https://github.com/Sairaj-creator/ShelfSpace.git
cd ShelfSpace
npm install
cp .env.example .env            # edit DATABASE_URL and JWT_SECRET
docker compose up -d postgres redis   # skip if you already have Postgres
npx prisma migrate deploy       # create the tables
npx prisma db seed              # optional demo data: owner@artisan.com / password123
npm run dev                     # API http://localhost:3000, web http://localhost:5173
```

Without an email provider configured, verification links are printed in the API console; set
`AUTO_VERIFY_EMAIL=true` in `.env` to skip verification while developing. All variables are documented
in [`.env.example`](.env.example) and the [Project Guide](docs/PROJECT_GUIDE.md#12-configuration-reference).

---

## 🧪 Tests

```bash
npm test -w apps/api               # 125 Vitest + Supertest integration tests (uses your DATABASE_URL — dev DB only!)
cd apps/web && npx playwright test # end-to-end browser tests (starts both dev servers)
```

> If Vitest reports "No test suite found" for every file, run `npx prisma generate` and retry.

---

## 🚢 Deploy

Push to GitHub, then in Render choose **New → Blueprint** and select this repo — `render.yaml` provisions
the web service (API + built web app), Postgres and Redis. Details, environment variables, Stripe/email
setup and a Vercel variant are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

---

## 📜 License

Distributed under the **MIT License**.
