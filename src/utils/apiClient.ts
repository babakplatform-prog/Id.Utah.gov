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

/**
 * Reads a fetch Response safely as JSON and surfaces clear error messages
 * when an API endpoint returns an error payload or an HTML SPA fallback.
 */
export async function readApiJson<T>(res: Response): Promise<{ ok: boolean; status: number; data: T }> {
  const contentType = res.headers.get('content-type') || '';
  const text = await res.text();
  const trimmed = text.trim();

  if (
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<html') ||
    (!contentType.includes('application/json') && trimmed.startsWith('<'))
  ) {
    if (res.status >= 500) {
      throw new Error(
        `Server timed out or hit a Cloudflare Worker limit (HTTP ${res.status}). Retry with smaller batches — already-committed chunks were saved.`
      );
    }
    throw new Error(
      `Portal API is unreachable on this deployment (HTTP ${res.status}, received HTML instead of JSON). Ensure Cloudflare Pages Functions (/functions/api) and the D1 database binding (DB) are enabled.`
    );
  }

  let parsed: unknown = {};
  if (trimmed) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(`Portal API returned an unexpected response (HTTP ${res.status}).`);
    }
  }

  return {
    ok: res.ok,
    status: res.status,
    data: parsed as T,
  };
}
