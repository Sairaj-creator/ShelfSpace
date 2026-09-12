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
  return { org, user };
}

describe('Layer 9 - Suppliers & Purchase Orders', () => {
  let token1: string;
  let orgId1: string;
  let userId1: string;

  let token2: string;
  let orgId2: string;

  beforeAll(async () => {
    // Org 1 (Owner)
    const { user, org } = await createOrganizationAndUser('org1_layer9@test.com', 'owner');
    orgId1 = org.id;
    userId1 = user.id;
    token1 = sign({ userId: user.id, orgId: org.id, role: user.role }, process.env.JWT_SECRET || 'testsecret');

    // Org 2 (Owner)
    const { user: user2, org: org2 } = await createOrganizationAndUser('org2_layer9@test.com', 'owner');
    orgId2 = org2.id;
    token2 = sign({ userId: user2.id, orgId: org2.id, role: user2.role }, process.env.JWT_SECRET || 'testsecret');
  });

  afterAll(async () => {
    // PurchaseOrderItem restricts deletion of its product/location (same convention as OrderItem),
    // so it must be cleared before the org cascade can remove the products/POs it references.
    await prisma.purchaseOrderItem.deleteMany({ where: { purchase_order: { org_id: { in: [orgId1, orgId2] } } } });
    await prisma.organization.deleteMany({ where: { id: { in: [orgId1, orgId2] } } });
  });

  it('should create and retrieve a supplier', async () => {
    const res = await request(app)
      .post('/suppliers')
      .set('Authorization', `Bearer ${token1}`)
      .send({ name: 'Acme Corp', email: 'acme@example.com' });

    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Acme Corp');

    const getRes = await request(app)
      .get('/suppliers')
      .set('Authorization', `Bearer ${token1}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.length).toBe(1);
    expect(getRes.body[0].id).toBe(res.body.id);
  });

  it('should enforce tenant isolation on suppliers', async () => {
    const getRes = await request(app)
      .get('/suppliers')
      .set('Authorization', `Bearer ${token2}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.length).toBe(0);
  });

  it('should run a full PO lifecycle', async () => {
    // 1. Create Supplier
    const suppRes = await request(app)
      .post('/suppliers')
      .set('Authorization', `Bearer ${token1}`)
      .send({ name: 'Tech Supplies' });
    const supplierId = suppRes.body.id;

    // 2. Create Product and Location
    const locRes = await request(app)
      .post('/locations')
      .set('Authorization', `Bearer ${token1}`)
      .send({ name: 'Main Warehouse' });
    const locationId = locRes.body.location.id;

    const prodRes = await request(app)
      .post('/products')
      .set('Authorization', `Bearer ${token1}`)
      .send({ name: 'Laptop', sku: 'LAP-001', price: 100000, supplier_id: supplierId });
    const productId = prodRes.body.product.id;

    // 3. Create Draft PO
    const poRes = await request(app)
      .post('/purchase-orders')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        supplier_id: supplierId,
        items: [
          { product_id: productId, location_id: locationId, qty_ordered: 10, unit_price: 90000 }
        ]
      });
    expect(poRes.status).toBe(201);
    expect(poRes.body.status).toBe('draft');
    expect(poRes.body.total).toBe(900000);
    
    const poId = poRes.body.id;
    const poItemId = poRes.body.items[0].id;

    // 4. Send PO
    const sendRes = await request(app)
      .post(`/purchase-orders/${poId}/send`)
      .set('Authorization', `Bearer ${token1}`);
    expect(sendRes.status).toBe(200);
    expect(sendRes.body.status).toBe('sent');

    // 5. Partially Receive PO (5 items)
    const recvRes1 = await request(app)
      .post(`/purchase-orders/${poId}/receive`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ items: [{ id: poItemId, qty_received: 5 }] });
    expect(recvRes1.status).toBe(200);
    expect(recvRes1.body.status).toBe('partially_received');

    // Verify inventory incremented by 5
    const getProd1 = await request(app)
      .get(`/products/${productId}`)
      .set('Authorization', `Bearer ${token1}`);
    const inv1 = getProd1.body.product.inventory_levels.find((i: any) => i.location_id === locationId);
    expect(inv1.stock_qty).toBe(5);

    // 6. Receive remaining (5 items)
    const recvRes2 = await request(app)
      .post(`/purchase-orders/${poId}/receive`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ items: [{ id: poItemId, qty_received: 5 }] });
    expect(recvRes2.status).toBe(200);
    expect(recvRes2.body.status).toBe('received');

    // Verify inventory incremented to 10
    const getProd2 = await request(app)
      .get(`/products/${productId}`)
      .set('Authorization', `Bearer ${token1}`);
    const inv2 = getProd2.body.product.inventory_levels.find((i: any) => i.location_id === locationId);
    expect(inv2.stock_qty).toBe(10);
  });
});
