import { PrismaClient, Prisma } from '@prisma/client';

export const prisma = new PrismaClient();

export const scopedPrisma = (orgId: string, options: { includeDeleted?: boolean } = {}) => {
  let client: any = prisma.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }: any) {
          const tenantModels = ['User', 'Product', 'Order', 'AuditLog', 'IdempotencyRecord', 'Supplier', 'PurchaseOrder', 'InventoryTransfer', 'Location', 'ApiKey', 'WebhookEndpoint', 'WebhookDelivery'];
          const a = args as any;
          
          if (tenantModels.includes(model)) {
            if (
              ['findUnique', 'findFirst', 'findMany', 'update', 'updateMany', 'delete', 'deleteMany', 'count', 'aggregate', 'groupBy'].includes(
                operation
              )
            ) {
              a.where = { ...(a.where || {}), org_id: orgId };
            }
            if (['create', 'createMany'].includes(operation)) {
              if (Array.isArray(a.data)) {
                // Overwrite any forged org_id
                a.data = a.data.map((d: any) => ({ ...d, org_id: orgId }));
              } else if (a.data) {
                a.data = { ...a.data, org_id: orgId };
              }
            }
          }

          if (model === 'OrderItem') {
            if (['findMany', 'findFirst', 'count', 'aggregate', 'groupBy'].includes(operation)) {
              // AND (not spread) so a caller-supplied `order` filter cannot clobber the tenant filter
              a.where = { AND: [a.where || {}, { order: { org_id: orgId } }] };
            } else if (['findUnique', 'update', 'delete'].includes(operation)) {
              // Prisma requires unique where for these; we must pre-check ownership
              const id = a.where?.id;
              if (id) {
                // Use unscoped prisma to check ownership before allowing operation
                const item = await prisma.orderItem.findUnique({
                  where: { id },
                  select: { order: { select: { org_id: true } } },
                });
                if (item && item.order.org_id !== orgId) {
                  throw new Error('Unauthorized cross-tenant access to OrderItem');
                }
              }
            } else if (['create', 'createMany'].includes(operation)) {
              // Pre-check that the target Order belongs to the org
              const orderIds: string[] = Array.isArray(a.data)
                ? Array.from(new Set(a.data.map((d: any) => d.order_id).filter(Boolean)))
                : (a.data?.order_id ? [a.data.order_id] : []);

              for (const orderId of orderIds) {
                const order = await prisma.order.findUnique({ where: { id: orderId }, select: { org_id: true } });
                if (!order || order.org_id !== orgId) {
                  throw new Error('Unauthorized cross-tenant access to Order');
                }
              }
            }
          }

          if (model === 'InventoryLevel') {
            if (['findMany', 'findFirst', 'count', 'aggregate', 'groupBy'].includes(operation)) {
              a.where = { AND: [a.where || {}, { product: { org_id: orgId } }] };
            } else if (['findUnique', 'update', 'delete'].includes(operation)) {
              const id = a.where?.id;
              if (id) {
                const item = await prisma.inventoryLevel.findUnique({
                  where: { id },
                  select: { product: { select: { org_id: true } } },
                });
                if (item && item.product.org_id !== orgId) {
                  throw new Error('Unauthorized cross-tenant access to InventoryLevel');
                }
              } else {
                const product_id = a.where?.product_id_location_id?.product_id;
                if (product_id) {
                  const product = await prisma.product.findUnique({ where: { id: product_id }, select: { org_id: true } });
                  if (product && product.org_id !== orgId) {
                    throw new Error('Unauthorized cross-tenant access to InventoryLevel');
                  }
                }
              }
            } else if (['create', 'createMany'].includes(operation)) {
              const productIds: string[] = Array.isArray(a.data)
                ? Array.from(new Set(a.data.map((d: any) => d.product_id).filter(Boolean)))
                : (a.data?.product_id ? [a.data.product_id] : []);

              for (const productId of productIds) {
                const product = await prisma.product.findUnique({ where: { id: productId }, select: { org_id: true } });
                if (!product || product.org_id !== orgId) {
                  throw new Error('Unauthorized cross-tenant access to Product');
                }
              }
            }
          }

          if (model === 'PurchaseOrderItem') {
            if (['findMany', 'findFirst', 'count', 'aggregate', 'groupBy'].includes(operation)) {
              a.where = { AND: [a.where || {}, { purchase_order: { org_id: orgId } }] };
            } else if (['findUnique', 'update', 'delete'].includes(operation)) {
              const id = a.where?.id;
              if (id) {
                const item = await prisma.purchaseOrderItem.findUnique({
                  where: { id },
                  select: { purchase_order: { select: { org_id: true } } },
                });
                if (item && item.purchase_order.org_id !== orgId) {
                  throw new Error('Unauthorized cross-tenant access to PurchaseOrderItem');
                }
              }
            } else if (['create', 'createMany'].includes(operation)) {
              const poIds: string[] = Array.isArray(a.data)
                ? Array.from(new Set(a.data.map((d: any) => d.purchase_order_id).filter(Boolean)))
                : (a.data?.purchase_order_id ? [a.data.purchase_order_id] : []);

              for (const poId of poIds) {
                const po = await prisma.purchaseOrder.findUnique({ where: { id: poId }, select: { org_id: true } });
                if (!po || po.org_id !== orgId) {
                  throw new Error('Unauthorized cross-tenant access to PurchaseOrder');
                }
              }
            }
          }

          return query(a);
        },
      },
    },
  });

  if (!options.includeDeleted) {
    client = client.$extends({
      query: {
        $allModels: {
          async $allOperations({ model, operation, args, query }: any) {
            const softDeleteModels = ['Product', 'Order'];
            const readOperations = ['findUnique', 'findFirst', 'findMany', 'count', 'aggregate', 'groupBy'];
            
            if (softDeleteModels.includes(model) && readOperations.includes(operation)) {
              const a = args as any;
              a.where = { ...(a.where || {}), deleted_at: null };
              return query(a);
            }
            return query(args);
          }
        }
      }
    });
  }

  return client;
};
