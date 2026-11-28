import { apiFetch } from './api';

/** GET a JSON resource through the authenticated client; throws with the API's error message. */
export async function getJson<T = any>(path: string): Promise<T> {
  const res = await apiFetch(path);
  if (!res.ok) throw new Error(await errorMessage(res));
  return res.json();
}

/** Send a JSON body (POST/PATCH/PUT/DELETE). Resolves to parsed JSON, or null for empty responses. */
export async function sendJson<T = any>(method: string, path: string, body?: unknown): Promise<T | null> {
  const res = await apiFetch(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await errorMessage(res));
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

/** Download an authenticated endpoint (e.g. CSV) as a file. */
export async function downloadFile(path: string, filename: string): Promise<void> {
  const res = await apiFetch(path);
  if (!res.ok) throw new Error(await errorMessage(res));
  const blob = await res.blob();
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.URL.revokeObjectURL(url);
}

async function errorMessage(res: Response): Promise<string> {
  try {
    const data = await res.json();
    return data.error || `Request failed (${res.status})`;
  } catch {
    return `Request failed (${res.status})`;
  }
}

export const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
