import crypto from 'crypto';
import { prisma } from '../db';

export const WEBHOOK_EVENTS = ['order.created', 'order.fulfilled', 'stock.low'] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number] | 'ping';

export const MAX_DELIVERY_ATTEMPTS = 5;

export function generateWebhookSecret(): string {
  return 'whsec_' + crypto.randomBytes(24).toString('hex');
}

// Stripe-style signature: HMAC-SHA256 over "<timestamp>.<raw body>".
export function signPayload(secret: string, timestamp: number, body: string): string {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

// Reject obviously internal targets in production (basic SSRF guard).
export function isWebhookUrlAllowed(rawUrl: string): { ok: boolean; reason?: string } {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Invalid URL' };
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    return { ok: false, reason: 'URL must use http or https' };
  }
  if (process.env.NODE_ENV === 'production') {
    if (url.protocol !== 'https:') return { ok: false, reason: 'URL must use https in production' };
    const host = url.hostname.toLowerCase();
    const isPrivate =
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === '[::1]' ||
      host === '0.0.0.0' ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host);
    if (isPrivate) return { ok: false, reason: 'URL must not point to a private or internal address' };
  }
  return { ok: true };
}

async function createAndQueueDelivery(orgId: string, endpointId: string, event: WebhookEvent, data: unknown, attempts: number) {
  const payload = {
    id: crypto.randomUUID(),
    event,
    created_at: new Date().toISOString(),
    data,
  };
  const delivery = await prisma.webhookDelivery.create({
    data: { org_id: orgId, endpoint_id: endpointId, event, payload: payload as any },
  });
  // Lazy import: lib/queue -> worker -> this module would otherwise form an import cycle.
  const { enqueueJob } = await import('../lib/queue');
  await enqueueJob(
    'webhookDelivery',
    { deliveryId: delivery.id },
    { attempts, backoff: { type: 'exponential', delay: 5000 } }
  );
  return delivery;
}

/**
 * Fan an event out to every active endpoint of the org that subscribed to it.
 * Never throws: webhook problems must not break the request that triggered them.
 */
export async function emitWebhookEvent(orgId: string, event: WebhookEvent, data: unknown): Promise<void> {
  try {
    const endpoints = await prisma.webhookEndpoint.findMany({
      where: { org_id: orgId, active: true, events: { has: event } },
    });
    for (const endpoint of endpoints) {
      await createAndQueueDelivery(orgId, endpoint.id, event, data, MAX_DELIVERY_ATTEMPTS);
    }
  } catch (err) {
    console.error('[Webhooks] Failed to emit event', event, err);
  }
}

/** Send a signed "ping" to one specific endpoint (single attempt). */
export async function sendTestPing(orgId: string, endpointId: string) {
  return createAndQueueDelivery(orgId, endpointId, 'ping', { message: 'Hello from ShelfSpace' }, 1);
}

/** Attempt one delivery. Throws when a retry should be scheduled (queue mode only). */
export async function deliverWebhook(deliveryId: string): Promise<void> {
  const delivery = await prisma.webhookDelivery.findUnique({
    where: { id: deliveryId },
    include: { endpoint: true },
  });
  if (!delivery || delivery.status === 'success') return;

  const { endpoint } = delivery;
  const body = JSON.stringify(delivery.payload);
  const timestamp = Math.floor(Date.now() / 1000);
  const attempts = delivery.attempts + 1;

  let responseStatus: number | null = null;
  let error: string | null = null;

  try {
    if (!endpoint.active && delivery.event !== 'ping') throw new Error('Endpoint is disabled');
    const allowed = isWebhookUrlAllowed(endpoint.url);
    if (!allowed.ok) throw new Error(allowed.reason);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(endpoint.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'ShelfSpace-Webhooks/1.0',
          'X-ShelfSpace-Event': delivery.event,
          'X-ShelfSpace-Delivery': delivery.id,
          'X-ShelfSpace-Signature': `t=${timestamp},v1=${signPayload(endpoint.secret, timestamp, body)}`,
        },
        body,
        signal: controller.signal,
        redirect: 'manual',
      });
      responseStatus = res.status;
      if (res.status < 200 || res.status >= 300) error = `Endpoint responded with HTTP ${res.status}`;
    } finally {
      clearTimeout(timer);
    }
  } catch (err: any) {
    error = err?.name === 'AbortError' ? 'Request timed out' : err?.message || 'Delivery failed';
  }

  const success = error === null;
  const exhausted = attempts >= MAX_DELIVERY_ATTEMPTS || delivery.event === 'ping';
  await prisma.webhookDelivery.update({
    where: { id: delivery.id },
    data: {
      attempts,
      response_status: responseStatus,
      last_error: error,
      status: success ? 'success' : exhausted ? 'failed' : 'pending',
      delivered_at: success ? new Date() : null,
    },
  });

  if (!success && !exhausted && process.env.NODE_ENV !== 'test') {
    throw new Error(error as string); // let BullMQ retry with backoff
  }
}
