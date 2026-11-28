import { Router, Request, Response } from 'express';
import { Role } from '@prisma/client';
import { requireAuth } from '../middleware/tenant';
import { requireRole } from '../middleware/role';
import { WEBHOOK_EVENTS, generateWebhookSecret, isWebhookUrlAllowed, sendTestPing } from '../services/webhooks';

export const webhooksRouter = Router();

webhooksRouter.use(requireAuth);
webhooksRouter.use(requireRole(Role.admin));

const PUBLIC_SELECT = { id: true, url: true, events: true, active: true, created_at: true };

function validEvents(events: any): events is string[] {
  return (
    Array.isArray(events) &&
    events.length > 0 &&
    events.every((e: any) => (WEBHOOK_EVENTS as readonly string[]).includes(e))
  );
}

// GET /webhooks/events -> the catalogue of subscribable events
webhooksRouter.get('/events', (req: Request, res: Response) => {
  res.json({ events: WEBHOOK_EVENTS });
});

// GET /webhooks
webhooksRouter.get('/', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const endpoints = await db.webhookEndpoint.findMany({ orderBy: { created_at: 'desc' }, select: PUBLIC_SELECT });
    return res.json({ endpoints });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /webhooks -> the signing secret is returned exactly once
webhooksRouter.post('/', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const { url, events } = req.body || {};
    if (typeof url !== 'string') return res.status(400).json({ error: 'url is required' });
    const allowed = isWebhookUrlAllowed(url);
    if (!allowed.ok) return res.status(400).json({ error: allowed.reason });
    if (!validEvents(events)) {
      return res.status(400).json({ error: `events must be a non-empty subset of: ${WEBHOOK_EVENTS.join(', ')}` });
    }

    const secret = generateWebhookSecret();
    const endpoint = await db.webhookEndpoint.create({
      data: { url, events: Array.from(new Set(events)), secret },
      select: PUBLIC_SELECT,
    });
    return res.status(201).json({ endpoint, secret });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// PATCH /webhooks/:id  (toggle active / change subscribed events)
webhooksRouter.patch('/:id', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const existing = await db.webhookEndpoint.findFirst({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Webhook endpoint not found' });

    const data: any = {};
    if (typeof req.body?.active === 'boolean') data.active = req.body.active;
    if (req.body?.events !== undefined) {
      if (!validEvents(req.body.events)) {
        return res.status(400).json({ error: `events must be a non-empty subset of: ${WEBHOOK_EVENTS.join(', ')}` });
      }
      data.events = Array.from(new Set(req.body.events));
    }
    const endpoint = await db.webhookEndpoint.update({ where: { id: existing.id }, data, select: PUBLIC_SELECT });
    return res.json({ endpoint });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /webhooks/:id
webhooksRouter.delete('/:id', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const existing = await db.webhookEndpoint.findFirst({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Webhook endpoint not found' });
    await db.webhookEndpoint.delete({ where: { id: existing.id } });
    return res.status(204).send();
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /webhooks/:id/deliveries
webhooksRouter.get('/:id/deliveries', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const existing = await db.webhookEndpoint.findFirst({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Webhook endpoint not found' });
    const deliveries = await db.webhookDelivery.findMany({
      where: { endpoint_id: existing.id },
      orderBy: { created_at: 'desc' },
      take: 50,
      select: {
        id: true, event: true, status: true, attempts: true,
        response_status: true, last_error: true, created_at: true, delivered_at: true,
      },
    });
    return res.json({ deliveries });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /webhooks/:id/test -> sends a signed "ping" to this endpoint only
webhooksRouter.post('/:id/test', async (req: Request, res: Response): Promise<any> => {
  try {
    const db = (req as any).db;
    const existing = await db.webhookEndpoint.findFirst({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Webhook endpoint not found' });
    const delivery = await sendTestPing((req as any).orgId, existing.id);
    return res.status(202).json({ delivery_id: delivery.id });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});
