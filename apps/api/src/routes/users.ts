import { Router, Request, Response } from 'express';
import { requireAuth } from '../middleware/tenant';
import { requireRole } from '../middleware/role';
import { Role } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { prisma } from '../db';
import { createAuditEntry } from '../services/audit';
import { enqueueJob } from '../lib/queue';
import { findOwnedLocation } from '../lib/ownership';

// Roles an admin/owner may hand out via invite. owner/admin are excluded so an
// invite token can never be forged or reused to self-escalate to a privileged role.
const INVITABLE_ROLES: Role[] = [Role.staff, Role.accountant];

export const usersRouter = Router();

usersRouter.use(requireAuth);

import { getJwtSecret } from '../middleware/tenant';

// GET /users (list users in org)
usersRouter.get('/', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const users = await db.user.findMany({
      select: { id: true, email: true, role: true, created_at: true, location_id: true, can_fulfill_orders: true },
      orderBy: { created_at: 'asc' }
    });
    return res.json({ users });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /users/invite (Admin only)
usersRouter.post('/invite', requireRole(Role.admin), async (req: Request, res: Response): Promise<any> => {
  try {
    const { email, role, location_id, can_fulfill_orders } = req.body;
    if (!email) {
      return res.status(400).json({ error: 'Email is required' });
    }

    const invitedRole: Role = role || Role.staff;
    if (!INVITABLE_ROLES.includes(invitedRole)) {
      return res.status(400).json({ error: `role must be one of: ${INVITABLE_ROLES.join(', ')}` });
    }

    const orgId = (req as any).orgId;
    const db = (req as any).db;

    if (location_id) {
      const location = await findOwnedLocation(db, orgId, location_id);
      if (!location) {
        return res.status(400).json({ error: 'Location not found or unauthorized' });
      }
    }

    const existingMember = await db.user.findFirst({ where: { email } });
    if (existingMember) {
      return res.status(400).json({ error: 'User is already a member of this organization' });
    }

    // The invite token is signed server-side by an already-authorized admin/owner,
    // so — unlike client input — its role/location claims can be trusted at accept time.
    // INVITABLE_ROLES above is what keeps this from ever minting an owner/admin token.
    const token = jwt.sign(
      {
        email,
        orgId,
        role: invitedRole,
        location_id: location_id || null,
        can_fulfill_orders: can_fulfill_orders !== undefined ? !!can_fulfill_orders : true,
        isInvite: true,
      },
      getJwtSecret(),
      { expiresIn: '24h' }
    );

    const currentUser = (req as any).user;

    await db.$transaction(async (tx: any) => {
      await createAuditEntry(tx, {
        orgId,
        actorId: currentUser.userId,
        action: 'USER_INVITED',
        details: { invited_email: email, role: invitedRole, location_id: location_id || null }
      });
    });

    await enqueueJob('sendEmail', { to: email, subject: 'You have been invited to ShelfSpace', template: 'invite', token });

    return res.json({ message: 'Invite sent successfully' });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// PATCH /users/:id (Admin only) - assign/change a staff member's location scope and fulfillment flag
usersRouter.patch('/:id', requireRole(Role.admin), async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const orgId = (req as any).orgId;
    const currentUser = (req as any).user;
    const { location_id, can_fulfill_orders } = req.body;

    const targetUser = await db.user.findUnique({ where: { id: req.params.id } });
    if (!targetUser) return res.status(404).json({ error: 'User not found' });

    if (location_id !== undefined && location_id !== null) {
      const location = await findOwnedLocation(db, orgId, location_id);
      if (!location) {
        return res.status(400).json({ error: 'Location not found or unauthorized' });
      }
    }

    const updated = await db.user.update({
      where: { id: req.params.id },
      data: {
        location_id: location_id !== undefined ? location_id : targetUser.location_id,
        can_fulfill_orders: can_fulfill_orders !== undefined ? !!can_fulfill_orders : targetUser.can_fulfill_orders,
      },
      select: { id: true, email: true, role: true, location_id: true, can_fulfill_orders: true }
    });

    await createAuditEntry(db, {
      orgId,
      actorId: currentUser.userId,
      action: 'USER_UPDATED',
      targetId: updated.id,
      details: { location_id: updated.location_id, can_fulfill_orders: updated.can_fulfill_orders }
    });

    return res.json({ user: updated });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /users/:id (Owner only, cannot delete self)
usersRouter.delete('/:id', requireRole(Role.owner), async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const userId = req.params.id;
    const currentUser = (req as any).user;

    if (userId === currentUser.userId) {
      return res.status(400).json({ error: 'Cannot delete yourself' });
    }

    const userToDelete = await db.user.findUnique({ where: { id: userId } });
    if (!userToDelete) {
      return res.status(404).json({ error: 'User not found' });
    }

    const orgId = (req as any).orgId;

    await db.$transaction(async (tx: any) => {
      await tx.user.delete({ where: { id: userId } });
      await createAuditEntry(tx, {
        orgId,
        actorId: currentUser.userId,
        action: 'USER_REMOVED',
        targetId: userId,
        details: { removed_email: userToDelete.email }
      });
    });

    return res.json({ success: true });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});
