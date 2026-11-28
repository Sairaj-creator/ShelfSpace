import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { requireApiKey } from '../middleware/apiKey';

/**
 * Public, read-only REST API for server-to-server integrations.
 * Authenticated with an API key (Authorization: Bearer ss_live_... or X-API-Key).
 */
export const publicRouter = Router();

publicRouter.use(requireApiKey('read'));
publicRouter.use(
  rateLimit({
    windowMs: 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req: Request) => (req as any).apiKey?.id || req.ip || 'anonymous',
    validate: false,
  })
);

function pageParams(req: Request) {
  const page = Math.max(1, parseInt((req.query.page as string) || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt((req.query.limit as string) || '25', 10) || 25));
  return { page, limit, skip: (page - 1) * limit };
}

// GET /public/v1/products
publicRouter.get('/products', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const { page, limit, skip } = pageParams(req);
    const [products, total] = await Promise.all([
      db.product.findMany({
        orderBy: { created_at: 'desc' },
        skip,
        take: limit,
        select: {
          id: true, name: true, sku: true, price: true, created_at: true,
          inventory_levels: { select: { location_id: true, stock_qty: true, low_stock_threshold: true } },
        },
      }),
      db.product.count(),
    ]);
    const data = products.map((p: any) => ({
      ...p,
      total_stock: p.inventory_levels.reduce((sum: number, l: any) => sum + l.stock_qty, 0),
    }));
    return res.json({ data, page, limit, total });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /public/v1/products/:id
publicRouter.get('/products/:id', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const product = await db.product.findFirst({
      where: { id: req.params.id },
      select: {
        id: true, name: true, sku: true, price: true, created_at: true,
        inventory_levels: { select: { location_id: true, stock_qty: true, low_stock_threshold: true } },
      },
    });
    if (!product) return res.status(404).json({ error: 'Product not found' });
    return res.json({ data: product });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /public/v1/orders?status=pending|fulfilled|cancelled
publicRouter.get('/orders', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const { page, limit, skip } = pageParams(req);
    const status = req.query.status as string | undefined;
    if (status && !['pending', 'fulfilled', 'cancelled'].includes(status)) {
      return res.status(400).json({ error: 'status must be pending, fulfilled, or cancelled' });
    }
    const where = status ? { status } : {};
    const [orders, total] = await Promise.all([
      db.order.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip,
        take: limit,
        include: { items: { select: { product_id: true, location_id: true, qty: true, unit_price: true } } },
      }),
      db.order.count({ where }),
    ]);
    return res.json({ data: orders, page, limit, total });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /public/v1/orders/:id
publicRouter.get('/orders/:id', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const order = await db.order.findFirst({
      where: { id: req.params.id },
      include: { items: { select: { product_id: true, location_id: true, qty: true, unit_price: true } } },
    });
    if (!order) return res.status(404).json({ error: 'Order not found' });
    return res.json({ data: order });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /public/v1/inventory  (stock per product per location)
publicRouter.get('/inventory', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const { page, limit, skip } = pageParams(req);
    const [levels, total] = await Promise.all([
      db.inventoryLevel.findMany({
        orderBy: { updated_at: 'desc' },
        skip,
        take: limit,
        select: { product_id: true, location_id: true, stock_qty: true, low_stock_threshold: true, updated_at: true },
      }),
      db.inventoryLevel.count(),
    ]);
    return res.json({ data: levels, page, limit, total });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});
