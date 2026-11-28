import { Worker, Job } from 'bullmq';
import { redisConnection } from './lib/redis';
import { prisma } from './db';
import { createAuditEntry } from './services/audit';
import Stripe from 'stripe';
import { deliverWebhook, emitWebhookEvent } from './services/webhooks';
import { deliverEmail } from './services/email';

export async function processJobInline(name: string, data: any) {
  switch (name) {
    case 'sendEmail': {
      console.log(`[Worker] Sending email to ${data.to}: ${data.subject}`);
      await deliverEmail(data);
      break;
    }
    case 'stripeWebhook': {
      // Handle stripe webhook logic here
      const event = data.event;
      try {
        switch (event.type) {
          case 'checkout.session.completed': {
            const session = event.data.object as Stripe.Checkout.Session;
            const orgId = session.client_reference_id;
            const customerId = session.customer as string;

            if (orgId) {
              // Idempotent update
              await prisma.organization.update({
                where: { id: orgId },
                data: {
                  stripe_customer_id: customerId,
                  plan: 'pro',
                  subscription_status: 'active',
                },
              });
            }
            break;
          }

          case 'invoice.paid': {
            const invoice = event.data.object as Stripe.Invoice;
            const customerId = invoice.customer as string;

            const org = await prisma.organization.findFirst({ where: { stripe_customer_id: customerId } });
            if (org) {
              await prisma.organization.update({
                where: { id: org.id },
                data: { subscription_status: 'active' },
              });
            }
            break;
          }

          case 'invoice.payment_failed': {
            const invoice = event.data.object as Stripe.Invoice;
            const customerId = invoice.customer as string;

            const org = await prisma.organization.findFirst({ where: { stripe_customer_id: customerId } });
            if (org) {
              await prisma.organization.update({
                where: { id: org.id },
                data: { subscription_status: 'past_due' },
              });
            }
            break;
          }

          case 'customer.subscription.deleted': {
            const subscription = event.data.object as Stripe.Subscription;
            const customerId = subscription.customer as string;

            const org = await prisma.organization.findFirst({ where: { stripe_customer_id: customerId } });
            if (org) {
              await prisma.organization.update({
                where: { id: org.id },
                data: { plan: 'free', subscription_status: 'canceled' },
              });
            }
            break;
          }
        }
      } catch (err) {
        console.error('[Worker] Stripe Webhook error:', err);
        throw err;
      }
      break;
    }
    case 'webhookDelivery': {
      await deliverWebhook(data.deliveryId);
      break;
    }
    case 'lowStockAlert': {
      const { productId } = data;
      const product = await prisma.product.findUnique({
        where: { id: productId },
        include: {
          inventory_levels: true,
          organization: {
            include: {
              users: {
                where: { role: { in: ['owner', 'admin'] } },
              }
            }
          }
        }
      });
      if (product) {
        const lowStockLevels = product.inventory_levels.filter((il: any) => il.stock_qty <= il.low_stock_threshold);
        if (lowStockLevels.length > 0) {
          for (const user of product.organization.users) {
            console.log(`[Worker] Low stock alert for ${product.name} (SKU: ${product.sku}) sent to ${user.email}`);
          }

          if (product.supplier_id) {
            const existingPo = await prisma.purchaseOrder.findFirst({
              where: {
                org_id: product.org_id,
                supplier_id: product.supplier_id,
                status: { in: ['draft', 'sent', 'partially_received'] },
                items: { some: { product_id: product.id } }
              }
            });

            if (!existingPo) {
              const poItems = lowStockLevels.map((il: any) => ({
                product_id: product.id,
                location_id: il.location_id,
                qty_ordered: Math.max(10, il.low_stock_threshold - il.stock_qty + 10),
                unit_price: product.price,
              }));

              const total = poItems.reduce((acc: number, item: any) => acc + (item.qty_ordered * item.unit_price), 0);

              const po = await prisma.purchaseOrder.create({
                data: {
                  org_id: product.org_id,
                  supplier_id: product.supplier_id,
                  status: 'draft',
                  total,
                  items: { create: poItems }
                }
              });
              console.log(`[Worker] Auto-suggested draft PO ${po.id} for product ${product.name}`);
            }
          }

          await emitWebhookEvent(product.org_id, 'stock.low', {
            product_id: product.id,
            name: product.name,
            sku: product.sku,
            levels: lowStockLevels.map((il: any) => ({
              location_id: il.location_id,
              stock_qty: il.stock_qty,
              low_stock_threshold: il.low_stock_threshold,
            })),
          });

          // Publish real-time SSE event for the organization
          if (redisConnection) {
            redisConnection.publish(
              `org_events:${product.org_id}`,
              JSON.stringify({ type: 'low_stock', productId: product.id, name: product.name, sku: product.sku })
            ).catch(err => console.error('[Worker] Redis publish error:', err));
          }
        }
      }
      break;
    }
    case 'csvImport': {
      const { orgId, userId, idempotencyKey, products } = data;
      try {
        const org = await prisma.organization.findUnique({ where: { id: orgId } });
        
        const createdProducts = await prisma.$transaction(async (tx: any) => {
          // Pre-filter duplicates
          const incomingSkus = products.map((p: any) => String(p.sku).trim().toUpperCase());
          const existingProducts = await tx.product.findMany({
            where: { org_id: orgId, sku: { in: incomingSkus }, deleted_at: null },
            select: { sku: true }
          });
          
          const existingSkuSet = new Set(existingProducts.map((p: any) => p.sku));
          
          const validProducts: any[] = [];
          const failedRows: any[] = [];
          
          for (let i = 0; i < products.length; i++) {
            const item = products[i];
            const normalizedSku = String(item.sku).trim().toUpperCase();
            if (existingSkuSet.has(normalizedSku)) {
              failedRows.push({ row: i + 1, sku: item.sku, reason: 'Duplicate SKU' });
            } else {
              validProducts.push({ ...item, originalIndex: i + 1, normalizedSku });
            }
          }

          if (org?.plan === 'free') {
            await tx.$executeRaw`SELECT id FROM organizations WHERE id = ${orgId} FOR UPDATE`;
            const currentCount = await tx.product.count({ where: { org_id: orgId, deleted_at: null } });
            if (currentCount + validProducts.length > 25) {
              const allowed = Math.max(0, 25 - currentCount);
              const limitExceeded = validProducts.splice(allowed);
              for (const item of limitExceeded) {
                failedRows.push({ row: item.originalIndex, sku: item.sku, reason: 'Free plan limit exceeded' });
              }
            }
          }

          const inserted = [];
          for (let i = 0; i < validProducts.length; i++) {
            const item = validProducts[i];
            const location = await tx.location.findFirst({
              where: { org_id: orgId },
              orderBy: { created_at: 'asc' }
            });

            const p = await tx.product.create({
              data: {
                org_id: orgId,
                name: item.name,
                sku: item.normalizedSku,
                price: Number(item.price),
                inventory_levels: location ? {
                  create: {
                    location_id: location.id,
                    stock_qty: item.stock_qty !== undefined ? Number(item.stock_qty) : 0,
                    low_stock_threshold: item.low_stock_threshold !== undefined ? Number(item.low_stock_threshold) : 5,
                  }
                } : undefined
              }
            });
            inserted.push(p);

            if (redisConnection && ((i + 1) % 10 === 0 || i === validProducts.length - 1)) {
              redisConnection.publish(
                `org_events:${orgId}`,
                JSON.stringify({ type: 'bulk_import_progress', progress: Math.round(((i + 1) / validProducts.length) * 100) })
              ).catch(err => console.error(err));
            }
          }

          if (inserted.length > 0) {
            await createAuditEntry(tx, {
              orgId,
              actorId: userId,
              action: 'BULK_PRODUCTS_IMPORTED',
              details: { count: inserted.length, failed_count: failedRows.length },
            });
          }

          const responsePayload = {
            status: 'completed',
            created_count: inserted.length,
            failed_count: failedRows.length,
            failed_rows: failedRows,
            products: inserted
          };

          if (idempotencyKey) {
            await tx.idempotencyRecord.update({
              where: { org_id_key: { org_id: orgId, key: idempotencyKey } },
              data: { response: responsePayload }
            });
          }

          return { inserted, failedRows, responsePayload };
        });

        if (redisConnection) {
          redisConnection.publish(
            `org_events:${orgId}`,
            JSON.stringify({ 
              type: 'bulk_import_completed', 
              count: createdProducts.inserted.length,
              failed_count: createdProducts.failedRows.length
            })
          ).catch(err => console.error(err));
        }
      } catch (error: any) {
        console.error('[Worker] CSV Import failed:', error);
        
        let errorMessage = error.message;
        if (error.code === 'P2002') {
          errorMessage = 'One or more SKUs already exist in your product catalog';
        }

        if (idempotencyKey) {
          try {
            await prisma.idempotencyRecord.update({
              where: { org_id_key: { org_id: orgId, key: idempotencyKey } },
              data: { response: { status: 'failed', error: errorMessage } }
            });
          } catch (updateErr) {
            console.error('[Worker] Failed to update idempotency record on error', updateErr);
          }
        }
        
        if (redisConnection) {
          redisConnection.publish(
            `org_events:${orgId}`,
            JSON.stringify({ type: 'bulk_import_failed', error: errorMessage })
          ).catch(err => console.error(err));
        }
      }
      break;
    }
    default:
      console.warn(`[Worker] Unknown job type: ${name}`);
  }
}

// Don't initialize BullMQ worker during tests to avoid connecting to redis
export let worker: Worker | null = null;

if (process.env.NODE_ENV !== 'test' && redisConnection) {
  worker = new Worker(
    'jobsQueue',
    async (job: Job) => {
      console.log(`[Worker] Processing job ${job.id} of type ${job.name}`);
      await processJobInline(job.name, job.data);
    },
    {
      connection: redisConnection,
      concurrency: 5,
    }
  );

  worker.on('completed', (job) => {
    console.log(`[Worker] Job ${job.id} completed successfully`);
  });

  worker.on('failed', (job, err) => {
    console.error(`[Worker] Job ${job?.id} failed:`, err);
  });
}
