import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { getJson, sendJson, dollars } from '../lib/http';

interface Supplier { id: string; name: string; email: string | null; phone: string | null }
interface Location { id: string; name: string }
interface Product { id: string; name: string; sku: string; price: number }
interface PoItem { id: string; product_id: string; location_id: string; qty_ordered: number; qty_received: number; unit_price: number }
interface PurchaseOrder {
  id: string; status: 'draft' | 'sent' | 'partially_received' | 'received'; total: number; created_at: string;
  supplier: Supplier; items: PoItem[];
}

export function Purchasing() {
  const qc = useQueryClient();
  const [sup, setSup] = useState({ name: '', email: '', phone: '' });
  const [po, setPo] = useState({ supplier_id: '', product_id: '', location_id: '', qty: '', unit_price: '' });

  const suppliers = useQuery<Supplier[]>({ queryKey: ['suppliers'], queryFn: () => getJson('/suppliers') });
  const orders = useQuery<PurchaseOrder[]>({ queryKey: ['purchase-orders'], queryFn: () => getJson('/purchase-orders') });
  const locations = useQuery<{ locations: Location[] }>({ queryKey: ['locations'], queryFn: () => getJson('/locations') });
  const products = useQuery<{ products: Product[] }>({ queryKey: ['products', 'wrapped'], queryFn: () => getJson('/products') });

  const productName = (id: string) => products.data?.products.find((p) => p.id === id)?.name ?? id.slice(0, 8);
  const locationName = (id: string) => locations.data?.locations.find((l) => l.id === id)?.name ?? id.slice(0, 8);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['purchase-orders'] });
    qc.invalidateQueries({ queryKey: ['products'] });
    qc.invalidateQueries({ queryKey: ['dashboardMetrics'] });
  };

  const addSupplier = useMutation({
    mutationFn: () => sendJson('POST', '/suppliers', { name: sup.name, email: sup.email || undefined, phone: sup.phone || undefined }),
    onSuccess: () => { toast.success('Supplier added'); setSup({ name: '', email: '', phone: '' }); qc.invalidateQueries({ queryKey: ['suppliers'] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  const removeSupplier = useMutation({
    mutationFn: (id: string) => sendJson('DELETE', `/suppliers/${id}`),
    onSuccess: () => { toast.success('Supplier removed'); qc.invalidateQueries({ queryKey: ['suppliers'] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  const createPo = useMutation({
    mutationFn: () => sendJson('POST', '/purchase-orders', {
      supplier_id: po.supplier_id,
      items: [{
        product_id: po.product_id,
        location_id: po.location_id,
        qty_ordered: parseInt(po.qty, 10),
        unit_price: Math.round(parseFloat(po.unit_price) * 100),
      }],
    }),
    onSuccess: () => { toast.success('Draft purchase order created'); setPo({ ...po, qty: '', unit_price: '' }); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const sendPo = useMutation({
    mutationFn: (id: string) => sendJson('POST', `/purchase-orders/${id}/send`),
    onSuccess: () => { toast.success('Purchase order sent'); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  // Receives whatever is still outstanding on every line of the PO.
  const receivePo = useMutation({
    mutationFn: (order: PurchaseOrder) => sendJson('POST', `/purchase-orders/${order.id}/receive`, {
      items: order.items
        .filter((i) => i.qty_ordered > i.qty_received)
        .map((i) => ({ id: i.id, qty_received: i.qty_ordered - i.qty_received })),
    }),
    onSuccess: () => { toast.success('Stock received into inventory'); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const sups = suppliers.data ?? [];
  const pos = orders.data ?? [];

  return (
    <div>
      <div style={{ marginBottom: '2rem' }}>
        <h2>Suppliers &amp; Purchase Orders</h2>
        <p style={{ color: 'var(--text-muted)', fontSize: '0.875rem' }}>
          Order stock from suppliers (draft → sent → received). Receiving adds stock to the chosen location.
        </p>
      </div>

      <div className="card" style={{ marginBottom: '2rem' }}>
        <h3 style={{ marginBottom: '1rem' }}>Suppliers</h3>
        <form onSubmit={(e) => { e.preventDefault(); addSupplier.mutate(); }} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr auto', gap: '1rem', alignItems: 'end', marginBottom: '1rem' }}>
          <div className="input-group"><label>Name</label><input value={sup.name} onChange={(e) => setSup({ ...sup, name: e.target.value })} required /></div>
          <div className="input-group"><label>Email</label><input type="email" value={sup.email} onChange={(e) => setSup({ ...sup, email: e.target.value })} /></div>
          <div className="input-group"><label>Phone</label><input value={sup.phone} onChange={(e) => setSup({ ...sup, phone: e.target.value })} /></div>
          <button className="btn-primary" disabled={addSupplier.isPending}>Add supplier</button>
        </form>
        {sups.length === 0 ? <p style={{ color: 'var(--text-muted)' }}>No suppliers yet.</p> : (
          <table>
            <thead><tr><th>Name</th><th>Email</th><th>Phone</th><th></th></tr></thead>
            <tbody>{sups.map((s) => (
              <tr key={s.id}>
                <td style={{ fontWeight: 600 }}>{s.name}</td><td>{s.email || '—'}</td><td>{s.phone || '—'}</td>
                <td style={{ textAlign: 'right' }}>
                  <button className="btn-outline" onClick={() => { if (confirm(`Remove ${s.name}?`)) removeSupplier.mutate(s.id); }}>Remove</button>
                </td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>

      <div className="card" style={{ marginBottom: '2rem' }}>
        <h3 style={{ marginBottom: '1rem' }}>New purchase order</h3>
        <form onSubmit={(e) => { e.preventDefault(); createPo.mutate(); }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '1rem' }}>
            <div className="input-group"><label>Supplier</label>
              <select value={po.supplier_id} onChange={(e) => setPo({ ...po, supplier_id: e.target.value })} required>
                <option value="">Select…</option>{sups.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select></div>
            <div className="input-group"><label>Product</label>
              <select value={po.product_id} onChange={(e) => {
                const p = products.data?.products.find((x) => x.id === e.target.value);
                setPo({ ...po, product_id: e.target.value, unit_price: p ? (p.price / 100).toFixed(2) : po.unit_price });
              }} required>
                <option value="">Select…</option>{(products.data?.products ?? []).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>)}
              </select></div>
            <div className="input-group"><label>Deliver to</label>
              <select value={po.location_id} onChange={(e) => setPo({ ...po, location_id: e.target.value })} required>
                <option value="">Select…</option>{(locations.data?.locations ?? []).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select></div>
            <div className="input-group"><label>Quantity</label><input type="number" min="1" value={po.qty} onChange={(e) => setPo({ ...po, qty: e.target.value })} required /></div>
            <div className="input-group"><label>Unit cost ($)</label><input type="number" step="0.01" min="0" value={po.unit_price} onChange={(e) => setPo({ ...po, unit_price: e.target.value })} required /></div>
          </div>
          <button className="btn-primary" style={{ marginTop: '1rem' }} disabled={createPo.isPending}>Create draft PO</button>
        </form>
      </div>

      <div className="card">
        <h3 style={{ marginBottom: '1rem' }}>Purchase orders</h3>
        {pos.length === 0 ? <p style={{ color: 'var(--text-muted)' }}>No purchase orders yet.</p> : (
          <table>
            <thead><tr><th>Supplier</th><th>Items</th><th>Total</th><th>Status</th><th></th></tr></thead>
            <tbody>{pos.map((o) => (
              <tr key={o.id}>
                <td style={{ fontWeight: 600 }}>{o.supplier.name}</td>
                <td>{o.items.map((i) => (
                  <div key={i.id} style={{ fontSize: '0.8125rem' }}>
                    {productName(i.product_id)} → {locationName(i.location_id)}: {i.qty_received}/{i.qty_ordered}
                  </div>
                ))}</td>
                <td className="number-tabular">{dollars(o.total)}</td>
                <td>{o.status.replace('_', ' ').toUpperCase()}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {o.status === 'draft' && <button className="btn-outline" onClick={() => sendPo.mutate(o.id)}>Send</button>}
                  {(o.status === 'sent' || o.status === 'partially_received') && (
                    <button className="btn-outline" onClick={() => receivePo.mutate(o)}>Receive all outstanding</button>
                  )}
                </td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </div>
  );
}
