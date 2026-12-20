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

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(input: string): Uint8Array<ArrayBuffer> | null {
  try {
    const binary = atob(input.trim());
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function constantTimeEqualStrings(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const cachedHmacSignKeys = new Map<string, CryptoKey>();

export async function importUnsubscribeSigningKey(secret: string): Promise<CryptoKey> {
  const existing = cachedHmacSignKeys.get(secret);
  if (existing) return existing;
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  if (cachedHmacSignKeys.size >= 16) {
    cachedHmacSignKeys.clear();
  }
  cachedHmacSignKeys.set(secret, key);
  return key;
}

export async function signUnsubscribeToken(
  subscriberId: string,
  email: string,
  secret: string,
  preImportedKey?: CryptoKey
): Promise<string> {
  const cleanId = subscriberId.trim();
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanId || !cleanEmail || !secret) {
    throw new Error('Subscriber ID, email, and signing secret are required.');
  }

  const payloadJson = JSON.stringify({
    sub: cleanId,
    email: cleanEmail,
    iat: Math.floor(Date.now() / 1000),
  });
  const payloadB64 = toBase64Url(textEncoder.encode(payloadJson));

  const cryptoKey = preImportedKey ?? (await importUnsubscribeSigningKey(secret));

  const signature = await globalThis.crypto.subtle.sign(
    'HMAC',
    cryptoKey,
    textEncoder.encode(payloadB64)
  );
  const sigB64 = toBase64Url(new Uint8Array(signature));
  return `${payloadB64}.${sigB64}`;
}

export async function verifyUnsubscribeToken(
  token: string,
  secret: string
): Promise<{
  valid: boolean;
  subscriberId?: string;
  email?: string;
  reason?: string;
}> {
  const clean = (token || '').trim();
  if (!clean || !secret) {
    return { valid: false, reason: 'Missing token or signing key.' };
  }

  const dotIdx = clean.indexOf('.');
  if (dotIdx <= 0 || dotIdx === clean.length - 1) {
    return { valid: false, reason: 'Malformed unsubscribe token.' };
  }

  const payloadB64 = clean.slice(0, dotIdx);
  const sigB64 = clean.slice(dotIdx + 1);
  const sigBytes = fromBase64Url(sigB64);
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

    const verified = await globalThis.crypto.subtle.verify(
      'HMAC',
      cryptoKey,
      sigBytes,
      textEncoder.encode(payloadB64)
    );
    if (!verified) {
      return { valid: false, reason: 'Signature verification failed.' };
    }

    const payloadBytes = fromBase64Url(payloadB64);
    if (!payloadBytes) {
      return { valid: false, reason: 'Invalid payload encoding.' };
    }

    const parsed = JSON.parse(textDecoder.decode(payloadBytes)) as {
      sub?: string;
      email?: string;
    };
    const subscriberId = String(parsed.sub ?? '').trim();
    const email = String(parsed.email ?? '').trim().toLowerCase();
    if (!subscriberId || !email || !email.includes('@')) {
      return { valid: false, reason: 'Incomplete token payload.' };
    }

    return { valid: true, subscriberId, email };
  } catch {
    return { valid: false, reason: 'Token verification error.' };
  }
}

/**
 * Verifies Resend (Svix) webhook HMAC-SHA256 signatures using svix-id, svix-timestamp, and svix-signature headers.
 */
export async function verifyResendWebhookSignature(
  headers: {
    svixId: string;
    svixTimestamp: string;
    svixSignature: string;
  },
  rawBody: string,
  webhookSecret: string,
  nowMs = Date.now()
): Promise<{ valid: boolean; reason?: string }> {
  const secretTrimmed = (webhookSecret || '').trim();
  if (!secretTrimmed) {
    return { valid: false, reason: 'RESEND_WEBHOOK_SECRET is not configured.' };
  }

  const svixId = headers.svixId.trim();
  const svixTimestamp = headers.svixTimestamp.trim();
  const svixSignature = headers.svixSignature.trim();
  if (!svixId || !svixTimestamp || !svixSignature) {
    return { valid: false, reason: 'Missing required Svix signature headers.' };
  }

  const tsSeconds = Number(svixTimestamp);
  if (!Number.isFinite(tsSeconds)) {
    return { valid: false, reason: 'Invalid svix-timestamp header.' };
  }
  const nowSeconds = Math.floor(nowMs / 1000);
  if (Math.abs(nowSeconds - tsSeconds) > 300) {
    return { valid: false, reason: 'Webhook timestamp outside 5-minute replay window.' };
  }

  const secretBody = secretTrimmed.startsWith('whsec_')
    ? secretTrimmed.slice('whsec_'.length)
    : secretTrimmed;
  const keyBytes = fromBase64(secretBody);
  if (!keyBytes || keyBytes.length === 0) {
    return { valid: false, reason: 'Malformed webhook secret key.' };
  }

  const signedContent = `${svixId}.${svixTimestamp}.${rawBody}`;
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const digest = await globalThis.crypto.subtle.sign(
    'HMAC',
    cryptoKey,
    textEncoder.encode(signedContent)
  );
  const expectedSig = toBase64(new Uint8Array(digest));

  const signatures = svixSignature.split(/\s+/).filter(Boolean);
  for (const entry of signatures) {
    const [version, sigValue] = entry.split(',');
    if (version === 'v1' && sigValue && constantTimeEqualStrings(expectedSig, sigValue)) {
      return { valid: true };
    }
  }

  return { valid: false, reason: 'Webhook signature mismatch.' };
}

export interface NormalizedEmailWebhookEvent {
  provider: 'resend' | 'brevo' | 'mailjet';
  rawEventType: string;
  normalizedType:
    | 'email.delivered'
    | 'email.bounced'
    | 'email.complained'
    | 'email.unsubscribed'
    | 'ignored';
  recipientEmails: string[];
  messageId: string;
  bounceType: string;
  occurredAt: string;
}

function normalizeWebhookEmailList(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return Array.from(
    new Set(
      list
        .map((v) => String(v ?? '').trim().toLowerCase())
        .filter((e) => e.includes('@'))
    )
  );
}

export function parseBrevoWebhookEvents(payload: unknown): NormalizedEmailWebhookEvent[] {
  const items = Array.isArray(payload)
    ? payload
    : payload && typeof payload === 'object'
    ? [payload]
    : [];

  return items
    .filter((raw): raw is Record<string, unknown> => Boolean(raw && typeof raw === 'object'))
    .map((ev) => {
      const rawType = String(ev.event ?? ev.type ?? '').trim().toLowerCase();
      const recipientEmails = normalizeWebhookEmailList(ev.email ?? ev.recipient);
      const messageId = String(ev['message-id'] ?? ev.message_id ?? ev.messageId ?? '').trim();
      const tsEpoch = Number(ev.ts_event ?? ev.ts_epoch ?? ev.ts);
      const occurredAt =
        typeof ev.date === 'string' && ev.date.trim()
          ? ev.date.trim()
          : Number.isFinite(tsEpoch) && tsEpoch > 0
          ? new Date(tsEpoch * 1000).toISOString()
          : new Date().toISOString();

      let normalizedType: NormalizedEmailWebhookEvent['normalizedType'] = 'ignored';
      let bounceType = '';
      if (rawType === 'delivered') {
        normalizedType = 'email.delivered';
      } else if (
        rawType === 'hard_bounce' ||
        rawType === 'blocked' ||
        rawType === 'invalid_email' ||
        rawType === 'error'
      ) {
        normalizedType = 'email.bounced';
        bounceType = 'permanent';
      } else if (rawType === 'soft_bounce' || rawType === 'deferred') {
        normalizedType = 'email.bounced';
        bounceType = 'transient';
      } else if (rawType === 'spam' || rawType === 'complaint') {
        normalizedType = 'email.complained';
      } else if (rawType === 'unsubscribed' || rawType === 'unsubscribe') {
        normalizedType = 'email.unsubscribed';
      }

      return {
        provider: 'brevo' as const,
        rawEventType: rawType || 'unknown',
        normalizedType,
        recipientEmails,
        messageId,
        bounceType,
        occurredAt,
      };
    });
}

export function parseMailjetWebhookEvents(payload: unknown): NormalizedEmailWebhookEvent[] {
  const items = Array.isArray(payload)
    ? payload
    : payload && typeof payload === 'object'
    ? [payload]
    : [];

  return items
    .filter((raw): raw is Record<string, unknown> => Boolean(raw && typeof raw === 'object'))
    .map((ev) => {
      const rawType = String(ev.event ?? '').trim().toLowerCase();
      const recipientEmails = normalizeWebhookEmailList(ev.email);
      const messageId = String(ev.MessageUUID ?? ev.MessageID ?? ev.message_id ?? '').trim();
      const timeSec = Number(ev.time);
      const occurredAt =
        Number.isFinite(timeSec) && timeSec > 0
          ? new Date(timeSec * 1000).toISOString()
          : new Date().toISOString();

      let normalizedType: NormalizedEmailWebhookEvent['normalizedType'] = 'ignored';
      let bounceType = '';
      if (rawType === 'sent') {
        normalizedType = 'email.delivered';
      } else if (rawType === 'bounce' || rawType === 'blocked') {
        normalizedType = 'email.bounced';
        const isSoft = ev.hard_bounce === false && rawType === 'bounce' && ev.blocked !== true;
        bounceType = isSoft ? 'transient' : 'permanent';
      } else if (rawType === 'spam') {
        normalizedType = 'email.complained';
      } else if (rawType === 'unsub') {
        normalizedType = 'email.unsubscribed';
      }

      return {
        provider: 'mailjet' as const,
        rawEventType: rawType || 'unknown',
        normalizedType,
        recipientEmails,
        messageId,
        bounceType,
        occurredAt,
      };
    });
}

function htmlEsc(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderUnsubscribeHtmlPage(options: {
  mode: 'confirm' | 'unsubscribed' | 'resubscribed' | 'invalid';
  token?: string;
  maskedEmail?: string;
  message?: string;
  replyToEmail?: string;
}): string {
  const replyEmail = options.replyToEmail || 'hello@departmentofworkforceservices.com.ng';
  const encodedToken = options.token ? encodeURIComponent(options.token) : '';
  const safeMasked = options.maskedEmail ? htmlEsc(options.maskedEmail) : 'your email address';

  let heading = 'Unsubscribe from Updates';
  let lead = `Confirm that you would like to unsubscribe ${safeMasked} from Department of Workforce Services newsletters and announcements.`;
  let actionBlock = '';

  if (options.mode === 'confirm' && encodedToken) {
    actionBlock = `
      <form method="POST" action="/unsubscribe?token=${encodedToken}" style="margin-top:20px;">
        <label for="unsub-reason" style="display:block;font-size:13px;font-weight:600;color:#334155;margin-bottom:6px;">Reason (optional)</label>
        <select id="unsub-reason" name="reason" style="width:100%;padding:10px 12px;border:1px solid #cbd5e1;border-radius:6px;font-size:14px;color:#0f172a;background:#ffffff;margin-bottom:16px;">
          <option value="No longer want to receive updates">No longer want to receive updates</option>
          <option value="Too many emails">Too many emails</option>
          <option value="Did not expect these notifications">Did not expect these notifications</option>
          <option value="Other">Other</option>
        </select>
        <button type="submit" style="width:100%;padding:12px 18px;background:#0F2A44;color:#ffffff;font-size:15px;font-weight:700;border:none;border-radius:6px;cursor:pointer;">
          Unsubscribe
        </button>
      </form>`;
  } else if (options.mode === 'unsubscribed') {
    heading = 'You Have Been Unsubscribed';
    lead = `${safeMasked} has been immediately removed from all future Department of Workforce Services email campaigns.`;
    if (encodedToken) {
      actionBlock = `
        <form method="POST" action="/unsubscribe?token=${encodedToken}&action=resubscribe" style="margin-top:20px;">
          <button type="submit" style="padding:10px 18px;background:#ffffff;color:#0F2A44;border:1px solid #0F2A44;font-size:14px;font-weight:600;border-radius:6px;cursor:pointer;">
            Resubscribe to Updates
          </button>
        </form>`;
    }
  } else if (options.mode === 'resubscribed') {
    heading = 'Subscription Restored';
    lead = `${safeMasked} has been resubscribed to Department of Workforce Services notifications.`;
    if (encodedToken) {
      actionBlock = `
        <form method="POST" action="/unsubscribe?token=${encodedToken}" style="margin-top:20px;">
          <button type="submit" style="padding:10px 18px;background:#ffffff;color:#0F2A44;border:1px solid #cbd5e1;font-size:14px;font-weight:600;border-radius:6px;cursor:pointer;">
            Unsubscribe Again
          </button>
        </form>`;
    }
  } else {
    heading = 'Invalid or Expired Unsubscribe Link';
    lead =
      options.message ||
      'We could not verify this unsubscribe link. Please contact our support mailbox directly to opt out.';
  }

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <title>${htmlEsc(heading)} — Department of Workforce Services</title>
  </head>
  <body style="margin:0;padding:24px 16px;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <div style="max-width:480px;margin:32px auto;background:#ffffff;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;">
      <div style="background:#0F2A44;padding:18px 24px;border-bottom:3px solid #C8A24A;">
        <div style="font-size:15px;font-weight:700;color:#ffffff;letter-spacing:0.01em;">Department of Workforce Services</div>
      </div>
      <div style="padding:26px 24px;">
        <h1 style="margin:0 0 10px 0;font-size:20px;line-height:1.3;color:#0F2A44;">${htmlEsc(heading)}</h1>
        <p style="margin:0;font-size:14.5px;line-height:1.6;color:#334155;">${lead}</p>
        ${actionBlock}
        <hr style="margin:24px 0 16px 0;border:none;border-top:1px solid #e2e8f0;" />
        <p style="margin:0;font-size:12.5px;line-height:1.5;color:#475569;">
          Need direct assistance? Email
          <a href="mailto:${htmlEsc(replyEmail)}?subject=Unsubscribe%20Request" style="color:#0F2A44;font-weight:600;text-decoration:underline;">${htmlEsc(replyEmail)}</a>.
        </p>
      </div>
    </div>
  </body>
</html>`;
}
