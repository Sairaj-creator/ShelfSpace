/**
 * Resolves the public web application base URL without trailing slashes.
 * Prefers FRONTEND_URL when set (split-origin or local dev), falling back to APP_URL (single-origin).
 */
export function getWebUrl(): string {
  return (process.env.FRONTEND_URL || process.env.APP_URL || 'http://localhost:5173').replace(/\/+$/, '');
}
