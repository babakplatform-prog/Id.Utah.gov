const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): Uint8Array<ArrayBuffer> | null {
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export const MIN_ADMIN_CODE_LENGTH = 6;
export const MIN_ADMIN_PASSWORD_LENGTH = 8;
export const ADMIN_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
export const ADMIN_SESSION_COOKIE_NAME = 'utah_admin_session';

export interface AdminTokenUserClaim {
  id: string;
  email: string;
  fullName: string;
  role: 'owner' | 'admin' | 'sender';
}

export function normalizeAdminEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateAdminEmailFormat(raw: string): { ok: boolean; email: string; error?: string } {
  const email = normalizeAdminEmail(raw);
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return { ok: false, email, error: 'Enter a valid email address.' };
  }
  return { ok: true, email };
}

export function validateAdminPasswordFormat(raw: string): { ok: boolean; error?: string } {
  const value = raw.trim();
  if (value.length < MIN_ADMIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Password must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters long.`,
    };
  }
  if (value.length > 128) {
    return { ok: false, error: 'Password must be 128 characters or fewer.' };
  }
  return { ok: true };
}

export function validateAdminCodeFormat(raw: string): { ok: boolean; error?: string } {
  const trimmed = raw.trim();
  if (trimmed.length < MIN_ADMIN_CODE_LENGTH) {
    return {
      ok: false,
      error: `Secret code must be at least ${MIN_ADMIN_CODE_LENGTH} characters long.`,
    };
  }
  if (trimmed.length > 128) {
    return { ok: false, error: 'Secret code must be 128 characters or fewer.' };
  }
  return { ok: true };
}

export async function hashAdminAccessCode(code: string): Promise<string> {
  const salt = new Uint8Array(16);
  globalThis.crypto.getRandomValues(salt);
  // 50,000 PBKDF2-SHA256 iterations stay safely within Cloudflare Pages Functions CPU limits
  // while remaining backward-compatible with existing 100,000-iteration hashes on verify.
  const iterations = 50000;

  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    textEncoder.encode(code.trim()),
    'PBKDF2',
    false,
    ['deriveBits']
  );

  const derived = await globalThis.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );

  return `pbkdf2_sha256$${iterations}$${toBase64Url(salt)}$${toBase64Url(new Uint8Array(derived))}`;
}

export async function verifyAdminAccessCodeHash(code: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.trim().split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 10000 || iterations > 500000) return false;

  const salt = fromBase64Url(parts[2]);
  const expected = fromBase64Url(parts[3]);
  if (!salt || !expected) return false;

  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    textEncoder.encode(code.trim()),
    'PBKDF2',
    false,
    ['deriveBits']
  );

  const derived = await globalThis.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    expected.length * 8
  );

  return constantTimeEqualBytes(new Uint8Array(derived), expected);
}

export async function verifyEnvAdminAccessCode(inputCode: string, envCode: string): Promise<boolean> {
  const cleanInput = inputCode.trim();
  const cleanEnv = envCode.trim();
  if (!cleanInput || !cleanEnv) return false;

  const [aDigest, bDigest] = await Promise.all([
    globalThis.crypto.subtle.digest('SHA-256', textEncoder.encode(cleanInput)),
    globalThis.crypto.subtle.digest('SHA-256', textEncoder.encode(cleanEnv)),
  ]);

  return constantTimeEqualBytes(new Uint8Array(aDigest), new Uint8Array(bDigest));
}

export const ADMIN_RESET_CODE_TTL_MS = 15 * 60 * 1000;
export const ADMIN_RESET_MAX_ATTEMPTS = 5;

export function generateAdminResetCode(): string {
  const bytes = new Uint32Array(1);
  // Rejection sampling avoids modulo bias across 1,000,000 six-digit outcomes
  const limit = Math.floor(0xffffffff / 1_000_000) * 1_000_000;
  let value = limit;
  while (value >= limit) {
    globalThis.crypto.getRandomValues(bytes);
    value = bytes[0];
  }
  return String(value % 1_000_000).padStart(6, '0');
}

export async function hashAdminResetCode(code: string): Promise<string> {
  const salt = new Uint8Array(16);
  globalThis.crypto.getRandomValues(salt);
  const payload = textEncoder.encode(`${toBase64Url(salt)}:${code.trim()}`);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', payload);
  return `reset_sha256$${toBase64Url(salt)}$${toBase64Url(new Uint8Array(digest))}`;
}

export async function verifyAdminResetCodeHash(code: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.trim().split('$');
  if (parts.length !== 3 || parts[0] !== 'reset_sha256') return false;
  const saltB64 = parts[1];
  const expected = fromBase64Url(parts[2]);
  if (!saltB64 || !expected) return false;
  const payload = textEncoder.encode(`${saltB64}:${code.trim()}`);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', payload);
  return constantTimeEqualBytes(new Uint8Array(digest), expected);
}

export async function signAdminSessionToken(
  secret: string,
  tokenVersion: number,
  ttlSeconds = ADMIN_TOKEN_TTL_SECONDS,
  user?: AdminTokenUserClaim
): Promise<{ token: string; expiresAt: string }> {
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + ttlSeconds;
  const payload: {
    role: string;
    ver: number;
    iat: number;
    exp: number;
    sub?: string;
    email?: string;
    name?: string;
    accountRole?: 'owner' | 'admin' | 'sender';
  } = {
    role: 'admin',
    ver: tokenVersion,
    iat: nowSec,
    exp: expSec,
  };
  if (user) {
    payload.sub = user.id;
    payload.email = user.email;
    payload.name = user.fullName;
    payload.accountRole = user.role;
  }
  const payloadB64 = toBase64Url(textEncoder.encode(JSON.stringify(payload)));

  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await globalThis.crypto.subtle.sign('HMAC', cryptoKey, textEncoder.encode(payloadB64));
  const sigB64 = toBase64Url(new Uint8Array(sig));

  return {
    token: `${payloadB64}.${sigB64}`,
    expiresAt: new Date(expSec * 1000).toISOString(),
  };
}

export async function verifyAdminSessionToken(
  token: string,
  secret: string,
  expectedVersion: number,
  nowMs = Date.now()
): Promise<{ valid: boolean; reason?: string; user?: AdminTokenUserClaim }> {
  const clean = (token || '').trim();
  if (!clean || !secret) {
    return { valid: false, reason: 'Missing token or signing secret.' };
  }

  const dotIdx = clean.indexOf('.');
  if (dotIdx <= 0 || dotIdx === clean.length - 1) {
    return { valid: false, reason: 'Malformed admin token.' };
  }

  const payloadB64 = clean.slice(0, dotIdx);
  const sigBytes = fromBase64Url(clean.slice(dotIdx + 1));
  if (!sigBytes) {
    return { valid: false, reason: 'Invalid signature encoding.' };
  }

  try {
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      'raw',
      textEncoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const sigOk = await globalThis.crypto.subtle.verify(
      'HMAC',
      cryptoKey,
      sigBytes,
      textEncoder.encode(payloadB64)
    );
    if (!sigOk) {
      return { valid: false, reason: 'Invalid admin token signature.' };
    }

    const payloadBytes = fromBase64Url(payloadB64);
    if (!payloadBytes) {
      return { valid: false, reason: 'Invalid token payload.' };
    }

    const parsed = JSON.parse(textDecoder.decode(payloadBytes)) as {
      role?: string;
      ver?: number;
      exp?: number;
      sub?: string;
      email?: string;
      name?: string;
      accountRole?: 'owner' | 'admin' | 'sender';
    };
    if (parsed.role !== 'admin') {
      return { valid: false, reason: 'Invalid token role.' };
    }
    if (Number(parsed.ver) !== expectedVersion) {
      return { valid: false, reason: 'Session has been locked or rotated.' };
    }
    if (!Number.isFinite(parsed.exp) || Number(parsed.exp) <= Math.floor(nowMs / 1000)) {
      return { valid: false, reason: 'Admin session expired.' };
    }

    const user: AdminTokenUserClaim | undefined =
      parsed.sub && parsed.email
        ? {
            id: parsed.sub,
            email: parsed.email,
            fullName: parsed.name || '',
            role: parsed.accountRole || 'admin',
          }
        : undefined;

    return { valid: true, user };
  } catch {
    return { valid: false, reason: 'Token verification error.' };
  }
}

export function extractBearerToken(authHeader: string | null | undefined): string {
  const raw = (authHeader || '').trim();
  if (!raw) return '';
  const match = /^Bearer\s+(.+)$/i.exec(raw);
  return match ? match[1].trim() : '';
}

export function extractSessionCookieToken(
  cookieHeader: string | null | undefined,
  cookieName = ADMIN_SESSION_COOKIE_NAME
): string {
  const raw = (cookieHeader || '').trim();
  if (!raw) return '';
  const parts = raw.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === cookieName) {
      const value = part.slice(eqIdx + 1).trim();
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return '';
}

export function buildAdminSessionCookie(
  token: string,
  options: { secure: boolean; maxAgeSeconds?: number; cookieName?: string }
): string {
  const name = options.cookieName || ADMIN_SESSION_COOKIE_NAME;
  const maxAge = Math.max(0, Math.floor(options.maxAgeSeconds ?? ADMIN_TOKEN_TTL_SECONDS));
  const attrs = [
    `${name}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAge}`,
  ];
  if (options.secure) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  return attrs.join('; ');
}

export function buildClearAdminSessionCookie(options: {
  secure: boolean;
  cookieName?: string;
}): string {
  return buildAdminSessionCookie('', {
    secure: options.secure,
    maxAgeSeconds: 0,
    cookieName: options.cookieName,
  });
}

export function isSameOriginMutationAllowed(
  method: string,
  headers: {
    origin?: string | null;
    host?: string | null;
    forwardedHost?: string | null;
    requestedWith?: string | null;
  }
): boolean {
  const upper = (method || 'GET').toUpperCase();
  if (upper === 'GET' || upper === 'HEAD' || upper === 'OPTIONS') {
    return true;
  }
  const requestedWith = (headers.requestedWith || '').trim();
  if (requestedWith.toLowerCase() === 'xmlhttprequest') {
    return true;
  }
  const origin = (headers.origin || '').trim();
  if (!origin) return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const expectedHost = (headers.forwardedHost || headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    return Boolean(expectedHost && originHost === expectedHost);
  } catch {
    return false;
  }
}
