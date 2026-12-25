import type {
  DripCampaignRecord,
  DripCampaignStatus,
  DripQueueItemRecord,
  EmailBlacklistEntry,
  EmailBlacklistMatchType,
  EmailDispatchRoute,
  EmailProviderId,
  EmailWaveRecord,
  EmailWaveStatus,
  MailerRoutingPolicy,
  MailerSendAllocationMap,
  NewsletterCampaignRecord,
  NewsletterSendLogRecord,
  NewsletterSubscriberRecord,
  RejectedImportRow,
  ResendQuotaStatus,
  SubscriberCountsSummary,
  SubscriberStatus,
  SubscriberTagCount,
} from '../src/types/portal';
import {
  addSentLogsToQuotaStatus,
  buildMultiProviderQuotaStatus,
  createDefaultMailerRoutingPolicy,
  dispatchWithProviderOverflow,
  EMAIL_PROVIDER_META,
  type EmailProviderConfigMap,
  getConfiguredEmailProviders,
  hasAnyEmailProviderConfigured,
  isEmailProviderId,
  normalizeMailerRoutingPolicy,
  parsePreferredEmailRoute,
} from '../src/utils/emailProviders';
import {
  buildBlacklistIndex,
  evaluateSingleRecipientPreDispatch,
  formatPreDispatchBlockReason,
} from '../src/utils/preDispatchCheck';
import {
  computeWavePartitionPlan,
  maskContact,
  normalizeWaveKey,
  REQUIRED_FROM_EMAIL,
  REQUIRED_FROM_NAME,
  REQUIRED_REPLY_TO_EMAIL,
  validateSendingSubdomainEmail,
  type WavePartitionStrategy,
} from '../src/utils/portalLogic';
import {
  cleanEmailCandidate,
  isValidSubscriberEmail,
  normalizeTagList,
  SUPPRESSED_SUBSCRIBER_STATUSES,
} from '../src/utils/subscriberImport';
import {
  type NormalizedEmailWebhookEvent,
  parseBrevoWebhookEvents,
  renderUnsubscribeHtmlPage,
  verifyResendWebhookSignature,
  verifyUnsubscribeToken,
} from '../src/utils/unsubscribeToken';
import {
  extractBearerToken,
  verifyEnvAdminAccessCode,
} from '../src/utils/adminAuth';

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
  BREVO_WEBHOOK_SECRET?: string;
  BREVO_API_KEY?: string;
  ELASTICEMAIL_API_KEY?: string;
  ELASTICEMAIL_FROM_EMAIL?: string;
  MAILERSEND_API_KEY?: string;
  MAILTRAP_API_KEY?: string;
  MAILGUN_API_KEY?: string;
  MAILGUN_DOMAIN?: string;
  MAILGUN_REGION?: string;
  UNSUBSCRIBE_SECRET?: string;
  ADMIN_ALERT_EMAIL?: string;
  ADMIN_ALERT_WEBHOOK_URL?: string;
  EXTERNAL_DB_API_KEY?: string;
  APP_URL?: string;
  CLOUDFLARE_PAGES_ORIGIN?: string;
  ADMIN_ACCESS_CODE?: string;
  ADMIN_SESSION_SECRET?: string;
  CRON_SECRET?: string;
}

export function getEmailProviderConfigD1(env: PagesEnv): EmailProviderConfigMap {
  return {
    resendApiKey: env.RESEND_API_KEY,
    brevoApiKey: env.BREVO_API_KEY,
    elasticemailApiKey: env.ELASTICEMAIL_API_KEY,
    elasticemailFromEmail: env.ELASTICEMAIL_FROM_EMAIL,
    mailersendApiKey: env.MAILERSEND_API_KEY,
    mailtrapApiKey: env.MAILTRAP_API_KEY,
    mailgunApiKey: env.MAILGUN_API_KEY,
    mailgunDomain: env.MAILGUN_DOMAIN,
    mailgunRegion: env.MAILGUN_REGION,
  };
}

export function getConfiguredEmailProvidersD1(env: PagesEnv): EmailProviderId[] {
  return getConfiguredEmailProviders(getEmailProviderConfigD1(env));
}

export function hasAnyEmailProviderD1(env: PagesEnv): boolean {
  return hasAnyEmailProviderConfigured(getEmailProviderConfigD1(env));
}

export function getUnsubscribeSecretD1(env: PagesEnv): string {
  return (env.UNSUBSCRIBE_SECRET || '').trim();
}

export function requireUnsubscribeSecretD1(env: PagesEnv): string {
  const configured = getUnsubscribeSecretD1(env);
  if (!configured) {
    throw new Error('UNSUBSCRIBE_SECRET is not configured in Cloudflare Pages environment variables.');
  }
  return configured;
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
      CREATE TABLE IF NOT EXISTS subscribers (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'subscribed', 'unsubscribed', 'bounced', 'complained')),
        source TEXT NOT NULL DEFAULT 'Admin Opt-In Import',
        tags TEXT NOT NULL DEFAULT '[]',
        verification_token TEXT NOT NULL DEFAULT '',
        verified_at TEXT NOT NULL DEFAULT '',
        subscribed_at TEXT NOT NULL DEFAULT '',
        unsubscribed_at TEXT NOT NULL DEFAULT '',
        unsubscribe_reason TEXT NOT NULL DEFAULT '',
        last_sent_at TEXT NOT NULL DEFAULT '',
        send_count INTEGER NOT NULL DEFAULT 0,
        bounce_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS newsletter_subscribers (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'subscribed'
          CHECK (status IN ('pending', 'subscribed', 'unsubscribed', 'bounced', 'complained')),
        consent_source TEXT NOT NULL DEFAULT 'Admin Opt-In Import',
        source TEXT NOT NULL DEFAULT 'Admin Opt-In Import',
        tags TEXT NOT NULL DEFAULT '[]',
        verification_token TEXT NOT NULL DEFAULT '',
        verified_at TEXT NOT NULL DEFAULT '',
        subscribed_at TEXT NOT NULL DEFAULT '',
        unsubscribed_at TEXT NOT NULL DEFAULT '',
        unsubscribe_reason TEXT NOT NULL DEFAULT '',
        last_sent_at TEXT NOT NULL DEFAULT '',
        send_count INTEGER NOT NULL DEFAULT 0,
        bounce_count INTEGER NOT NULL DEFAULT 0,
        unsubscribe_token TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS email_events (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        resend_message_id TEXT NOT NULL DEFAULT '',
        recipient_email TEXT NOT NULL DEFAULT '',
        bounce_type TEXT NOT NULL DEFAULT '',
        payload_json TEXT NOT NULL DEFAULT '{}',
        occurred_at TEXT NOT NULL,
        created_at TEXT NOT NULL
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
        wave_tag TEXT NOT NULL DEFAULT '',
        sent_at TEXT NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS email_waves (
        id TEXT PRIMARY KEY,
        wave_key TEXT NOT NULL UNIQUE,
        label TEXT NOT NULL,
        wave_order INTEGER NOT NULL DEFAULT 1,
        target_size INTEGER NOT NULL DEFAULT 50,
        recommended_interval_minutes INTEGER NOT NULL DEFAULT 45,
        status TEXT NOT NULL DEFAULT 'planned',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS drip_campaigns (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL DEFAULT '',
        from_name TEXT NOT NULL,
        from_email TEXT NOT NULL,
        reply_to TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL,
        preview_text TEXT NOT NULL DEFAULT '',
        body_text TEXT NOT NULL,
        cta_label TEXT NOT NULL DEFAULT '',
        cta_url TEXT NOT NULL DEFAULT '',
        physical_address TEXT NOT NULL DEFAULT '',
        campaign_type TEXT NOT NULL DEFAULT 'newsletter',
        audience_tag TEXT NOT NULL DEFAULT '',
        provider_route TEXT NOT NULL DEFAULT 'auto',
        wave_size INTEGER NOT NULL DEFAULT 50,
        interval_minutes INTEGER NOT NULL DEFAULT 45,
        total_recipients INTEGER NOT NULL DEFAULT 0,
        queued_count INTEGER NOT NULL DEFAULT 0,
        sent_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        skipped_count INTEGER NOT NULL DEFAULT 0,
        waves_completed INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'scheduled',
        next_run_at TEXT NOT NULL DEFAULT '',
        last_run_at TEXT NOT NULL DEFAULT '',
        last_error TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS drip_queue_items (
        id TEXT PRIMARY KEY,
        drip_id TEXT NOT NULL,
        subscriber_id TEXT NOT NULL,
        email TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        wave_key TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'queued',
        error_message TEXT NOT NULL DEFAULT '',
        sent_at TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS email_blacklist (
        id TEXT PRIMARY KEY,
        pattern TEXT NOT NULL UNIQUE,
        match_type TEXT NOT NULL DEFAULT 'email',
        reason TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'Admin Blacklist',
        created_at TEXT NOT NULL
      )
    `),
  ]);

  await ensureColumnD1(db, 'newsletter_subscribers', 'source', "TEXT NOT NULL DEFAULT 'Admin Opt-In Import'");
  await ensureColumnD1(db, 'newsletter_subscribers', 'tags', "TEXT NOT NULL DEFAULT '[]'");
  await ensureColumnD1(db, 'newsletter_subscribers', 'verification_token', "TEXT NOT NULL DEFAULT ''");
  await ensureColumnD1(db, 'newsletter_subscribers', 'verified_at', "TEXT NOT NULL DEFAULT ''");
  await ensureColumnD1(db, 'newsletter_subscribers', 'subscribed_at', "TEXT NOT NULL DEFAULT ''");
  await ensureColumnD1(db, 'newsletter_subscribers', 'unsubscribed_at', "TEXT NOT NULL DEFAULT ''");
  await ensureColumnD1(db, 'newsletter_subscribers', 'unsubscribe_reason', "TEXT NOT NULL DEFAULT ''");
  await ensureColumnD1(db, 'newsletter_subscribers', 'last_sent_at', "TEXT NOT NULL DEFAULT ''");
  await ensureColumnD1(db, 'newsletter_subscribers', 'send_count', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumnD1(db, 'newsletter_subscribers', 'bounce_count', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumnD1(db, 'newsletter_campaigns', 'audience_tag', "TEXT NOT NULL DEFAULT ''");
  await ensureColumnD1(db, 'newsletter_send_logs', 'wave_tag', "TEXT NOT NULL DEFAULT ''");
  await ensureColumnD1(db, 'newsletter_send_logs', 'provider', "TEXT NOT NULL DEFAULT 'resend'");
  await ensureColumnD1(db, 'drip_queue_items', 'wave_key', "TEXT NOT NULL DEFAULT ''");
  await ensureColumnD1(db, 'drip_campaigns', 'provider_route', "TEXT NOT NULL DEFAULT 'auto'");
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

export interface WaveAggregateStats {
  total: number;
  active: number;
  sent: number;
  suppressed: number;
}

export async function getSubscriberAggregatesD1(db: D1Database): Promise<{
  counts: SubscriberCountsSummary;
  tagCounts: SubscriberTagCount[];
  waveStatsMap: Map<string, WaveAggregateStats>;
}> {
  const [statusRes, tagRes] = await Promise.all([
    db
      .prepare('SELECT status, COUNT(*) AS cnt FROM newsletter_subscribers GROUP BY status')
      .all<{ status: string; cnt: number }>(),
    db
      .prepare(
        `SELECT j.value AS tag,
                COUNT(*) AS total,
                SUM(CASE WHEN ns.status = 'subscribed' THEN 1 ELSE 0 END) AS subscribed,
                SUM(CASE WHEN ns.send_count > 0 THEN 1 ELSE 0 END) AS sent,
                SUM(CASE WHEN ns.status IN ('unsubscribed', 'bounced', 'complained') THEN 1 ELSE 0 END) AS suppressed
         FROM newsletter_subscribers ns, json_each(ns.tags) j
         WHERE json_valid(ns.tags) = 1
         GROUP BY j.value
         ORDER BY total DESC
         LIMIT 250`
      )
      .all<{
        tag: string;
        total: number;
        subscribed: number;
        sent: number;
        suppressed: number;
      }>(),
  ]);

  const counts: SubscriberCountsSummary = {
    total: 0,
    subscribed: 0,
    pending: 0,
    unsubscribed: 0,
    bounced: 0,
    complained: 0,
  };

  for (const row of statusRes.results) {
    const cnt = Number(row.cnt ?? 0);
    const st = normalizeSubscriberStatusD1(row.status);
    counts.total += cnt;
    counts[st] += cnt;
  }

  const waveStatsMap = new Map<string, WaveAggregateStats>();
  const tagCounts: SubscriberTagCount[] = [];
  for (const r of tagRes.results) {
    const tag = String(r.tag ?? '').trim();
    if (!tag) continue;
    const total = Number(r.total ?? 0);
    const subscribed = Number(r.subscribed ?? 0);
    const sent = Number(r.sent ?? 0);
    const suppressed = Number(r.suppressed ?? 0);
    waveStatsMap.set(tag, { total, active: subscribed, sent, suppressed });
    if (tagCounts.length < 200) {
      tagCounts.push({ tag, total, subscribed });
    }
  }

  return { counts, tagCounts, waveStatsMap };
}

export async function getResendUsage24hD1(
  db: D1Database,
  env: PagesEnv = {}
): Promise<ResendQuotaStatus> {
  const cutoffIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const [providerRows, alertRow] = await Promise.all([
    db
      .prepare(
        `SELECT LOWER(COALESCE(NULLIF(provider, ''), 'resend')) AS provider, COUNT(*) AS cnt
         FROM newsletter_send_logs
         WHERE sent_at >= ? AND status IN ('sent', 'delivered')
         GROUP BY LOWER(COALESCE(NULLIF(provider, ''), 'resend'))`
      )
      .bind(cutoffIso)
      .all<{ provider: string; cnt: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM visitor_alerts
         WHERE email_alert_sent = 1 AND created_at >= ?`
      )
      .bind(cutoffIso)
      .first<{ cnt: number }>(),
  ]);

  const countsByProvider: Partial<Record<EmailProviderId, number>> = {};
  for (const row of providerRows.results) {
    const prov = String(row.provider ?? 'resend').toLowerCase();
    if (isEmailProviderId(prov)) {
      countsByProvider[prov] = (countsByProvider[prov] ?? 0) + Number(row.cnt ?? 0);
    } else if (prov === 'mailjet') {
      continue;
    } else {
      countsByProvider.resend = (countsByProvider.resend ?? 0) + Number(row.cnt ?? 0);
    }
  }

  return buildMultiProviderQuotaStatus(
    countsByProvider,
    Number(alertRow?.cnt ?? 0),
    getEmailProviderConfigD1(env)
  );
}

export async function countSubscribersD1(
  db: D1Database
): Promise<{ total: number; subscribed: number }> {
  const [totalRow, activeRow] = await Promise.all([
    db.prepare('SELECT COUNT(*) AS cnt FROM newsletter_subscribers').first<{ cnt: number }>(),
    db
      .prepare("SELECT COUNT(*) AS cnt FROM newsletter_subscribers WHERE status = 'subscribed'")
      .first<{ cnt: number }>(),
  ]);
  return {
    total: Number(totalRow?.cnt ?? 0),
    subscribed: Number(activeRow?.cnt ?? 0),
  };
}

export async function listSubscribersPaginatedD1(
  db: D1Database,
  limit = 500,
  offset = 0,
  filters?: { search?: string; status?: string; tag?: string },
  precomputedCounts?: { total: number; subscribed: number }
): Promise<{
  subscribers: NewsletterSubscriberRecord[];
  total: number;
  subscribed: number;
  filteredTotal: number;
  limit: number;
  offset: number;
}> {
  const safeLimit = Math.min(500, Math.max(1, Math.floor(limit || 500)));
  const safeOffset = Math.max(0, Math.floor(offset || 0));

  const conditions: string[] = [];
  const binds: unknown[] = [];

  const statusFilter = String(filters?.status ?? '').trim().toLowerCase();
  if (
    statusFilter &&
    statusFilter !== 'all' &&
    ['pending', 'subscribed', 'unsubscribed', 'bounced', 'complained'].includes(statusFilter)
  ) {
    conditions.push('status = ?');
    binds.push(statusFilter);
  }

  const tagFilter = String(filters?.tag ?? '').trim().toLowerCase();
  if (tagFilter && tagFilter !== 'all') {
    conditions.push(
      'json_valid(tags) = 1 AND EXISTS (SELECT 1 FROM json_each(tags) WHERE value = ?)'
    );
    binds.push(tagFilter);
  }

  const searchFilter = String(filters?.search ?? '').trim().toLowerCase();
  if (searchFilter) {
    const likePattern = `%${searchFilter}%`;
    conditions.push(
      '(LOWER(email) LIKE ? OR LOWER(name) LIKE ? OR LOWER(source) LIKE ? OR LOWER(tags) LIKE ?)'
    );
    binds.push(likePattern, likePattern, likePattern, likePattern);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const hasFilters = conditions.length > 0;

  const [res, counts, filteredRow] = await Promise.all([
    db
      .prepare(`SELECT * FROM newsletter_subscribers ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .bind(...binds, safeLimit, safeOffset)
      .all(),
    precomputedCounts ? Promise.resolve(precomputedCounts) : countSubscribersD1(db),
    hasFilters
      ? db
          .prepare(`SELECT COUNT(*) AS cnt FROM newsletter_subscribers ${whereSql}`)
          .bind(...binds)
          .first<{ cnt: number }>()
      : Promise.resolve(null),
  ]);

  return {
    subscribers: res.results.map(mapSubscriberRowD1),
    total: counts.total,
    subscribed: counts.subscribed,
    filteredTotal: hasFilters ? Number(filteredRow?.cnt ?? 0) : counts.total,
    limit: safeLimit,
    offset: safeOffset,
  };
}

export async function listSubscribersD1(
  db: D1Database,
  limit = 500
): Promise<NewsletterSubscriberRecord[]> {
  const safeLimit = Math.min(500, Math.max(1, Math.floor(limit || 500)));
  const res = await db
    .prepare('SELECT * FROM newsletter_subscribers ORDER BY created_at DESC LIMIT ?')
    .bind(safeLimit)
    .all();
  return res.results.map(mapSubscriberRowD1);
}

export async function listActiveSendableSubscribersD1(
  db: D1Database,
  audienceTag = '',
  onlyIds?: string[],
  maxRows = 2000
): Promise<NewsletterSubscriberRecord[]> {
  const cleanTag = audienceTag.trim().toLowerCase();
  const safeMax = Math.min(5000, Math.max(1, Math.floor(maxRows || 2000)));
  const tagClause = cleanTag
    ? ' AND json_valid(tags) = 1 AND EXISTS (SELECT 1 FROM json_each(tags) WHERE value = ?)'
    : '';
  const rows: Record<string, unknown>[] = [];

  if (onlyIds && onlyIds.length > 0) {
    const CHUNK = 80;
    for (let i = 0; i < onlyIds.length; i += CHUNK) {
      const slice = onlyIds.slice(i, i + CHUNK);
      const placeholders = slice.map(() => '?').join(', ');
      const binds: unknown[] = [...slice];
      if (cleanTag) binds.push(cleanTag);
      const res = await db
        .prepare(
          `SELECT * FROM newsletter_subscribers
           WHERE status = 'subscribed'
             AND id IN (${placeholders})${tagClause}
           ORDER BY created_at ASC`
        )
        .bind(...binds)
        .all();
      rows.push(...res.results);
    }
  } else {
    const binds: unknown[] = [];
    if (cleanTag) binds.push(cleanTag);
    binds.push(safeMax);
    const res = await db
      .prepare(
        `SELECT * FROM newsletter_subscribers
         WHERE status = 'subscribed'${tagClause}
         ORDER BY created_at ASC
         LIMIT ?`
      )
      .bind(...binds)
      .all();
    rows.push(...res.results);
  }

  return rows.map(mapSubscriberRowD1);
}

export async function listCampaignsD1(db: D1Database): Promise<NewsletterCampaignRecord[]> {
  const res = await db
    .prepare('SELECT * FROM newsletter_campaigns ORDER BY created_at DESC LIMIT 100')
    .all();
  return res.results.map(mapCampaignRowD1);
}

export async function listSendLogsD1(
  db: D1Database,
  limit = 300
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
    provider: String(r.provider ?? 'resend'),
    status: String(r.status ?? 'sent') as NewsletterSendLogRecord['status'],
    waveTag: String(r.wave_tag ?? ''),
    sentAt: String(r.sent_at),
  }));
}

async function fetchExistingSubscribersByEmailD1(
  db: D1Database,
  emails: string[]
): Promise<Map<string, { id: string; email: string; name: string; status: string; tags: string }>> {
  const result = new Map<string, { id: string; email: string; name: string; status: string; tags: string }>();
  const unique = Array.from(new Set(emails.filter(Boolean)));
  // Stay well under Cloudflare D1's 100-bound-parameter limit per statement
  const LOOKUP_CHUNK = 80;
  for (let i = 0; i < unique.length; i += LOOKUP_CHUNK) {
    const slice = unique.slice(i, i + LOOKUP_CHUNK);
    const placeholders = slice.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `SELECT id, email, name, status, tags FROM newsletter_subscribers WHERE email IN (${placeholders})`
      )
      .bind(...slice)
      .all<{ id: string; email: string; name: string; status: string; tags: string }>();
    for (const row of res.results) {
      result.set(String(row.email).toLowerCase(), row);
    }
  }
  return result;
}

export async function importSubscribersBatchD1(
  db: D1Database,
  entries: Array<{ email: string; name?: string; tags?: string[] | string }>,
  sourceLabel = 'Admin Import',
  batchTags: string[] = [],
  options?: { skipListReturn?: boolean }
): Promise<{
  added: number;
  skippedDuplicate: number;
  skippedSuppressed: number;
  rejectedInvalid: number;
  rejectedRows: RejectedImportRow[];
  subscribers?: NewsletterSubscriberRecord[];
}> {
  const now = new Date().toISOString();
  const safeSource = sourceLabel.trim().slice(0, 120) || 'Admin Import';
  const normalizedBatchTags = normalizeTagList(batchTags);

  let added = 0;
  let skippedDuplicate = 0;
  let skippedSuppressed = 0;
  let rejectedInvalid = 0;
  const rejectedRows: RejectedImportRow[] = [];
  const seenInBatch = new Set<string>();
  const validCandidates: Array<{ email: string; name: string; tags: string[] }> = [];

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

    const rowTags = normalizeTagList([
      ...normalizedBatchTags,
      ...(Array.isArray(item.tags) ? item.tags : normalizeTagList(item.tags)),
    ]);
    validCandidates.push({ email, name, tags: rowTags });
  });

  // Indexed lookup for ONLY the emails in this chunk (never scan all 10,000+ rows per chunk)
  const existingMap = await fetchExistingSubscribersByEmailD1(
    db,
    validCandidates.map((c) => c.email)
  );

  const statements: D1PreparedStatement[] = [];
  for (const candidate of validCandidates) {
    const existing = existingMap.get(candidate.email);
    if (existing) {
      const existingStatus = normalizeSubscriberStatusD1(existing.status);
      if (SUPPRESSED_SUBSCRIBER_STATUSES.has(existingStatus)) {
        skippedSuppressed += 1;
      } else {
        skippedDuplicate += 1;
      }
      continue;
    }

    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO newsletter_subscribers
             (id, email, name, status, consent_source, source, tags, subscribed_at, unsubscribed_at, unsubscribe_reason, last_sent_at, send_count, unsubscribe_token, created_at, updated_at)
           VALUES (?, ?, ?, 'subscribed', ?, ?, ?, ?, '', '', '', 0, ?, ?, ?)`
        )
        .bind(
          generateIdD1('sub'),
          candidate.email,
          candidate.name,
          safeSource,
          safeSource,
          JSON.stringify(candidate.tags),
          now,
          generateHexTokenD1(18),
          now,
          now
        )
    );
    added += 1;
  }

  // Execute in safe D1 batch sizes (50 statements per batch) to avoid Worker CPU/batch limits
  for (let i = 0; i < statements.length; i += 50) {
    await db.batch(statements.slice(i, i + 50));
  }

  return {
    added,
    skippedDuplicate,
    skippedSuppressed,
    rejectedInvalid,
    rejectedRows,
    ...(options?.skipListReturn ? {} : { subscribers: await listSubscribersD1(db) }),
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

export function getTotalRemainingQuota(quotaStatus: ResendQuotaStatus): number {
  let total = 0;
  for (const id of quotaStatus.configuredProviders ?? []) {
    total += Math.max(0, Number(quotaStatus.providers?.[id]?.remainingLast24h ?? 0));
  }
  return total;
}

export function buildCombinedQuotaExhaustedMessage(quotaStatus: ResendQuotaStatus): string {
  const configured = quotaStatus.configuredProviders ?? [];
  if (configured.length === 0) {
    return 'Combined daily quota reached. Remaining recipients paused cleanly.';
  }
  return `Combined daily quota reached across ${configured
    .map((id) => `${EMAIL_PROVIDER_META[id].label} (${EMAIL_PROVIDER_META[id].dailyLimit}/d)`)
    .join(' + ')}. Remaining recipients paused cleanly.`;
}

export async function getMailerRoutingPolicyD1(db: D1Database): Promise<MailerRoutingPolicy> {
  try {
    const row = await db
      .prepare("SELECT value FROM admin_settings WHERE key = 'mailerRoutingPolicy' LIMIT 1")
      .first<{ value?: string }>();
    if (row?.value) {
      return normalizeMailerRoutingPolicy(JSON.parse(row.value));
    }
  } catch {
    // Fall back safely to defaults when setting does not exist or D1 is unavailable
  }
  return createDefaultMailerRoutingPolicy();
}

export async function saveMailerRoutingPolicyD1(
  db: D1Database,
  raw: unknown
): Promise<MailerRoutingPolicy> {
  const normalized = normalizeMailerRoutingPolicy(raw);
  const next: MailerRoutingPolicy = {
    ...normalized,
    updatedAt: new Date().toISOString(),
  };
  await db
    .prepare(
      "INSERT INTO admin_settings (key, value) VALUES ('mailerRoutingPolicy', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    )
    .bind(JSON.stringify(next))
    .run();
  return next;
}

export async function dispatchMultiProviderBatchD1(
  db: D1Database,
  env: PagesEnv,
  options: {
    preferredRoute?: EmailDispatchRoute;
    primaryProvider?: EmailProviderId;
    mailerPolicy?: MailerRoutingPolicy | null;
    providerAllocations?: MailerSendAllocationMap;
    precomputedQuotaStatus?: ResendQuotaStatus;
    unsubSecret: string;
    campaignId: string;
    recipients: Array<{ id: string; email: string; name: string; waveTag?: string }>;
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
    waveTag?: string;
    isTest: boolean;
    delayMs: number;
  }
) {
  const [quotaStatus, mailerPolicy] = await Promise.all([
    options.isTest
      ? Promise.resolve(buildMultiProviderQuotaStatus({}, 0, getEmailProviderConfigD1(env)))
      : options.precomputedQuotaStatus
      ? Promise.resolve(options.precomputedQuotaStatus)
      : getResendUsage24hD1(db, env),
    options.mailerPolicy !== undefined
      ? Promise.resolve(options.mailerPolicy)
      : getMailerRoutingPolicyD1(db),
  ]);

  return dispatchWithProviderOverflow({
    env: getEmailProviderConfigD1(env),
    quotaStatus,
    preferredRoute: parsePreferredEmailRoute(options.preferredRoute),
    primaryProvider: options.primaryProvider,
    mailerPolicy,
    providerAllocations: options.providerAllocations,
    unsubSecret: options.unsubSecret,
    campaignId: options.campaignId,
    recipients: options.recipients,
    fromName: options.fromName,
    fromEmail: options.fromEmail,
    replyTo: options.replyTo,
    subject: options.subject,
    previewText: options.previewText,
    bodyText: options.bodyText,
    physicalAddress: options.physicalAddress,
    campaignType: options.campaignType,
    ctaLabel: options.ctaLabel,
    ctaUrl: options.ctaUrl,
    waveTag: options.waveTag,
    isTest: options.isTest,
    delayMs: options.delayMs,
  });
}

export async function recordSendLogsAndStatsD1(
  db: D1Database,
  logs: Array<{
    campaignId: string;
    subscriberId: string;
    recipientEmail: string;
    resendMessageId: string;
    provider?: string;
    status: NewsletterSendLogRecord['status'];
    waveTag?: string;
  }>
): Promise<void> {
  if (logs.length === 0) return;
  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];

  // Multi-row INSERTs (10 rows * 9 params = 90 bound params <= D1 100-param limit) cut log insert queries by 10x
  const INSERT_CHUNK = 10;
  for (let i = 0; i < logs.length; i += INSERT_CHUNK) {
    const slice = logs.slice(i, i + INSERT_CHUNK);
    const valuesSql = slice.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
    const binds: unknown[] = [];
    for (const item of slice) {
      binds.push(
        generateIdD1('slog'),
        item.campaignId,
        item.subscriberId,
        item.recipientEmail.trim().toLowerCase(),
        item.resendMessageId,
        String(item.provider ?? 'resend').trim().toLowerCase().slice(0, 24) || 'resend',
        item.status,
        String(item.waveTag ?? '').trim().toLowerCase().slice(0, 64),
        now
      );
    }
    statements.push(
      db
        .prepare(
          `INSERT INTO newsletter_send_logs (id, campaign_id, subscriber_id, recipient_email, resend_message_id, provider, status, wave_tag, sent_at)
           VALUES ${valuesSql}`
        )
        .bind(...binds)
    );
  }

  // Batched IN (...) UPDATEs cut subscriber stat update statements by up to 80x per campaign batch
  const sentSubscriberIds = Array.from(
    new Set(
      logs
        .filter(
          (item) =>
            Boolean(item.subscriberId) &&
            !item.subscriberId.startsWith('monitor_') &&
            item.status === 'sent'
        )
        .map((item) => item.subscriberId)
    )
  );
  const UPDATE_CHUNK = 80;
  for (let i = 0; i < sentSubscriberIds.length; i += UPDATE_CHUNK) {
    const slice = sentSubscriberIds.slice(i, i + UPDATE_CHUNK);
    const placeholders = slice.map(() => '?').join(', ');
    statements.push(
      db
        .prepare(
          `UPDATE newsletter_subscribers
           SET last_sent_at = ?, send_count = send_count + 1, updated_at = ?
           WHERE id IN (${placeholders})`
        )
        .bind(now, now, ...slice)
    );
  }

  for (let i = 0; i < statements.length; i += 50) {
    await db.batch(statements.slice(i, i + 50));
  }
}

export { addSentLogsToQuotaStatus };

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

  const unsubSecret = getUnsubscribeSecretD1(env);
  if (!unsubSecret) {
    if (isOneClickClientPost) {
      return jsonResponseD1(
        { error: 'UNSUBSCRIBE_SECRET is not configured in Cloudflare Pages environment variables.' },
        503
      );
    }
    return htmlResponseD1(
      renderUnsubscribeHtmlPage({
        mode: 'invalid',
        message: 'Unsubscribe verification is temporarily unavailable (UNSUBSCRIBE_SECRET not configured).',
        replyToEmail: REQUIRED_REPLY_TO_EMAIL,
      }),
      503
    );
  }

  const verified = await verifyUnsubscribeToken(token, unsubSecret);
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
  if (!webhookSecret) {
    return jsonResponseD1(
      { error: 'RESEND_WEBHOOK_SECRET is not configured in Cloudflare Pages environment variables.' },
      503
    );
  }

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
  const receivedAt = new Date().toISOString();
  const messageId = String(event.data?.email_id ?? '');
  const bounceType = String(event.data?.bounce?.type ?? '');

  let updatedCount = 0;
  let action = 'ignored_unknown_event';
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO email_events (id, event_type, resend_message_id, recipient_email, bounce_type, payload_json, occurred_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        generateIdD1('evt'),
        eventType || 'unknown',
        messageId,
        cleanEmails.join(',').slice(0, 320),
        bounceType.slice(0, 64),
        rawBody.slice(0, 8000),
        now,
        receivedAt
      ),
  ];

  if (eventType === 'email.complained') {
    action = 'suppressed_complained';
    for (const email of cleanEmails) {
      statements.push(
        db
          .prepare("UPDATE newsletter_subscribers SET status = 'complained', updated_at = ? WHERE email = ?")
          .bind(now, email),
        db
          .prepare("UPDATE subscribers SET status = 'complained', updated_at = ? WHERE email = ?")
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
    action = isTransient ? 'incremented_transient_bounce' : 'suppressed_bounced';
    for (const email of cleanEmails) {
      if (isTransient) {
        statements.push(
          db
            .prepare(
              'UPDATE newsletter_subscribers SET bounce_count = bounce_count + 1, updated_at = ? WHERE email = ?'
            )
            .bind(now, email),
          db
            .prepare(
              'UPDATE subscribers SET bounce_count = bounce_count + 1, updated_at = ? WHERE email = ?'
            )
            .bind(now, email)
        );
      } else {
        statements.push(
          db
            .prepare(
              "UPDATE newsletter_subscribers SET status = 'bounced', bounce_count = bounce_count + 1, updated_at = ? WHERE email = ?"
            )
            .bind(now, email),
          db
            .prepare(
              "UPDATE subscribers SET status = 'bounced', bounce_count = bounce_count + 1, updated_at = ? WHERE email = ?"
            )
            .bind(now, email)
        );
      }
      updatedCount += 1;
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
    let alreadyCountedOnSend = false;
    if (messageId) {
      const existingLog = await db
        .prepare("SELECT status FROM newsletter_send_logs WHERE resend_message_id = ? LIMIT 1")
        .bind(messageId)
        .first<{ status?: string }>();
      alreadyCountedOnSend = Boolean(
        existingLog && (existingLog.status === 'sent' || existingLog.status === 'delivered')
      );
    }
    if (!alreadyCountedOnSend) {
      for (const email of cleanEmails) {
        statements.push(
          db
            .prepare(
              'UPDATE newsletter_subscribers SET last_sent_at = ?, send_count = send_count + 1, updated_at = ? WHERE email = ?'
            )
            .bind(now, now, email)
        );
        updatedCount += 1;
      }
    }
    if (messageId) {
      statements.push(
        db
          .prepare(
            "UPDATE newsletter_send_logs SET status = 'delivered' WHERE resend_message_id = ? AND status != 'delivered'"
          )
          .bind(messageId)
      );
    }
  }

  if (statements.length > 0) {
    await db.batch(statements);
  }

  return jsonResponseD1({ ok: true, eventType, action, updatedCount }, 200);
}

async function verifyOptionalWebhookSecretD1(
  request: Request,
  configuredSecret: string | undefined
): Promise<boolean> {
  const expected = (configuredSecret || '').trim();
  if (!expected) return true;
  const url = new URL(request.url);
  const supplied =
    (url.searchParams.get('token') || '').trim() ||
    extractBearerToken(request.headers.get('Authorization')) ||
    (request.headers.get('x-webhook-secret') || '').trim();
  return verifyEnvAdminAccessCode(supplied, expected);
}

async function applyNormalizedWebhookEventsD1(
  db: D1Database,
  events: NormalizedEmailWebhookEvent[],
  rawBody: string
): Promise<{ processed: number; updatedCount: number; actions: string[] }> {
  const receivedAt = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  const actions: string[] = [];
  let updatedCount = 0;

  for (const ev of events.slice(0, 100)) {
    const cleanEmails = ev.recipientEmails;
    const messageId = ev.messageId;
    const now = ev.occurredAt || receivedAt;

    statements.push(
      db
        .prepare(
          `INSERT INTO email_events (id, event_type, resend_message_id, recipient_email, bounce_type, payload_json, occurred_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          generateIdD1('evt'),
          `${ev.provider}:${ev.rawEventType}`,
          messageId,
          cleanEmails.join(',').slice(0, 320),
          ev.bounceType.slice(0, 64),
          rawBody.slice(0, 8000),
          now,
          receivedAt
        )
    );

    if (ev.normalizedType === 'email.complained') {
      actions.push('suppressed_complained');
      for (const email of cleanEmails) {
        statements.push(
          db
            .prepare("UPDATE newsletter_subscribers SET status = 'complained', updated_at = ? WHERE email = ?")
            .bind(now, email),
          db
            .prepare("UPDATE subscribers SET status = 'complained', updated_at = ? WHERE email = ?")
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
    } else if (ev.normalizedType === 'email.unsubscribed') {
      actions.push('suppressed_unsubscribed');
      for (const email of cleanEmails) {
        statements.push(
          db
            .prepare(
              "UPDATE newsletter_subscribers SET status = 'unsubscribed', unsubscribed_at = ?, updated_at = ? WHERE email = ?"
            )
            .bind(now, now, email),
          db
            .prepare(
              "UPDATE subscribers SET status = 'unsubscribed', unsubscribed_at = ?, updated_at = ? WHERE email = ?"
            )
            .bind(now, now, email)
        );
        updatedCount += 1;
      }
    } else if (ev.normalizedType === 'email.bounced') {
      const isTransient = /transient|soft/i.test(ev.bounceType);
      actions.push(isTransient ? 'incremented_transient_bounce' : 'suppressed_bounced');
      for (const email of cleanEmails) {
        if (isTransient) {
          statements.push(
            db
              .prepare(
                'UPDATE newsletter_subscribers SET bounce_count = bounce_count + 1, updated_at = ? WHERE email = ?'
              )
              .bind(now, email),
            db
              .prepare(
                'UPDATE subscribers SET bounce_count = bounce_count + 1, updated_at = ? WHERE email = ?'
              )
              .bind(now, email)
          );
        } else {
          statements.push(
            db
              .prepare(
                "UPDATE newsletter_subscribers SET status = 'bounced', bounce_count = bounce_count + 1, updated_at = ? WHERE email = ?"
              )
              .bind(now, email),
            db
              .prepare(
                "UPDATE subscribers SET status = 'bounced', bounce_count = bounce_count + 1, updated_at = ? WHERE email = ?"
              )
              .bind(now, email)
          );
        }
        updatedCount += 1;
      }
      if (messageId) {
        statements.push(
          db
            .prepare("UPDATE newsletter_send_logs SET status = 'bounced' WHERE resend_message_id = ?")
            .bind(messageId)
        );
      }
    } else if (ev.normalizedType === 'email.delivered') {
      actions.push('recorded_delivered');
      let alreadyCountedOnSend = false;
      if (messageId) {
        const existingLog = await db
          .prepare('SELECT status FROM newsletter_send_logs WHERE resend_message_id = ? LIMIT 1')
          .bind(messageId)
          .first<{ status?: string }>();
        alreadyCountedOnSend = Boolean(
          existingLog && (existingLog.status === 'sent' || existingLog.status === 'delivered')
        );
      }
      if (!alreadyCountedOnSend) {
        for (const email of cleanEmails) {
          statements.push(
            db
              .prepare(
                'UPDATE newsletter_subscribers SET last_sent_at = ?, send_count = send_count + 1, updated_at = ? WHERE email = ?'
              )
              .bind(now, now, email)
          );
          updatedCount += 1;
        }
      }
      if (messageId) {
        statements.push(
          db
            .prepare(
              "UPDATE newsletter_send_logs SET status = 'delivered' WHERE resend_message_id = ? AND status != 'delivered'"
            )
            .bind(messageId)
        );
      }
    }
  }

  for (let i = 0; i < statements.length; i += 50) {
    await db.batch(statements.slice(i, i + 50));
  }

  return {
    processed: Math.min(events.length, 100),
    updatedCount,
    actions: Array.from(new Set(actions)),
  };
}

export async function handleBrevoWebhookRequestD1(
  request: Request,
  env: PagesEnv
): Promise<Response> {
  if (!env.DB) {
    return jsonResponseD1({ error: 'D1 database binding is unavailable.' }, 503);
  }
  const authorized = await verifyOptionalWebhookSecretD1(request, env.BREVO_WEBHOOK_SECRET);
  if (!authorized) {
    return jsonResponseD1({ error: 'Unauthorized Brevo webhook request.' }, 401);
  }
  const db = env.DB;
  await ensureComplianceTablesD1(db);
  const rawBody = await request.text();
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody || '{}');
  } catch {
    return jsonResponseD1({ error: 'Invalid JSON webhook body.' }, 400);
  }
  const events = parseBrevoWebhookEvents(payload);
  const summary = await applyNormalizedWebhookEventsD1(db, events, rawBody);
  return jsonResponseD1({ ok: true, provider: 'brevo', ...summary }, 200);
}

export async function resetNewsletterAudienceAndWavesD1(
  db: D1Database
): Promise<{
  deletedCounts: {
    subscribers: number;
    waves: number;
    campaigns: number;
    sendLogs: number;
    dripCampaigns: number;
    dripQueueItems: number;
  };
}> {
  await ensureComplianceTablesD1(db);
  const countResults = await db.batch<{ cnt: number }>([
    db.prepare('SELECT COUNT(*) AS cnt FROM newsletter_subscribers'),
    db.prepare('SELECT COUNT(*) AS cnt FROM email_waves'),
    db.prepare('SELECT COUNT(*) AS cnt FROM newsletter_campaigns'),
    db.prepare('SELECT COUNT(*) AS cnt FROM newsletter_send_logs'),
    db.prepare('SELECT COUNT(*) AS cnt FROM drip_campaigns'),
    db.prepare('SELECT COUNT(*) AS cnt FROM drip_queue_items'),
  ]);
  const deletedCounts = {
    subscribers: Number(countResults[0]?.results?.[0]?.cnt ?? 0),
    waves: Number(countResults[1]?.results?.[0]?.cnt ?? 0),
    campaigns: Number(countResults[2]?.results?.[0]?.cnt ?? 0),
    sendLogs: Number(countResults[3]?.results?.[0]?.cnt ?? 0),
    dripCampaigns: Number(countResults[4]?.results?.[0]?.cnt ?? 0),
    dripQueueItems: Number(countResults[5]?.results?.[0]?.cnt ?? 0),
  };
  await db.batch([
    db.prepare('DELETE FROM newsletter_send_logs'),
    db.prepare('DELETE FROM drip_queue_items'),
    db.prepare('DELETE FROM drip_campaigns'),
    db.prepare('DELETE FROM newsletter_campaigns'),
    db.prepare('DELETE FROM email_waves'),
    db.prepare('DELETE FROM newsletter_subscribers'),
  ]);
  return { deletedCounts };
}

export function mapDripCampaignRowD1(row: Record<string, unknown>): DripCampaignRecord {
  const rawStatus = String(row.status ?? 'scheduled');
  const status: DripCampaignStatus =
    rawStatus === 'sending' ||
    rawStatus === 'paused' ||
    rawStatus === 'completed' ||
    rawStatus === 'cancelled'
      ? rawStatus
      : 'scheduled';
  return {
    id: String(row.id),
    campaignId: String(row.campaign_id ?? ''),
    fromName: String(row.from_name ?? ''),
    fromEmail: String(row.from_email ?? ''),
    replyTo: String(row.reply_to ?? ''),
    subject: String(row.subject ?? ''),
    previewText: String(row.preview_text ?? ''),
    bodyText: String(row.body_text ?? ''),
    ctaLabel: String(row.cta_label ?? ''),
    ctaUrl: String(row.cta_url ?? ''),
    physicalAddress: String(row.physical_address ?? ''),
    campaignType: row.campaign_type === 'promotion' ? 'promotion' : 'newsletter',
    audienceTag: String(row.audience_tag ?? ''),
    providerRoute: parsePreferredEmailRoute(row.provider_route),
    waveSize: Number(row.wave_size ?? 50),
    intervalMinutes: Number(row.interval_minutes ?? 60),
    totalRecipients: Number(row.total_recipients ?? 0),
    queuedCount: Number(row.queued_count ?? 0),
    sentCount: Number(row.sent_count ?? 0),
    failedCount: Number(row.failed_count ?? 0),
    skippedCount: Number(row.skipped_count ?? 0),
    wavesCompleted: Number(row.waves_completed ?? 0),
    status,
    nextRunAt: String(row.next_run_at ?? ''),
    lastRunAt: String(row.last_run_at ?? ''),
    lastError: String(row.last_error ?? ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export async function listDripCampaignsD1(db: D1Database): Promise<DripCampaignRecord[]> {
  const res = await db
    .prepare('SELECT * FROM drip_campaigns ORDER BY created_at DESC LIMIT 60')
    .all();
  return res.results.map(mapDripCampaignRowD1);
}

export async function createDripCampaignD1(
  db: D1Database,
  input: {
    fromName: string;
    fromEmail: string;
    replyTo: string;
    subject: string;
    previewText: string;
    bodyText: string;
    ctaLabel: string;
    ctaUrl: string;
    physicalAddress: string;
    campaignType: 'newsletter' | 'promotion';
    audienceTag: string;
    providerRoute?: EmailDispatchRoute;
    waveSize: number;
    intervalMinutes: number;
    nextRunAt: string;
  },
  recipients: Array<{ id: string; email: string; name: string; waveKey?: string }>
): Promise<DripCampaignRecord> {
  const now = new Date().toISOString();
  const dripId = generateIdD1('drip');
  const campaignId = generateIdD1('cmp');
  const resolvedRoute = parsePreferredEmailRoute(input.providerRoute);
  const initialProvider = resolvedRoute === 'auto' ? 'resend' : resolvedRoute;

  await db.batch([
    db
      .prepare(
        `INSERT INTO newsletter_campaigns (id, from_name, from_email, reply_to, subject, preview_text, body_text, physical_address, audience_tag, recipient_count, sent_count, failed_count, provider, status, error_summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 'sending', '', ?)`
      )
      .bind(
        campaignId,
        input.fromName,
        input.fromEmail,
        input.replyTo,
        input.subject,
        input.previewText,
        input.bodyText,
        input.physicalAddress,
        input.audienceTag,
        recipients.length,
        initialProvider,
        now
      ),
    db
      .prepare(
        `INSERT INTO drip_campaigns (
           id, campaign_id, from_name, from_email, reply_to, subject, preview_text, body_text,
           cta_label, cta_url, physical_address, campaign_type, audience_tag, provider_route,
           wave_size, interval_minutes, total_recipients, queued_count, sent_count, failed_count, skipped_count,
           waves_completed, status, next_run_at, last_run_at, last_error, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 'scheduled', ?, '', '', ?, ?)`
      )
      .bind(
        dripId,
        campaignId,
        input.fromName,
        input.fromEmail,
        input.replyTo,
        input.subject,
        input.previewText,
        input.bodyText,
        input.ctaLabel,
        input.ctaUrl,
        input.physicalAddress,
        input.campaignType,
        input.audienceTag,
        resolvedRoute,
        input.waveSize,
        input.intervalMinutes,
        recipients.length,
        recipients.length,
        input.nextRunAt,
        now,
        now
      ),
  ]);

  const itemStmt = db.prepare(
    `INSERT INTO drip_queue_items (id, drip_id, subscriber_id, email, name, wave_key, status, error_message, sent_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'queued', '', '', ?)`
  );
  for (let i = 0; i < recipients.length; i += 50) {
    const chunk = recipients.slice(i, i + 50).map((r) =>
      itemStmt.bind(
        generateIdD1('dqi'),
        dripId,
        r.id,
        r.email.trim().toLowerCase(),
        r.name.trim(),
        String(r.waveKey ?? input.audienceTag ?? '').trim().toLowerCase().slice(0, 64),
        now
      )
    );
    if (chunk.length > 0) {
      await db.batch(chunk);
    }
  }

  const row = await db.prepare('SELECT * FROM drip_campaigns WHERE id = ?').bind(dripId).first();
  return mapDripCampaignRowD1(row!);
}

export async function listActiveSendableSubscriberIdsD1(
  db: D1Database,
  audienceTag = '',
  orderByWaves = false,
  maxRows = 10000
): Promise<string[]> {
  const cleanTag = audienceTag.trim().toLowerCase();
  const safeMax = Math.min(10000, Math.max(1, Math.floor(maxRows || 10000)));
  const tagClause = cleanTag
    ? ' AND json_valid(tags) = 1 AND EXISTS (SELECT 1 FROM json_each(tags) WHERE value = ?)'
    : '';
  const selectCols = orderByWaves && !cleanTag ? 'id, tags' : 'id';
  const binds: unknown[] = [];
  if (cleanTag) binds.push(cleanTag);
  binds.push(safeMax);

  const res = await db
    .prepare(
      `SELECT ${selectCols} FROM newsletter_subscribers
       WHERE status = 'subscribed'${tagClause}
       ORDER BY created_at ASC
       LIMIT ?`
    )
    .bind(...binds)
    .all<{ id: string; tags?: string }>();

  if (!(orderByWaves && !cleanTag) || res.results.length <= 1) {
    return res.results.map((r) => String(r.id));
  }

  const wavesRes = await db
    .prepare('SELECT wave_key, wave_order FROM email_waves ORDER BY wave_order ASC')
    .all<{ wave_key: string; wave_order: number }>();
  if (wavesRes.results.length === 0) {
    return res.results.map((r) => String(r.id));
  }
  const orderByKey = new Map(wavesRes.results.map((w) => [String(w.wave_key), Number(w.wave_order)]));
  const scored = res.results.map((r, idx) => {
    let minOrder = 9999;
    const rawTags = String(r.tags ?? '');
    if (rawTags.includes('wave-')) {
      const parsed = parseTagsJsonD1(rawTags);
      for (const t of parsed) {
        if (orderByKey.has(t)) {
          const ord = orderByKey.get(t)!;
          if (ord < minOrder) minOrder = ord;
        }
      }
    }
    return { id: String(r.id), order: minOrder, idx };
  });
  scored.sort((a, b) => (a.order !== b.order ? a.order - b.order : a.idx - b.idx));
  return scored.map((s) => s.id);
}

export async function createEmptyDripCampaignD1(
  db: D1Database,
  input: {
    fromName: string;
    fromEmail: string;
    replyTo: string;
    subject: string;
    previewText: string;
    bodyText: string;
    ctaLabel: string;
    ctaUrl: string;
    physicalAddress: string;
    campaignType: 'newsletter' | 'promotion';
    audienceTag: string;
    providerRoute?: EmailDispatchRoute;
    waveSize: number;
    intervalMinutes: number;
    nextRunAt: string;
  }
): Promise<DripCampaignRecord> {
  const now = new Date().toISOString();
  const dripId = generateIdD1('drip');
  const campaignId = generateIdD1('cmp');
  const resolvedRoute = parsePreferredEmailRoute(input.providerRoute);
  const initialProvider = resolvedRoute === 'auto' ? 'resend' : resolvedRoute;

  await db.batch([
    db
      .prepare(
        `INSERT INTO newsletter_campaigns (id, from_name, from_email, reply_to, subject, preview_text, body_text, physical_address, audience_tag, recipient_count, sent_count, failed_count, provider, status, error_summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, 'sending', '', ?)`
      )
      .bind(
        campaignId,
        input.fromName,
        input.fromEmail,
        input.replyTo,
        input.subject,
        input.previewText,
        input.bodyText,
        input.physicalAddress,
        input.audienceTag,
        initialProvider,
        now
      ),
    db
      .prepare(
        `INSERT INTO drip_campaigns (
           id, campaign_id, from_name, from_email, reply_to, subject, preview_text, body_text,
           cta_label, cta_url, physical_address, campaign_type, audience_tag, provider_route,
           wave_size, interval_minutes, total_recipients, queued_count, sent_count, failed_count, skipped_count,
           waves_completed, status, next_run_at, last_run_at, last_error, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 'scheduled', ?, '', '', ?, ?)`
      )
      .bind(
        dripId,
        campaignId,
        input.fromName,
        input.fromEmail,
        input.replyTo,
        input.subject,
        input.previewText,
        input.bodyText,
        input.ctaLabel,
        input.ctaUrl,
        input.physicalAddress,
        input.campaignType,
        input.audienceTag,
        resolvedRoute,
        input.waveSize,
        input.intervalMinutes,
        input.nextRunAt,
        now,
        now
      ),
  ]);

  const row = await db.prepare('SELECT * FROM drip_campaigns WHERE id = ?').bind(dripId).first();
  return mapDripCampaignRowD1(row!);
}

export async function appendDripQueueChunkD1(
  db: D1Database,
  dripId: string,
  subscriberIds: string[],
  excludeFlagged = true
): Promise<{
  queuedAdded: number;
  excludedCount: number;
  drip: DripCampaignRecord | null;
}> {
  const existingRow = await db.prepare('SELECT * FROM drip_campaigns WHERE id = ?').bind(dripId).first();
  if (!existingRow) {
    return { queuedAdded: 0, excludedCount: 0, drip: null };
  }
  const drip = mapDripCampaignRowD1(existingRow);
  const cleanIds = Array.from(new Set(subscriberIds.map(String).filter(Boolean))).slice(0, 250);
  if (cleanIds.length === 0) {
    return { queuedAdded: 0, excludedCount: 0, drip };
  }

  const [subscribers, blacklistEntries] = await Promise.all([
    listActiveSendableSubscribersD1(db, drip.audienceTag, cleanIds),
    excludeFlagged ? listEmailBlacklistD1(db) : Promise.resolve([]),
  ]);

  const alreadyQueued = new Set<string>();
  for (let i = 0; i < cleanIds.length; i += 80) {
    const slice = cleanIds.slice(i, i + 80);
    const placeholders = slice.map(() => '?').join(', ');
    const qRes = await db
      .prepare(
        `SELECT subscriber_id FROM drip_queue_items WHERE drip_id = ? AND subscriber_id IN (${placeholders})`
      )
      .bind(dripId, ...slice)
      .all<{ subscriber_id: string }>();
    for (const r of qRes.results) {
      alreadyQueued.add(String(r.subscriber_id));
    }
  }

  const blacklistIndex = excludeFlagged ? buildBlacklistIndex(blacklistEntries) : null;
  const subById = new Map(subscribers.map((s) => [s.id, s]));
  const toInsert: Array<{ id: string; email: string; name: string; waveKey: string }> = [];
  let excludedCount = 0;

  for (const id of cleanIds) {
    if (alreadyQueued.has(id)) continue;
    const sub = subById.get(id);
    if (!sub) continue;
    if (excludeFlagged && blacklistIndex) {
      const flagged = evaluateSingleRecipientPreDispatch(sub, blacklistIndex);
      if (flagged && flagged.severity === 'block') {
        excludedCount += 1;
        continue;
      }
    }
    toInsert.push({
      id: sub.id,
      email: sub.email,
      name: sub.name,
      waveKey: drip.audienceTag || sub.tags.find((t) => t.startsWith('wave-')) || '',
    });
  }

  const now = new Date().toISOString();
  if (toInsert.length > 0) {
    const itemStmt = db.prepare(
      `INSERT INTO drip_queue_items (id, drip_id, subscriber_id, email, name, wave_key, status, error_message, sent_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', '', '', ?)`
    );
    for (let i = 0; i < toInsert.length; i += 50) {
      const chunk = toInsert.slice(i, i + 50).map((r) =>
        itemStmt.bind(
          generateIdD1('dqi'),
          dripId,
          r.id,
          r.email.trim().toLowerCase(),
          r.name.trim(),
          String(r.waveKey).trim().toLowerCase().slice(0, 64),
          now
        )
      );
      await db.batch(chunk);
    }

    const updateStmts: D1PreparedStatement[] = [
      db
        .prepare(
          `UPDATE drip_campaigns
           SET total_recipients = total_recipients + ?, queued_count = queued_count + ?, updated_at = ?
           WHERE id = ?`
        )
        .bind(toInsert.length, toInsert.length, now, dripId),
    ];
    if (drip.campaignId) {
      updateStmts.push(
        db
          .prepare(`UPDATE newsletter_campaigns SET recipient_count = recipient_count + ? WHERE id = ?`)
          .bind(toInsert.length, drip.campaignId)
      );
    }
    await db.batch(updateStmts);
  }

  const updatedRow = await db.prepare('SELECT * FROM drip_campaigns WHERE id = ?').bind(dripId).first();
  return {
    queuedAdded: toInsert.length,
    excludedCount,
    drip: updatedRow ? mapDripCampaignRowD1(updatedRow) : drip,
  };
}

export async function runDripWaveD1(
  db: D1Database,
  env: PagesEnv,
  dripId: string,
  allowPaused = true
): Promise<{
  ok: boolean;
  drip: DripCampaignRecord | null;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  dailyQuotaExceeded?: boolean;
  errors: string[];
}> {
  const configuredProviders = getConfiguredEmailProvidersD1(env);
  const unsubSecret = getUnsubscribeSecretD1(env);
  const existingRow = await db.prepare('SELECT * FROM drip_campaigns WHERE id = ?').bind(dripId).first();
  if (!existingRow) {
    return { ok: false, drip: null, sentCount: 0, failedCount: 0, skippedCount: 0, errors: ['Drip campaign not found.'] };
  }
  const drip = mapDripCampaignRowD1(existingRow);
  if (configuredProviders.length === 0) {
    return {
      ok: false,
      drip,
      sentCount: 0,
      failedCount: 0,
      skippedCount: 0,
      errors: ['No email provider API key (RESEND_API_KEY, BREVO_API_KEY, ELASTICEMAIL_API_KEY, MAILERSEND_API_KEY, MAILTRAP_API_KEY, or MAILGUN_API_KEY) is configured in Cloudflare Pages variables.'],
    };
  }
  if (!unsubSecret) {
    return {
      ok: false,
      drip,
      sentCount: 0,
      failedCount: 0,
      skippedCount: 0,
      errors: ['UNSUBSCRIBE_SECRET is not configured in Cloudflare Pages variables.'],
    };
  }
  const dripFromCheck = validateSendingSubdomainEmail(drip.fromEmail);
  if (!dripFromCheck.ok || !dripFromCheck.email) {
    return {
      ok: false,
      drip,
      sentCount: 0,
      failedCount: 0,
      skippedCount: 0,
      errors: [dripFromCheck.error || 'Drip campaign From email must use the mail. subdomain.'],
    };
  }
  if (drip.status === 'completed' || drip.status === 'cancelled') {
    return { ok: true, drip, sentCount: 0, failedCount: 0, skippedCount: 0, errors: [] };
  }
  if (!allowPaused && drip.status === 'paused') {
    return { ok: true, drip, sentCount: 0, failedCount: 0, skippedCount: 0, errors: [] };
  }

  const itemRes = await db
    .prepare(
      `SELECT id, subscriber_id, email, name, wave_key
       FROM drip_queue_items
       WHERE drip_id = ? AND status = 'queued'
       ORDER BY rowid ASC
       LIMIT ?`
    )
    .bind(dripId, Math.min(1000, Math.max(1, drip.waveSize)))
    .all();

  const items = itemRes.results;
  const now = new Date().toISOString();
  if (items.length === 0) {
    await db
      .prepare(
        `UPDATE drip_campaigns SET queued_count = 0, status = 'completed', next_run_at = '', updated_at = ? WHERE id = ?`
      )
      .bind(now, dripId)
      .run();
    const doneRow = await db.prepare('SELECT * FROM drip_campaigns WHERE id = ?').bind(dripId).first();
    return {
      ok: true,
      drip: doneRow ? mapDripCampaignRowD1(doneRow) : drip,
      sentCount: 0,
      failedCount: 0,
      skippedCount: 0,
      errors: [],
    };
  }

  const dripRoute = parsePreferredEmailRoute(drip.providerRoute);
  const preflightQuotaStatus = await getResendUsage24hD1(db, env);
  const routeRemaining =
    dripRoute !== 'auto'
      ? Math.max(0, Number(preflightQuotaStatus.providers?.[dripRoute]?.remainingLast24h ?? 0))
      : getTotalRemainingQuota(preflightQuotaStatus);
  if (routeRemaining <= 0) {
    const quotaMsg =
      dripRoute !== 'auto'
        ? `${EMAIL_PROVIDER_META[dripRoute].label} daily quota (${EMAIL_PROVIDER_META[dripRoute].dailyLimit}/day) reached. Switch route to Auto Overflow or another active mailer, or wait for rollover.`
        : buildCombinedQuotaExhaustedMessage(preflightQuotaStatus);
    await db
      .prepare(
        `UPDATE drip_campaigns
         SET status = 'paused', next_run_at = '', last_error = ?, updated_at = ?
         WHERE id = ?`
      )
      .bind(quotaMsg.slice(0, 280), now, dripId)
      .run();
    const pausedRow = await db.prepare('SELECT * FROM drip_campaigns WHERE id = ?').bind(dripId).first();
    return {
      ok: false,
      drip: pausedRow ? mapDripCampaignRowD1(pausedRow) : drip,
      sentCount: 0,
      failedCount: 0,
      skippedCount: 0,
      dailyQuotaExceeded: true,
      errors: [quotaMsg],
    };
  }

  await db
    .prepare(`UPDATE drip_campaigns SET status = 'sending', updated_at = ? WHERE id = ?`)
    .bind(now, dripId)
    .run();

  const subIds = items.map((i) => String(i.subscriber_id));
  const [activeSubs, blacklistEntries] = await Promise.all([
    listActiveSendableSubscribersD1(db, drip.audienceTag, subIds),
    listEmailBlacklistD1(db),
  ]);
  const activeById = new Map(activeSubs.map((s) => [s.id, s]));
  const blacklistIndex = buildBlacklistIndex(blacklistEntries);

  const toSend: Array<{ itemId: string; id: string; email: string; name: string; waveTag: string }> = [];
  const outcomes: Array<{ itemId: string; status: 'sent' | 'failed' | 'skipped'; errorMessage: string }> = [];

  for (const item of items) {
    const itemId = String(item.id);
    const subId = String(item.subscriber_id);
    const active = activeById.get(subId);
    if (!active) {
      outcomes.push({
        itemId,
        status: 'skipped',
        errorMessage: 'Unsubscribed, suppressed, or excluded by audience filter',
      });
    } else {
      const flagged = evaluateSingleRecipientPreDispatch(active, blacklistIndex);
      if (flagged && flagged.severity === 'block') {
        outcomes.push({
          itemId,
          status: 'skipped',
          errorMessage: formatPreDispatchBlockReason(flagged),
        });
        continue;
      }
      const subWaveTag =
        String(item.wave_key ?? '').trim() ||
        drip.audienceTag ||
        active.tags.find((t) => t.startsWith('wave-')) ||
        '';
      toSend.push({
        itemId,
        id: active.id,
        email: active.email,
        name: active.name || String(item.name ?? ''),
        waveTag: subWaveTag,
      });
    }
  }

  let sentCount = 0;
  let failedCount = 0;
  let waveErrors: string[] = [];
  let dispatchHitQuota = false;

  if (toSend.length > 0) {
    const dispatchRes = await dispatchMultiProviderBatchD1(db, env, {
      preferredRoute: dripRoute,
      precomputedQuotaStatus: preflightQuotaStatus,
      unsubSecret,
      campaignId: drip.campaignId || drip.id,
      recipients: toSend.map((r) => ({ id: r.id, email: r.email, name: r.name, waveTag: r.waveTag })),
      fromName: drip.fromName,
      fromEmail: dripFromCheck.email,
      replyTo: drip.replyTo || REQUIRED_REPLY_TO_EMAIL,
      subject: drip.subject,
      previewText: drip.previewText,
      bodyText: drip.bodyText,
      physicalAddress: drip.physicalAddress,
      campaignType: drip.campaignType,
      ctaLabel: drip.ctaLabel,
      ctaUrl: drip.ctaUrl,
      waveTag: drip.audienceTag,
      isTest: false,
      delayMs: 600,
    });

    const goodLogs = dispatchRes.logs.filter((l) => l.status === 'sent');
    if (goodLogs.length > 0) {
      await recordSendLogsAndStatsD1(db, goodLogs);
    }

    const logStatusBySubId = new Map(dispatchRes.logs.map((l) => [l.subscriberId, l.status]));
    sentCount = dispatchRes.sentCount;
    failedCount = dispatchRes.failedCount;
    waveErrors = dispatchRes.errors;
    const errMsg = dispatchRes.errors[0] || '';
    dispatchHitQuota = Boolean(dispatchRes.dailyQuotaExceeded);
    const requeueIds: string[] = [];

    for (const rec of toSend) {
      const logStatus = logStatusBySubId.get(rec.id);
      if (logStatus === 'sent') {
        outcomes.push({
          itemId: rec.itemId,
          status: 'sent',
          errorMessage: '',
        });
      } else if (dispatchHitQuota) {
        requeueIds.push(rec.itemId);
      } else {
        outcomes.push({
          itemId: rec.itemId,
          status: 'failed',
          errorMessage: errMsg || 'Send failed',
        });
      }
    }

    if (requeueIds.length > 0) {
      const nowQuota = new Date().toISOString();
      const requeueStmt = db.prepare(
        `UPDATE drip_queue_items SET status = 'queued', error_message = ?, updated_at = ? WHERE id = ?`
      );
      for (let i = 0; i < requeueIds.length; i += 50) {
        await db.batch(
          requeueIds.slice(i, i + 50).map((itemId) =>
            requeueStmt.bind('Paused at combined daily email quota — resume after 24h rollover', nowQuota, itemId)
          )
        );
      }
    }
  }

  const updateNow = new Date().toISOString();
  const updStmt = db.prepare(
    `UPDATE drip_queue_items
     SET status = ?, error_message = ?, sent_at = CASE WHEN ? = 'sent' THEN ? ELSE sent_at END, updated_at = ?
     WHERE id = ?`
  );
  for (let i = 0; i < outcomes.length; i += 50) {
    const chunk = outcomes.slice(i, i + 50).map((o) =>
      updStmt.bind(o.status, o.errorMessage.slice(0, 240), o.status, updateNow, updateNow, o.itemId)
    );
    if (chunk.length > 0) {
      await db.batch(chunk);
    }
  }

  const countsRes = await db
    .prepare('SELECT status, COUNT(*) as cnt FROM drip_queue_items WHERE drip_id = ? GROUP BY status')
    .bind(dripId)
    .all<{ status: string; cnt: number }>();
  const counts = new Map(countsRes.results.map((r) => [String(r.status), Number(r.cnt)]));
  const queuedCount = (counts.get('queued') ?? 0) + (counts.get('processing') ?? 0);
  const totalSent = counts.get('sent') ?? 0;
  const totalFailed = counts.get('failed') ?? 0;
  const totalSkipped = counts.get('skipped') ?? 0;

  const latestDripRow = await db.prepare('SELECT status FROM drip_campaigns WHERE id = ?').bind(dripId).first();
  const curStatus = String(latestDripRow?.status ?? drip.status);
  const hitDailyQuota = dispatchHitQuota || waveErrors.some((e) => e.toLowerCase().includes('daily quota'));
  const nextStatus: DripCampaignStatus =
    curStatus === 'cancelled'
      ? 'cancelled'
      : queuedCount === 0
      ? 'completed'
      : hitDailyQuota || curStatus === 'paused'
      ? 'paused'
      : 'scheduled';
  const nextRunAt =
    nextStatus === 'scheduled'
      ? new Date(Date.now() + drip.intervalMinutes * 60_000).toISOString()
      : '';

  const parentStatus: NewsletterCampaignRecord['status'] =
    queuedCount > 0 && nextStatus !== 'cancelled'
      ? 'sending'
      : totalFailed === 0 && totalSent > 0
      ? 'sent'
      : totalSent > 0
      ? 'partial'
      : 'failed';

  const summaryStmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE drip_campaigns
         SET queued_count = ?, sent_count = ?, failed_count = ?, skipped_count = ?,
             waves_completed = waves_completed + 1, status = ?, next_run_at = ?,
             last_run_at = ?, last_error = ?, updated_at = ?
         WHERE id = ?`
      )
      .bind(
        queuedCount,
        totalSent,
        totalFailed,
        totalSkipped,
        nextStatus,
        nextRunAt,
        updateNow,
        waveErrors.join('; ').slice(0, 300),
        updateNow,
        dripId
      ),
  ];

  if (drip.campaignId) {
    summaryStmts.push(
      db
        .prepare(
          `UPDATE newsletter_campaigns SET sent_count = ?, failed_count = ?, status = ?, error_summary = ? WHERE id = ?`
        )
        .bind(totalSent, totalFailed, parentStatus, waveErrors.join('; ').slice(0, 300), drip.campaignId)
    );
  }
  await db.batch(summaryStmts);

  const finalRow = await db.prepare('SELECT * FROM drip_campaigns WHERE id = ?').bind(dripId).first();
  return {
    ok: !hitDailyQuota,
    drip: finalRow ? mapDripCampaignRowD1(finalRow) : null,
    sentCount,
    failedCount,
    skippedCount: outcomes.filter((o) => o.status === 'skipped').length,
    dailyQuotaExceeded: hitDailyQuota,
    errors: waveErrors,
  };
}

export async function updateDripCampaignControlD1(
  db: D1Database,
  dripId: string,
  action: 'pause' | 'resume' | 'cancel'
): Promise<DripCampaignRecord | null> {
  const existing = await db.prepare('SELECT * FROM drip_campaigns WHERE id = ?').bind(dripId).first();
  if (!existing) return null;
  const now = new Date().toISOString();

  if (action === 'pause') {
    await db
      .prepare(
        `UPDATE drip_campaigns
         SET status = CASE WHEN status IN ('completed', 'cancelled') THEN status ELSE 'paused' END,
             updated_at = ?
         WHERE id = ?`
      )
      .bind(now, dripId)
      .run();
  } else if (action === 'resume') {
    const queued = Number(existing.queued_count ?? 0);
    await db
      .prepare(
        `UPDATE drip_campaigns
         SET status = ?, next_run_at = ?, updated_at = ?
         WHERE id = ? AND status IN ('paused', 'scheduled')`
      )
      .bind(queued > 0 ? 'scheduled' : 'completed', queued > 0 ? now : '', now, dripId)
      .run();
  } else if (action === 'cancel') {
    await db
      .prepare(
        `UPDATE drip_queue_items
         SET status = 'skipped', error_message = 'Cancelled by administrator', updated_at = ?
         WHERE drip_id = ? AND status IN ('queued', 'processing')`
      )
      .bind(now, dripId)
      .run();

    const countsRes = await db
      .prepare('SELECT status, COUNT(*) as cnt FROM drip_queue_items WHERE drip_id = ? GROUP BY status')
      .bind(dripId)
      .all<{ status: string; cnt: number }>();
    const counts = new Map(countsRes.results.map((r) => [String(r.status), Number(r.cnt)]));
    const sentCount = counts.get('sent') ?? 0;
    const failedCount = counts.get('failed') ?? 0;
    const skippedCount = counts.get('skipped') ?? 0;

    const stmts: D1PreparedStatement[] = [
      db
        .prepare(
          `UPDATE drip_campaigns
           SET queued_count = 0, sent_count = ?, failed_count = ?, skipped_count = ?, status = 'cancelled', next_run_at = '', updated_at = ?
           WHERE id = ?`
        )
        .bind(sentCount, failedCount, skippedCount, now, dripId),
    ];
    const parentId = String(existing.campaign_id ?? '');
    if (parentId) {
      const parentStatus: NewsletterCampaignRecord['status'] =
        sentCount > 0 ? (failedCount > 0 ? 'partial' : 'sent') : 'failed';
      stmts.push(
        db
          .prepare(`UPDATE newsletter_campaigns SET sent_count = ?, failed_count = ?, status = ? WHERE id = ?`)
          .bind(sentCount, failedCount, parentStatus, parentId)
      );
    }
    await db.batch(stmts);
  }

  const row = await db.prepare('SELECT * FROM drip_campaigns WHERE id = ?').bind(dripId).first();
  return row ? mapDripCampaignRowD1(row) : null;
}

export async function listDripQueueItemsD1(
  db: D1Database,
  dripId: string,
  limit = 500
): Promise<DripQueueItemRecord[]> {
  const res = await db
    .prepare(
      `SELECT id, drip_id, subscriber_id, email, name, wave_key, status, error_message, sent_at, updated_at
       FROM drip_queue_items
       WHERE drip_id = ?
       ORDER BY rowid ASC
       LIMIT ?`
    )
    .bind(dripId, Math.min(1000, Math.max(1, limit)))
    .all();

  return res.results.map((r) => ({
    id: String(r.id),
    dripId: String(r.drip_id),
    subscriberId: String(r.subscriber_id),
    email: String(r.email),
    name: String(r.name ?? ''),
    waveKey: String(r.wave_key ?? ''),
    status: String(r.status ?? 'queued') as DripQueueItemRecord['status'],
    errorMessage: String(r.error_message ?? ''),
    sentAt: String(r.sent_at ?? ''),
    updatedAt: String(r.updated_at ?? ''),
  }));
}

export async function updateDripCampaignConfigD1(
  db: D1Database,
  dripId: string,
  updates: {
    waveSize?: number;
    intervalMinutes?: number;
    nextRunAt?: string;
    providerRoute?: EmailDispatchRoute;
  }
): Promise<DripCampaignRecord | null> {
  const existing = await db.prepare('SELECT * FROM drip_campaigns WHERE id = ?').bind(dripId).first();
  if (!existing) return null;
  const now = new Date().toISOString();
  const nextWaveSize =
    updates.waveSize !== undefined
      ? Math.min(1000, Math.max(1, Math.floor(updates.waveSize)))
      : Number(existing.wave_size ?? 50);
  const nextInterval =
    updates.intervalMinutes !== undefined
      ? Math.min(10080, Math.max(1, Math.floor(updates.intervalMinutes)))
      : Number(existing.interval_minutes ?? 45);
  const nextRun =
    updates.nextRunAt !== undefined ? String(updates.nextRunAt) : String(existing.next_run_at ?? '');
  const nextRoute =
    updates.providerRoute !== undefined
      ? parsePreferredEmailRoute(updates.providerRoute)
      : parsePreferredEmailRoute(existing.provider_route);

  await db
    .prepare(
      `UPDATE drip_campaigns
       SET wave_size = ?, interval_minutes = ?, provider_route = ?, next_run_at = ?, updated_at = ?
       WHERE id = ?`
    )
    .bind(nextWaveSize, nextInterval, nextRoute, nextRun, now, dripId)
    .run();

  const row = await db.prepare('SELECT * FROM drip_campaigns WHERE id = ?').bind(dripId).first();
  return row ? mapDripCampaignRowD1(row) : null;
}

export async function listDueDripCampaignIdsD1(db: D1Database): Promise<string[]> {
  const now = new Date().toISOString();
  const res = await db
    .prepare(
      `SELECT id FROM drip_campaigns
       WHERE status = 'scheduled' AND queued_count > 0 AND next_run_at != '' AND next_run_at <= ?
       ORDER BY next_run_at ASC
       LIMIT 5`
    )
    .bind(now)
    .all<{ id: string }>();
  return res.results.map((r) => String(r.id));
}

export async function requeueFailedDripItemsD1(
  db: D1Database,
  dripId: string
): Promise<{ requeuedCount: number; drip: DripCampaignRecord | null }> {
  const existing = await db.prepare('SELECT * FROM drip_campaigns WHERE id = ?').bind(dripId).first();
  if (!existing) return { requeuedCount: 0, drip: null };
  const now = new Date().toISOString();

  const failedRows = await db
    .prepare(`SELECT id FROM drip_queue_items WHERE drip_id = ? AND status = 'failed' LIMIT 500`)
    .bind(dripId)
    .all<{ id: string }>();
  const failedIds = failedRows.results.map((r) => String(r.id));
  if (failedIds.length === 0) {
    return { requeuedCount: 0, drip: mapDripCampaignRowD1(existing) };
  }

  const stmt = db.prepare(
    `UPDATE drip_queue_items SET status = 'queued', error_message = 'Queued for retry', updated_at = ? WHERE id = ?`
  );
  for (let i = 0; i < failedIds.length; i += 50) {
    await db.batch(failedIds.slice(i, i + 50).map((id) => stmt.bind(now, id)));
  }

  const countsRes = await db
    .prepare('SELECT status, COUNT(*) as cnt FROM drip_queue_items WHERE drip_id = ? GROUP BY status')
    .bind(dripId)
    .all<{ status: string; cnt: number }>();
  const counts = new Map(countsRes.results.map((r) => [String(r.status), Number(r.cnt)]));
  const queuedCount = (counts.get('queued') ?? 0) + (counts.get('processing') ?? 0);
  const sentCount = counts.get('sent') ?? 0;
  const failedCount = counts.get('failed') ?? 0;
  const skippedCount = counts.get('skipped') ?? 0;

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE drip_campaigns
         SET queued_count = ?, sent_count = ?, failed_count = ?, skipped_count = ?,
             status = 'scheduled', next_run_at = ?, last_error = '', updated_at = ?
         WHERE id = ?`
      )
      .bind(queuedCount, sentCount, failedCount, skippedCount, now, now, dripId),
  ];
  const parentId = String(existing.campaign_id ?? '');
  if (parentId) {
    stmts.push(
      db
        .prepare(`UPDATE newsletter_campaigns SET failed_count = ?, status = 'sending' WHERE id = ?`)
        .bind(failedCount, parentId)
    );
  }
  await db.batch(stmts);

  const row = await db.prepare('SELECT * FROM drip_campaigns WHERE id = ?').bind(dripId).first();
  return { requeuedCount: failedIds.length, drip: row ? mapDripCampaignRowD1(row) : null };
}

export async function listFailedRecipientsForCampaignD1(
  db: D1Database,
  campaignId: string
): Promise<Array<{ id: string; email: string; name: string; waveTag: string }>> {
  const logRes = await db
    .prepare(
      `SELECT DISTINCT subscriber_id, recipient_email, wave_tag
       FROM newsletter_send_logs
       WHERE campaign_id = ? AND status = 'failed'
         AND subscriber_id NOT IN (
           SELECT subscriber_id FROM newsletter_send_logs
           WHERE campaign_id = ? AND status IN ('sent', 'delivered')
         )
       LIMIT 200`
    )
    .bind(campaignId, campaignId)
    .all<{ subscriber_id: string; recipient_email: string; wave_tag?: string }>();

  const candidates = logRes.results.map((r) => ({
    id: String(r.subscriber_id),
    email: String(r.recipient_email).trim().toLowerCase(),
    waveTag: String(r.wave_tag ?? ''),
  }));

  if (candidates.length === 0) {
    const dripRes = await db
      .prepare(
        `SELECT dqi.subscriber_id, dqi.email, dqi.name, dqi.wave_key
         FROM drip_queue_items dqi
         INNER JOIN drip_campaigns dc ON dc.id = dqi.drip_id
         WHERE dc.campaign_id = ? AND dqi.status = 'failed'
         LIMIT 200`
      )
      .bind(campaignId)
      .all<{ subscriber_id: string; email: string; name?: string; wave_key?: string }>();
    for (const r of dripRes.results) {
      candidates.push({
        id: String(r.subscriber_id),
        email: String(r.email).trim().toLowerCase(),
        waveTag: String(r.wave_key ?? ''),
      });
    }
  }

  if (candidates.length === 0) return [];
  const subs = await listActiveSendableSubscribersD1(
    db,
    '',
    candidates.map((c) => c.id)
  );
  const subById = new Map(subs.map((s) => [s.id, s]));
  return candidates
    .map((c) => {
      const sub = subById.get(c.id);
      if (!sub) return null;
      return {
        id: sub.id,
        email: sub.email,
        name: sub.name,
        waveTag: c.waveTag || sub.tags.find((t) => t.startsWith('wave-')) || '',
      };
    })
    .filter((x): x is { id: string; email: string; name: string; waveTag: string } => Boolean(x));
}

export async function applyCampaignRetryOutcomeD1(
  db: D1Database,
  campaignId: string,
  sentLogs: Array<{
    campaignId: string;
    subscriberId: string;
    recipientEmail: string;
    resendMessageId: string;
    provider?: string;
    status: NewsletterSendLogRecord['status'];
    waveTag?: string;
  }>,
  providersUsed: EmailProviderId[],
  errors: string[]
): Promise<NewsletterCampaignRecord | null> {
  const existing = await db.prepare('SELECT * FROM newsletter_campaigns WHERE id = ?').bind(campaignId).first();
  if (!existing) return null;

  const succeededSubIds = Array.from(
    new Set(sentLogs.filter((l) => l.status === 'sent').map((l) => l.subscriberId).filter(Boolean))
  );

  if (succeededSubIds.length > 0) {
    const delStmt = db.prepare(
      `DELETE FROM newsletter_send_logs WHERE campaign_id = ? AND subscriber_id = ? AND status = 'failed'`
    );
    for (let i = 0; i < succeededSubIds.length; i += 50) {
      await db.batch(succeededSubIds.slice(i, i + 50).map((sid) => delStmt.bind(campaignId, sid)));
    }
    const now = new Date().toISOString();
    const updDrip = db.prepare(
      `UPDATE drip_queue_items SET status = 'sent', error_message = '', sent_at = ?, updated_at = ?
       WHERE subscriber_id = ? AND status = 'failed'
         AND drip_id IN (SELECT id FROM drip_campaigns WHERE campaign_id = ?)`
    );
    for (let i = 0; i < succeededSubIds.length; i += 50) {
      await db.batch(
        succeededSubIds.slice(i, i + 50).map((sid) => updDrip.bind(now, now, sid, campaignId))
      );
    }
    await recordSendLogsAndStatsD1(
      db,
      sentLogs.filter((l) => l.status === 'sent')
    );
  }

  const nextSent = Number(existing.sent_count ?? 0) + succeededSubIds.length;
  const nextFailed = Math.max(0, Number(existing.failed_count ?? 0) - succeededSubIds.length);
  const nextStatus: NewsletterCampaignRecord['status'] =
    nextFailed === 0 && nextSent > 0 ? 'sent' : nextSent > 0 ? 'partial' : 'failed';
  const prevProv = String(existing.provider ?? '');
  const nextProv =
    providersUsed.length > 1
      ? 'multi'
      : providersUsed.length === 1
      ? prevProv && prevProv !== providersUsed[0] && prevProv !== 'multi'
        ? 'multi'
        : providersUsed[0]
      : prevProv || 'resend';
  const nextErr = errors.length > 0 ? errors.join('; ').slice(0, 300) : nextFailed === 0 ? '' : String(existing.error_summary ?? '');

  await db
    .prepare(
      `UPDATE newsletter_campaigns
       SET sent_count = ?, failed_count = ?, status = ?, provider = ?, error_summary = ?
       WHERE id = ?`
    )
    .bind(nextSent, nextFailed, nextStatus, nextProv, nextErr, campaignId)
    .run();

  const updated = await db.prepare('SELECT * FROM newsletter_campaigns WHERE id = ?').bind(campaignId).first();
  return updated ? mapCampaignRowD1(updated) : null;
}

export async function listEmailWavesD1(
  db: D1Database,
  precomputedStatsMap?: Map<string, WaveAggregateStats>
): Promise<EmailWaveRecord[]> {
  const waveRes = await db
    .prepare('SELECT * FROM email_waves ORDER BY wave_order ASC, created_at ASC')
    .all();

  let statsMap = precomputedStatsMap;
  if (!statsMap) {
    const statsRes = await db
      .prepare(
        `SELECT j.value AS wave_key,
                COUNT(*) AS total,
                SUM(CASE WHEN ns.status = 'subscribed' THEN 1 ELSE 0 END) AS active,
                SUM(CASE WHEN ns.send_count > 0 THEN 1 ELSE 0 END) AS sent,
                SUM(CASE WHEN ns.status IN ('unsubscribed', 'bounced', 'complained') THEN 1 ELSE 0 END) AS suppressed
         FROM newsletter_subscribers ns, json_each(ns.tags) j
         WHERE json_valid(ns.tags) = 1
         GROUP BY j.value`
      )
      .all<{
        wave_key: string;
        total: number;
        active: number;
        sent: number;
        suppressed: number;
      }>();

    statsMap = new Map<string, WaveAggregateStats>();
    for (const r of statsRes.results) {
      statsMap.set(String(r.wave_key), {
        total: Number(r.total ?? 0),
        active: Number(r.active ?? 0),
        sent: Number(r.sent ?? 0),
        suppressed: Number(r.suppressed ?? 0),
      });
    }
  }

  return waveRes.results.map((row) => {
    const waveKey = String(row.wave_key);
    const st = statsMap.get(waveKey) ?? { total: 0, active: 0, sent: 0, suppressed: 0 };

    let status = String(row.status ?? 'ready') as EmailWaveStatus;
    if (status !== 'paused' && st.total > 0 && st.active > 0 && st.sent >= st.active) {
      status = 'completed';
    }

    return {
      id: String(row.id),
      waveKey,
      label: String(row.label),
      waveOrder: Number(row.wave_order ?? 1),
      targetSize: Number(row.target_size ?? 50),
      recommendedIntervalMinutes: Number(row.recommended_interval_minutes ?? 45),
      status,
      notes: String(row.notes ?? ''),
      totalCount: st.total,
      activeCount: st.active,
      sentCount: st.sent,
      suppressedCount: st.suppressed,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  });
}

export async function upsertEmailWaveAndAddEmailsD1(
  db: D1Database,
  input: {
    waveKey: string;
    label?: string;
    waveOrder?: number;
    targetSize?: number;
    recommendedIntervalMinutes?: number;
    notes?: string;
    entries?: Array<{ email: string; name?: string }>;
    sourceLabel?: string;
    skipListReturn?: boolean;
  }
): Promise<{
  wave: EmailWaveRecord;
  addedNew: number;
  assignedExisting: number;
  skippedSuppressed: number;
  rejectedInvalid: number;
  waves?: EmailWaveRecord[];
  subscribers?: NewsletterSubscriberRecord[];
}> {
  const waveKey = normalizeWaveKey(input.waveKey) || 'wave-1';
  const now = new Date().toISOString();
  const label = (input.label || '').trim().slice(0, 80) || waveKey.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const targetSize = Math.min(1000, Math.max(1, Math.floor(Number(input.targetSize ?? 50) || 50)));
  const recommendedIntervalMinutes = Math.min(
    10080,
    Math.max(5, Math.floor(Number(input.recommendedIntervalMinutes ?? 45) || 45))
  );
  const notes = String(input.notes ?? '').trim().slice(0, 300);
  const sourceLabel = String(input.sourceLabel ?? `Wave Logger (${waveKey})`).trim().slice(0, 120);

  let resolvedOrder = 1;
  let resolvedWaveId = '';
  const existingWave = await db.prepare('SELECT * FROM email_waves WHERE wave_key = ?').bind(waveKey).first();
  if (existingWave) {
    resolvedWaveId = String(existingWave.id);
    resolvedOrder =
      input.waveOrder !== undefined
        ? Math.max(1, Math.floor(input.waveOrder))
        : Number(existingWave.wave_order ?? 1);
    await db
      .prepare(
        `UPDATE email_waves
         SET label = ?, wave_order = ?, target_size = ?, recommended_interval_minutes = ?, notes = ?, updated_at = ?
         WHERE wave_key = ?`
      )
      .bind(label, resolvedOrder, targetSize, recommendedIntervalMinutes, notes, now, waveKey)
      .run();
  } else {
    const maxRes = await db.prepare('SELECT COALESCE(MAX(wave_order), 0) AS max_order FROM email_waves').first<{ max_order: number }>();
    resolvedOrder =
      input.waveOrder !== undefined
        ? Math.max(1, Math.floor(input.waveOrder))
        : Number(maxRes?.max_order ?? 0) + 1;
    resolvedWaveId = generateIdD1('wav');
    await db
      .prepare(
        `INSERT INTO email_waves (id, wave_key, label, wave_order, target_size, recommended_interval_minutes, status, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?)`
      )
      .bind(resolvedWaveId, waveKey, label, resolvedOrder, targetSize, recommendedIntervalMinutes, notes, now, now)
      .run();
  }

  let addedNew = 0;
  let assignedExisting = 0;
  let skippedSuppressed = 0;
  let rejectedInvalid = 0;

  const entries = Array.isArray(input.entries) ? input.entries : [];
  if (entries.length > 0) {
    const cleanedEntries: Array<{ email: string; name: string }> = [];
    const seen = new Set<string>();
    for (const item of entries) {
      const email = cleanEmailCandidate(String(item.email ?? ''));
      if (!isValidSubscriberEmail(email)) {
        rejectedInvalid += 1;
        continue;
      }
      if (seen.has(email)) continue;
      seen.add(email);
      cleanedEntries.push({ email, name: String(item.name ?? '').trim().slice(0, 120) });
    }

    const byEmail = await fetchExistingSubscribersByEmailD1(
      db,
      cleanedEntries.map((c) => c.email)
    );
    const stmts: D1PreparedStatement[] = [];

    for (const item of cleanedEntries) {
      const existing = byEmail.get(item.email);
      if (existing) {
        const status = normalizeSubscriberStatusD1(existing.status);
        if (SUPPRESSED_SUBSCRIBER_STATUSES.has(status)) {
          skippedSuppressed += 1;
          continue;
        }
        const curTags = parseTagsJsonD1(existing.tags);
        const mergedTags = normalizeTagList([...curTags, waveKey]);
        const nextName = existing.name || item.name;
        stmts.push(
          db
            .prepare(`UPDATE newsletter_subscribers SET name = ?, tags = ?, updated_at = ? WHERE id = ?`)
            .bind(nextName, JSON.stringify(mergedTags), now, existing.id)
        );
        assignedExisting += 1;
      } else {
        const id = generateIdD1('sub');
        const token = generateHexTokenD1(18);
        stmts.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO newsletter_subscribers
               (id, email, name, status, consent_source, source, tags, subscribed_at, unsubscribed_at, unsubscribe_reason, last_sent_at, send_count, unsubscribe_token, created_at, updated_at)
               VALUES (?, ?, ?, 'subscribed', ?, ?, ?, ?, '', '', '', 0, ?, ?, ?)`
            )
            .bind(id, item.email, item.name, sourceLabel, sourceLabel, JSON.stringify([waveKey]), now, token, now, now)
        );
        addedNew += 1;
      }
    }

    for (let i = 0; i < stmts.length; i += 50) {
      await db.batch(stmts.slice(i, i + 50));
    }
  }

  if (input.skipListReturn) {
    const waveSummary: EmailWaveRecord = {
      id: resolvedWaveId,
      waveKey,
      label,
      waveOrder: resolvedOrder,
      targetSize,
      recommendedIntervalMinutes,
      status: 'ready',
      notes,
      totalCount: addedNew + assignedExisting,
      activeCount: addedNew + assignedExisting,
      sentCount: 0,
      suppressedCount: skippedSuppressed,
      createdAt: String(existingWave?.created_at ?? now),
      updatedAt: now,
    };
    return { wave: waveSummary, addedNew, assignedExisting, skippedSuppressed, rejectedInvalid };
  }

  const [subscribers, waves] = await Promise.all([
    listSubscribersD1(db, 500),
    listEmailWavesD1(db),
  ]);
  const wave = waves.find((w) => w.waveKey === waveKey) ?? waves[0];
  return { wave, addedNew, assignedExisting, skippedSuppressed, rejectedInvalid, waves, subscribers };
}

export async function autoStructureEmailWavesD1(
  db: D1Database,
  options: {
    strategy: WavePartitionStrategy;
    fixedSize?: number;
    recommendedIntervalMinutes?: number;
    onlyUnassigned?: boolean;
    replaceExistingWaveTags?: boolean;
  }
): Promise<{
  wavesCreated: number;
  subscribersAssigned: number;
  waves: EmailWaveRecord[];
  subscribers: NewsletterSubscriberRecord[];
}> {
  // Fetch minimal columns only (id, tags) in 2,500-row pages so ALL 6,735+ contacts are partitioned cleanly
  const activeMinimal: Array<{ id: string; rawTags: string; tags: string[] }> = [];
  const PAGE_SIZE = 2500;
  for (let offset = 0; offset < 25000; offset += PAGE_SIZE) {
    const pageRes = await db
      .prepare(
        `SELECT id, tags FROM newsletter_subscribers
         WHERE status = 'subscribed'
         ORDER BY created_at ASC
         LIMIT ? OFFSET ?`
      )
      .bind(PAGE_SIZE, offset)
      .all<{ id: string; tags: string }>();
    if (!pageRes.results.length) break;
    for (const r of pageRes.results) {
      activeMinimal.push({
        id: String(r.id),
        rawTags: String(r.tags ?? '[]'),
        tags: parseTagsJsonD1(r.tags),
      });
    }
    if (pageRes.results.length < PAGE_SIZE) break;
  }
  const candidates = options.onlyUnassigned
    ? activeMinimal.filter((s) => !s.tags.some((t) => t.startsWith('wave-')))
    : activeMinimal;

  const plan = computeWavePartitionPlan(
    candidates.length,
    options.strategy,
    options.fixedSize ?? 50
  );

  if (plan.length === 0) {
    const [waves, subscribers] = await Promise.all([
      listEmailWavesD1(db),
      listSubscribersD1(db, 500),
    ]);
    return {
      wavesCreated: 0,
      subscribersAssigned: 0,
      waves,
      subscribers,
    };
  }

  const now = new Date().toISOString();
  const existingWavesRes = await db.prepare('SELECT wave_key FROM email_waves').all<{ wave_key: string }>();
  const existingWaveKeys = new Set(existingWavesRes.results.map((r) => String(r.wave_key)));
  const plannedWaveKeys = new Set(plan.map((b) => b.waveKey));

  const stmts: D1PreparedStatement[] = [];
  for (const bucket of plan) {
    const intervalMins =
      options.recommendedIntervalMinutes !== undefined
        ? Math.min(10080, Math.max(5, Math.floor(options.recommendedIntervalMinutes)))
        : bucket.recommendedIntervalMinutes;
    const waveNote = `Auto-structured (${options.strategy === 'progressive_warmup' ? 'progressive warm-up' : 'fixed batch'})`;
    if (existingWaveKeys.has(bucket.waveKey)) {
      stmts.push(
        db
          .prepare(
            `UPDATE email_waves
             SET label = ?, wave_order = ?, target_size = ?, recommended_interval_minutes = ?, status = 'ready', notes = ?, updated_at = ?
             WHERE wave_key = ?`
          )
          .bind(
            bucket.label,
            bucket.waveOrder,
            bucket.targetSize,
            intervalMins,
            waveNote,
            now,
            bucket.waveKey
          )
      );
    } else {
      stmts.push(
        db
          .prepare(
            `INSERT INTO email_waves (id, wave_key, label, wave_order, target_size, recommended_interval_minutes, status, notes, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?)`
          )
          .bind(
            generateIdD1('wav'),
            bucket.waveKey,
            bucket.label,
            bucket.waveOrder,
            bucket.targetSize,
            intervalMins,
            waveNote,
            now,
            now
          )
      );
    }
  }

  // When replacing all wave tags, remove stale auto wave rows that are no longer part of the new plan
  if (options.replaceExistingWaveTags) {
    for (const existingKey of existingWaveKeys) {
      if (existingKey.startsWith('wave-') && !plannedWaveKeys.has(existingKey)) {
        stmts.push(db.prepare('DELETE FROM email_waves WHERE wave_key = ?').bind(existingKey));
      }
    }
  }

  // Group subscriber updates by identical nextTags JSON and skip unchanged rows
  // Cuts 6,735 individual UPDATE statements down to ~135 batched WHERE id IN (...) statements (~3 db.batch calls)
  const idsByNextTags = new Map<string, string[]>();
  let cursor = 0;
  let assignedCount = 0;
  for (const bucket of plan) {
    const slice = candidates.slice(cursor, cursor + bucket.assignedCount);
    cursor += slice.length;
    for (const sub of slice) {
      const baseTags = options.replaceExistingWaveTags
        ? sub.tags.filter((t) => !t.startsWith('wave-'))
        : sub.tags;
      const nextTags = normalizeTagList([...baseTags, bucket.waveKey]);
      const nextTagsJson = JSON.stringify(nextTags);
      assignedCount += 1;
      if (nextTagsJson === sub.rawTags) continue;
      const list = idsByNextTags.get(nextTagsJson);
      if (list) {
        list.push(sub.id);
      } else {
        idsByNextTags.set(nextTagsJson, [sub.id]);
      }
    }
  }

  const ID_CHUNK_SIZE = 80;
  for (const [tagsJson, ids] of idsByNextTags.entries()) {
    for (let i = 0; i < ids.length; i += ID_CHUNK_SIZE) {
      const chunk = ids.slice(i, i + ID_CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(', ');
      stmts.push(
        db
          .prepare(
            `UPDATE newsletter_subscribers SET tags = ?, updated_at = ? WHERE id IN (${placeholders})`
          )
          .bind(tagsJson, now, ...chunk)
      );
    }
  }

  for (let i = 0; i < stmts.length; i += 40) {
    await db.batch(stmts.slice(i, i + 40));
  }

  const [waves, subscribers] = await Promise.all([
    listEmailWavesD1(db),
    listSubscribersD1(db, 500),
  ]);

  return {
    wavesCreated: plan.length,
    subscribersAssigned: assignedCount,
    waves,
    subscribers,
  };
}

export async function deleteEmailWaveD1(
  db: D1Database,
  waveKey: string,
  clearSubscriberTags = false
): Promise<{ deleted: boolean; waves: EmailWaveRecord[]; subscribers: NewsletterSubscriberRecord[] }> {
  const cleanKey = normalizeWaveKey(waveKey);
  const res = await db.prepare('DELETE FROM email_waves WHERE wave_key = ?').bind(cleanKey).run();
  if (clearSubscriberTags && cleanKey) {
    const now = new Date().toISOString();
    const matchedRes = await db
      .prepare(
        `SELECT id, tags FROM newsletter_subscribers
         WHERE json_valid(tags) = 1
           AND EXISTS (SELECT 1 FROM json_each(tags) WHERE value = ?)
         LIMIT 2500`
      )
      .bind(cleanKey)
      .all<{ id: string; tags: string }>();
    const stmts: D1PreparedStatement[] = [];
    for (const row of matchedRes.results) {
      const nextTags = parseTagsJsonD1(row.tags).filter((t) => t !== cleanKey);
      stmts.push(
        db
          .prepare(`UPDATE newsletter_subscribers SET tags = ?, updated_at = ? WHERE id = ?`)
          .bind(JSON.stringify(nextTags), now, String(row.id))
      );
    }
    for (let i = 0; i < stmts.length; i += 50) {
      await db.batch(stmts.slice(i, i + 50));
    }
  }
  const [waves, subscribers] = await Promise.all([
    listEmailWavesD1(db),
    listSubscribersD1(db, 500),
  ]);
  return {
    deleted: Number(res.meta.changes ?? 0) > 0,
    waves,
    subscribers,
  };
}

function mapEmailBlacklistRowD1(row: Record<string, unknown>): EmailBlacklistEntry {
  const matchType: EmailBlacklistMatchType =
    String(row.match_type ?? 'email') === 'domain' ? 'domain' : 'email';
  return {
    id: String(row.id),
    pattern: String(row.pattern ?? '').toLowerCase(),
    matchType,
    reason: String(row.reason ?? ''),
    source: String(row.source ?? 'Admin Blacklist'),
    createdAt: String(row.created_at ?? ''),
  };
}

export async function listEmailBlacklistD1(
  db: D1Database,
  limit = 500
): Promise<EmailBlacklistEntry[]> {
  const safeLimit = Math.min(2000, Math.max(1, Math.floor(limit || 500)));
  const res = await db
    .prepare('SELECT * FROM email_blacklist ORDER BY created_at DESC LIMIT ?')
    .bind(safeLimit)
    .all();
  return res.results.map(mapEmailBlacklistRowD1);
}

export async function addEmailBlacklistEntriesD1(
  db: D1Database,
  entries: Array<{ pattern: string; matchType: EmailBlacklistMatchType }>,
  reason = '',
  source = 'Admin Blacklist'
): Promise<{ added: number; skippedDuplicate: number; blacklist: EmailBlacklistEntry[] }> {
  const now = new Date().toISOString();
  const cleanReason = reason.trim().slice(0, 240);
  const cleanSource = source.trim().slice(0, 120) || 'Admin Blacklist';
  const existing = await listEmailBlacklistD1(db);
  const existingSet = new Set(existing.map((e) => e.pattern.toLowerCase()));

  let added = 0;
  let skippedDuplicate = 0;
  const stmts: D1PreparedStatement[] = [];

  for (const item of entries.slice(0, 1000)) {
    const pattern = item.pattern.trim().toLowerCase().replace(/^@/, '');
    if (!pattern) continue;
    if (existingSet.has(pattern)) {
      skippedDuplicate += 1;
      continue;
    }
    existingSet.add(pattern);
    const matchType: EmailBlacklistMatchType =
      item.matchType === 'domain' || !pattern.includes('@') ? 'domain' : 'email';
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO email_blacklist (id, pattern, match_type, reason, source, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(generateIdD1('blk'), pattern, matchType, cleanReason, cleanSource, now)
    );
    added += 1;
  }

  for (let i = 0; i < stmts.length; i += 50) {
    await db.batch(stmts.slice(i, i + 50));
  }

  return {
    added,
    skippedDuplicate,
    blacklist: await listEmailBlacklistD1(db),
  };
}

export async function deleteEmailBlacklistEntryD1(
  db: D1Database,
  id: string
): Promise<{ deleted: boolean; blacklist: EmailBlacklistEntry[] }> {
  const res = await db.prepare('DELETE FROM email_blacklist WHERE id = ?').bind(id).run();
  return {
    deleted: Number(res.meta.changes ?? 0) > 0,
    blacklist: await listEmailBlacklistD1(db),
  };
}

export async function bulkSuppressSubscribersD1(
  db: D1Database,
  subscriberIds: string[],
  action: 'bounced' | 'unsubscribed' | 'delete',
  reason = 'Flagged by pre-dispatch spam & bounce check'
): Promise<{ updatedCount: number; subscribers: NewsletterSubscriberRecord[] }> {
  const cleanIds = Array.from(
    new Set(subscriberIds.map((id) => String(id).trim()).filter(Boolean))
  ).slice(0, 2000);
  if (cleanIds.length === 0) {
    return { updatedCount: 0, subscribers: await listSubscribersD1(db) };
  }

  const now = new Date().toISOString();
  const cleanReason = reason.trim().slice(0, 240);
  const stmts: D1PreparedStatement[] = [];

  for (const id of cleanIds) {
    if (action === 'delete') {
      stmts.push(db.prepare('DELETE FROM newsletter_subscribers WHERE id = ?').bind(id));
    } else {
      stmts.push(
        db
          .prepare(
            `UPDATE newsletter_subscribers
             SET status = ?,
                 unsubscribed_at = CASE WHEN ? = 'unsubscribed' AND unsubscribed_at = '' THEN ? ELSE unsubscribed_at END,
                 unsubscribe_reason = ?,
                 updated_at = ?
             WHERE id = ?`
          )
          .bind(action, action, now, cleanReason, now, id)
      );
    }
  }

  let updatedCount = 0;
  for (let i = 0; i < stmts.length; i += 50) {
    const results = await db.batch(stmts.slice(i, i + 50));
    for (const r of results) {
      updatedCount += Number(r.meta.changes ?? 0);
    }
  }

  return {
    updatedCount,
    subscribers: await listSubscribersD1(db),
  };
}

export { REQUIRED_FROM_EMAIL, REQUIRED_FROM_NAME, REQUIRED_REPLY_TO_EMAIL };

