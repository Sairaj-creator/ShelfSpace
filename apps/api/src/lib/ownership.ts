// Helpers for verifying a request-supplied id belongs to the caller's org before
// it's used in a write. Centralizes the "not found or unauthorized" check needed
// wherever a route accepts a cross-model reference (supplier_id, product_id, location_id).

export async function findOwnedSupplier(db: any, id: string) {
  // Supplier is in scopedPrisma's tenantModels allowlist, so a mismatched org's row resolves to null
  return db.supplier.findUnique({ where: { id } });
}

export async function findOwnedProduct(db: any, id: string) {
  return db.product.findUnique({ where: { id } });
}

export async function findOwnedLocation(db: any, orgId: string, id: string) {
  // Location isn't in scopedPrisma's tenantModels allowlist, so org_id must be checked explicitly
  return db.location.findUnique({ where: { id, org_id: orgId } });
}
