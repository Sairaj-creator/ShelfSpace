import express, { Request, Response } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { authRouter } from './routes/auth';
import { productsRouter } from './routes/products';
import { ordersRouter } from './routes/orders';
import { usersRouter } from './routes/users';
import { billingRouter } from './routes/billing';
import { dashboardRouter } from './routes/dashboard';
import { auditRouter } from './routes/audit';
import { locationsRouter } from './routes/locations';
import { inventoryRouter } from './routes/inventory';
import { suppliersRouter } from './routes/suppliers';
import { purchaseOrdersRouter } from './routes/purchase-orders';
import { apiKeysRouter } from './routes/api-keys';
import { webhooksRouter } from './routes/webhooks';
import { publicRouter } from './routes/public';
import { reportsRouter } from './routes/reports';
import path from 'path';
import fs from 'fs';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { getWebUrl } from './lib/url';

export const app = express();

// Behind Render/Vercel/etc. the client IP arrives in X-Forwarded-For; needed for rate limiting.
// TRUST_PROXY = number of proxy hops in front of the app (default 1 in production).
if (process.env.NODE_ENV === 'production' || process.env.TRUST_PROXY) {
  app.set('trust proxy', parseInt(process.env.TRUST_PROXY || '1', 10));
}

// The API is reachable both at its root paths (/products) and under an /api prefix (/api/products).
// The prefix lets one origin serve the web app AND the API, which keeps refresh cookies first-party.
app.use((req, _res, next) => {
  if (req.url === '/api' || req.url.startsWith('/api/') || req.url.startsWith('/api?')) {
    (req as any).isApiRequest = true;
    req.url = req.url.slice(4) || '/';
  }
  next();
});

const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1000, // Limit each IP to 1000 requests per window
  standardHeaders: true,
  legacyHeaders: false,
});

app.use(helmet());

// Optionally serve the built React app (SERVE_WEB=true). Anything that is not an /api call and not
// the health check is answered by the SPA, so browser routes like /products reload correctly.
const webDist = process.env.WEB_DIST || path.resolve(__dirname, '..', '..', 'web', 'dist');
if (process.env.SERVE_WEB === 'true' && fs.existsSync(path.join(webDist, 'index.html'))) {
  const indexHtml = path.join(webDist, 'index.html');
  const staticHandler = express.static(webDist, { index: false, maxAge: '1h' });
  app.use((req, res, next) => {
    if ((req as any).isApiRequest || req.path === '/health') return next();
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    staticHandler(req, res, (err?: any) => {
      if (err) return next(err);
      // A missing file (has an extension) is a real 404; extension-less paths are client-side routes.
      if (path.extname(req.path)) return res.status(404).send('Not found');
      res.sendFile(indexHtml);
    });
  });
}

app.use(globalLimiter);

const allowedOrigin = getWebUrl();
app.use(cors({
  origin: allowedOrigin,
  credentials: true,
}));

// Webhooks require raw body parsing for Stripe signature verification
app.use('/billing/webhook', express.raw({ type: 'application/json' }));

// Bulk product uploads require larger JSON payload body parsing
app.use('/products/bulk', express.json({ limit: '2mb' }));

app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());

import { eventsRouter } from './routes/events';

app.use('/auth', authRouter);
app.use('/products', productsRouter);
app.use('/orders', ordersRouter);
app.use('/dashboard', dashboardRouter);
app.use('/users', usersRouter);
app.use('/billing', billingRouter);
app.use('/audit-logs', auditRouter);
app.use('/locations', locationsRouter);
app.use('/inventory', inventoryRouter);
app.use('/suppliers', suppliersRouter);
app.use('/purchase-orders', purchaseOrdersRouter);
app.use('/events', eventsRouter);
app.use('/api-keys', apiKeysRouter);
app.use('/webhooks', webhooksRouter);
app.use('/reports', reportsRouter);
app.use('/public/v1', publicRouter);

// Layer 0 - Health check
app.get('/health', (req: Request, res: Response) => {
  res.status(200).json({ status: 'ok' });
});

// Centralized error handler
app.use((err: any, req: Request, res: Response, next: express.NextFunction) => {
  console.error('Unhandled Error:', err);
  const status = err.status || 500;
  res.status(status).json({ error: err.message || 'Internal server error' });
});
