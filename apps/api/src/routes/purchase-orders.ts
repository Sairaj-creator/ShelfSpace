import { Router, Request, Response } from 'express';
import { requireAuth } from '../middleware/tenant';
import { requireRole } from '../middleware/role';
import { Role, POStatus } from '@prisma/client';
import { prisma } from '../db';
import { createAuditEntry } from '../services/audit';
import { findOwnedSupplier, findOwnedProduct, findOwnedLocation } from '../lib/ownership';

export const purchaseOrdersRouter = Router();

purchaseOrdersRouter.use(requireAuth);

// GET /purchase-orders
purchaseOrdersRouter.get('/', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const pos = await db.purchaseOrder.findMany({
      orderBy: { created_at: 'desc' },
      include: {
        supplier: true,
        items: true,
      }
    });
    return res.json(pos);
  } catch (error: any) {
    console.error('Error fetching POs:', error);
    return res.status(500).json({ error: 'Failed to fetch POs' });
  }
});

// GET /purchase-orders/:id
purchaseOrdersRouter.get('/:id', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const po = await db.purchaseOrder.findUnique({
      where: { id: req.params.id },
      include: {
        supplier: true,
        items: {
          include: {
            product: true,
            location: true,
          }
        },
      }
    });

    if (!po) {
      return res.status(404).json({ error: 'PO not found' });
    }

    return res.json(po);
  } catch (error: any) {
    console.error('Error fetching PO:', error);
    return res.status(500).json({ error: 'Failed to fetch PO' });
  }
});

// POST /purchase-orders
purchaseOrdersRouter.post('/', requireRole(Role.admin), async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const orgId = (req as any).orgId;
    const { supplier_id, items } = req.body; // items: [{ product_id, location_id, qty_ordered, unit_price }]

    if (!supplier_id || !items || !items.length) {
      return res.status(400).json({ error: 'supplier_id and items are required' });
    }

    const supplier = await findOwnedSupplier(db, supplier_id);
    if (!supplier) {
      return res.status(400).json({ error: 'Supplier not found or unauthorized' });
    }

    let total = 0;
    const poItemsData = [];
    for (const item of items) {
      const product = await findOwnedProduct(db, item.product_id);
      if (!product) {
        return res.status(400).json({ error: `Product not found or unauthorized (ID: ${item.product_id})` });
      }

      const location = await findOwnedLocation(db, orgId, item.location_id);
      if (!location) {
        return res.status(400).json({ error: `Location not found or unauthorized (ID: ${item.location_id})` });
      }

      const lineTotal = item.qty_ordered * item.unit_price;
      total += lineTotal;
      poItemsData.push({
        product_id: item.product_id,
        location_id: item.location_id,
        qty_ordered: item.qty_ordered,
        unit_price: item.unit_price,
      });
    }

    const po = await db.purchaseOrder.create({
      data: {
        supplier_id,
        total,
        status: POStatus.draft,
        items: {
          create: poItemsData,
        },
      },
      include: { items: true },
    });

    await createAuditEntry(db, {
      orgId,
      actorId: (req as any).user.userId,
      action: 'PO_CREATED',
      targetId: po.id,
      details: { supplier_id, total },
    });

    return res.status(201).json(po);
  } catch (error: any) {
    console.error('Error creating PO:', error);
    return res.status(500).json({ error: 'Failed to create PO' });
  }
});

// POST /purchase-orders/:id/send
purchaseOrdersRouter.post('/:id/send', requireRole(Role.admin), async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const orgId = (req as any).orgId;
    const poId = req.params.id;

    const po = await db.purchaseOrder.findUnique({ where: { id: poId } });
    if (!po) return res.status(404).json({ error: 'PO not found' });
    if (po.status !== POStatus.draft) {
      return res.status(400).json({ error: 'Only draft POs can be sent' });
    }

    const updated = await db.purchaseOrder.update({
      where: { id: poId },
      data: { status: POStatus.sent },
    });

    await createAuditEntry(db, {
      orgId,
      actorId: (req as any).user.userId,
      action: 'PO_SENT',
      targetId: po.id,
    });

    return res.json(updated);
  } catch (error: any) {
    console.error('Error sending PO:', error);
    return res.status(500).json({ error: 'Failed to send PO' });
  }
});

// POST /purchase-orders/:id/receive
purchaseOrdersRouter.post('/:id/receive', requireRole(Role.staff), async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const orgId = (req as any).orgId;
    const poId = req.params.id;
    const { items } = req.body; // items: [{ id: "po-item-id", qty_received: 5 }]

    if (!items || !Array.isArray(items)) {
      return res.status(400).json({ error: 'items array is required' });
    }

    // Unscoped Prisma transaction to ensure atomicity, manually enforcing tenant scoped by pre-checking
    const po = await db.purchaseOrder.findUnique({
      where: { id: poId },
      include: { items: true },
    });

    if (!po) return res.status(404).json({ error: 'PO not found' });
    if (po.status === POStatus.draft) {
      return res.status(400).json({ error: 'Cannot receive a draft PO' });
    }
    if (po.status === POStatus.received) {
      return res.status(400).json({ error: 'PO is already fully received' });
    }

    const result = await prisma.$transaction(async (tx) => {
      let anyItemFullyReceived = false;
      let allItemsFullyReceived = true;

      for (const item of items) {
        const poItem = po.items.find((i: any) => i.id === item.id);
        if (!poItem) throw new Error(`PO Item ${item.id} not found in this PO`);

        const receiveQty = parseInt(item.qty_received, 10);
        if (isNaN(receiveQty) || receiveQty <= 0) continue;

        // Ensure we don't receive more than ordered (optional business logic, but typical)
        const remainingToReceive = poItem.qty_ordered - poItem.qty_received;
        const actualReceive = Math.min(receiveQty, remainingToReceive);
        if (actualReceive <= 0) continue;

        // 1. Update PO Item
        const updatedItem = await tx.purchaseOrderItem.update({
          where: { id: poItem.id },
          data: { qty_received: { increment: actualReceive } },
        });

        // 2. Increment InventoryLevel (upsert to be safe, or update if it exists)
        // Note: Prisma upsert requires unique where, which InventoryLevel has on [product_id, location_id]
        await tx.inventoryLevel.upsert({
          where: {
            product_id_location_id: {
              product_id: poItem.product_id,
              location_id: poItem.location_id,
            }
          },
          update: {
            stock_qty: { increment: actualReceive }
          },
          create: {
            product_id: poItem.product_id,
            location_id: poItem.location_id,
            stock_qty: actualReceive,
            low_stock_threshold: 0,
          }
        });

        if (updatedItem.qty_received >= updatedItem.qty_ordered) {
          anyItemFullyReceived = true;
        } else {
          allItemsFullyReceived = false;
        }
      }

      // Check if all items across the whole PO are now received
      const currentItems = await tx.purchaseOrderItem.findMany({ where: { purchase_order_id: poId } });
      const isFullyReceived = currentItems.every(i => i.qty_received >= i.qty_ordered);
      
      const newStatus = isFullyReceived ? POStatus.received : POStatus.partially_received;
      
      const updatedPo = await tx.purchaseOrder.update({
        where: { id: poId },
        data: { status: newStatus },
      });

      await createAuditEntry(tx, {
        orgId,
        actorId: (req as any).user.userId,
        action: 'PO_RECEIVED',
        targetId: poId,
        details: { items },
      });

      return updatedPo;
    });

    return res.json(result);
  } catch (error: any) {
    console.error('Error receiving PO:', error);
    return res.status(500).json({ error: error.message || 'Failed to receive PO' });
  }
});
