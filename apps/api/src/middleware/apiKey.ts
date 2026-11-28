import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { prisma, scopedPrisma } from '../db';

export const API_KEY_PREFIX = 'ss_live_';

export function hashApiKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex');
}

export function generateApiKey() {
  const key = API_KEY_PREFIX + crypto.randomBytes(24).toString('hex');
  return { key, prefix: key.slice(0, 12), hash: hashApiKey(key) };
}

function extractKey(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) return header.slice(7).trim();
  const alt = req.header('X-API-Key');
  return alt ? alt.trim() : null;
}

/**
 * Authenticates server-to-server requests with an API key (separate from user JWTs).
 * Attaches req.orgId and a tenant-scoped req.db, exactly like requireAuth does.
 */
export const requireApiKey = (scope: string) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const raw = extractKey(req);
    if (!raw || !raw.startsWith(API_KEY_PREFIX)) {
      return res.status(401).json({ error: 'Missing or invalid API key' });
    }

    const record = await prisma.apiKey.findUnique({ where: { key_hash: hashApiKey(raw) } });
    if (!record || record.revoked_at) {
      return res.status(401).json({ error: 'Missing or invalid API key' });
    }
    if (!record.scopes.includes(scope)) {
      return res.status(403).json({ error: `API key is missing the '${scope}' scope` });
    }

    // Best-effort usage tracking, throttled to one write per minute per key.
    if (!record.last_used_at || Date.now() - record.last_used_at.getTime() > 60_000) {
      prisma.apiKey.update({ where: { id: record.id }, data: { last_used_at: new Date() } }).catch(() => {});
    }

    (req as any).orgId = record.org_id;
    (req as any).apiKey = { id: record.id, name: record.name };
    (req as any).db = scopedPrisma(record.org_id);
    next();
  } catch (err) {
    console.error('API key auth error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};
