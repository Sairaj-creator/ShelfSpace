# Deploying ShelfSpace

ShelfSpace deploys as **one web service** (the Express API, which also serves the built React app) plus
**Postgres** and, optionally, **Redis**. The repository ships a Render Blueprint (`render.yaml`) that
creates all three. A Vercel option for the frontend is described at the end.

> I cannot sign in to your Render/Vercel/GitHub accounts, so the final "connect the repo and click
> deploy" steps are yours. Everything else is prepared and was verified locally (see
> [What was verified](#what-was-verified)).

---

## Option A — Render (recommended, ~10 minutes)

### 1. Push the code to GitHub

The project already points at `https://github.com/Sairaj-creator/ShelfSpace`. Commit and push your
latest changes to `main`.

### 2. Create the Blueprint

1. Sign in at <https://dashboard.render.com> → **New → Blueprint**.
2. Connect the GitHub repository and select the branch (`main`).
3. Render reads `render.yaml` and proposes: a **web service** (`shelfspace`), a **Postgres** database
   (`shelfspace-db`) and a **Key Value** (Redis) instance (`shelfspace-redis`).
4. Fill in the prompted variables (all optional for a demo — see the table below) and click **Apply**.

The build runs `npm ci --include=dev`, `prisma generate`, builds the React app, then builds the API.
On every start it runs `prisma migrate deploy` (applies only pending migrations) and boots the server.

### 3. After the first deploy

- Open the service URL (e.g. `https://shelfspace.onrender.com`) → **Sign up**. With the default
  `AUTO_VERIFY_EMAIL=true` you can log in immediately.
- Set `APP_URL` to that URL (Environment tab) so links in emails point at the right place.
- Health check: `https://<your-service>/health` → `{"status":"ok"}`.

### Variables

| Variable | Set by | Notes |
|---|---|---|
| `DATABASE_URL`, `REDIS_URL` | Blueprint (automatic) | Wired to the managed instances |
| `JWT_SECRET` | Blueprint (generated) | Never reuse your local one |
| `NODE_ENV`, `SERVE_WEB`, `NODE_VERSION` | Blueprint | Production mode, serve the web app, Node 22 |
| `AUTO_VERIFY_EMAIL` | Blueprint (`true`) | Demo mode. For real users set `false` **and** configure email below |
| `APP_URL` | You | Public URL of the service |
| `RESEND_API_KEY`, `EMAIL_FROM` | You (optional) | Real email via <https://resend.com>. Use a verified sender domain |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRO_PRICE_ID` | You (optional) | Billing. Without them "Upgrade" reports billing is not configured |

### Stripe webhook (only if you use billing)

In the Stripe dashboard → Developers → Webhooks → add endpoint
`https://<your-service>/api/billing/webhook` and subscribe to `checkout.session.completed`,
`invoice.paid`, `invoice.payment_failed`, `customer.subscription.deleted`. Copy the signing secret into
`STRIPE_WEBHOOK_SECRET`. Use test-mode keys until you are ready.

### Going without Redis

Delete the `shelfspace-redis` service and the `REDIS_URL` variable from `render.yaml`. Background jobs
then run in-process (not durable across restarts). Live SSE updates are disabled.

### Free-tier caveats

- Free web services **sleep after ~15 minutes** idle; the first request afterwards takes ~30–60 s.
- Free Postgres databases **expire after 30 days** on Render. Upgrade the plan (or export your data)
  before then if you want to keep it.

### Demo data

Do **not** run the seed script on a production database — it wipes data and refuses to run when
`NODE_ENV=production` unless `SEED_FORCE=true`. To explore with sample data, run it against a local or
throw-away database: `npx prisma db seed` (logins: `owner@artisan.com` / `password123`).

---

## Option B — Frontend on Vercel, API on Render

Use this if you specifically want the React app on Vercel. The API (with Postgres/Redis) still runs on
Render as in Option A (you can leave `SERVE_WEB` unset).

1. Deploy the API on Render (Option A). Note its URL, e.g. `https://shelfspace-api.onrender.com`.
2. In Vercel: **Add New → Project**, import the repo, set **Root Directory** to `apps/web` (framework:
   Vite; keep "Include source files outside of the Root Directory" enabled for the npm workspace).
3. Add `apps/web/vercel.json` with a proxy so browser calls stay same-origin (this keeps the refresh
   cookie first-party and avoids CORS):

   ```json
   {
     "rewrites": [
       { "source": "/api/:path*", "destination": "https://shelfspace-api.onrender.com/api/:path*" },
       { "source": "/(.*)", "destination": "/index.html" }
     ]
   }
   ```

   Replace the host with your Render URL. The production build already uses `VITE_API_URL=/api`
   (`apps/web/.env.production`).
4. On Render set `TRUST_PROXY=2` (Vercel + Render are two proxy hops) and `APP_URL` to the Vercel URL.
5. Point the Stripe webhook at the **Render** URL (`…/api/billing/webhook`), not the Vercel one.

Note: Vercel's proxy buffers responses, so the live `/events` (SSE) stream may not update in real time
through it; everything else works normally. If you need SSE, use Option A.

---

## Docker / other hosts

`docker-compose.yml` runs Postgres + Redis + the API for development. For any container or VM host,
the recipe is the same as the Render build:

```bash
npm ci --include=dev
npx prisma generate
npm run build -w apps/web && npm run build -w apps/api
# start (set DATABASE_URL, JWT_SECRET, SERVE_WEB=true, NODE_ENV=production, PORT):
npx prisma migrate deploy && node apps/api/dist/index.js
```

---

## What was verified

Locally, against a brand-new empty Postgres database:

- All 14 migrations apply cleanly from scratch with `prisma migrate deploy`.
- The production build (`NODE_ENV=production`, `SERVE_WEB=true`, no Redis) serves the SPA at `/` and
  client routes (`/products`), returns JSON `401` for `/api/*` without a token, returns `404` for missing
  assets, sets the refresh cookie as `HttpOnly; Secure; SameSite=Lax`, and completes signup → login →
  token refresh → create product/stock/order → reports → API key → public API.
- API tests (Vitest, 125 tests) and Playwright browser tests all pass.

Not verifiable from here (needs your accounts): the actual Render/Vercel deployment, real Stripe
webhooks, and real email delivery through Resend.

---

## Production checklist

- [ ] `JWT_SECRET` is long, random and unique to production (the Blueprint generates one).
- [ ] `AUTO_VERIFY_EMAIL=false` and email configured, if the app will have real users.
- [ ] Stripe keys are live-mode only when you intend to take real payments; webhook secret matches the endpoint.
- [ ] `APP_URL` is set to the public URL.
- [ ] Database backups are enabled (paid Render Postgres plans) — free databases expire.
- [ ] Never point the test suite or the seed script at the production database.
