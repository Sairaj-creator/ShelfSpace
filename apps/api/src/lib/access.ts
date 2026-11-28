import { Role } from '@prisma/client';

export interface OrderAccess {
  role: Role;
  location_id: string | null;
  can_fulfill_orders: boolean;
}

export async function getOrderAccess(db: any, userId: string): Promise<OrderAccess | null> {
  return db.user.findUnique({
    where: { id: userId },
    select: { role: true, location_id: true, can_fulfill_orders: true }
  });
}

// A location-scoped staff member (location_id set) only sees/touches orders that
// have at least one line item at their location; unscoped staff and every other
// role see everything the tenant scope already allows.
export function orderVisibleToAccess(order: { items: { location_id: string }[] }, access: OrderAccess): boolean {
  if (access.role !== Role.staff || !access.location_id) return true;
  return order.items.some((item) => item.location_id === access.location_id);
}
