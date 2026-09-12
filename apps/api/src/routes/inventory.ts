import { Router, Request, Response } from 'express';
import { requireAuth } from '../middleware/tenant';
import { requireRole } from '../middleware/role';
import { Role, TransferStatus } from '@prisma/client';
import { createAuditEntry } from '../services/audit';
import { findOwnedProduct, findOwnedLocation } from '../lib/ownership';

export const inventoryRouter = Router();

inventoryRouter.use(requireAuth);

// GET /inventory/transfers (must be registered before the /:productId catch-all)
inventoryRouter.get('/transfers', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const transfers = await db.inventoryTransfer.findMany({
      orderBy: { created_at: 'desc' },
      include: { product: true, from_location: true, to_location: true },
    });
    return res.json({ transfers });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /inventory/:productId
inventoryRouter.get('/:productId', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const orgId = (req as any).orgId;
    const productId = req.params.productId;

    const product = await db.product.findUnique({
      where: { id: productId }
    });

    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const inventoryLevels = await db.inventoryLevel.findMany({
      where: { product_id: productId },
      include: { location: true },
      orderBy: { location: { created_at: 'asc' } }
    });

    return res.json({ inventoryLevels });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /inventory/adjust
inventoryRouter.post('/adjust', requireRole(Role.staff), async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const orgId = (req as any).orgId;
    const currentUser = (req as any).user;
    const { product_id, location_id, qty_change } = req.body;

    if (!product_id || !location_id || typeof qty_change !== 'number') {
      return res.status(400).json({ error: 'Missing required fields: product_id, location_id, qty_change' });
    }

    const updated = await db.$transaction(async (tx: any) => {
      const product = await tx.product.findFirst({ where: { id: product_id, org_id: orgId } });
      if (!product) throw new Error('Product not found');

      const location = await tx.location.findUnique({ where: { id: location_id, org_id: orgId } });
      if (!location) throw new Error('Location not found or unauthorized');

      let inventory = await tx.inventoryLevel.findUnique({
        where: { product_id_location_id: { product_id, location_id } }
      });

      let oldStock = 0;
      let newStock = qty_change;

      if (!inventory) {
        if (qty_change < 0) throw new Error('Cannot reduce stock below zero');
        inventory = await tx.inventoryLevel.create({
          data: {
            product_id,
            location_id,
            stock_qty: qty_change,
            low_stock_threshold: 5
          }
        });
      } else {
        oldStock = inventory.stock_qty;
        newStock = oldStock + qty_change;
        if (newStock < 0) throw new Error('Cannot reduce stock below zero');
        inventory = await tx.inventoryLevel.update({
          where: { id: inventory.id },
          data: { stock_qty: newStock }
        });
      }

      await createAuditEntry(tx, {
        orgId,
        actorId: currentUser.userId,
        action: 'STOCK_UPDATED',
        targetId: inventory.id,
        details: { old_stock: oldStock, new_stock: newStock, location_id }
      });

      return inventory;
    });

    return res.json({ inventoryLevel: updated });
  } catch (error: any) {
    console.error(error);
    return res.status(400).json({ error: error.message || 'Internal server error' });
  }
});

// POST /inventory/transfer
inventoryRouter.post('/transfer', requireRole(Role.staff), async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const orgId = (req as any).orgId;
    const currentUser = (req as any).user;
    const { product_id, from_location_id, to_location_id, qty } = req.body;

    if (!product_id || !from_location_id || !to_location_id || typeof qty !== 'number' || qty <= 0) {
      return res.status(400).json({ error: 'Missing required fields: product_id, from_location_id, to_location_id, positive qty' });
    }
    if (from_location_id === to_location_id) {
      return res.status(400).json({ error: 'from_location_id and to_location_id must be different' });
    }

    const product = await findOwnedProduct(db, product_id);
    if (!product) return res.status(400).json({ error: 'Product not found or unauthorized' });

    const fromLocation = await findOwnedLocation(db, orgId, from_location_id);
    if (!fromLocation) return res.status(400).json({ error: 'Source location not found or unauthorized' });

    const toLocation = await findOwnedLocation(db, orgId, to_location_id);
    if (!toLocation) return res.status(400).json({ error: 'Destination location not found or unauthorized' });

    const transfer = await db.$transaction(async (tx: any) => {
      const sourceInventory = await tx.inventoryLevel.findUnique({
        where: { product_id_location_id: { product_id, location_id: from_location_id } }
      });
      if (!sourceInventory || sourceInventory.stock_qty < qty) {
        throw new Error('Insufficient stock at source location');
      }

      // Atomic conditional decrement: fails (P2025) if a concurrent transfer already took the stock
      try {
        await tx.inventoryLevel.update({
          where: { id: sourceInventory.id, stock_qty: { gte: qty } },
          data: { stock_qty: { decrement: qty } }
        });
      } catch (e: any) {
        if (e.code === 'P2025') {
          throw new Error('Insufficient stock at source location due to concurrent update');
        }
        throw e;
      }

      const created = await tx.inventoryTransfer.create({
        data: {
          product_id,
          from_location_id,
          to_location_id,
          qty,
          status: TransferStatus.in_transit,
        }
      });

      await createAuditEntry(tx, {
        orgId,
        actorId: currentUser.userId,
        action: 'STOCK_TRANSFER_INITIATED',
        targetId: created.id,
        details: { product_id, from_location_id, to_location_id, qty }
      });

      return created;
    });

    return res.status(201).json({ transfer });
  } catch (error: any) {
    console.error('Error initiating transfer:', error);
    return res.status(400).json({ error: error.message || 'Failed to initiate transfer' });
  }
});

// POST /inventory/transfers/:id/receive
inventoryRouter.post('/transfers/:id/receive', requireRole(Role.staff), async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const orgId = (req as any).orgId;
    const currentUser = (req as any).user;
    const transferId = req.params.id;

    const transfer = await db.inventoryTransfer.findUnique({ where: { id: transferId } });
    if (!transfer) return res.status(404).json({ error: 'Transfer not found' });
    if (transfer.status !== TransferStatus.in_transit) {
      return res.status(400).json({ error: `Transfer is already ${transfer.status}` });
    }

    const updated = await db.$transaction(async (tx: any) => {
      await tx.inventoryLevel.upsert({
        where: {
          product_id_location_id: {
            product_id: transfer.product_id,
            location_id: transfer.to_location_id,
          }
        },
        update: { stock_qty: { increment: transfer.qty } },
        create: {
          product_id: transfer.product_id,
          location_id: transfer.to_location_id,
          stock_qty: transfer.qty,
          low_stock_threshold: 0,
        }
      });

      const updatedTransfer = await tx.inventoryTransfer.update({
        where: { id: transferId },
        data: { status: TransferStatus.completed, completed_at: new Date() }
      });

      await createAuditEntry(tx, {
        orgId,
        actorId: currentUser.userId,
        action: 'STOCK_TRANSFER_RECEIVED',
        targetId: transferId,
        details: { product_id: transfer.product_id, to_location_id: transfer.to_location_id, qty: transfer.qty }
      });

      return updatedTransfer;
    });

    return res.json({ transfer: updated });
  } catch (error: any) {
    console.error('Error receiving transfer:', error);
    return res.status(400).json({ error: error.message || 'Failed to receive transfer' });
  }
});

// POST /inventory/transfers/:id/cancel
inventoryRouter.post('/transfers/:id/cancel', requireRole(Role.staff), async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const orgId = (req as any).orgId;
    const currentUser = (req as any).user;
    const transferId = req.params.id;

    const transfer = await db.inventoryTransfer.findUnique({ where: { id: transferId } });
    if (!transfer) return res.status(404).json({ error: 'Transfer not found' });
    if (transfer.status !== TransferStatus.in_transit) {
      return res.status(400).json({ error: `Transfer is already ${transfer.status}` });
    }

    const updated = await db.$transaction(async (tx: any) => {
      // Reverse the original decrement from the source location
      await tx.inventoryLevel.update({
        where: { product_id_location_id: { product_id: transfer.product_id, location_id: transfer.from_location_id } },
        data: { stock_qty: { increment: transfer.qty } }
      });

      const updatedTransfer = await tx.inventoryTransfer.update({
        where: { id: transferId },
        data: { status: TransferStatus.cancelled }
      });

      await createAuditEntry(tx, {
        orgId,
        actorId: currentUser.userId,
        action: 'STOCK_TRANSFER_CANCELLED',
        targetId: transferId,
        details: { product_id: transfer.product_id, from_location_id: transfer.from_location_id, qty: transfer.qty }
      });

      return updatedTransfer;
    });

    return res.json({ transfer: updated });
  } catch (error: any) {
    console.error('Error cancelling transfer:', error);
    return res.status(400).json({ error: error.message || 'Failed to cancel transfer' });
  }
});
