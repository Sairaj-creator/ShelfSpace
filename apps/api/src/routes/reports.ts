import { Router, Request, Response } from 'express';
import { Role } from '@prisma/client';
import { requireAuth } from '../middleware/tenant';
import { requireAnyRole } from '../middleware/role';

export const reportsRouter = Router();

reportsRouter.use(requireAuth);
// Read-only analytics: accountants are first-class consumers of these reports.
reportsRouter.use(requireAnyRole([Role.owner, Role.admin, Role.accountant]));

const DAY_MS = 24 * 60 * 60 * 1000;
const COUNTED_STATUSES = ['pending', 'fulfilled'];

function intParam(value: unknown, def: number, min: number, max: number): number {
  const n = parseInt(String(value ?? ''), 10);
  if (Number.isNaN(n)) return def;
  return Math.min(max, Math.max(min, n));
}

function csvCell(v: unknown): string {
  const s = String(v ?? '');
  // Neutralise spreadsheet formula injection, then quote if needed.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

// ---------------------------------------------------------------------------
// GET /reports/forecast
//   Sell-through, days-of-stock-remaining and a simple reorder-point forecast
//   per product, based on historical order velocity.
//
//   velocity            = units sold in window / window_days
//   sell_through_rate   = sold / (sold + on_hand)
//   days_of_stock       = on_hand / velocity            (null when nothing sold)
//   reorder_point       = ceil(velocity * (lead_time_days + safety_days))
//   needs_reorder       = velocity > 0 && on_hand <= reorder_point
//   suggested_qty       = ceil(velocity * (lead + safety + cover_days)) - on_hand
// ---------------------------------------------------------------------------
reportsRouter.get('/forecast', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const windowDays = intParam(req.query.window_days, 30, 1, 365);
    const leadTime = intParam(req.query.lead_time_days, 7, 0, 180);
    const safetyDays = intParam(req.query.safety_days, 3, 0, 90);
    const coverDays = intParam(req.query.cover_days, 30, 1, 365);
    const since = new Date(Date.now() - windowDays * DAY_MS);

    const [products, sold, stock] = await Promise.all([
      db.product.findMany({ select: { id: true, name: true, sku: true, price: true } }),
      db.orderItem.groupBy({
        by: ['product_id'],
        where: { order: { status: { in: COUNTED_STATUSES }, created_at: { gte: since }, deleted_at: null } },
        _sum: { qty: true },
      }),
      db.inventoryLevel.groupBy({ by: ['product_id'], _sum: { stock_qty: true } }),
    ]);

    const soldMap = new Map<string, number>(sold.map((r: any) => [r.product_id, r._sum.qty || 0]));
    const stockMap = new Map<string, number>(stock.map((r: any) => [r.product_id, r._sum.stock_qty || 0]));

    const rows = products.map((p: any) => {
      const unitsSold = soldMap.get(p.id) || 0;
      const onHand = stockMap.get(p.id) || 0;
      const velocity = unitsSold / windowDays;
      const sellThrough = unitsSold + onHand > 0 ? unitsSold / (unitsSold + onHand) : 0;
      const daysRemaining = velocity > 0 ? onHand / velocity : null;
      const reorderPoint = Math.ceil(velocity * (leadTime + safetyDays));
      const needsReorder = velocity > 0 && onHand <= reorderPoint;
      const suggestedQty = needsReorder
        ? Math.max(0, Math.ceil(velocity * (leadTime + safetyDays + coverDays)) - onHand)
        : 0;
      return {
        product_id: p.id,
        name: p.name,
        sku: p.sku,
        units_sold: unitsSold,
        stock_on_hand: onHand,
        avg_daily_sales: Number(velocity.toFixed(3)),
        sell_through_rate: Number(sellThrough.toFixed(4)),
        days_of_stock_remaining: daysRemaining === null ? null : Number(daysRemaining.toFixed(1)),
        reorder_point: reorderPoint,
        needs_reorder: needsReorder,
        suggested_reorder_qty: suggestedQty,
      };
    });

    // Most urgent first; products with no sales history sink to the bottom.
    rows.sort((a: any, b: any) => {
      if (a.days_of_stock_remaining === null && b.days_of_stock_remaining === null) return a.sku.localeCompare(b.sku);
      if (a.days_of_stock_remaining === null) return 1;
      if (b.days_of_stock_remaining === null) return -1;
      return a.days_of_stock_remaining - b.days_of_stock_remaining;
    });

    return res.json({
      params: { window_days: windowDays, lead_time_days: leadTime, safety_days: safetyDays, cover_days: coverDays },
      products: rows,
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

function parseRange(req: Request): { from: Date; to: Date } | { error: string } {
  const now = new Date();
  const to = req.query.to ? new Date(String(req.query.to)) : now;
  const from = req.query.from ? new Date(String(req.query.from)) : new Date(now.getTime() - 29 * DAY_MS);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return { error: 'from/to must be valid dates (YYYY-MM-DD)' };
  // A bare date means "through the end of that day".
  if (req.query.to && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to))) to.setUTCHours(23, 59, 59, 999);
  if (from > to) return { error: 'from must be on or before to' };
  if (to.getTime() - from.getTime() > 366 * DAY_MS) return { error: 'Date range cannot exceed 366 days' };
  return { from, to };
}

// ---------------------------------------------------------------------------
// GET /reports/pnl?from=YYYY-MM-DD&to=YYYY-MM-DD[&format=csv]
//   P&L-style summary. ShelfSpace stores no per-unit cost, so "purchases" is the
//   value received against purchase orders in the range and the margin is a
//   cash-basis estimate (revenue - purchases), not accounting COGS.
// ---------------------------------------------------------------------------
reportsRouter.get('/pnl', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const orgId = (req as any).orgId;
    const range = parseRange(req);
    if ('error' in range) return res.status(400).json({ error: range.error });
    const { from, to } = range;

    const [counted, fulfilled, cancelled, receivedItems, daily] = await Promise.all([
      db.order.aggregate({
        where: { status: { in: COUNTED_STATUSES }, created_at: { gte: from, lte: to } },
        _sum: { total: true },
        _count: { _all: true },
      }),
      db.order.aggregate({
        where: { status: 'fulfilled', created_at: { gte: from, lte: to } },
        _sum: { total: true },
      }),
      db.order.aggregate({
        where: { status: 'cancelled', created_at: { gte: from, lte: to } },
        _sum: { total: true },
        _count: { _all: true },
      }),
      db.purchaseOrderItem.findMany({
        where: {
          qty_received: { gt: 0 },
          purchase_order: { status: { in: ['partially_received', 'received'] }, updated_at: { gte: from, lte: to } },
        },
        select: { qty_received: true, unit_price: true },
      }),
      db.$queryRaw`
        SELECT date_trunc('day', created_at) AS date, SUM(total) AS revenue_cents, COUNT(*) AS orders
        FROM orders
        WHERE org_id = ${orgId}
          AND created_at >= ${from} AND created_at <= ${to}
          AND status IN ('pending', 'fulfilled')
          AND deleted_at IS NULL
        GROUP BY date
        ORDER BY date ASC
      `,
    ]);

    const revenue = counted._sum.total || 0;
    const orderCount = counted._count._all || 0;
    const purchases = receivedItems.reduce((sum: number, i: any) => sum + i.qty_received * i.unit_price, 0);

    const report = {
      range: { from: from.toISOString(), to: to.toISOString() },
      currency_unit: 'cents',
      revenue_cents: revenue,
      fulfilled_revenue_cents: fulfilled._sum.total || 0,
      cancelled_value_cents: cancelled._sum.total || 0,
      order_count: orderCount,
      cancelled_order_count: cancelled._count._all || 0,
      average_order_value_cents: orderCount > 0 ? Math.round(revenue / orderCount) : 0,
      purchases_received_cents: purchases,
      estimated_margin_cents: revenue - purchases,
      daily: (daily as any[]).map((r) => ({
        date: new Date(r.date).toISOString().split('T')[0],
        revenue_cents: Number(r.revenue_cents),
        orders: Number(r.orders),
      })),
      notes: 'estimated_margin = revenue - purchase-order value received in range (cash basis; no per-unit cost is tracked).',
    };

    if (req.query.format === 'csv') {
      const dollars = (c: number) => (c / 100).toFixed(2);
      const lines: unknown[][] = [
        ['Metric', 'Value'],
        ['From', report.range.from],
        ['To', report.range.to],
        ['Revenue ($)', dollars(report.revenue_cents)],
        ['Fulfilled revenue ($)', dollars(report.fulfilled_revenue_cents)],
        ['Cancelled order value ($)', dollars(report.cancelled_value_cents)],
        ['Orders', report.order_count],
        ['Cancelled orders', report.cancelled_order_count],
        ['Average order value ($)', dollars(report.average_order_value_cents)],
        ['Purchases received ($)', dollars(report.purchases_received_cents)],
        ['Estimated margin ($)', dollars(report.estimated_margin_cents)],
        [],
        ['Date', 'Revenue ($)', 'Orders'],
        ...report.daily.map((d) => [d.date, dollars(d.revenue_cents), d.orders]),
      ];
      const csv = lines.map((row) => row.map(csvCell).join(',')).join('\n');
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="pnl_report.csv"');
      return res.status(200).send(csv);
    }

    return res.json(report);
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});
