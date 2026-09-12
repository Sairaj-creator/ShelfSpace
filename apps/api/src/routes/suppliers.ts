import { Router, Request, Response } from 'express';
import { requireAuth } from '../middleware/tenant';
import { requireRole } from '../middleware/role';
import { Role } from '@prisma/client';
import { createAuditEntry } from '../services/audit';

export const suppliersRouter = Router();

suppliersRouter.use(requireAuth);

// GET /suppliers
suppliersRouter.get('/', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const suppliers = await db.supplier.findMany({
      orderBy: { created_at: 'desc' },
    });
    return res.json(suppliers);
  } catch (error: any) {
    console.error('Error fetching suppliers:', error);
    return res.status(500).json({ error: 'Failed to fetch suppliers' });
  }
});

// POST /suppliers
suppliersRouter.post('/', requireRole(Role.admin), async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const orgId = (req as any).orgId;
    const { name, email, phone } = req.body;

    if (!name) {
      return res.status(400).json({ error: 'Name is required' });
    }

    const supplier = await db.supplier.create({
      data: {
        name,
        email,
        phone,
      },
    });

    await createAuditEntry(db, {
      orgId,
      actorId: (req as any).user.userId,
      action: 'SUPPLIER_CREATED',
      targetId: supplier.id,
      details: { name },
    });

    return res.status(201).json(supplier);
  } catch (error: any) {
    console.error('Error creating supplier:', error);
    return res.status(500).json({ error: 'Failed to create supplier' });
  }
});

// GET /suppliers/:id
suppliersRouter.get('/:id', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const supplier = await db.supplier.findUnique({
      where: { id: req.params.id },
    });

    if (!supplier) {
      return res.status(404).json({ error: 'Supplier not found' });
    }

    return res.json(supplier);
  } catch (error: any) {
    console.error('Error fetching supplier:', error);
    return res.status(500).json({ error: 'Failed to fetch supplier' });
  }
});

// PUT /suppliers/:id
suppliersRouter.put('/:id', requireRole(Role.admin), async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const orgId = (req as any).orgId;
    const { name, email, phone } = req.body;

    const supplier = await db.supplier.findUnique({ where: { id: req.params.id } });
    if (!supplier) {
      return res.status(404).json({ error: 'Supplier not found' });
    }

    const updated = await db.supplier.update({
      where: { id: req.params.id },
      data: {
        name: name !== undefined ? name : supplier.name,
        email: email !== undefined ? email : supplier.email,
        phone: phone !== undefined ? phone : supplier.phone,
      },
    });

    await createAuditEntry(db, {
      orgId,
      actorId: (req as any).user.userId,
      action: 'SUPPLIER_UPDATED',
      targetId: updated.id,
      details: { name: updated.name },
    });

    return res.json(updated);
  } catch (error: any) {
    console.error('Error updating supplier:', error);
    return res.status(500).json({ error: 'Failed to update supplier' });
  }
});

// DELETE /suppliers/:id
suppliersRouter.delete('/:id', requireRole(Role.admin), async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const orgId = (req as any).orgId;
    const supplier = await db.supplier.findUnique({ where: { id: req.params.id } });
    if (!supplier) {
      return res.status(404).json({ error: 'Supplier not found' });
    }

    await db.supplier.delete({ where: { id: req.params.id } });

    await createAuditEntry(db, {
      orgId,
      actorId: (req as any).user.userId,
      action: 'SUPPLIER_DELETED',
      targetId: supplier.id,
      details: { name: supplier.name },
    });

    return res.status(204).send();
  } catch (error: any) {
    console.error('Error deleting supplier:', error);
    return res.status(500).json({ error: 'Failed to delete supplier' });
  }
});
