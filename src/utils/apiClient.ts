const rawApiBase =
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL ?? '';

const normalizedApiBase = rawApiBase.trim().replace(/\/+$/, '');

/**
 * Resolves relative API routes against VITE_API_BASE_URL when the static frontend
 * is deployed separately (e.g. Cloudflare Pages) from the Node Express server.
 */
export function apiUrl(path: string): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return normalizedApiBase ? `${normalizedApiBase}${cleanPath}` : cleanPath;
}
