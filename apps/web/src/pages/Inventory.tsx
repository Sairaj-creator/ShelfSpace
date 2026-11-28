import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { getJson, sendJson } from '../lib/http';

interface Location { id: string; name: string; address: string | null }
interface Product { id: string; name: string; sku: string; inventory_levels?: { location_id: string; stock_qty: number }[] }
interface Transfer {
  id: string; qty: number; status: 'in_transit' | 'completed' | 'cancelled'; created_at: string;
  product: { name: string; sku: string }; from_location: { name: string }; to_location: { name: string };
}

export function Inventory() {
  const qc = useQueryClient();
  const [locName, setLocName] = useState('');
  const [locAddress, setLocAddress] = useState('');
  const [transfer, setTransfer] = useState({ product_id: '', from_location_id: '', to_location_id: '', qty: '' });
  const [adjust, setAdjust] = useState({ product_id: '', location_id: '', qty_change: '' });

  const locations = useQuery<{ locations: Location[] }>({ queryKey: ['locations'], queryFn: () => getJson('/locations') });
  const products = useQuery<{ products: Product[] }>({ queryKey: ['products', 'wrapped'], queryFn: () => getJson('/products') });
  const transfers = useQuery<{ transfers: Transfer[] }>({ queryKey: ['transfers'], queryFn: () => getJson('/inventory/transfers') });

  const locs = locations.data?.locations ?? [];
  const prods = products.data?.products ?? [];

  const refreshStock = () => {
    qc.invalidateQueries({ queryKey: ['products'] });
    qc.invalidateQueries({ queryKey: ['transfers'] });
    qc.invalidateQueries({ queryKey: ['dashboardMetrics'] });
  };

  const addLocation = useMutation({
    mutationFn: () => sendJson('POST', '/locations', { name: locName, address: locAddress || undefined }),
    onSuccess: () => { toast.success('Location added'); setLocName(''); setLocAddress(''); qc.invalidateQueries({ queryKey: ['locations'] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  const startTransfer = useMutation({
    mutationFn: () => sendJson('POST', '/inventory/transfer', {
      product_id: transfer.product_id,
      from_location_id: transfer.from_location_id,
      to_location_id: transfer.to_location_id,
      qty: parseInt(transfer.qty, 10),
    }),
    onSuccess: () => { toast.success('Transfer started — stock is now in transit'); setTransfer({ ...transfer, qty: '' }); refreshStock(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const transferAction = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'receive' | 'cancel' }) => sendJson('POST', `/inventory/transfers/${id}/${action}`),
    onSuccess: (_d, v) => { toast.success(v.action === 'receive' ? 'Transfer received' : 'Transfer cancelled, stock returned'); refreshStock(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const adjustStock = useMutation({
    mutationFn: () => sendJson('POST', '/inventory/adjust', {
      product_id: adjust.product_id,
      location_id: adjust.location_id,
      qty_change: parseInt(adjust.qty_change, 10),
    }),
    onSuccess: () => { toast.success('Stock adjusted'); setAdjust({ ...adjust, qty_change: '' }); refreshStock(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const stockAt = (p: Product, locId: string) => p.inventory_levels?.find((l) => l.location_id === locId)?.stock_qty ?? 0;

  return (
    <div>
      <div style={{ marginBottom: '2rem' }}>
        <h2>Inventory &amp; Locations</h2>
        <p style={{ color: 'var(--text-muted)', fontSize: '0.875rem' }}>
          Track stock per warehouse, adjust counts, and move stock between locations.
        </p>
      </div>

      <div className="card" style={{ marginBottom: '2rem' }}>
        <h3 style={{ marginBottom: '1rem' }}>Locations</h3>
        <form onSubmit={(e) => { e.preventDefault(); addLocation.mutate(); }} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: '1rem', alignItems: 'end', marginBottom: '1rem' }}>
          <div className="input-group"><label>Name</label><input value={locName} onChange={(e) => setLocName(e.target.value)} required /></div>
          <div className="input-group"><label>Address (optional)</label><input value={locAddress} onChange={(e) => setLocAddress(e.target.value)} /></div>
          <button className="btn-primary" disabled={addLocation.isPending}>Add location</button>
        </form>
        {locs.length === 0 ? <p style={{ color: 'var(--text-muted)' }}>No locations yet.</p> : (
          <table>
            <thead><tr><th>Name</th><th>Address</th></tr></thead>
            <tbody>{locs.map((l) => <tr key={l.id}><td style={{ fontWeight: 600 }}>{l.name}</td><td>{l.address || '—'}</td></tr>)}</tbody>
          </table>
        )}
      </div>

      <div className="card" style={{ marginBottom: '2rem' }}>
        <h3 style={{ marginBottom: '1rem' }}>Stock by location</h3>
        {prods.length === 0 || locs.length === 0 ? (
          <p style={{ color: 'var(--text-muted)' }}>Add a product and a location to see stock levels.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead><tr><th>Product</th>{locs.map((l) => <th key={l.id}>{l.name}</th>)}</tr></thead>
              <tbody>
                {prods.map((p) => (
                  <tr key={p.id}>
                    <td><span style={{ fontWeight: 600 }}>{p.name}</span> <code style={{ fontSize: '0.75rem' }}>{p.sku}</code></td>
                    {locs.map((l) => <td key={l.id} className="number-tabular">{stockAt(p, l.id)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '2rem', marginBottom: '2rem' }}>
        <div className="card">
          <h3 style={{ marginBottom: '1rem' }}>Adjust stock</h3>
          <form onSubmit={(e) => { e.preventDefault(); adjustStock.mutate(); }}>
            <div className="input-group"><label>Product</label>
              <select value={adjust.product_id} onChange={(e) => setAdjust({ ...adjust, product_id: e.target.value })} required>
                <option value="">Select…</option>{prods.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>)}
              </select></div>
            <div className="input-group"><label>Location</label>
              <select value={adjust.location_id} onChange={(e) => setAdjust({ ...adjust, location_id: e.target.value })} required>
                <option value="">Select…</option>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select></div>
            <div className="input-group"><label>Change (+ add / − remove)</label>
              <input type="number" value={adjust.qty_change} onChange={(e) => setAdjust({ ...adjust, qty_change: e.target.value })} required /></div>
            <button className="btn-primary" disabled={adjustStock.isPending}>Apply adjustment</button>
          </form>
        </div>

        <div className="card">
          <h3 style={{ marginBottom: '1rem' }}>Transfer between locations</h3>
          <form onSubmit={(e) => { e.preventDefault(); startTransfer.mutate(); }}>
            <div className="input-group"><label>Product</label>
              <select value={transfer.product_id} onChange={(e) => setTransfer({ ...transfer, product_id: e.target.value })} required>
                <option value="">Select…</option>{prods.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>)}
              </select></div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
              <div className="input-group"><label>From</label>
                <select value={transfer.from_location_id} onChange={(e) => setTransfer({ ...transfer, from_location_id: e.target.value })} required>
                  <option value="">Select…</option>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select></div>
              <div className="input-group"><label>To</label>
                <select value={transfer.to_location_id} onChange={(e) => setTransfer({ ...transfer, to_location_id: e.target.value })} required>
                  <option value="">Select…</option>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select></div>
            </div>
            <div className="input-group"><label>Quantity</label>
              <input type="number" min="1" value={transfer.qty} onChange={(e) => setTransfer({ ...transfer, qty: e.target.value })} required /></div>
            <button className="btn-primary" disabled={startTransfer.isPending}>Start transfer</button>
          </form>
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginBottom: '1rem' }}>Transfers</h3>
        {(transfers.data?.transfers ?? []).length === 0 ? <p style={{ color: 'var(--text-muted)' }}>No transfers yet.</p> : (
          <table>
            <thead><tr><th>Product</th><th>Route</th><th>Qty</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {transfers.data!.transfers.map((t) => (
                <tr key={t.id}>
                  <td style={{ fontWeight: 600 }}>{t.product.name}</td>
                  <td>{t.from_location.name} → {t.to_location.name}</td>
                  <td className="number-tabular">{t.qty}</td>
                  <td>{t.status === 'in_transit' ? <span className="stamp-warning">IN TRANSIT</span> : t.status.toUpperCase()}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {t.status === 'in_transit' && (
                      <>
                        <button className="btn-outline" onClick={() => transferAction.mutate({ id: t.id, action: 'receive' })}>Receive</button>{' '}
                        <button className="btn-outline" onClick={() => transferAction.mutate({ id: t.id, action: 'cancel' })}>Cancel</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
