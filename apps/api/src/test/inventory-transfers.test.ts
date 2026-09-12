import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../app';
import { prisma } from '../db';
import { sign } from 'jsonwebtoken';
import { Role } from '@prisma/client';
import bcrypt from 'bcrypt';

async function createOrganizationAndUser(email: string, role: Role) {
  const org = await prisma.organization.create({
    data: { name: 'Test Org' },
  });
  const user = await prisma.user.create({
    data: {
      email,
      password_hash: await bcrypt.hash('password', 10),
      role,
      org_id: org.id,
    },
  });
  const token = sign({ userId: user.id, orgId: org.id, role: user.role }, process.env.JWT_SECRET || 'testsecret');
  return { org, user, token };
}

async function createLocation(token: string, name: string) {
  const res = await request(app).post('/locations').set('Authorization', `Bearer ${token}`).send({ name });
  return res.body.location.id as string;
}

async function createProduct(token: string, sku: string) {
  const res = await request(app)
    .post('/products')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: 'Widget', sku, price: 1000 });
  return res.body.product.id as string;
}

async function setStock(token: string, product_id: string, location_id: string, qty: number) {
  await request(app)
    .post('/inventory/adjust')
    .set('Authorization', `Bearer ${token}`)
    .send({ product_id, location_id, qty_change: qty });
}

async function stockAt(token: string, product_id: string, location_id: string) {
  const res = await request(app).get(`/inventory/${product_id}`).set('Authorization', `Bearer ${token}`);
  const level = res.body.inventoryLevels.find((l: any) => l.location_id === location_id);
  return level ? level.stock_qty : 0;
}

describe('Layer 10 - Multi-Warehouse Inventory Transfers', () => {
  let token1: string;
  let orgId1: string;
  let token2: string;
  let orgId2: string;

  beforeAll(async () => {
    const org1 = await createOrganizationAndUser('org1_transfers@test.com', 'owner');
    orgId1 = org1.org.id;
    token1 = org1.token;

    const org2 = await createOrganizationAndUser('org2_transfers@test.com', 'owner');
    orgId2 = org2.org.id;
    token2 = org2.token;
  });

  afterAll(async () => {
    // InventoryTransfer restricts deletion of its product/location, same convention as OrderItem/PurchaseOrderItem
    await prisma.inventoryTransfer.deleteMany({ where: { org_id: { in: [orgId1, orgId2] } } });
    await prisma.organization.deleteMany({ where: { id: { in: [orgId1, orgId2] } } });
  });

  it('should move stock from source to destination through in_transit -> completed', async () => {
    const locA = await createLocation(token1, 'Warehouse A');
    const locB = await createLocation(token1, 'Warehouse B');
    const productId = await createProduct(token1, 'XFER-001');
    await setStock(token1, productId, locA, 20);

    const transferRes = await request(app)
      .post('/inventory/transfer')
      .set('Authorization', `Bearer ${token1}`)
      .send({ product_id: productId, from_location_id: locA, to_location_id: locB, qty: 8 });

    expect(transferRes.status).toBe(201);
    expect(transferRes.body.transfer.status).toBe('in_transit');

    // Source decremented immediately; destination not yet credited
    expect(await stockAt(token1, productId, locA)).toBe(12);
    expect(await stockAt(token1, productId, locB)).toBe(0);

    const receiveRes = await request(app)
      .post(`/inventory/transfers/${transferRes.body.transfer.id}/receive`)
      .set('Authorization', `Bearer ${token1}`);

    expect(receiveRes.status).toBe(200);
    expect(receiveRes.body.transfer.status).toBe('completed');
    expect(receiveRes.body.transfer.completed_at).toBeTruthy();

    expect(await stockAt(token1, productId, locA)).toBe(12);
    expect(await stockAt(token1, productId, locB)).toBe(8);
  });

  it('should reject a transfer that exceeds available stock at the source', async () => {
    const locA = await createLocation(token1, 'Warehouse C');
    const locB = await createLocation(token1, 'Warehouse D');
    const productId = await createProduct(token1, 'XFER-002');
    await setStock(token1, productId, locA, 5);

    const res = await request(app)
      .post('/inventory/transfer')
      .set('Authorization', `Bearer ${token1}`)
      .send({ product_id: productId, from_location_id: locA, to_location_id: locB, qty: 10 });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/insufficient stock/i);
    expect(await stockAt(token1, productId, locA)).toBe(5);
  });

  it('should reject a transfer between the same location', async () => {
    const locA = await createLocation(token1, 'Warehouse E');
    const productId = await createProduct(token1, 'XFER-003');
    await setStock(token1, productId, locA, 5);

    const res = await request(app)
      .post('/inventory/transfer')
      .set('Authorization', `Bearer ${token1}`)
      .send({ product_id: productId, from_location_id: locA, to_location_id: locA, qty: 1 });

    expect(res.status).toBe(400);
  });

  it('should cancel an in-transit transfer and restore the source stock', async () => {
    const locA = await createLocation(token1, 'Warehouse F');
    const locB = await createLocation(token1, 'Warehouse G');
    const productId = await createProduct(token1, 'XFER-004');
    await setStock(token1, productId, locA, 10);

    const transferRes = await request(app)
      .post('/inventory/transfer')
      .set('Authorization', `Bearer ${token1}`)
      .send({ product_id: productId, from_location_id: locA, to_location_id: locB, qty: 4 });
    expect(await stockAt(token1, productId, locA)).toBe(6);

    const cancelRes = await request(app)
      .post(`/inventory/transfers/${transferRes.body.transfer.id}/cancel`)
      .set('Authorization', `Bearer ${token1}`);
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.transfer.status).toBe('cancelled');
    expect(await stockAt(token1, productId, locA)).toBe(10);

    const receiveAfterCancel = await request(app)
      .post(`/inventory/transfers/${transferRes.body.transfer.id}/receive`)
      .set('Authorization', `Bearer ${token1}`);
    expect(receiveAfterCancel.status).toBe(400);
  });

  it('should not allow concurrent transfers to oversell stock at the source', async () => {
    const locA = await createLocation(token1, 'Warehouse H');
    const locB = await createLocation(token1, 'Warehouse I');
    const productId = await createProduct(token1, 'XFER-005');
    await setStock(token1, productId, locA, 10);

    const [res1, res2] = await Promise.all([
      request(app)
        .post('/inventory/transfer')
        .set('Authorization', `Bearer ${token1}`)
        .send({ product_id: productId, from_location_id: locA, to_location_id: locB, qty: 8 }),
      request(app)
        .post('/inventory/transfer')
        .set('Authorization', `Bearer ${token1}`)
        .send({ product_id: productId, from_location_id: locA, to_location_id: locB, qty: 8 }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([201, 400]);

    const remaining = await stockAt(token1, productId, locA);
    expect(remaining).toBe(2);
    expect(remaining).toBeGreaterThanOrEqual(0);
  });

  it('should record audit log entries for the transfer lifecycle', async () => {
    const locA = await createLocation(token1, 'Warehouse J');
    const locB = await createLocation(token1, 'Warehouse K');
    const productId = await createProduct(token1, 'XFER-006');
    await setStock(token1, productId, locA, 5);

    const transferRes = await request(app)
      .post('/inventory/transfer')
      .set('Authorization', `Bearer ${token1}`)
      .send({ product_id: productId, from_location_id: locA, to_location_id: locB, qty: 3 });

    await request(app)
      .post(`/inventory/transfers/${transferRes.body.transfer.id}/receive`)
      .set('Authorization', `Bearer ${token1}`);

    const auditRes = await request(app).get('/audit-logs').set('Authorization', `Bearer ${token1}`);
    const actions = auditRes.body.audit_logs.map((l: any) => l.action);
    expect(actions).toContain('STOCK_TRANSFER_INITIATED');
    expect(actions).toContain('STOCK_TRANSFER_RECEIVED');
  });

  it('should enforce tenant isolation: cannot transfer using another org\'s product or location', async () => {
    const orgALocA = await createLocation(token1, 'Warehouse L');
    const orgALocB = await createLocation(token1, 'Warehouse M');
    const orgAProduct = await createProduct(token1, 'XFER-007');
    await setStock(token1, orgAProduct, orgALocA, 5);

    const orgBLoc = await createLocation(token2, 'Org B Warehouse');
    const orgBProduct = await createProduct(token2, 'XFER-008');

    // Org 1 tries to use Org 2's product
    const res1 = await request(app)
      .post('/inventory/transfer')
      .set('Authorization', `Bearer ${token1}`)
      .send({ product_id: orgBProduct, from_location_id: orgALocA, to_location_id: orgALocB, qty: 1 });
    expect(res1.status).toBe(400);

    // Org 1 tries to use Org 2's location as the destination
    const res2 = await request(app)
      .post('/inventory/transfer')
      .set('Authorization', `Bearer ${token1}`)
      .send({ product_id: orgAProduct, from_location_id: orgALocA, to_location_id: orgBLoc, qty: 1 });
    expect(res2.status).toBe(400);

    // Org 2 cannot see or receive Org 1's transfer
    const orgATransfer = await request(app)
      .post('/inventory/transfer')
      .set('Authorization', `Bearer ${token1}`)
      .send({ product_id: orgAProduct, from_location_id: orgALocA, to_location_id: orgALocB, qty: 1 });
    expect(orgATransfer.status).toBe(201);

    const crossTenantReceive = await request(app)
      .post(`/inventory/transfers/${orgATransfer.body.transfer.id}/receive`)
      .set('Authorization', `Bearer ${token2}`);
    expect(crossTenantReceive.status).toBe(404);
  });
});
