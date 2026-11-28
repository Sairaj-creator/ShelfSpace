import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { getJson, downloadFile, dollars } from '../lib/http';

interface ForecastRow {
  product_id: string; name: string; sku: string; units_sold: number; stock_on_hand: number;
  avg_daily_sales: number; sell_through_rate: number; days_of_stock_remaining: number | null;
  reorder_point: number; needs_reorder: boolean; suggested_reorder_qty: number;
}
interface Pnl {
  range: { from: string; to: string };
  revenue_cents: number; fulfilled_revenue_cents: number; cancelled_value_cents: number;
  order_count: number; cancelled_order_count: number; average_order_value_cents: number;
  purchases_received_cents: number; estimated_margin_cents: number;
  daily: { date: string; revenue_cents: number; orders: number }[]; notes: string;
}

const isoDay = (d: Date) => d.toISOString().split('T')[0];

export function Reports() {
  const today = new Date();
  const [from, setFrom] = useState(isoDay(new Date(today.getTime() - 29 * 86400000)));
  const [to, setTo] = useState(isoDay(today));
  const [windowDays, setWindowDays] = useState('30');
  const [leadTime, setLeadTime] = useState('7');

  const pnl = useQuery<Pnl>({
    queryKey: ['pnl', from, to],
    queryFn: () => getJson(`/reports/pnl?from=${from}&to=${to}`),
    retry: false,
  });
  const forecast = useQuery<{ products: ForecastRow[] }>({
    queryKey: ['forecast', windowDays, leadTime],
    queryFn: () => getJson(`/reports/forecast?window_days=${windowDays}&lead_time_days=${leadTime}`),
    retry: false,
  });

  const exportCsv = () =>
    downloadFile(`/reports/pnl?from=${from}&to=${to}&format=csv`, `pnl_${from}_${to}.csv`).catch((e) => toast.error(e.message));

  const denied = (pnl.error as Error | null)?.message === 'Forbidden';
  const rows = forecast.data?.products ?? [];
  const maxDaily = Math.max(1, ...(pnl.data?.daily ?? []).map((d) => d.revenue_cents));

  if (denied) {
    return (
      <div className="card">
        <h2>Reports</h2>
        <p style={{ color: 'var(--text-muted)' }}>Reports are available to owners, admins and accountants.</p>
      </div>
    );
  }

  return (
    <div>
      <div style={{ marginBottom: '2rem' }}>
        <h2>Reports &amp; Forecasting</h2>
        <p style={{ color: 'var(--text-muted)', fontSize: '0.875rem' }}>
          Profit &amp; loss by date range, plus sell-through and reorder forecasts from your order history.
        </p>
      </div>

      <div className="card" style={{ marginBottom: '2rem' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', alignItems: 'end', marginBottom: '1.25rem' }}>
          <div className="input-group"><label>From</label><input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="input-group"><label>To</label><input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></div>
          <button className="btn-outline" onClick={exportCsv} disabled={!pnl.data}>Export CSV</button>
        </div>

        {pnl.isLoading && <p style={{ color: 'var(--text-muted)' }}>Loading report…</p>}
        {pnl.error && !denied && <div className="alert alert-danger">{(pnl.error as Error).message}</div>}
        {pnl.data && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '1rem', marginBottom: '1.25rem' }}>
              {[
                ['Revenue', dollars(pnl.data.revenue_cents)],
                ['Orders', String(pnl.data.order_count)],
                ['Avg order value', dollars(pnl.data.average_order_value_cents)],
                ['Purchases received', dollars(pnl.data.purchases_received_cents)],
                ['Estimated margin', dollars(pnl.data.estimated_margin_cents)],
                ['Cancelled value', dollars(pnl.data.cancelled_value_cents)],
              ].map(([label, value]) => (
                <div key={label} style={{ border: '1px solid var(--border-subtle, #ddd)', borderRadius: 4, padding: '0.75rem' }}>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>{label}</div>
                  <div className="number-tabular" style={{ fontSize: '1.25rem', fontWeight: 700 }}>{value}</div>
                </div>
              ))}
            </div>
            {pnl.data.daily.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 3, height: 90, marginBottom: '0.75rem' }} aria-label="Daily revenue">
                {pnl.data.daily.map((d) => (
                  <div key={d.date} title={`${d.date}: ${dollars(d.revenue_cents)} (${d.orders} orders)`}
                    style={{ flex: 1, minWidth: 3, height: `${Math.max(4, (d.revenue_cents / maxDaily) * 100)}%`, background: 'var(--accent-ledger, #2f6f4f)' }} />
                ))}
              </div>
            )}
            <p style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>{pnl.data.notes}</p>
          </>
        )}
      </div>

      <div className="card">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', alignItems: 'end', marginBottom: '1rem' }}>
          <div>
            <h3>Reorder forecast</h3>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.8125rem' }}>Based on average daily sales over the sales window.</p>
          </div>
          <div className="input-group"><label>Sales window (days)</label><input type="number" min="1" max="365" value={windowDays} onChange={(e) => setWindowDays(e.target.value || '30')} /></div>
          <div className="input-group"><label>Supplier lead time (days)</label><input type="number" min="0" max="180" value={leadTime} onChange={(e) => setLeadTime(e.target.value || '7')} /></div>
        </div>
        {forecast.isLoading ? <p style={{ color: 'var(--text-muted)' }}>Loading forecast…</p> : rows.length === 0 ? (
          <p style={{ color: 'var(--text-muted)' }}>Add products and orders to see a forecast.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead><tr><th>Product</th><th>Sold</th><th>On hand</th><th>Per day</th><th>Sell-through</th><th>Days left</th><th>Reorder at</th><th>Suggest</th></tr></thead>
              <tbody>{rows.map((r) => (
                <tr key={r.product_id}>
                  <td><span style={{ fontWeight: 600 }}>{r.name}</span> <code style={{ fontSize: '0.75rem' }}>{r.sku}</code></td>
                  <td className="number-tabular">{r.units_sold}</td>
                  <td className="number-tabular">{r.stock_on_hand}</td>
                  <td className="number-tabular">{r.avg_daily_sales}</td>
                  <td className="number-tabular">{(r.sell_through_rate * 100).toFixed(0)}%</td>
                  <td className="number-tabular" style={{ color: r.needs_reorder ? 'var(--accent-rust)' : undefined, fontWeight: r.needs_reorder ? 700 : undefined }}>
                    {r.days_of_stock_remaining === null ? '—' : r.days_of_stock_remaining}
                  </td>
                  <td className="number-tabular">{r.reorder_point}</td>
                  <td>{r.needs_reorder ? <span className="stamp-warning">ORDER {r.suggested_reorder_qty}</span> : '—'}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
