import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import { sign } from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import { Role } from '@prisma/client';
import { app } from '../app';
import { prisma } from '../db';
import { signPayload } from '../services/webhooks';

async function makeOrg(name: string, email: string, role: Role = 'owner') {
  const org = await prisma.organization.create({ data: { name } });
  const user = await prisma.user.create({
    data: { email, password_hash: await bcrypt.hash('password', 10), role, org_id: org.id },
  });
  const token = sign({ userId: user.id, orgId: org.id, role }, process.env.JWT_SECRET || 'testsecret');
  return { org, user, token };
}

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

describe('Layer 12 - Public API keys & outbound webhooks', () => {
  let a: Awaited<ReturnType<typeof makeOrg>>;
  let b: Awaited<ReturnType<typeof makeOrg>>;
  let staff: Awaited<ReturnType<typeof makeOrg>>;
  let apiKey: string;
  let productId: string;
  let locationId: string;
  const orgIds: string[] = [];

  beforeAll(async () => {
    a = await makeOrg('L12 A', 'l12a@test.com');
    b = await makeOrg('L12 B', 'l12b@test.com');
    staff = await makeOrg('L12 staff', 'l12staff@test.com', 'staff');
    orgIds.push(a.org.id, b.org.id, staff.org.id);

    const loc = await request(app).post('/locations').set(auth(a.token)).send({ name: 'Main' });
    locationId = loc.body.location.id;
    const prod = await request(app).post('/products').set(auth(a.token)).send({ name: 'Widget', sku: 'W-1', price: 500 });
    productId = prod.body.product.id;
    await request(app).post('/inventory/adjust').set(auth(a.token)).send({ product_id: productId, location_id: locationId, qty_change: 50 });
    await request(app).post('/products').set(auth(b.token)).send({ name: 'Other org product', sku: 'B-1', price: 100 });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await prisma.orderItem.deleteMany({ where: { order: { org_id: { in: orgIds } } } });
    await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
  });

  describe('API keys', () => {
    it('staff cannot manage API keys', async () => {
      const res = await request(app).post('/api-keys').set(auth(staff.token)).send({ name: 'nope' });
      expect(res.status).toBe(403);
    });

    it('creates a key, shows the plaintext once, and stores only a hash', async () => {
      const res = await request(app).post('/api-keys').set(auth(a.token)).send({ name: 'ERP sync' });
      expect(res.status).toBe(201);
      expect(res.body.key).toMatch(/^ss_live_[0-9a-f]{48}$/);
      apiKey = res.body.key;

      const row = await prisma.apiKey.findUnique({ where: { id: res.body.api_key.id } });
      expect(row!.key_hash).toBe(crypto.createHash('sha256').update(apiKey).digest('hex'));
      expect(JSON.stringify(row)).not.toContain(apiKey);

      const list = await request(app).get('/api-keys').set(auth(a.token));
      expect(list.body.api_keys).toHaveLength(1);
      expect(JSON.stringify(list.body)).not.toContain(apiKey);
    });

    it('rejects missing, malformed and unknown keys', async () => {
      expect((await request(app).get('/public/v1/products')).status).toBe(401);
      expect((await request(app).get('/public/v1/products').set({ Authorization: 'Bearer nope' })).status).toBe(401);
      expect((await request(app).get('/public/v1/products').set({ 'X-API-Key': 'ss_live_' + 'a'.repeat(48) })).status).toBe(401);
    });

    it('does not accept a user JWT on the public API', async () => {
      const res = await request(app).get('/public/v1/products').set(auth(a.token));
      expect(res.status).toBe(401);
    });

    it('reads products, orders and inventory scoped to the key\'s organization', async () => {
      const products = await request(app).get('/public/v1/products').set(auth(apiKey));
      expect(products.status).toBe(200);
      expect(products.body.total).toBe(1);
      expect(products.body.data[0].sku).toBe('W-1');
      expect(products.body.data[0].total_stock).toBe(50);

      const viaHeader = await request(app).get('/public/v1/products').set({ 'X-API-Key': apiKey });
      expect(viaHeader.status).toBe(200);

      const inventory = await request(app).get('/public/v1/inventory').set(auth(apiKey));
      expect(inventory.body.total).toBe(1);

      const orders = await request(app).get('/public/v1/orders').set(auth(apiKey));
      expect(orders.status).toBe(200);
      expect((await request(app).get('/public/v1/orders?status=bogus').set(auth(apiKey))).status).toBe(400);
    });

    it('cannot read another organization\'s resources by id', async () => {
      const bProduct = await prisma.product.findFirst({ where: { org_id: b.org.id } });
      const res = await request(app).get(`/public/v1/products/${bProduct!.id}`).set(auth(apiKey));
      expect(res.status).toBe(404);
    });

    it('does not let an API key reach management routes', async () => {
      expect((await request(app).get('/api-keys').set(auth(apiKey))).status).toBe(401);
      expect((await request(app).get('/webhooks').set(auth(apiKey))).status).toBe(401);
    });

    it('a revoked key stops working', async () => {
      const created = await request(app).post('/api-keys').set(auth(a.token)).send({ name: 'temp' });
      const temp = created.body.key;
      expect((await request(app).get('/public/v1/products').set(auth(temp))).status).toBe(200);
      const del = await request(app).delete(`/api-keys/${created.body.api_key.id}`).set(auth(a.token));
      expect(del.status).toBe(204);
      expect((await request(app).get('/public/v1/products').set(auth(temp))).status).toBe(401);
    });

    it('org B cannot revoke org A\'s key', async () => {
      const list = await request(app).get('/api-keys').set(auth(a.token));
      const id = list.body.api_keys[0].id;
      expect((await request(app).delete(`/api-keys/${id}`).set(auth(b.token))).status).toBe(404);
    });
  });

  describe('Outbound webhooks', () => {
    let endpointId: string;
    let secret: string;
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeAll(() => {
      fetchMock = vi.fn().mockResolvedValue({ status: 200 });
      vi.stubGlobal('fetch', fetchMock);
    });

    it('validates url and events when registering', async () => {
      expect((await request(app).post('/webhooks').set(auth(a.token)).send({ url: 'not a url', events: ['order.created'] })).status).toBe(400);
      expect((await request(app).post('/webhooks').set(auth(a.token)).send({ url: 'https://example.com/h', events: ['bogus'] })).status).toBe(400);
      expect((await request(app).post('/webhooks').set(auth(a.token)).send({ url: 'https://example.com/h', events: [] })).status).toBe(400);
      expect((await request(app).post('/webhooks').set(auth(staff.token)).send({ url: 'https://example.com/h', events: ['order.created'] })).status).toBe(403);
    });

    it('registers an endpoint and returns the signing secret once', async () => {
      const res = await request(app)
        .post('/webhooks')
        .set(auth(a.token))
        .send({ url: 'https://example.com/hook', events: ['order.created', 'order.fulfilled', 'stock.low'] });
      expect(res.status).toBe(201);
      expect(res.body.secret).toMatch(/^whsec_/);
      endpointId = res.body.endpoint.id;
      secret = res.body.secret;

      const list = await request(app).get('/webhooks').set(auth(a.token));
      expect(JSON.stringify(list.body)).not.toContain(secret);
    });

    it('delivers order.created with a valid signature', async () => {
      fetchMock.mockClear();
      const order = await request(app)
        .post('/orders')
        .set(auth(a.token))
        .send({ customer_name: 'Hook Customer', items: [{ product_id: productId, qty: 2 }] });
      expect(order.status).toBe(201);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('https://example.com/hook');
      expect(init.headers['X-ShelfSpace-Event']).toBe('order.created');

      const payload = JSON.parse(init.body);
      expect(payload.event).toBe('order.created');
      expect(payload.data.id).toBe(order.body.order.id);

      const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(init.headers['X-ShelfSpace-Signature']);
      expect(m).not.toBeNull();
      expect(m![2]).toBe(signPayload(secret, Number(m![1]), init.body));

      const deliveries = await request(app).get(`/webhooks/${endpointId}/deliveries`).set(auth(a.token));
      expect(deliveries.body.deliveries[0]).toMatchObject({ event: 'order.created', status: 'success', attempts: 1, response_status: 200 });
    });

    it('delivers order.fulfilled exactly once when status changes to fulfilled', async () => {
      const order = await request(app)
        .post('/orders')
        .set(auth(a.token))
        .send({ customer_name: 'Ful', items: [{ product_id: productId, qty: 1 }] });
      fetchMock.mockClear();

      await request(app).patch(`/orders/${order.body.order.id}/status`).set(auth(a.token)).send({ status: 'fulfilled' });
      await request(app).patch(`/orders/${order.body.order.id}/status`).set(auth(a.token)).send({ status: 'fulfilled' });

      const events = fetchMock.mock.calls.map((c: any) => c[1].headers['X-ShelfSpace-Event']);
      expect(events).toEqual(['order.fulfilled']);
    });

    it('delivers stock.low when an order drops stock to the threshold', async () => {
      await prisma.inventoryLevel.updateMany({ where: { product_id: productId }, data: { low_stock_threshold: 100 } });
      fetchMock.mockClear();
      await request(app)
        .post('/orders')
        .set(auth(a.token))
        .send({ customer_name: 'Low', items: [{ product_id: productId, qty: 1 }] });
      const events = fetchMock.mock.calls.map((c: any) => c[1].headers['X-ShelfSpace-Event']);
      expect(events).toContain('stock.low');
      expect(events).toContain('order.created');
    });

    it('does not deliver events to other organizations or unsubscribed endpoints', async () => {
      const only = await request(app).post('/webhooks').set(auth(b.token)).send({ url: 'https://example.org/b', events: ['order.fulfilled'] });
      expect(only.status).toBe(201);
      fetchMock.mockClear();
      await request(app).post('/orders').set(auth(a.token)).send({ customer_name: 'iso', items: [{ product_id: productId, qty: 1 }] });
      const urls = fetchMock.mock.calls.map((c: any) => c[0]);
      expect(urls).not.toContain('https://example.org/b');
    });

    it('records failures and marks the delivery pending for retry', async () => {
      fetchMock.mockClear();
      fetchMock.mockResolvedValueOnce({ status: 500 });
      await request(app).post('/orders').set(auth(a.token)).send({ customer_name: 'fail', items: [{ product_id: productId, qty: 1 }] });
      // The first outbound call of this request (stock.low or order.created) received the 500.
      const failed = await prisma.webhookDelivery.findFirst({ where: { endpoint_id: endpointId, response_status: 500 } });
      expect(failed).toMatchObject({ status: 'pending', attempts: 1 });
      expect(failed!.last_error).toMatch(/500/);
    });

    it('sends a test ping and honours the active flag', async () => {
      fetchMock.mockClear();
      const ping = await request(app).post(`/webhooks/${endpointId}/test`).set(auth(a.token));
      expect(ping.status).toBe(202);
      expect(fetchMock.mock.calls[0][1].headers['X-ShelfSpace-Event']).toBe('ping');

      await request(app).patch(`/webhooks/${endpointId}`).set(auth(a.token)).send({ active: false });
      fetchMock.mockClear();
      await request(app).post('/orders').set(auth(a.token)).send({ customer_name: 'off', items: [{ product_id: productId, qty: 1 }] });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('org B cannot read or delete org A\'s endpoint', async () => {
      expect((await request(app).get(`/webhooks/${endpointId}/deliveries`).set(auth(b.token))).status).toBe(404);
      expect((await request(app).delete(`/webhooks/${endpointId}`).set(auth(b.token))).status).toBe(404);
      expect((await request(app).delete(`/webhooks/${endpointId}`).set(auth(a.token))).status).toBe(204);
    });
  });
});

describe('Layer 13 - Reporting & forecasting', () => {
  let owner: Awaited<ReturnType<typeof makeOrg>>;
  let other: Awaited<ReturnType<typeof makeOrg>>;
  let accountant: { token: string };
  let staffTok: { token: string };
  let fast: string;
  let slow: string;
  let dead: string;
  const orgIds: string[] = [];
  const day = 24 * 60 * 60 * 1000;

  beforeAll(async () => {
    owner = await makeOrg('L13 owner', 'l13owner@test.com');
    other = await makeOrg('L13 other', 'l13other@test.com');
    orgIds.push(owner.org.id, other.org.id);

    const acct = await prisma.user.create({
      data: { email: 'l13acct@test.com', password_hash: 'x', role: 'accountant', org_id: owner.org.id },
    });
    accountant = { token: sign({ userId: acct.id, orgId: owner.org.id, role: 'accountant' }, process.env.JWT_SECRET || 'testsecret') };
    const st = await prisma.user.create({
      data: { email: 'l13staff@test.com', password_hash: 'x', role: 'staff', org_id: owner.org.id },
    });
    staffTok = { token: sign({ userId: st.id, orgId: owner.org.id, role: 'staff' }, process.env.JWT_SECRET || 'testsecret') };

    const loc = await prisma.location.create({ data: { org_id: owner.org.id, name: 'L' } });
    const mk = async (sku: string, price: number, stock: number) => {
      const p = await prisma.product.create({ data: { org_id: owner.org.id, name: sku, sku, price } });
      await prisma.inventoryLevel.create({ data: { product_id: p.id, location_id: loc.id, stock_qty: stock } });
      return p.id;
    };
    fast = await mk('FAST', 1000, 10);
    slow = await mk('SLOW', 500, 200);
    dead = await mk('DEAD', 300, 40);

    // Known history (inside the default 30-day window):
    //   FAST sold 60 units  => 2.0/day, stock 10 => 5 days remaining
    //   SLOW sold 3 units   => 0.1/day, stock 200 => 2000 days remaining
    //   DEAD sold nothing
    const mkOrder = async (productId: string, qty: number, unit: number, status: any, ageDays: number) =>
      prisma.order.create({
        data: {
          org_id: owner.org.id,
          customer_name: 'hist',
          status,
          total: qty * unit,
          created_at: new Date(Date.now() - ageDays * day),
          items: { create: [{ product_id: productId, location_id: loc.id, qty, unit_price: unit }] },
        },
      });
    await mkOrder(fast, 40, 1000, 'fulfilled', 5);
    await mkOrder(fast, 20, 1000, 'pending', 2);
    await mkOrder(fast, 99, 1000, 'cancelled', 3); // must be ignored for velocity and revenue
    await mkOrder(slow, 3, 500, 'fulfilled', 10);
    await mkOrder(slow, 7, 500, 'fulfilled', 90); // outside the 30-day window

    // Purchase order received in range: 10 units @ $2.00 = 2000 cents
    const supplier = await prisma.supplier.create({ data: { org_id: owner.org.id, name: 'Sup' } });
    await prisma.purchaseOrder.create({
      data: {
        org_id: owner.org.id,
        supplier_id: supplier.id,
        status: 'received',
        total: 2000,
        items: { create: [{ product_id: slow, location_id: loc.id, qty_ordered: 10, qty_received: 10, unit_price: 200 }] },
      },
    });

    // A product in the other org must never show up
    await prisma.product.create({ data: { org_id: other.org.id, name: 'Foreign', sku: 'FOREIGN', price: 1 } });
  });

  afterAll(async () => {
    await prisma.purchaseOrderItem.deleteMany({ where: { purchase_order: { org_id: { in: orgIds } } } });
    await prisma.orderItem.deleteMany({ where: { order: { org_id: { in: orgIds } } } });
    await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
  });

  it('computes sell-through, velocity and days-of-stock from known history', async () => {
    const res = await request(app).get('/reports/forecast').set(auth(owner.token));
    expect(res.status).toBe(200);
    const bySku = Object.fromEntries(res.body.products.map((p: any) => [p.sku, p]));
    expect(Object.keys(bySku).sort()).toEqual(['DEAD', 'FAST', 'SLOW']);

    expect(bySku.FAST).toMatchObject({
      units_sold: 60,
      stock_on_hand: 10,
      avg_daily_sales: 2,
      days_of_stock_remaining: 5,
    });
    expect(bySku.FAST.sell_through_rate).toBeCloseTo(60 / 70, 4);

    expect(bySku.SLOW).toMatchObject({ units_sold: 3, stock_on_hand: 200, avg_daily_sales: 0.1, days_of_stock_remaining: 2000 });
    expect(bySku.DEAD).toMatchObject({ units_sold: 0, stock_on_hand: 40, days_of_stock_remaining: null, needs_reorder: false });
  });

  it('forecasts reorder points and suggested quantities', async () => {
    const res = await request(app).get('/reports/forecast?lead_time_days=7&safety_days=3&cover_days=30').set(auth(owner.token));
    const fastRow = res.body.products.find((p: any) => p.sku === 'FAST');
    // velocity 2/day * (7 + 3) = 20 reorder point; stock 10 <= 20
    expect(fastRow.reorder_point).toBe(20);
    expect(fastRow.needs_reorder).toBe(true);
    // 2 * (7 + 3 + 30) - 10 = 70
    expect(fastRow.suggested_reorder_qty).toBe(70);

    const slowRow = res.body.products.find((p: any) => p.sku === 'SLOW');
    expect(slowRow.needs_reorder).toBe(false);
    expect(slowRow.suggested_reorder_qty).toBe(0);

    // Most urgent first, never-sold products last
    expect(res.body.products.map((p: any) => p.sku)).toEqual(['FAST', 'SLOW', 'DEAD']);
  });

  it('widening the window picks up older sales', async () => {
    const res = await request(app).get('/reports/forecast?window_days=100').set(auth(owner.token));
    const slowRow = res.body.products.find((p: any) => p.sku === 'SLOW');
    expect(slowRow.units_sold).toBe(10);
  });

  it('produces a P&L for a date range from known data', async () => {
    const res = await request(app).get('/reports/pnl').set(auth(owner.token));
    expect(res.status).toBe(200);
    // counted: fulfilled 40k + pending 20k + slow 1.5k = 61,500 ; cancelled order excluded
    expect(res.body.revenue_cents).toBe(40000 + 20000 + 1500);
    expect(res.body.fulfilled_revenue_cents).toBe(40000 + 1500);
    expect(res.body.cancelled_value_cents).toBe(99000);
    expect(res.body.cancelled_order_count).toBe(1);
    expect(res.body.order_count).toBe(3);
    expect(res.body.average_order_value_cents).toBe(Math.round(61500 / 3));
    expect(res.body.purchases_received_cents).toBe(2000);
    expect(res.body.estimated_margin_cents).toBe(61500 - 2000);
    expect(res.body.daily.reduce((s: number, d: any) => s + d.revenue_cents, 0)).toBe(61500);
  });

  it('respects the requested date range and rejects bad ranges', async () => {
    const from = new Date(Date.now() - 4 * day).toISOString().split('T')[0];
    const narrow = await request(app).get(`/reports/pnl?from=${from}`).set(auth(owner.token));
    expect(narrow.body.revenue_cents).toBe(20000); // only the pending order from 2 days ago
    expect((await request(app).get('/reports/pnl?from=garbage').set(auth(owner.token))).status).toBe(400);
    expect((await request(app).get('/reports/pnl?from=2026-02-01&to=2026-01-01').set(auth(owner.token))).status).toBe(400);
    expect((await request(app).get('/reports/pnl?from=2020-01-01&to=2026-01-01').set(auth(owner.token))).status).toBe(400);
  });

  it('exports the P&L as CSV', async () => {
    const res = await request(app).get('/reports/pnl?format=csv').set(auth(owner.token));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.text).toContain('Revenue ($),615.00');
    expect(res.text).toContain('Estimated margin ($),595.00');
  });

  it('is available to accountants but not to staff', async () => {
    expect((await request(app).get('/reports/forecast').set(auth(accountant.token))).status).toBe(200);
    expect((await request(app).get('/reports/pnl').set(auth(accountant.token))).status).toBe(200);
    expect((await request(app).get('/reports/forecast').set(auth(staffTok.token))).status).toBe(403);
    expect((await request(app).get('/reports/pnl').set(auth(staffTok.token))).status).toBe(403);
  });

  it('accountants are read-only on products as well', async () => {
    const list = await request(app).get('/products').set(auth(accountant.token));
    expect(list.status).toBe(200);
    const create = await request(app).post('/products').set(auth(accountant.token)).send({ name: 'Nope', sku: 'NOPE-1', price: 100 });
    expect(create.status).toBe(403);
    const bulk = await request(app).post('/products/bulk').set(auth(accountant.token)).send({ products: [{ name: 'Nope', sku: 'NOPE-2', price: 100 }] });
    expect(bulk.status).toBe(403);
    const fastProduct = await prisma.product.findFirst({ where: { org_id: owner.org.id, sku: 'FAST' } });
    const update = await request(app).put(`/products/${fastProduct!.id}`).set(auth(accountant.token)).send({ name: 'Hacked' });
    expect(update.status).toBe(403);
  });

  it('never mixes in another organization\'s data', async () => {
    const res = await request(app).get('/reports/forecast').set(auth(other.token));
    expect(res.body.products.map((p: any) => p.sku)).toEqual(['FOREIGN']);
    const pnl = await request(app).get('/reports/pnl').set(auth(other.token));
    expect(pnl.body.revenue_cents).toBe(0);
  });
});
