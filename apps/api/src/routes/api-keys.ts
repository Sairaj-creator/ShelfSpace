import { Router, Request, Response } from 'express';
import { Role } from '@prisma/client';
import { requireAuth } from '../middleware/tenant';
import { requireRole } from '../middleware/role';
import { generateApiKey } from '../middleware/apiKey';

export const apiKeysRouter = Router();

apiKeysRouter.use(requireAuth);
apiKeysRouter.use(requireRole(Role.admin));

const SELECT = { id: true, name: true, key_prefix: true, scopes: true, last_used_at: true, revoked_at: true, created_at: true };

// GET /api-keys
apiKeysRouter.get('/', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const api_keys = await db.apiKey.findMany({ orderBy: { created_at: 'desc' }, select: SELECT });
    return res.json({ api_keys });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api-keys  -> the plaintext key is returned exactly once
apiKeysRouter.post('/', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > 80) {
      return res.status(400).json({ error: 'name is required (max 80 characters)' });
    }
    const { key, prefix, hash } = generateApiKey();
    const record = await db.apiKey.create({
      data: { name, key_prefix: prefix, key_hash: hash, scopes: ['read'], created_by: (req as any).user.userId },
      select: SELECT,
    });
    return res.status(201).json({ api_key: record, key });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api-keys/:id  -> revoke (row kept for history, can no longer authenticate)
apiKeysRouter.delete('/:id', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const existing = await db.apiKey.findFirst({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'API key not found' });
    await db.apiKey.update({ where: { id: existing.id }, data: { revoked_at: new Date() } });
    return res.status(204).send();
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});
