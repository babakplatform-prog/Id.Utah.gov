import type {
  NewsletterCampaignRecord,
  NewsletterSendLogRecord,
  NewsletterSubscriberRecord,
  RejectedImportRow,
  SubscriberStatus,
} from '../src/types/portal';
import {
  buildResendEmailPayload,
  CANONICAL_SITE_URL,
  maskContact,
  REQUIRED_FROM_EMAIL,
  REQUIRED_FROM_NAME,
  REQUIRED_REPLY_TO_EMAIL,
} from '../src/utils/portalLogic';
import {
  cleanEmailCandidate,
  isValidSubscriberEmail,
  normalizeTagList,
  SUPPRESSED_SUBSCRIBER_STATUSES,
} from '../src/utils/subscriberImport';
import {
  renderUnsubscribeHtmlPage,
  signUnsubscribeToken,
  verifyResendWebhookSignature,
  verifyUnsubscribeToken,
} from '../src/utils/unsubscribeToken';

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: {
    changes?: number;
  };
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

export interface PagesEnv {
  DB?: D1Database;
  RESEND_API_KEY?: string;
  RESEND_DEFAULT_FROM?: string;
  RESEND_WEBHOOK_SECRET?: string;
  UNSUBSCRIBE_SECRET?: string;
  ADMIN_ALERT_EMAIL?: string;
  ADMIN_ALERT_WEBHOOK_URL?: string;
  EXTERNAL_DB_API_KEY?: string;
  APP_URL?: string;
  CLOUDFLARE_PAGES_ORIGIN?: string;
}

let isolateEphemeralUnsubSecret = '';
export function getUnsubscribeSecretD1(env: PagesEnv): string {
  const configured = (env.UNSUBSCRIBE_SECRET || '').trim();
  if (configured) return configured;
  if (!isolateEphemeralUnsubSecret) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    isolateEphemeralUnsubSecret = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return isolateEphemeralUnsubSecret;
}

export function generateIdD1(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

export function generateHexTokenD1(byteCount = 18): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function jsonResponseD1(
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

export function htmlResponseD1(markup: string, status = 200): Response {
  return new Response(markup, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function ensureColumnD1(
  db: D1Database,
  table: string,
  column: string,
  definition: string
): Promise<void> {
  const info = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
  if (!info.results.some((c) => c.name === column)) {
    await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
  }
}

export async function ensureComplianceTablesD1(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS newsletter_subscribers (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'subscribed',
        consent_source TEXT NOT NULL DEFAULT 'Admin Opt-In Import',
        source TEXT NOT NULL DEFAULT 'Admin Opt-In Import',
        tags TEXT NOT NULL DEFAULT '[]',
        subscribed_at TEXT NOT NULL DEFAULT '',
        unsubscribed_at TEXT NOT NULL DEFAULT '',
        unsubscribe_reason TEXT NOT NULL DEFAULT '',
        last_sent_at TEXT NOT NULL DEFAULT '',
        send_count INTEGER NOT NULL DEFAULT 0,
        unsubscribe_token TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS newsletter_campaigns (
        id TEXT PRIMARY KEY,
        from_name TEXT NOT NULL,
        from_email TEXT NOT NULL,
        reply_to TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL,
        preview_text TEXT NOT NULL DEFAULT '',
        body_text TEXT NOT NULL,
        physical_address TEXT NOT NULL DEFAULT '',
        audience_tag TEXT NOT NULL DEFAULT '',
        recipient_count INTEGER NOT NULL DEFAULT 0,
        sent_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        provider TEXT NOT NULL DEFAULT 'resend',
        status TEXT NOT NULL DEFAULT 'sent',
        error_summary TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS newsletter_send_logs (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL,
        subscriber_id TEXT NOT NULL DEFAULT '',
        recipient_email TEXT NOT NULL,
        resend_message_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'sent',
        sent_at TEXT NOT NULL
      )
    `),
  ]);

  await ensureColumnD1(db, 'newsletter_subscribers', 'source', "TEXT NOT NULL DEFAULT 'Admin Opt-In Import'");
  await ensureColumnD1(db, 'newsletter_subscribers', 'tags', "TEXT NOT NULL DEFAULT '[]'");
  await ensureColumnD1(db, 'newsletter_subscribers', 'subscribed_at', "TEXT NOT NULL DEFAULT ''");
  await ensureColumnD1(db, 'newsletter_subscribers', 'unsubscribed_at', "TEXT NOT NULL DEFAULT ''");
  await ensureColumnD1(db, 'newsletter_subscribers', 'unsubscribe_reason', "TEXT NOT NULL DEFAULT ''");
  await ensureColumnD1(db, 'newsletter_subscribers', 'last_sent_at', "TEXT NOT NULL DEFAULT ''");
  await ensureColumnD1(db, 'newsletter_subscribers', 'send_count', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumnD1(db, 'newsletter_campaigns', 'audience_tag', "TEXT NOT NULL DEFAULT ''");
}

function normalizeSubscriberStatusD1(raw: unknown): SubscriberStatus {
  const s = String(raw ?? 'subscribed');
  if (
    s === 'pending' ||
    s === 'subscribed' ||
    s === 'unsubscribed' ||
    s === 'bounced' ||
    s === 'complained'
  ) {
    return s;
  }
  return 'subscribed';
}

function parseTagsJsonD1(raw: unknown): string[] {
  if (Array.isArray(raw)) return normalizeTagList(raw.map(String));
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) return normalizeTagList(parsed.map(String));
    } catch {
      return normalizeTagList(raw);
    }
  }
  return [];
}

export function mapSubscriberRowD1(row: Record<string, unknown>): NewsletterSubscriberRecord {
  const status = normalizeSubscriberStatusD1(row.status);
  const sourceVal = String(row.source ?? '').trim() || String(row.consent_source ?? 'Admin Opt-In Import');
  const createdAt = String(row.created_at);
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name ?? ''),
    status,
    consentSource: sourceVal,
    source: sourceVal,
    tags: parseTagsJsonD1(row.tags),
    subscribedAt: String(row.subscribed_at ?? '') || (status === 'subscribed' ? createdAt : ''),
    unsubscribedAt: String(row.unsubscribed_at ?? ''),
    unsubscribeReason: String(row.unsubscribe_reason ?? ''),
    lastSentAt: String(row.last_sent_at ?? ''),
    sendCount: Number(row.send_count ?? 0),
    unsubscribeToken: String(row.unsubscribe_token ?? ''),
    createdAt,
    updatedAt: String(row.updated_at),
  };
}

export function mapCampaignRowD1(row: Record<string, unknown>): NewsletterCampaignRecord {
  const rawStatus = String(row.status ?? 'sent');
  const status: NewsletterCampaignRecord['status'] =
    rawStatus === 'sending' || rawStatus === 'partial' || rawStatus === 'failed'
      ? rawStatus
      : 'sent';
  return {
    id: String(row.id),
    fromName: String(row.from_name ?? ''),
    fromEmail: String(row.from_email ?? ''),
    replyTo: String(row.reply_to ?? ''),
    subject: String(row.subject ?? ''),
    previewText: String(row.preview_text ?? ''),
    bodyText: String(row.body_text ?? ''),
    physicalAddress: String(row.physical_address ?? ''),
    audienceTag: String(row.audience_tag ?? ''),
    recipientCount: Number(row.recipient_count ?? 0),
    sentCount: Number(row.sent_count ?? 0),
    failedCount: Number(row.failed_count ?? 0),
    provider: String(row.provider ?? 'resend'),
    status,
    errorSummary: String(row.error_summary ?? ''),
    createdAt: String(row.created_at),
  };
}

export async function listSubscribersD1(db: D1Database): Promise<NewsletterSubscriberRecord[]> {
  const res = await db
    .prepare('SELECT * FROM newsletter_subscribers ORDER BY created_at DESC LIMIT 5000')
    .all();
  return res.results.map(mapSubscriberRowD1);
}

export async function listActiveSendableSubscribersD1(
  db: D1Database,
  audienceTag = '',
  onlyIds?: string[]
): Promise<NewsletterSubscriberRecord[]> {
  const cleanTag = audienceTag.trim().toLowerCase();
  let rows: Record<string, unknown>[] = [];
  if (onlyIds && onlyIds.length > 0) {
    const placeholders = onlyIds.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `SELECT * FROM newsletter_subscribers
         WHERE status = 'subscribed'
           AND status NOT IN ('unsubscribed', 'bounced', 'complained', 'pending')
           AND id IN (${placeholders})
         ORDER BY created_at ASC`
      )
      .bind(...onlyIds)
      .all();
    rows = res.results;
  } else {
    const res = await db
      .prepare(
        `SELECT * FROM newsletter_subscribers
         WHERE status = 'subscribed'
           AND status NOT IN ('unsubscribed', 'bounced', 'complained', 'pending')
         ORDER BY created_at ASC`
      )
      .all();
    rows = res.results;
  }

  const mapped = rows.map(mapSubscriberRowD1);
  return cleanTag ? mapped.filter((s) => s.tags.includes(cleanTag)) : mapped;
}

export async function listCampaignsD1(db: D1Database): Promise<NewsletterCampaignRecord[]> {
  const res = await db
    .prepare('SELECT * FROM newsletter_campaigns ORDER BY created_at DESC LIMIT 100')
    .all();
  return res.results.map(mapCampaignRowD1);
}

export async function listSendLogsD1(
  db: D1Database,
  limit = 150
): Promise<NewsletterSendLogRecord[]> {
  const res = await db
    .prepare('SELECT * FROM newsletter_send_logs ORDER BY sent_at DESC LIMIT ?')
    .bind(limit)
    .all();
  return res.results.map((r) => ({
    id: String(r.id),
    campaignId: String(r.campaign_id),
    subscriberId: String(r.subscriber_id ?? ''),
    recipientEmail: String(r.recipient_email),
    resendMessageId: String(r.resend_message_id ?? ''),
    status: String(r.status ?? 'sent') as NewsletterSendLogRecord['status'],
    sentAt: String(r.sent_at),
  }));
}

export async function importSubscribersBatchD1(
  db: D1Database,
  entries: Array<{ email: string; name?: string; tags?: string[] | string }>,
  sourceLabel = 'Admin Import',
  batchTags: string[] = []
): Promise<{
  added: number;
  skippedDuplicate: number;
  skippedSuppressed: number;
  rejectedInvalid: number;
  rejectedRows: RejectedImportRow[];
  subscribers: NewsletterSubscriberRecord[];
}> {
  const now = new Date().toISOString();
  const safeSource = sourceLabel.trim().slice(0, 120) || 'Admin Import';
  const normalizedBatchTags = normalizeTagList(batchTags);

  const existingRes = await db
    .prepare('SELECT email, status FROM newsletter_subscribers')
    .all<{ email: string; status: string }>();
  const existingMap = new Map(
    existingRes.results.map((r) => [String(r.email).toLowerCase(), normalizeSubscriberStatusD1(r.status)])
  );

  let added = 0;
  let skippedDuplicate = 0;
  let skippedSuppressed = 0;
  let rejectedInvalid = 0;
  const rejectedRows: RejectedImportRow[] = [];
  const seenInBatch = new Set<string>();
  const statements: D1PreparedStatement[] = [];

  entries.forEach((item, index) => {
    const rawInput = String(item.email ?? '').trim();
    const email = cleanEmailCandidate(rawInput).slice(0, 160);
    const name = String(item.name ?? '').trim().slice(0, 120);

    if (!isValidSubscriberEmail(email)) {
      rejectedInvalid += 1;
      rejectedRows.push({
        rowNumber: index + 1,
        email,
        rawInput,
        reason: 'Invalid email address syntax',
      });
      return;
    }

    if (seenInBatch.has(email)) {
      skippedDuplicate += 1;
      return;
    }
    seenInBatch.add(email);

    const existingStatus = existingMap.get(email);
    if (existingStatus) {
      if (SUPPRESSED_SUBSCRIBER_STATUSES.has(existingStatus)) {
        skippedSuppressed += 1;
      } else {
        skippedDuplicate += 1;
      }
      return;
    }

    const rowTags = normalizeTagList([
      ...normalizedBatchTags,
      ...(Array.isArray(item.tags) ? item.tags : normalizeTagList(item.tags)),
    ]);

    statements.push(
      db
        .prepare(
          `INSERT INTO newsletter_subscribers
             (id, email, name, status, consent_source, source, tags, subscribed_at, unsubscribed_at, unsubscribe_reason, last_sent_at, send_count, unsubscribe_token, created_at, updated_at)
           VALUES (?, ?, ?, 'subscribed', ?, ?, ?, ?, '', '', '', 0, ?, ?, ?)`
        )
        .bind(
          generateIdD1('sub'),
          email,
          name,
          safeSource,
          safeSource,
          JSON.stringify(rowTags),
          now,
          generateHexTokenD1(18),
          now,
          now
        )
    );
    added += 1;
  });

  // D1 executes db.batch([...]) inside a single atomic transaction
  if (statements.length > 0) {
    await db.batch(statements);
  }

  return {
    added,
    skippedDuplicate,
    skippedSuppressed,
    rejectedInvalid,
    rejectedRows,
    subscribers: await listSubscribersD1(db),
  };
}

export async function updateSubscriberStatusD1(
  db: D1Database,
  id: string,
  status: SubscriberStatus,
  reason = ''
): Promise<NewsletterSubscriberRecord | null> {
  const now = new Date().toISOString();
  const cleanReason = reason.trim().slice(0, 240);

  const res =
    status === 'unsubscribed'
      ? await db
          .prepare(
            `UPDATE newsletter_subscribers
             SET status = 'unsubscribed',
                 unsubscribed_at = CASE WHEN unsubscribed_at = '' THEN ? ELSE unsubscribed_at END,
                 unsubscribe_reason = CASE WHEN ? != '' THEN ? ELSE unsubscribe_reason END,
                 updated_at = ?
             WHERE id = ?`
          )
          .bind(now, cleanReason, cleanReason, now, id)
          .run()
      : status === 'subscribed'
      ? await db
          .prepare(
            `UPDATE newsletter_subscribers
             SET status = 'subscribed',
                 subscribed_at = CASE WHEN subscribed_at = '' THEN ? ELSE subscribed_at END,
                 unsubscribed_at = '',
                 unsubscribe_reason = '',
                 updated_at = ?
             WHERE id = ?`
          )
          .bind(now, now, id)
          .run()
      : await db
          .prepare('UPDATE newsletter_subscribers SET status = ?, updated_at = ? WHERE id = ?')
          .bind(status, now, id)
          .run();

  if (!res.meta.changes) return null;
  const row = await db.prepare('SELECT * FROM newsletter_subscribers WHERE id = ?').bind(id).first();
  return row ? mapSubscriberRowD1(row) : null;
}

export async function dispatchResendBatchD1(options: {
  resendApiKey: string;
  unsubSecret: string;
  campaignId: string;
  recipients: Array<{ id: string; email: string; name: string }>;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  subject: string;
  previewText: string;
  bodyText: string;
  physicalAddress: string;
  campaignType: 'newsletter' | 'promotion';
  ctaLabel: string;
  ctaUrl: string;
  isTest: boolean;
  delayMs: number;
}): Promise<{
  sentCount: number;
  failedCount: number;
  errors: string[];
  logs: Array<{
    campaignId: string;
    subscriberId: string;
    recipientEmail: string;
    resendMessageId: string;
    status: NewsletterSendLogRecord['status'];
  }>;
}> {
  const payloads = await Promise.all(
    options.recipients.map(async (r) => {
      const signedToken = options.isTest
        ? 'test-preview'
        : await signUnsubscribeToken(r.id, r.email, options.unsubSecret);
      const unsubUrl = `${CANONICAL_SITE_URL}/unsubscribe?token=${encodeURIComponent(signedToken)}`;
      return buildResendEmailPayload({
        fromName: options.fromName,
        fromEmail: options.fromEmail,
        replyTo: options.replyTo,
        toEmail: r.email,
        recipientName: r.name,
        subject: options.isTest ? `[TEST] ${options.subject}` : options.subject,
        previewText: options.previewText,
        bodyText: options.bodyText,
        physicalAddress: options.physicalAddress,
        unsubscribeUrl: unsubUrl,
        preferencesUrl: unsubUrl,
        campaignType: options.campaignType,
        ctaLabel: options.ctaLabel,
        ctaUrl: options.ctaUrl,
      });
    })
  );

  let sentCount = 0;
  let failedCount = 0;
  const errors: string[] = [];
  const logs: Array<{
    campaignId: string;
    subscriberId: string;
    recipientEmail: string;
    resendMessageId: string;
    status: NewsletterSendLogRecord['status'];
  }> = [];

  try {
    if (payloads.length === 1) {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${options.resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payloads[0]),
      });
      if (resp.ok) {
        const json = (await resp.json().catch(() => ({}))) as { id?: string };
        sentCount = 1;
        logs.push({
          campaignId: options.campaignId,
          subscriberId: options.recipients[0].id,
          recipientEmail: options.recipients[0].email,
          resendMessageId: String(json.id ?? ''),
          status: 'sent',
        });
      } else {
        failedCount = 1;
        const errBody = await resp.text();
        errors.push(`Resend HTTP ${resp.status}: ${errBody.slice(0, 180)}`);
        logs.push({
          campaignId: options.campaignId,
          subscriberId: options.recipients[0].id,
          recipientEmail: options.recipients[0].email,
          resendMessageId: '',
          status: 'failed',
        });
      }
    } else {
      for (let i = 0; i < payloads.length; i += 100) {
        if (i > 0 && options.delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, options.delayMs));
        }
        const chunk = payloads.slice(i, i + 100);
        const chunkRecipients = options.recipients.slice(i, i + 100);
        const sendBatch = () =>
          fetch('https://api.resend.com/emails/batch', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${options.resendApiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(chunk),
          });
        let resp = await sendBatch();
        if (resp.status === 429) {
          await new Promise((resolve) => setTimeout(resolve, 1400));
          resp = await sendBatch();
        }
        if (resp.ok) {
          const json = (await resp.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
          const ids = Array.isArray(json.data) ? json.data : [];
          sentCount += chunk.length;
          chunkRecipients.forEach((rec, idx) => {
            logs.push({
              campaignId: options.campaignId,
              subscriberId: rec.id,
              recipientEmail: rec.email,
              resendMessageId: String(ids[idx]?.id ?? ''),
              status: 'sent',
            });
          });
        } else {
          failedCount += chunk.length;
          const errBody = await resp.text();
          errors.push(`Resend batch HTTP ${resp.status}: ${errBody.slice(0, 180)}`);
          chunkRecipients.forEach((rec) => {
            logs.push({
              campaignId: options.campaignId,
              subscriberId: rec.id,
              recipientEmail: rec.email,
              resendMessageId: '',
              status: 'failed',
            });
          });
        }
      }
    }
  } catch (err) {
    failedCount = options.recipients.length - sentCount;
    errors.push(err instanceof Error ? err.message : 'Network error contacting Resend.');
  }

  return { sentCount, failedCount, errors, logs };
}

export async function recordSendLogsAndStatsD1(
  db: D1Database,
  logs: Array<{
    campaignId: string;
    subscriberId: string;
    recipientEmail: string;
    resendMessageId: string;
    status: NewsletterSendLogRecord['status'];
  }>
): Promise<void> {
  if (logs.length === 0) return;
  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  for (const item of logs) {
    statements.push(
      db
        .prepare(
          `INSERT INTO newsletter_send_logs (id, campaign_id, subscriber_id, recipient_email, resend_message_id, status, sent_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          generateIdD1('slog'),
          item.campaignId,
          item.subscriberId,
          item.recipientEmail.trim().toLowerCase(),
          item.resendMessageId,
          item.status,
          now
        )
    );
    if (item.subscriberId && item.status === 'sent') {
      statements.push(
        db
          .prepare(
            `UPDATE newsletter_subscribers
             SET last_sent_at = ?, send_count = send_count + 1, updated_at = ?
             WHERE id = ?`
          )
          .bind(now, now, item.subscriberId)
      );
    }
  }
  await db.batch(statements);
}

export async function handleUnsubscribeRequestD1(
  request: Request,
  env: PagesEnv
): Promise<Response> {
  if (!env.DB) {
    return htmlResponseD1(
      renderUnsubscribeHtmlPage({
        mode: 'invalid',
        message: 'Service database is currently unavailable.',
        replyToEmail: REQUIRED_REPLY_TO_EMAIL,
      }),
      503
    );
  }
  const db = env.DB;
  await ensureComplianceTablesD1(db);

  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  let formParams: URLSearchParams | null = null;
  let jsonBody: Record<string, unknown> | null = null;

  if (method === 'POST') {
    const rawBody = await request.text();
    if (contentType.includes('application/x-www-form-urlencoded')) {
      formParams = new URLSearchParams(rawBody);
    } else if (contentType.includes('application/json')) {
      try {
        jsonBody = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        jsonBody = null;
      }
    }
  }

  const token = String(
    url.searchParams.get('token') ?? formParams?.get('token') ?? jsonBody?.token ?? ''
  ).trim();
  const action = String(
    url.searchParams.get('action') ?? formParams?.get('action') ?? jsonBody?.action ?? ''
  )
    .trim()
    .toLowerCase();
  const reason = String(formParams?.get('reason') ?? jsonBody?.reason ?? '').trim().slice(0, 240);
  const acceptsHtml = (request.headers.get('accept') || '').toLowerCase().includes('text/html');
  const isOneClickClientPost =
    method === 'POST' &&
    (String(formParams?.get('List-Unsubscribe') ?? '').includes('One-Click') || !acceptsHtml);

  if (token === 'test-preview') {
    if (method === 'POST' && isOneClickClientPost) {
      return jsonResponseD1({ ok: true, message: 'Test unsubscribe verified.' }, 200);
    }
    return htmlResponseD1(
      renderUnsubscribeHtmlPage({
        mode: method === 'POST' ? 'unsubscribed' : 'confirm',
        token: 'test-preview',
        maskedEmail: 'te***@ex*****.***',
        replyToEmail: REQUIRED_REPLY_TO_EMAIL,
      }),
      200
    );
  }

  const verified = await verifyUnsubscribeToken(token, getUnsubscribeSecretD1(env));
  let subscriberRow =
    verified.valid && verified.subscriberId && verified.email
      ? (await db
          .prepare('SELECT * FROM newsletter_subscribers WHERE id = ? AND email = ?')
          .bind(verified.subscriberId, verified.email)
          .first()) ??
        (await db
          .prepare('SELECT * FROM newsletter_subscribers WHERE email = ?')
          .bind(verified.email)
          .first())
      : null;

  if (method === 'GET') {
    if (!verified.valid || !subscriberRow) {
      return htmlResponseD1(
        renderUnsubscribeHtmlPage({
          mode: 'invalid',
          message: verified.reason || 'This unsubscribe link is invalid or cannot be verified.',
          replyToEmail: REQUIRED_REPLY_TO_EMAIL,
        }),
        400
      );
    }
    const mapped = mapSubscriberRowD1(subscriberRow);
    return htmlResponseD1(
      renderUnsubscribeHtmlPage({
        mode: mapped.status === 'unsubscribed' ? 'unsubscribed' : 'confirm',
        token,
        maskedEmail: maskContact('email', mapped.email),
        replyToEmail: REQUIRED_REPLY_TO_EMAIL,
      }),
      200
    );
  }

  if (method !== 'POST') {
    return jsonResponseD1({ error: 'Method not allowed.' }, 405);
  }

  if (!verified.valid) {
    const legacyRow = token
      ? await db
          .prepare('SELECT * FROM newsletter_subscribers WHERE unsubscribe_token = ?')
          .bind(token)
          .first()
      : null;
    if (legacyRow) {
      const updated = await updateSubscriberStatusD1(db, String(legacyRow.id), 'unsubscribed');
      if (isOneClickClientPost) {
        return jsonResponseD1({ ok: true, status: 'unsubscribed' }, 200);
      }
      return htmlResponseD1(
        renderUnsubscribeHtmlPage({
          mode: 'unsubscribed',
          maskedEmail: maskContact('email', updated?.email || String(legacyRow.email)),
          replyToEmail: REQUIRED_REPLY_TO_EMAIL,
        }),
        200
      );
    }

    if (isOneClickClientPost) {
      return jsonResponseD1({ error: verified.reason || 'Invalid unsubscribe token.' }, 400);
    }
    return htmlResponseD1(
      renderUnsubscribeHtmlPage({
        mode: 'invalid',
        message: verified.reason || 'Invalid or expired unsubscribe token.',
        replyToEmail: REQUIRED_REPLY_TO_EMAIL,
      }),
      400
    );
  }

  if (!subscriberRow) {
    if (isOneClickClientPost) {
      return jsonResponseD1({ ok: true, idempotent: true, status: 'unsubscribed' }, 200);
    }
    return htmlResponseD1(
      renderUnsubscribeHtmlPage({
        mode: 'unsubscribed',
        maskedEmail: verified.email ? maskContact('email', verified.email) : undefined,
        replyToEmail: REQUIRED_REPLY_TO_EMAIL,
      }),
      200
    );
  }

  const mapped = mapSubscriberRowD1(subscriberRow);
  const nextStatus: SubscriberStatus = action === 'resubscribe' ? 'subscribed' : 'unsubscribed';
  const updated =
    (await updateSubscriberStatusD1(
      db,
      mapped.id,
      nextStatus,
      nextStatus === 'unsubscribed' ? reason || 'Recipient unsubscribed via link' : ''
    )) ?? mapped;

  if (isOneClickClientPost) {
    return jsonResponseD1({ ok: true, status: updated.status }, 200);
  }

  return htmlResponseD1(
    renderUnsubscribeHtmlPage({
      mode: updated.status === 'subscribed' ? 'resubscribed' : 'unsubscribed',
      token,
      maskedEmail: maskContact('email', updated.email),
      replyToEmail: REQUIRED_REPLY_TO_EMAIL,
    }),
    200
  );
}

export async function handleResendWebhookRequestD1(
  request: Request,
  env: PagesEnv
): Promise<Response> {
  if (!env.DB) {
    return jsonResponseD1({ error: 'D1 database binding is unavailable.' }, 503);
  }
  const db = env.DB;
  await ensureComplianceTablesD1(db);

  const rawBody = await request.text();
  const webhookSecret = (env.RESEND_WEBHOOK_SECRET || '').trim();
  const check = await verifyResendWebhookSignature(
    {
      svixId: request.headers.get('svix-id') || '',
      svixTimestamp: request.headers.get('svix-timestamp') || '',
      svixSignature: request.headers.get('svix-signature') || '',
    },
    rawBody,
    webhookSecret
  );

  if (!check.valid) {
    return jsonResponseD1({ error: check.reason || 'Unauthorized webhook signature.' }, 401);
  }

  let event: {
    type?: string;
    created_at?: string;
    data?: {
      email_id?: string;
      to?: string[] | string;
      created_at?: string;
      bounce?: { type?: string };
    };
  };
  try {
    event = JSON.parse(rawBody) as typeof event;
  } catch {
    return jsonResponseD1({ error: 'Invalid JSON webhook body.' }, 400);
  }

  const eventType = String(event.type ?? '').trim();
  const cleanEmails = (Array.isArray(event.data?.to)
    ? event.data!.to.map(String)
    : event.data?.to
    ? [String(event.data.to)]
    : []
  )
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes('@'));

  const now = event.data?.created_at || event.created_at || new Date().toISOString();
  const messageId = String(event.data?.email_id ?? '');
  const bounceType = String(event.data?.bounce?.type ?? '');

  let updatedCount = 0;
  let action = 'logged';
  const statements: D1PreparedStatement[] = [];

  if (eventType === 'email.complained') {
    action = 'suppressed_complained';
    for (const email of cleanEmails) {
      statements.push(
        db
          .prepare("UPDATE newsletter_subscribers SET status = 'complained', updated_at = ? WHERE email = ?")
          .bind(now, email)
      );
      updatedCount += 1;
    }
    if (messageId) {
      statements.push(
        db
          .prepare("UPDATE newsletter_send_logs SET status = 'complained' WHERE resend_message_id = ?")
          .bind(messageId)
      );
    }
  } else if (eventType === 'email.bounced') {
    const isTransient = /transient|soft/i.test(bounceType);
    action = isTransient ? 'logged_transient_bounce' : 'suppressed_bounced';
    if (!isTransient) {
      for (const email of cleanEmails) {
        statements.push(
          db
            .prepare("UPDATE newsletter_subscribers SET status = 'bounced', updated_at = ? WHERE email = ?")
            .bind(now, email)
        );
        updatedCount += 1;
      }
    }
    if (messageId) {
      statements.push(
        db
          .prepare("UPDATE newsletter_send_logs SET status = 'bounced' WHERE resend_message_id = ?")
          .bind(messageId)
      );
    }
  } else if (eventType === 'email.delivered') {
    action = 'recorded_delivered';
    for (const email of cleanEmails) {
      statements.push(
        db
          .prepare('UPDATE newsletter_subscribers SET last_sent_at = ?, updated_at = ? WHERE email = ?')
          .bind(now, now, email)
      );
      updatedCount += 1;
    }
    if (messageId) {
      statements.push(
        db
          .prepare("UPDATE newsletter_send_logs SET status = 'delivered' WHERE resend_message_id = ?")
          .bind(messageId)
      );
    }
  }

  if (statements.length > 0) {
    await db.batch(statements);
  }

  return jsonResponseD1({ ok: true, eventType, action, updatedCount }, 200);
}

export { REQUIRED_FROM_EMAIL, REQUIRED_FROM_NAME, REQUIRED_REPLY_TO_EMAIL };
