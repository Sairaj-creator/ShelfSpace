import { Fragment, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { getJson, sendJson } from '../lib/http';

interface ApiKey { id: string; name: string; key_prefix: string; last_used_at: string | null; revoked_at: string | null; created_at: string }
interface Endpoint { id: string; url: string; events: string[]; active: boolean; created_at: string }
interface Delivery { id: string; event: string; status: string; attempts: number; response_status: number | null; last_error: string | null; created_at: string }

const RAW_API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000';
// A relative API base (e.g. "/api") is shown as a full URL so it can be copied into other systems.
const API_URL = RAW_API_URL.startsWith('/') ? `${window.location.origin}${RAW_API_URL}` : RAW_API_URL;

export function Integrations() {
  const qc = useQueryClient();
  const [keyName, setKeyName] = useState('');
  const [newKey, setNewKey] = useState<string | null>(null);
  const [hookUrl, setHookUrl] = useState('');
  const [hookEvents, setHookEvents] = useState<string[]>(['order.created']);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [openDeliveries, setOpenDeliveries] = useState<string | null>(null);

  const keys = useQuery<{ api_keys: ApiKey[] }>({ queryKey: ['api-keys'], queryFn: () => getJson('/api-keys'), retry: false });
  const hooks = useQuery<{ endpoints: Endpoint[] }>({ queryKey: ['webhooks'], queryFn: () => getJson('/webhooks'), retry: false });
  const catalogue = useQuery<{ events: string[] }>({ queryKey: ['webhook-events'], queryFn: () => getJson('/webhooks/events'), retry: false });
  const deliveries = useQuery<{ deliveries: Delivery[] }>({
    queryKey: ['deliveries', openDeliveries],
    queryFn: () => getJson(`/webhooks/${openDeliveries}/deliveries`),
    enabled: !!openDeliveries,
    refetchInterval: 4000,
  });

  const createKey = useMutation({
    mutationFn: () => sendJson<{ key: string }>('POST', '/api-keys', { name: keyName }),
    onSuccess: (d) => { setNewKey(d?.key ?? null); setKeyName(''); qc.invalidateQueries({ queryKey: ['api-keys'] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const revokeKey = useMutation({
    mutationFn: (id: string) => sendJson('DELETE', `/api-keys/${id}`),
    onSuccess: () => { toast.success('API key revoked'); qc.invalidateQueries({ queryKey: ['api-keys'] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  const createHook = useMutation({
    mutationFn: () => sendJson<{ secret: string }>('POST', '/webhooks', { url: hookUrl, events: hookEvents }),
    onSuccess: (d) => { setNewSecret(d?.secret ?? null); setHookUrl(''); qc.invalidateQueries({ queryKey: ['webhooks'] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const toggleHook = useMutation({
    mutationFn: ({ id, active }: { id: string; active: boolean }) => sendJson('PATCH', `/webhooks/${id}`, { active }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['webhooks'] }),
    onError: (e: Error) => toast.error(e.message),
  });
  const deleteHook = useMutation({
    mutationFn: (id: string) => sendJson('DELETE', `/webhooks/${id}`),
    onSuccess: () => { toast.success('Webhook removed'); qc.invalidateQueries({ queryKey: ['webhooks'] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const pingHook = useMutation({
    mutationFn: (id: string) => sendJson('POST', `/webhooks/${id}/test`),
    onSuccess: (_d, id) => { toast.success('Test event queued'); setOpenDeliveries(id); },
    onError: (e: Error) => toast.error(e.message),
  });

  const forbidden = [keys.error, hooks.error].some((e) => (e as Error | null)?.message === 'Forbidden');
  if (forbidden) {
    return (
      <div className="card">
        <h2>Integrations</h2>
        <p style={{ color: 'var(--text-muted)' }}>API keys and webhooks can be managed by owners and admins.</p>
      </div>
    );
  }

  const copy = (text: string) => { navigator.clipboard.writeText(text); toast.success('Copied to clipboard'); };
  const toggleEvent = (ev: string) =>
    setHookEvents((cur) => (cur.includes(ev) ? cur.filter((e) => e !== ev) : [...cur, ev]));

  return (
    <div>
      <div style={{ marginBottom: '2rem' }}>
        <h2>Integrations</h2>
        <p style={{ color: 'var(--text-muted)', fontSize: '0.875rem' }}>
          Connect other systems: read your data with an API key, and get signed webhook events pushed to your server.
        </p>
      </div>

      <div className="card" style={{ marginBottom: '2rem' }}>
        <h3 style={{ marginBottom: '0.5rem' }}>API keys</h3>
        <p style={{ color: 'var(--text-muted)', fontSize: '0.8125rem', marginBottom: '1rem' }}>
          Read-only access to <code>{API_URL}/public/v1/products | orders | inventory</code>. Send the key as <code>Authorization: Bearer &lt;key&gt;</code>.
        </p>
        {newKey && (
          <div className="alert alert-success" style={{ marginBottom: '1rem' }}>
            <strong>Copy this key now — it will not be shown again.</strong>
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <code style={{ wordBreak: 'break-all' }}>{newKey}</code>
              <button className="btn-outline" onClick={() => copy(newKey)}>Copy</button>
              <button className="btn-outline" onClick={() => setNewKey(null)}>Done</button>
            </div>
          </div>
        )}
        <form onSubmit={(e) => { e.preventDefault(); createKey.mutate(); }} style={{ display: 'flex', gap: '1rem', alignItems: 'end', marginBottom: '1rem', flexWrap: 'wrap' }}>
          <div className="input-group" style={{ flex: 1, minWidth: 220 }}><label>Key name</label>
            <input value={keyName} onChange={(e) => setKeyName(e.target.value)} placeholder="e.g. Accounting sync" required maxLength={80} /></div>
          <button className="btn-primary" disabled={createKey.isPending}>Create key</button>
        </form>
        {(keys.data?.api_keys ?? []).length === 0 ? <p style={{ color: 'var(--text-muted)' }}>No API keys yet.</p> : (
          <table>
            <thead><tr><th>Name</th><th>Key</th><th>Last used</th><th>Status</th><th></th></tr></thead>
            <tbody>{keys.data!.api_keys.map((k) => (
              <tr key={k.id}>
                <td style={{ fontWeight: 600 }}>{k.name}</td>
                <td><code>{k.key_prefix}…</code></td>
                <td>{k.last_used_at ? new Date(k.last_used_at).toLocaleString() : 'Never'}</td>
                <td>{k.revoked_at ? 'REVOKED' : 'ACTIVE'}</td>
                <td style={{ textAlign: 'right' }}>
                  {!k.revoked_at && <button className="btn-outline" onClick={() => { if (confirm(`Revoke "${k.name}"? Integrations using it will stop working.`)) revokeKey.mutate(k.id); }}>Revoke</button>}
                </td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>

      <div className="card">
        <h3 style={{ marginBottom: '0.5rem' }}>Webhooks</h3>
        <p style={{ color: 'var(--text-muted)', fontSize: '0.8125rem', marginBottom: '1rem' }}>
          Each delivery is a JSON POST signed with <code>X-ShelfSpace-Signature: t=&lt;timestamp&gt;,v1=&lt;HMAC-SHA256 of "timestamp.body"&gt;</code>. Failed deliveries are retried with backoff.
        </p>
        {newSecret && (
          <div className="alert alert-success" style={{ marginBottom: '1rem' }}>
            <strong>Signing secret — copy it now, it will not be shown again.</strong>
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <code style={{ wordBreak: 'break-all' }}>{newSecret}</code>
              <button className="btn-outline" onClick={() => copy(newSecret)}>Copy</button>
              <button className="btn-outline" onClick={() => setNewSecret(null)}>Done</button>
            </div>
          </div>
        )}
        <form onSubmit={(e) => { e.preventDefault(); createHook.mutate(); }} style={{ marginBottom: '1.25rem' }}>
          <div className="input-group"><label>Endpoint URL</label>
            <input type="url" value={hookUrl} onChange={(e) => setHookUrl(e.target.value)} placeholder="https://example.com/shelfspace-webhook" required /></div>
          <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap', margin: '0.75rem 0' }}>
            {(catalogue.data?.events ?? ['order.created', 'order.fulfilled', 'stock.low']).map((ev) => (
              <label key={ev} style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', fontSize: '0.875rem' }}>
                <input type="checkbox" checked={hookEvents.includes(ev)} onChange={() => toggleEvent(ev)} /> {ev}
              </label>
            ))}
          </div>
          <button className="btn-primary" disabled={createHook.isPending || hookEvents.length === 0}>Add webhook</button>
        </form>

        {(hooks.data?.endpoints ?? []).length === 0 ? <p style={{ color: 'var(--text-muted)' }}>No webhooks yet.</p> : (
          <table>
            <thead><tr><th>URL</th><th>Events</th><th>Status</th><th></th></tr></thead>
            <tbody>{hooks.data!.endpoints.map((h) => (
              <Fragment key={h.id}>
                <tr>
                  <td style={{ wordBreak: 'break-all' }}>{h.url}</td>
                  <td style={{ fontSize: '0.8125rem' }}>{h.events.join(', ')}</td>
                  <td>{h.active ? 'ACTIVE' : 'PAUSED'}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <button className="btn-outline" onClick={() => pingHook.mutate(h.id)}>Test</button>{' '}
                    <button className="btn-outline" onClick={() => setOpenDeliveries(openDeliveries === h.id ? null : h.id)}>Deliveries</button>{' '}
                    <button className="btn-outline" onClick={() => toggleHook.mutate({ id: h.id, active: !h.active })}>{h.active ? 'Pause' : 'Resume'}</button>{' '}
                    <button className="btn-outline" onClick={() => { if (confirm('Delete this webhook?')) deleteHook.mutate(h.id); }}>Delete</button>
                  </td>
                </tr>
                {openDeliveries === h.id && (
                  <tr>
                    <td colSpan={4}>
                      {(deliveries.data?.deliveries ?? []).length === 0 ? <span style={{ color: 'var(--text-muted)' }}>No deliveries yet.</span> : (
                        <table>
                          <thead><tr><th>When</th><th>Event</th><th>Status</th><th>Attempts</th><th>HTTP</th><th>Error</th></tr></thead>
                          <tbody>{deliveries.data!.deliveries.map((d) => (
                            <tr key={d.id}>
                              <td>{new Date(d.created_at).toLocaleString()}</td><td>{d.event}</td><td>{d.status.toUpperCase()}</td>
                              <td className="number-tabular">{d.attempts}</td><td className="number-tabular">{d.response_status ?? '—'}</td>
                              <td style={{ fontSize: '0.8125rem' }}>{d.last_error || ''}</td>
                            </tr>
                          ))}</tbody>
                        </table>
                      )}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}</tbody>
          </table>
        )}
      </div>
    </div>
  );
}
