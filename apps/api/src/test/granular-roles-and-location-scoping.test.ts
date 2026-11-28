import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { app } from '../app';
import { prisma } from '../db';
import * as queue from '../lib/queue';
import { sign } from 'jsonwebtoken';
import { Role } from '@prisma/client';
import bcrypt from 'bcrypt';

async function createOrgAndOwner(email: string) {
  const org = await prisma.organization.create({ data: { name: 'Test Org' } });
  const owner = await prisma.user.create({
    data: { email, password_hash: await bcrypt.hash('password', 10), role: Role.owner, org_id: org.id },
  });
  const token = sign({ userId: owner.id, orgId: org.id, role: owner.role }, process.env.JWT_SECRET || 'testsecret');
  return { org, owner, token };
}

async function createUser(orgId: string, email: string, role: Role, extra: Record<string, any> = {}) {
  const user = await prisma.user.create({
    data: { email, password_hash: await bcrypt.hash('password', 10), role, org_id: orgId, ...extra },
  });
  const token = sign({ userId: user.id, orgId, role: user.role }, process.env.JWT_SECRET || 'testsecret');
  return { user, token };
}

async function createLocation(token: string, name: string) {
  const res = await request(app).post('/locations').set('Authorization', `Bearer ${token}`).send({ name });
  return res.body.location.id as string;
}

async function createProduct(token: string, sku: string) {
  const res = await request(app).post('/products').set('Authorization', `Bearer ${token}`).send({ name: 'Widget', sku, price: 500 });
  return res.body.product.id as string;
}

async function setStock(token: string, product_id: string, location_id: string, qty: number) {
  await request(app).post('/inventory/adjust').set('Authorization', `Bearer ${token}`).send({ product_id, location_id, qty_change: qty });
}

describe('Layer 11 - Granular Roles & Permissions', () => {
  let orgId: string;
  let ownerToken: string;

  afterAll(async () => {
    if (orgId) {
      await prisma.orderItem.deleteMany({ where: { order: { org_id: orgId } } });
      await prisma.order.deleteMany({ where: { org_id: orgId } });
      await prisma.organization.deleteMany({ where: { id: orgId } });
    }
  });

  beforeAll(async () => {
    const setup = await createOrgAndOwner('owner_layer11@test.com');
    orgId = setup.org.id;
    ownerToken = setup.token;
  });

  describe('Accountant role', () => {
    it('can view the dashboard and audit logs, but cannot create an order', async () => {
      const { token } = await createUser(orgId, 'accountant1@test.com', Role.accountant);

      const dashboardRes = await request(app).get('/dashboard/metrics').set('Authorization', `Bearer ${token}`);
      expect(dashboardRes.status).toBe(200);

      const auditRes = await request(app).get('/audit-logs').set('Authorization', `Bearer ${token}`);
      expect(auditRes.status).toBe(200);

      const orderRes = await request(app)
        .post('/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ customer_name: 'Jane', items: [] });
      expect(orderRes.status).toBe(403);
    });

    it('cannot be invited with a privileged role', async () => {
      const res = await request(app)
        .post('/users/invite')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ email: 'wannabe-owner@test.com', role: 'owner' });
      expect(res.status).toBe(400);
    });
  });

  describe('Location-scoped staff', () => {
    it('can fulfill orders from their own location but not from another', async () => {
      const locA = await createLocation(ownerToken, 'Loc A');
      const locB = await createLocation(ownerToken, 'Loc B');
      const productId = await createProduct(ownerToken, 'LOC-001');
      await setStock(ownerToken, productId, locA, 10);
      await setStock(ownerToken, productId, locB, 10);

      const { token: staffToken } = await createUser(orgId, 'scoped-staff@test.com', Role.staff, { location_id: locA });

      // Location B has stock, but this staff member is scoped to Location A only
      const failedOrder = await request(app)
        .post('/orders')
        .set('Authorization', `Bearer ${staffToken}`)
        .send({ customer_name: 'Bob', items: [{ product_id: productId, qty: 5 }] });
      // Should still succeed because Location A also has stock; verify it actually used Location A
      expect(failedOrder.status).toBe(201);
      const usedLocationId = failedOrder.body.order.items[0].location_id;
      expect(usedLocationId).toBe(locA);

      // Now drain Location A so only Location B has stock left
      await setStock(ownerToken, productId, locA, -5); // 10 - 5 (order) - 5 (drain) = 0
      const insufficientRes = await request(app)
        .post('/orders')
        .set('Authorization', `Bearer ${staffToken}`)
        .send({ customer_name: 'Carol', items: [{ product_id: productId, qty: 3 }] });
      expect(insufficientRes.status).toBe(400);
      expect(insufficientRes.body.error).toMatch(/your assigned location/i);
    });

    it('cannot see or fulfill orders scoped to another location', async () => {
      const locA = await createLocation(ownerToken, 'Loc C');
      const locB = await createLocation(ownerToken, 'Loc D');
      const productId = await createProduct(ownerToken, 'LOC-002');
      await setStock(ownerToken, productId, locB, 10);

      const { token: staffAToken } = await createUser(orgId, 'staff-c@test.com', Role.staff, { location_id: locA });

      // Owner creates an order that gets fulfilled from Location B (staff A has no access there)
      const ownerOrder = await request(app)
        .post('/orders')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ customer_name: 'Dave', items: [{ product_id: productId, qty: 2 }] });
      expect(ownerOrder.status).toBe(201);
      const orderId = ownerOrder.body.order.id;

      const getRes = await request(app).get(`/orders/${orderId}`).set('Authorization', `Bearer ${staffAToken}`);
      expect(getRes.status).toBe(404);

      const patchRes = await request(app)
        .patch(`/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${staffAToken}`)
        .send({ status: 'fulfilled' });
      expect(patchRes.status).toBe(404);

      const listRes = await request(app).get('/orders').set('Authorization', `Bearer ${staffAToken}`);
      expect(listRes.body.orders.some((o: any) => o.id === orderId)).toBe(false);
    });
  });

  describe('View-only staff (can_fulfill_orders = false)', () => {
    it('can view orders but cannot create, update, or delete them', async () => {
      const loc = await createLocation(ownerToken, 'Loc E');
      const productId = await createProduct(ownerToken, 'LOC-003');
      await setStock(ownerToken, productId, loc, 10);

      const { token: viewOnlyToken } = await createUser(orgId, 'view-only@test.com', Role.staff, { can_fulfill_orders: false });

      const createRes = await request(app)
        .post('/orders')
        .set('Authorization', `Bearer ${viewOnlyToken}`)
        .send({ customer_name: 'Eve', items: [{ product_id: productId, qty: 1 }] });
      expect(createRes.status).toBe(403);

      const ownerOrder = await request(app)
        .post('/orders')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ customer_name: 'Frank', items: [{ product_id: productId, qty: 1 }] });
      const orderId = ownerOrder.body.order.id;

      const listRes = await request(app).get('/orders').set('Authorization', `Bearer ${viewOnlyToken}`);
      expect(listRes.status).toBe(200);
      expect(listRes.body.orders.some((o: any) => o.id === orderId)).toBe(true);

      const patchRes = await request(app)
        .patch(`/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${viewOnlyToken}`)
        .send({ status: 'fulfilled' });
      expect(patchRes.status).toBe(403);

      const deleteRes = await request(app).delete(`/orders/${orderId}`).set('Authorization', `Bearer ${viewOnlyToken}`);
      expect(deleteRes.status).toBe(403);
    });
  });

  describe('Admin management of location scope', () => {
    it('lets an admin assign and change a staff member\'s location via PATCH /users/:id', async () => {
      const locA = await createLocation(ownerToken, 'Loc F');
      const locB = await createLocation(ownerToken, 'Loc G');
      const { user } = await createUser(orgId, 'patchable-staff@test.com', Role.staff);

      const patchRes = await request(app)
        .patch(`/users/${user.id}`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ location_id: locA, can_fulfill_orders: false });
      expect(patchRes.status).toBe(200);
      expect(patchRes.body.user.location_id).toBe(locA);
      expect(patchRes.body.user.can_fulfill_orders).toBe(false);

      const rePatch = await request(app)
        .patch(`/users/${user.id}`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ location_id: locB });
      expect(rePatch.status).toBe(200);
      expect(rePatch.body.user.location_id).toBe(locB);
      // can_fulfill_orders untouched by the second patch
      expect(rePatch.body.user.can_fulfill_orders).toBe(false);
    });

    it('rejects assigning a location that does not belong to the org', async () => {
      const other = await createOrgAndOwner('otherorg_layer11@test.com');
      const otherLoc = await createLocation(other.token, 'Other Org Warehouse');
      const { user } = await createUser(orgId, 'bad-location-staff@test.com', Role.staff);

      const res = await request(app)
        .patch(`/users/${user.id}`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ location_id: otherLoc });
      expect(res.status).toBe(400);

      await prisma.organization.deleteMany({ where: { id: other.org.id } });
    });
  });

  describe('End-to-end invite flow', () => {
    it('invites an accountant through the real invite/accept flow with the right role', async () => {
      let inviteToken: string | undefined;
      const enqueueSpy = vi.spyOn(queue, 'enqueueJob').mockImplementation(async (name, data: any) => {
        if (name === 'sendEmail' && data.template === 'invite') {
          inviteToken = data.token;
        }
      });

      const inviteRes = await request(app)
        .post('/users/invite')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ email: 'invited-accountant@test.com', role: 'accountant' });
      expect(inviteRes.status).toBe(200);
      expect(inviteToken).toBeDefined();

      enqueueSpy.mockRestore();

      const acceptRes = await request(app)
        .post('/auth/accept-invite')
        .send({ token: inviteToken, password: 'password123' });
      expect(acceptRes.status).toBe(201);

      const created = await prisma.user.findFirst({ where: { email: 'invited-accountant@test.com' } });
      expect(created?.role).toBe(Role.accountant);
      expect(created?.org_id).toBe(orgId);
    });

    it('invites a location-scoped staff member through the real invite/accept flow', async () => {
      const loc = await createLocation(ownerToken, 'Loc H');
      let inviteToken: string | undefined;
      const enqueueSpy = vi.spyOn(queue, 'enqueueJob').mockImplementation(async (name, data: any) => {
        if (name === 'sendEmail' && data.template === 'invite') {
          inviteToken = data.token;
        }
      });

      const inviteRes = await request(app)
        .post('/users/invite')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ email: 'invited-scoped-staff@test.com', location_id: loc, can_fulfill_orders: false });
      expect(inviteRes.status).toBe(200);

      enqueueSpy.mockRestore();

      const acceptRes = await request(app)
        .post('/auth/accept-invite')
        .send({ token: inviteToken, password: 'password123' });
      expect(acceptRes.status).toBe(201);

      const created = await prisma.user.findFirst({ where: { email: 'invited-scoped-staff@test.com' } });
      expect(created?.role).toBe(Role.staff);
      expect(created?.location_id).toBe(loc);
      expect(created?.can_fulfill_orders).toBe(false);
    });
  });
});
