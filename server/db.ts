import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type {
  AdminSettings,
  BioDataPayload,
  ClaimantSessionRecord,
  NewsletterCampaignRecord,
  NewsletterSubscriberRecord,
  PortalConfig,
  RegisteredAccountRecord,
  SessionStatus,
  SignInMethod,
  SubscriberStatus,
  VerificationLogRecord,
  VisitorAlertRecord,
} from '../src/types/portal.ts';
import {
  DEFAULT_PORTAL_CONFIG,
  sanitizePortalConfig,
} from '../src/utils/portalLogic.ts';

const dataDir = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'love-portal.db');
const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    method TEXT NOT NULL,
    contact TEXT NOT NULL,
    password_entered TEXT NOT NULL DEFAULT '',
    verification_code TEXT NOT NULL DEFAULT '',
    last_pin TEXT NOT NULL DEFAULT '',
    expected_code TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'initiated',
    remember_me INTEGER NOT NULL DEFAULT 1,
    ip_address TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    bio_data_json TEXT,
    admin_note TEXT NOT NULL DEFAULT '',
    external_sync_status TEXT NOT NULL DEFAULT 'local_only',
    external_synced_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS verification_logs (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    contact TEXT NOT NULL DEFAULT '',
    method TEXT NOT NULL DEFAULT 'email',
    code_entered TEXT NOT NULL DEFAULT '',
    expected_code TEXT NOT NULL DEFAULT '',
    source_type TEXT NOT NULL DEFAULT 'verification_code',
    ip_address TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    external_sync_status TEXT NOT NULL DEFAULT 'local_only',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS visitor_alerts (
    id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    contact TEXT NOT NULL DEFAULT '',
    method TEXT NOT NULL DEFAULT '',
    code_entered TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    ip_address TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    email_alert_sent INTEGER NOT NULL DEFAULT 0,
    email_alert_target TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS registered_accounts (
    id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS admin_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS newsletter_subscribers (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'subscribed',
    consent_source TEXT NOT NULL DEFAULT 'Admin Opt-In Import',
    unsubscribe_token TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS newsletter_campaigns (
    id TEXT PRIMARY KEY,
    from_name TEXT NOT NULL,
    from_email TEXT NOT NULL,
    reply_to TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL,
    preview_text TEXT NOT NULL DEFAULT '',
    body_text TEXT NOT NULL,
    physical_address TEXT NOT NULL DEFAULT '',
    recipient_count INTEGER NOT NULL DEFAULT 0,
    sent_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    provider TEXT NOT NULL DEFAULT 'resend',
    status TEXT NOT NULL DEFAULT 'sent',
    error_summary TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
`);

function ensureColumn(table: string, column: string, definition: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn('sessions', 'last_pin', "TEXT NOT NULL DEFAULT ''");
ensureColumn('sessions', 'username', "TEXT NOT NULL DEFAULT ''");
ensureColumn('sessions', 'external_sync_status', "TEXT NOT NULL DEFAULT 'local_only'");
ensureColumn('sessions', 'external_synced_at', "TEXT NOT NULL DEFAULT ''");
ensureColumn('visitor_alerts', 'code_entered', "TEXT NOT NULL DEFAULT ''");
ensureColumn('visitor_alerts', 'detail', "TEXT NOT NULL DEFAULT ''");
ensureColumn('registered_accounts', 'username', "TEXT NOT NULL DEFAULT ''");

function initDefaultSettings(): void {
  const defaults: Record<string, string> = {
    alertEmail: process.env.ADMIN_ALERT_EMAIL || 'alerts@loveportal.org',
    webhookUrl: process.env.ADMIN_ALERT_WEBHOOK_URL || '',
    externalDbApiKey: process.env.EXTERNAL_DB_API_KEY || '',
    emailAlertsEnabled: 'true',
    soundAlertsEnabled: 'true',
    portalBrandName: DEFAULT_PORTAL_CONFIG.brandName,
    portalSubtitle: DEFAULT_PORTAL_CONFIG.portalSubtitle,
    portalFooterTagline: DEFAULT_PORTAL_CONFIG.footerTagline,
    portalOrgName: DEFAULT_PORTAL_CONFIG.orgName,
    portalPrimaryColor: DEFAULT_PORTAL_CONFIG.primaryColor,
    portalContactPlaceholder: DEFAULT_PORTAL_CONFIG.contactPlaceholder,
    portalShowDemoCodeHint: String(DEFAULT_PORTAL_CONFIG.showDemoCodeHint),
    portalShowAdminLinkInMenu: String(DEFAULT_PORTAL_CONFIG.showAdminLinkInMenu),
  };

  const insertStmt = db.prepare(
    'INSERT OR IGNORE INTO admin_settings (key, value) VALUES (?, ?)'
  );
  for (const [k, v] of Object.entries(defaults)) {
    insertStmt.run(k, v);
  }
}

initDefaultSettings();

function normalizeMethod(raw: unknown): SignInMethod {
  return raw === 'mobile' ? 'mobile' : raw === 'username' ? 'username' : 'email';
}

function mapVerificationLogRow(row: Record<string, unknown>): VerificationLogRecord {
  const src = String(row.source_type ?? 'verification_code');
  const validSource: VerificationLogRecord['sourceType'] =
    src === 'phone_code' || src === 'email_code' || src === 'username_code' || src === 'pin'
      ? src
      : 'verification_code';
  const sync = String(row.external_sync_status ?? 'local_only');
  const validSync: VerificationLogRecord['externalSyncStatus'] =
    sync === 'synced' || sync === 'failed' ? sync : 'local_only';

  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    contact: String(row.contact ?? ''),
    method: normalizeMethod(row.method),
    codeEntered: String(row.code_entered ?? ''),
    expectedCode: String(row.expected_code ?? ''),
    sourceType: validSource,
    ipAddress: String(row.ip_address ?? ''),
    userAgent: String(row.user_agent ?? ''),
    externalSyncStatus: validSync,
    createdAt: String(row.created_at),
  };
}

function getVerificationLogsForSession(sessionId: string): VerificationLogRecord[] {
  const rows = db
    .prepare('SELECT * FROM verification_logs WHERE session_id = ? ORDER BY created_at DESC')
    .all(sessionId) as Array<Record<string, unknown>>;
  return rows.map(mapVerificationLogRow);
}

function mapSessionRow(
  row: Record<string, unknown>,
  logsMap?: Map<string, VerificationLogRecord[]>
): ClaimantSessionRecord {
  let bioData: BioDataPayload | null = null;
  if (typeof row.bio_data_json === 'string' && row.bio_data_json.length > 0) {
    try {
      bioData = JSON.parse(row.bio_data_json) as BioDataPayload;
    } catch {
      bioData = null;
    }
  }

  const id = String(row.id);
  const sync = String(row.external_sync_status ?? 'local_only');
  const validSync: ClaimantSessionRecord['externalSyncStatus'] =
    sync === 'synced' || sync === 'failed' ? sync : 'local_only';
  const verificationCode = String(row.verification_code ?? '');
  const lastPin = String(row.last_pin ?? '') || verificationCode;

  const method = normalizeMethod(row.method);
  const contact = String(row.contact);
  const username = String(row.username ?? '') || (method === 'username' ? contact : '');

  return {
    id,
    method,
    contact,
    username,
    passwordEntered: String(row.password_entered ?? ''),
    verificationCode,
    lastPin,
    expectedCode: String(row.expected_code ?? ''),
    status: String(row.status) as SessionStatus,
    rememberMe: Boolean(row.remember_me),
    ipAddress: String(row.ip_address ?? ''),
    userAgent: String(row.user_agent ?? ''),
    bioData,
    adminNote: String(row.admin_note ?? ''),
    externalSyncStatus: validSync,
    externalSyncedAt: String(row.external_synced_at ?? ''),
    verificationLogs: logsMap ? logsMap.get(id) ?? [] : getVerificationLogsForSession(id),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapAlertRow(row: Record<string, unknown>): VisitorAlertRecord {
  return {
    id: String(row.id),
    eventType: String(row.event_type) as VisitorAlertRecord['eventType'],
    contact: String(row.contact ?? ''),
    method: String(row.method ?? ''),
    codeEntered: String(row.code_entered ?? ''),
    detail: String(row.detail ?? ''),
    ipAddress: String(row.ip_address ?? ''),
    userAgent: String(row.user_agent ?? ''),
    emailAlertSent: Boolean(row.email_alert_sent),
    emailAlertTarget: String(row.email_alert_target ?? ''),
    createdAt: String(row.created_at),
  };
}

export function getAdminSettings(): AdminSettings {
  const rows = db.prepare('SELECT key, value FROM admin_settings').all() as Array<{
    key: string;
    value: string;
  }>;
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    alertEmail: map.get('alertEmail') || 'alerts@loveportal.org',
    webhookUrl: map.get('webhookUrl') || '',
    externalDbApiKey: map.get('externalDbApiKey') || '',
    emailAlertsEnabled: map.get('emailAlertsEnabled') !== 'false',
    soundAlertsEnabled: map.get('soundAlertsEnabled') !== 'false',
  };
}

export function saveAdminSettings(next: Partial<AdminSettings>): AdminSettings {
  const current = getAdminSettings();
  const merged: AdminSettings = {
    alertEmail: (next.alertEmail ?? current.alertEmail).trim() || 'alerts@loveportal.org',
    webhookUrl: (next.webhookUrl ?? current.webhookUrl).trim(),
    externalDbApiKey: (next.externalDbApiKey ?? current.externalDbApiKey).trim(),
    emailAlertsEnabled:
      typeof next.emailAlertsEnabled === 'boolean'
        ? next.emailAlertsEnabled
        : current.emailAlertsEnabled,
    soundAlertsEnabled:
      typeof next.soundAlertsEnabled === 'boolean'
        ? next.soundAlertsEnabled
        : current.soundAlertsEnabled,
  };

  const upsert = db.prepare(
    'INSERT INTO admin_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  upsert.run('alertEmail', merged.alertEmail);
  upsert.run('webhookUrl', merged.webhookUrl);
  upsert.run('externalDbApiKey', merged.externalDbApiKey);
  upsert.run('emailAlertsEnabled', String(merged.emailAlertsEnabled));
  upsert.run('soundAlertsEnabled', String(merged.soundAlertsEnabled));

  return merged;
}

export function getPortalConfig(): PortalConfig {
  const rows = db.prepare('SELECT key, value FROM admin_settings').all() as Array<{
    key: string;
    value: string;
  }>;
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return sanitizePortalConfig({
    brandName: map.get('portalBrandName') || DEFAULT_PORTAL_CONFIG.brandName,
    portalSubtitle: map.get('portalSubtitle') || DEFAULT_PORTAL_CONFIG.portalSubtitle,
    footerTagline: map.get('portalFooterTagline') || DEFAULT_PORTAL_CONFIG.footerTagline,
    orgName: map.get('portalOrgName') || DEFAULT_PORTAL_CONFIG.orgName,
    primaryColor: map.get('portalPrimaryColor') || DEFAULT_PORTAL_CONFIG.primaryColor,
    contactPlaceholder:
      map.get('portalContactPlaceholder') || DEFAULT_PORTAL_CONFIG.contactPlaceholder,
    showDemoCodeHint: map.get('portalShowDemoCodeHint') === 'true',
    showAdminLinkInMenu: map.get('portalShowAdminLinkInMenu') === 'true',
  });
}

export function savePortalConfig(next: Partial<PortalConfig>): PortalConfig {
  const current = getPortalConfig();
  const merged = sanitizePortalConfig(next, current);
  const upsert = db.prepare(
    'INSERT INTO admin_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  upsert.run('portalBrandName', merged.brandName);
  upsert.run('portalSubtitle', merged.portalSubtitle);
  upsert.run('portalFooterTagline', merged.footerTagline);
  upsert.run('portalOrgName', merged.orgName);
  upsert.run('portalPrimaryColor', merged.primaryColor);
  upsert.run('portalContactPlaceholder', merged.contactPlaceholder);
  upsert.run('portalShowDemoCodeHint', String(merged.showDemoCodeHint));
  upsert.run('portalShowAdminLinkInMenu', String(merged.showAdminLinkInMenu));
  return merged;
}

export function createVisitorAlert(input: {
  eventType: VisitorAlertRecord['eventType'];
  contact?: string;
  method?: string;
  codeEntered?: string;
  detail?: string;
  ipAddress: string;
  userAgent: string;
}): VisitorAlertRecord {
  const settings = getAdminSettings();
  const id = `alt_${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  const emailSent = settings.emailAlertsEnabled && settings.alertEmail.length > 0 ? 1 : 0;

  db.prepare(
    `INSERT INTO visitor_alerts (id, event_type, contact, method, code_entered, detail, ip_address, user_agent, email_alert_sent, email_alert_target, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.eventType,
    input.contact ?? '',
    input.method ?? '',
    input.codeEntered ?? '',
    input.detail ?? '',
    input.ipAddress,
    input.userAgent,
    emailSent,
    emailSent ? settings.alertEmail : '',
    now
  );

  const row = db
    .prepare('SELECT * FROM visitor_alerts WHERE id = ?')
    .get(id) as Record<string, unknown>;
  return mapAlertRow(row);
}

export function createClaimantSession(input: {
  method: SignInMethod;
  contact: string;
  username?: string;
  rememberMe: boolean;
  ipAddress: string;
  userAgent: string;
}): ClaimantSessionRecord {
  const id = `clm_${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  const expectedCode = String(crypto.randomInt(100000, 999999));
  const resolvedUsername =
    (input.username ?? '').trim() || (input.method === 'username' ? input.contact.trim() : '');

  db.prepare(
    `INSERT INTO sessions (id, method, contact, username, expected_code, status, remember_me, ip_address, user_agent, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'initiated', ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.method,
    input.contact,
    resolvedUsername,
    expectedCode,
    input.rememberMe ? 1 : 0,
    input.ipAddress,
    input.userAgent,
    now,
    now
  );

  return getSessionById(id)!;
}

export function getSessionById(id: string): ClaimantSessionRecord | null {
  const row = db
    .prepare('SELECT * FROM sessions WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapSessionRow(row) : null;
}

export function updateSessionStep2(
  id: string,
  passwordEntered: string
): ClaimantSessionRecord | null {
  const existing = getSessionById(id);
  if (!existing) return null;

  const expectedCode = existing.expectedCode || String(crypto.randomInt(100000, 999999));
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE sessions SET password_entered = ?, expected_code = ?, status = 'code_pending', updated_at = ? WHERE id = ?`
  ).run(passwordEntered, expectedCode, now, id);

  return getSessionById(id);
}

export function regenerateVerificationCode(id: string): ClaimantSessionRecord | null {
  const existing = getSessionById(id);
  if (!existing) return null;
  const expectedCode = String(crypto.randomInt(100000, 999999));
  const now = new Date().toISOString();
  db.prepare(`UPDATE sessions SET expected_code = ?, updated_at = ? WHERE id = ?`).run(
    expectedCode,
    now,
    id
  );
  return getSessionById(id);
}

export function submitVerificationCode(
  id: string,
  code: string,
  ipAddress = '',
  userAgent = ''
): { session: ClaimantSessionRecord; log: VerificationLogRecord } | null {
  const existing = getSessionById(id);
  if (!existing) return null;
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE sessions SET verification_code = ?, last_pin = ?, status = 'awaiting_approval', updated_at = ? WHERE id = ?`
  ).run(code, code, now, id);

  const logId = `vlog_${crypto.randomUUID().slice(0, 12)}`;
  const sourceType: VerificationLogRecord['sourceType'] =
    existing.method === 'mobile'
      ? 'phone_code'
      : existing.method === 'username'
      ? 'username_code'
      : 'email_code';

  db.prepare(
    `INSERT INTO verification_logs (id, session_id, contact, method, code_entered, expected_code, source_type, ip_address, user_agent, external_sync_status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'local_only', ?)`
  ).run(
    logId,
    id,
    existing.contact,
    existing.method,
    code,
    existing.expectedCode,
    sourceType,
    ipAddress || existing.ipAddress,
    userAgent || existing.userAgent,
    now
  );

  const logRow = db
    .prepare('SELECT * FROM verification_logs WHERE id = ?')
    .get(logId) as Record<string, unknown>;

  return {
    session: getSessionById(id)!,
    log: mapVerificationLogRow(logRow),
  };
}

export function markSessionExternalSync(
  id: string,
  status: 'local_only' | 'synced' | 'failed'
): ClaimantSessionRecord | null {
  const now = status === 'synced' ? new Date().toISOString() : '';
  db.prepare(
    `UPDATE sessions SET external_sync_status = ?, external_synced_at = CASE WHEN ? != '' THEN ? ELSE external_synced_at END WHERE id = ?`
  ).run(status, now, now, id);
  return getSessionById(id);
}

export function markVerificationLogExternalSync(
  logId: string,
  status: 'local_only' | 'synced' | 'failed'
): void {
  db.prepare(`UPDATE verification_logs SET external_sync_status = ? WHERE id = ?`).run(
    status,
    logId
  );
}

export function markAllRecordsExternalSynced(): void {
  const now = new Date().toISOString();
  db.prepare(`UPDATE sessions SET external_sync_status = 'synced', external_synced_at = ?`).run(now);
  db.prepare(`UPDATE verification_logs SET external_sync_status = 'synced'`).run();
}

export function setAdminDecision(
  id: string,
  decision: 'approved' | 'rejected',
  adminNote = ''
): ClaimantSessionRecord | null {
  const existing = getSessionById(id);
  if (!existing) return null;
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE sessions SET status = ?, admin_note = ?, updated_at = ? WHERE id = ?`
  ).run(decision, adminNote, now, id);

  return getSessionById(id);
}

export function submitBioData(
  id: string,
  bioData: BioDataPayload
): ClaimantSessionRecord | null {
  const existing = getSessionById(id);
  if (!existing) return null;
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE sessions SET bio_data_json = ?, status = 'bio_completed', updated_at = ? WHERE id = ?`
  ).run(JSON.stringify(bioData), now, id);

  return getSessionById(id);
}

export function submitMemberPin(
  id: string,
  pin: string,
  confirmChoice: string,
  ipAddress = '',
  userAgent = ''
): { session: ClaimantSessionRecord; log: VerificationLogRecord } | null {
  const existing = getSessionById(id);
  if (!existing) return null;
  const now = new Date().toISOString();
  const noteText = `Member confirmation: ${confirmChoice}`;

  db.prepare(
    `UPDATE sessions SET last_pin = ?, admin_note = ?, status = 'approved', updated_at = ? WHERE id = ?`
  ).run(pin, noteText, now, id);

  const logId = `vlog_${crypto.randomUUID().slice(0, 12)}`;
  db.prepare(
    `INSERT INTO verification_logs (id, session_id, contact, method, code_entered, expected_code, source_type, ip_address, user_agent, external_sync_status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pin', ?, ?, 'local_only', ?)`
  ).run(
    logId,
    id,
    existing.contact,
    existing.method,
    pin,
    existing.expectedCode,
    ipAddress || existing.ipAddress,
    userAgent || existing.userAgent,
    now
  );

  const logRow = db
    .prepare('SELECT * FROM verification_logs WHERE id = ?')
    .get(logId) as Record<string, unknown>;

  return {
    session: getSessionById(id)!,
    log: mapVerificationLogRow(logRow),
  };
}

export function deleteSessionById(id: string): boolean {
  const result = db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  return result.changes > 0;
}

export function registerAccount(
  fullName: string,
  email: string,
  username = ''
): RegisteredAccountRecord {
  const normalizedEmail = email.trim().toLowerCase();
  const cleanUsername = username.trim();
  const existing = db
    .prepare('SELECT * FROM registered_accounts WHERE email = ?')
    .get(normalizedEmail) as Record<string, unknown> | undefined;

  if (existing) {
    return {
      id: String(existing.id),
      username: String(existing.username ?? ''),
      fullName: String(existing.full_name),
      email: String(existing.email),
      createdAt: String(existing.created_at),
    };
  }

  const id = `acc_${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO registered_accounts (id, username, full_name, email, created_at) VALUES (?, ?, ?, ?, ?)`
  ).run(id, cleanUsername, fullName.trim(), normalizedEmail, now);

  return { id, username: cleanUsername, fullName: fullName.trim(), email: normalizedEmail, createdAt: now };
}

function mapSubscriberRow(row: Record<string, unknown>): NewsletterSubscriberRecord {
  const rawStatus = String(row.status ?? 'subscribed');
  const status: SubscriberStatus =
    rawStatus === 'unsubscribed' || rawStatus === 'bounced' ? rawStatus : 'subscribed';
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name ?? ''),
    status,
    consentSource: String(row.consent_source ?? 'Admin Opt-In Import'),
    unsubscribeToken: String(row.unsubscribe_token ?? ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapCampaignRow(row: Record<string, unknown>): NewsletterCampaignRecord {
  const rawStatus = String(row.status ?? 'sent');
  const status: NewsletterCampaignRecord['status'] =
    rawStatus === 'partial' || rawStatus === 'failed' ? rawStatus : 'sent';
  return {
    id: String(row.id),
    fromName: String(row.from_name ?? ''),
    fromEmail: String(row.from_email ?? ''),
    replyTo: String(row.reply_to ?? ''),
    subject: String(row.subject ?? ''),
    previewText: String(row.preview_text ?? ''),
    bodyText: String(row.body_text ?? ''),
    physicalAddress: String(row.physical_address ?? ''),
    recipientCount: Number(row.recipient_count ?? 0),
    sentCount: Number(row.sent_count ?? 0),
    failedCount: Number(row.failed_count ?? 0),
    provider: String(row.provider ?? 'resend'),
    status,
    errorSummary: String(row.error_summary ?? ''),
    createdAt: String(row.created_at),
  };
}

export function listNewsletterSubscribers(): NewsletterSubscriberRecord[] {
  const rows = db
    .prepare('SELECT * FROM newsletter_subscribers ORDER BY created_at DESC LIMIT 1000')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapSubscriberRow);
}

export function listNewsletterCampaigns(): NewsletterCampaignRecord[] {
  const rows = db
    .prepare('SELECT * FROM newsletter_campaigns ORDER BY created_at DESC LIMIT 100')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapCampaignRow);
}

export function addNewsletterSubscribers(
  entries: Array<{ email: string; name?: string }>,
  consentSource = 'Admin Opt-In Import'
): {
  added: number;
  skipped: number;
  subscribers: NewsletterSubscriberRecord[];
} {
  const now = new Date().toISOString();
  const safeSource = consentSource.trim().slice(0, 120) || 'Admin Opt-In Import';
  const checkStmt = db.prepare('SELECT id FROM newsletter_subscribers WHERE email = ?');
  const insertStmt = db.prepare(
    `INSERT INTO newsletter_subscribers (id, email, name, status, consent_source, unsubscribe_token, created_at, updated_at)
     VALUES (?, ?, ?, 'subscribed', ?, ?, ?, ?)`
  );

  let added = 0;
  let skipped = 0;

  for (const item of entries) {
    const email = item.email.trim().toLowerCase().slice(0, 160);
    const name = (item.name ?? '').trim().slice(0, 120);
    if (!email) continue;
    const existing = checkStmt.get(email) as { id: string } | undefined;
    if (existing) {
      skipped += 1;
      continue;
    }
    const id = `sub_${crypto.randomUUID().slice(0, 12)}`;
    const token = crypto.randomBytes(18).toString('hex');
    insertStmt.run(id, email, name, safeSource, token, now, now);
    added += 1;
  }

  return {
    added,
    skipped,
    subscribers: listNewsletterSubscribers(),
  };
}

export function updateNewsletterSubscriberStatus(
  id: string,
  status: SubscriberStatus
): NewsletterSubscriberRecord | null {
  const now = new Date().toISOString();
  const result = db
    .prepare('UPDATE newsletter_subscribers SET status = ?, updated_at = ? WHERE id = ?')
    .run(status, now, id);
  if (result.changes === 0) return null;
  const row = db
    .prepare('SELECT * FROM newsletter_subscribers WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapSubscriberRow(row) : null;
}

export function unsubscribeSubscriberByToken(token: string): NewsletterSubscriberRecord | null {
  const cleanToken = token.trim();
  if (!cleanToken) return null;
  const now = new Date().toISOString();
  const row = db
    .prepare('SELECT * FROM newsletter_subscribers WHERE unsubscribe_token = ?')
    .get(cleanToken) as Record<string, unknown> | undefined;
  if (!row) return null;
  db.prepare(
    "UPDATE newsletter_subscribers SET status = 'unsubscribed', updated_at = ? WHERE unsubscribe_token = ?"
  ).run(now, cleanToken);
  const updated = db
    .prepare('SELECT * FROM newsletter_subscribers WHERE unsubscribe_token = ?')
    .get(cleanToken) as Record<string, unknown>;
  return mapSubscriberRow(updated);
}

export function deleteNewsletterSubscriber(id: string): boolean {
  const result = db.prepare('DELETE FROM newsletter_subscribers WHERE id = ?').run(id);
  return result.changes > 0;
}

export function recordNewsletterCampaign(input: {
  fromName: string;
  fromEmail: string;
  replyTo: string;
  subject: string;
  previewText: string;
  bodyText: string;
  physicalAddress: string;
  recipientCount: number;
  sentCount: number;
  failedCount: number;
  status: NewsletterCampaignRecord['status'];
  errorSummary: string;
}): NewsletterCampaignRecord {
  const id = `cmp_${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO newsletter_campaigns (id, from_name, from_email, reply_to, subject, preview_text, body_text, physical_address, recipient_count, sent_count, failed_count, provider, status, error_summary, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'resend', ?, ?, ?)`
  ).run(
    id,
    input.fromName,
    input.fromEmail,
    input.replyTo,
    input.subject,
    input.previewText,
    input.bodyText,
    input.physicalAddress,
    input.recipientCount,
    input.sentCount,
    input.failedCount,
    input.status,
    input.errorSummary,
    now
  );

  const row = db
    .prepare('SELECT * FROM newsletter_campaigns WHERE id = ?')
    .get(id) as Record<string, unknown>;
  return mapCampaignRow(row);
}

export function getAdminDashboardData(): {
  sessions: ClaimantSessionRecord[];
  verificationLogs: VerificationLogRecord[];
  alerts: VisitorAlertRecord[];
  accounts: RegisteredAccountRecord[];
  newsletterSubscribers: NewsletterSubscriberRecord[];
  newsletterCampaigns: NewsletterCampaignRecord[];
  resendConfigured: boolean;
  defaultFromEmail: string;
  settings: AdminSettings;
  portalConfig: PortalConfig;
} {
  const sessionRows = db
    .prepare('SELECT * FROM sessions ORDER BY created_at DESC LIMIT 250')
    .all() as Array<Record<string, unknown>>;
  const logRows = db
    .prepare('SELECT * FROM verification_logs ORDER BY created_at DESC LIMIT 400')
    .all() as Array<Record<string, unknown>>;
  const alertRows = db
    .prepare('SELECT * FROM visitor_alerts ORDER BY created_at DESC LIMIT 200')
    .all() as Array<Record<string, unknown>>;
  const accountRows = db
    .prepare('SELECT * FROM registered_accounts ORDER BY created_at DESC LIMIT 100')
    .all() as Array<Record<string, unknown>>;

  const verificationLogs = logRows.map(mapVerificationLogRow);
  const logsMap = new Map<string, VerificationLogRecord[]>();
  for (const log of verificationLogs) {
    const bucket = logsMap.get(log.sessionId) ?? [];
    bucket.push(log);
    logsMap.set(log.sessionId, bucket);
  }

  return {
    sessions: sessionRows.map((row) => mapSessionRow(row, logsMap)),
    verificationLogs,
    alerts: alertRows.map(mapAlertRow),
    accounts: accountRows.map((row) => ({
      id: String(row.id),
      username: String(row.username ?? ''),
      fullName: String(row.full_name),
      email: String(row.email),
      createdAt: String(row.created_at),
    })),
    newsletterSubscribers: listNewsletterSubscribers(),
    newsletterCampaigns: listNewsletterCampaigns(),
    resendConfigured: Boolean(process.env.RESEND_API_KEY && process.env.RESEND_API_KEY.trim()),
    defaultFromEmail: (process.env.RESEND_DEFAULT_FROM || '').trim(),
    settings: getAdminSettings(),
    portalConfig: getPortalConfig(),
  };
}
