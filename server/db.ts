import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type {
  AdminAccountRole,
  AdminSettings,
  AdminUserAccount,
  BioDataPayload,
  ClaimantSessionRecord,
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
  NewsletterCampaignRecord,
  NewsletterSendLogRecord,
  NewsletterSubscriberRecord,
  PortalConfig,
  RegisteredAccountRecord,
  RejectedImportRow,
  ResendQuotaStatus,
  SessionStatus,
  SignInMethod,
  SubscriberCountsSummary,
  SubscriberStatus,
  SubscriberTagCount,
  VerificationLogRecord,
  VisitorAlertRecord,
} from '../src/types/portal.ts';
import {
  buildMultiProviderQuotaStatus,
  createDefaultMailerRoutingPolicy,
  type EmailProviderConfigMap,
  getConfiguredEmailProviders,
  hasAnyEmailProviderConfigured,
  isEmailProviderId,
  normalizeMailerRoutingPolicy,
  parsePreferredEmailRoute,
} from '../src/utils/emailProviders.ts';
import {
  computeWavePartitionPlan,
  DEFAULT_PORTAL_CONFIG,
  normalizeWaveKey,
  sanitizePortalConfig,
  type WavePartitionStrategy,
} from '../src/utils/portalLogic.ts';
import {
  cleanEmailCandidate,
  isValidSubscriberEmail,
  normalizeTagList,
  SUPPRESSED_SUBSCRIBER_STATUSES,
} from '../src/utils/subscriberImport.ts';
import type { NormalizedEmailWebhookEvent } from '../src/utils/unsubscribeToken.ts';

const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(process.cwd(), 'data');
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

  CREATE TABLE IF NOT EXISTS admin_users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'admin', 'sender')),
    created_at TEXT NOT NULL,
    last_login_at TEXT NOT NULL DEFAULT ''
  );

  CREATE INDEX IF NOT EXISTS idx_admin_users_email ON admin_users(email);

  CREATE TABLE IF NOT EXISTS admin_password_resets (
    email TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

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
  );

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
  );

  CREATE TABLE IF NOT EXISTS email_events (
    id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    resend_message_id TEXT NOT NULL DEFAULT '',
    recipient_email TEXT NOT NULL DEFAULT '',
    bounce_type TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL DEFAULT '{}',
    occurred_at TEXT NOT NULL,
    created_at TEXT NOT NULL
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
    audience_tag TEXT NOT NULL DEFAULT '',
    recipient_count INTEGER NOT NULL DEFAULT 0,
    sent_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    provider TEXT NOT NULL DEFAULT 'resend',
    status TEXT NOT NULL DEFAULT 'sent',
    error_summary TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS newsletter_send_logs (
    id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL,
    subscriber_id TEXT NOT NULL DEFAULT '',
    recipient_email TEXT NOT NULL,
    resend_message_id TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'sent',
    sent_at TEXT NOT NULL
  );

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
    interval_minutes INTEGER NOT NULL DEFAULT 60,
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
  );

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
  );

  CREATE INDEX IF NOT EXISTS idx_drip_queue_drip_status ON drip_queue_items (drip_id, status);

  CREATE TABLE IF NOT EXISTS email_waves (
    id TEXT PRIMARY KEY,
    wave_key TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    wave_order INTEGER NOT NULL DEFAULT 1,
    target_size INTEGER NOT NULL DEFAULT 50,
    recommended_interval_minutes INTEGER NOT NULL DEFAULT 45,
    status TEXT NOT NULL DEFAULT 'ready',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS email_blacklist (
    id TEXT PRIMARY KEY,
    pattern TEXT NOT NULL UNIQUE,
    match_type TEXT NOT NULL DEFAULT 'email',
    reason TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'Admin Blacklist',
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
ensureColumn('newsletter_subscribers', 'source', "TEXT NOT NULL DEFAULT 'Admin Opt-In Import'");
ensureColumn('newsletter_subscribers', 'tags', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('newsletter_subscribers', 'verification_token', "TEXT NOT NULL DEFAULT ''");
ensureColumn('newsletter_subscribers', 'verified_at', "TEXT NOT NULL DEFAULT ''");
ensureColumn('newsletter_subscribers', 'subscribed_at', "TEXT NOT NULL DEFAULT ''");
ensureColumn('newsletter_subscribers', 'unsubscribed_at', "TEXT NOT NULL DEFAULT ''");
ensureColumn('newsletter_subscribers', 'unsubscribe_reason', "TEXT NOT NULL DEFAULT ''");
ensureColumn('newsletter_subscribers', 'last_sent_at', "TEXT NOT NULL DEFAULT ''");
ensureColumn('newsletter_subscribers', 'send_count', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('newsletter_subscribers', 'bounce_count', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('newsletter_campaigns', 'audience_tag', "TEXT NOT NULL DEFAULT ''");
ensureColumn('newsletter_send_logs', 'wave_tag', "TEXT NOT NULL DEFAULT ''");
ensureColumn('newsletter_send_logs', 'provider', "TEXT NOT NULL DEFAULT 'resend'");
ensureColumn('drip_queue_items', 'wave_key', "TEXT NOT NULL DEFAULT ''");
ensureColumn('drip_campaigns', 'provider_route', "TEXT NOT NULL DEFAULT 'auto'");

function initDefaultSettings(): void {
  const defaults: Record<string, string> = {
    alertEmail: process.env.ADMIN_ALERT_EMAIL || 'alerts@loveportal.org',
    webhookUrl: process.env.ADMIN_ALERT_WEBHOOK_URL || '',
    externalDbApiKey: process.env.EXTERNAL_DB_API_KEY || '',
    emailAlertsEnabled: 'false',
    soundAlertsEnabled: 'true',
    portalBrandName: DEFAULT_PORTAL_CONFIG.brandName,
    portalSubtitle: DEFAULT_PORTAL_CONFIG.portalSubtitle,
    portalFooterTagline: DEFAULT_PORTAL_CONFIG.footerTagline,
    portalOrgName: DEFAULT_PORTAL_CONFIG.orgName,
    portalPrimaryColor: DEFAULT_PORTAL_CONFIG.primaryColor,
    portalContactPlaceholder: DEFAULT_PORTAL_CONFIG.contactPlaceholder,
    portalShowDemoCodeHint: String(DEFAULT_PORTAL_CONFIG.showDemoCodeHint),
    portalShowAdminLinkInMenu: String(DEFAULT_PORTAL_CONFIG.showAdminLinkInMenu),
    adminAccessCodeHash: '',
    adminTokenVersion: '1',
  };

  const insertStmt = db.prepare(
    'INSERT OR IGNORE INTO admin_settings (key, value) VALUES (?, ?)'
  );
  for (const [k, v] of Object.entries(defaults)) {
    insertStmt.run(k, v);
  }

  // Migrate legacy LOVE / LOVEID / LOVE ID persisted branding defaults to Utah / UtahID
  db.prepare(
    "UPDATE admin_settings SET value = 'Utah' WHERE key = 'portalBrandName' AND UPPER(TRIM(value)) IN ('LOVE', 'LOVEID', 'LOVE ID')"
  ).run();
  db.prepare(
    "UPDATE admin_settings SET value = 'Utah Organization' WHERE key = 'portalOrgName' AND UPPER(TRIM(value)) = 'LOVE ORGANIZATION'"
  ).run();
  db.prepare(
    "UPDATE admin_settings SET value = 'Username or name@utah.gov' WHERE key = 'portalContactPlaceholder' AND LOWER(TRIM(value)) = 'username or name@loveportal.org'"
  ).run();
}

initDefaultSettings();

export function getAdminAuthMeta(): { codeHash: string; tokenVersion: number } {
  const rows = db
    .prepare("SELECT key, value FROM admin_settings WHERE key IN ('adminAccessCodeHash', 'adminTokenVersion')")
    .all() as Array<{ key: string; value: string }>;
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const parsedVersion = Number(map.get('adminTokenVersion') || '1');
  return {
    codeHash: (map.get('adminAccessCodeHash') || '').trim(),
    tokenVersion: Number.isFinite(parsedVersion) && parsedVersion >= 1 ? parsedVersion : 1,
  };
}

export function claimInitialAdminAccessCodeHash(codeHash: string): boolean {
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db
      .prepare("SELECT value FROM admin_settings WHERE key = 'adminAccessCodeHash'")
      .get() as { value?: string } | undefined;
    if (existing && existing.value && existing.value.trim().length > 0) {
      db.exec('ROLLBACK');
      return false;
    }
    db.prepare(
      "INSERT INTO admin_settings (key, value) VALUES ('adminAccessCodeHash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run(codeHash);
    db.prepare(
      "INSERT OR IGNORE INTO admin_settings (key, value) VALUES ('adminTokenVersion', '1')"
    ).run();
    db.exec('COMMIT');
    return true;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function updateAdminAccessCodeHash(codeHash: string): number {
  db.exec('BEGIN IMMEDIATE');
  try {
    const verRow = db
      .prepare("SELECT value FROM admin_settings WHERE key = 'adminTokenVersion'")
      .get() as { value?: string } | undefined;
    const nextVersion = (Number(verRow?.value || '1') || 1) + 1;
    db.prepare(
      "INSERT INTO admin_settings (key, value) VALUES ('adminAccessCodeHash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run(codeHash);
    db.prepare(
      "INSERT INTO admin_settings (key, value) VALUES ('adminTokenVersion', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run(String(nextVersion));
    db.exec('COMMIT');
    return nextVersion;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function bumpAdminTokenVersion(): number {
  db.exec('BEGIN IMMEDIATE');
  try {
    const verRow = db
      .prepare("SELECT value FROM admin_settings WHERE key = 'adminTokenVersion'")
      .get() as { value?: string } | undefined;
    const nextVersion = (Number(verRow?.value || '1') || 1) + 1;
    db.prepare(
      "INSERT INTO admin_settings (key, value) VALUES ('adminTokenVersion', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run(String(nextVersion));
    db.exec('COMMIT');
    return nextVersion;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function mapAdminUserRow(row: Record<string, unknown>): AdminUserAccount {
  const roleRaw = String(row.role || 'admin');
  const role: AdminAccountRole =
    roleRaw === 'owner' ? 'owner' : roleRaw === 'sender' ? 'sender' : 'admin';
  const lastLogin = String(row.last_login_at || '').trim();
  return {
    id: String(row.id),
    email: String(row.email),
    fullName: String(row.full_name || ''),
    role,
    createdAt: String(row.created_at),
    lastLoginAt: lastLogin || undefined,
  };
}

export function countAdminUsers(): number {
  const row = db.prepare('SELECT COUNT(*) as c FROM admin_users').get() as { c?: number } | undefined;
  return Number(row?.c || 0);
}

export function listAdminUsers(): AdminUserAccount[] {
  const rows = db
    .prepare(
      'SELECT id, email, full_name, role, created_at, last_login_at FROM admin_users ORDER BY created_at ASC'
    )
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapAdminUserRow);
}

export function findAdminUserByEmail(
  email: string
): (AdminUserAccount & { passwordHash: string }) | null {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;
  const row = db
    .prepare(
      'SELECT id, email, full_name, password_hash, role, created_at, last_login_at FROM admin_users WHERE email = ?'
    )
    .get(normalized) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    ...mapAdminUserRow(row),
    passwordHash: String(row.password_hash || ''),
  };
}

export function findAdminUserById(
  id: string
): (AdminUserAccount & { passwordHash: string }) | null {
  const row = db
    .prepare(
      'SELECT id, email, full_name, password_hash, role, created_at, last_login_at FROM admin_users WHERE id = ?'
    )
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    ...mapAdminUserRow(row),
    passwordHash: String(row.password_hash || ''),
  };
}

export function claimInitialAdminUser(input: {
  email: string;
  fullName: string;
  passwordHash: string;
}): AdminUserAccount | null {
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare('SELECT COUNT(*) as c FROM admin_users').get() as
      | { c?: number }
      | undefined;
    if (Number(existing?.c || 0) > 0) {
      db.exec('ROLLBACK');
      return null;
    }
    const id = `ADM-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const now = new Date().toISOString();
    const email = input.email.trim().toLowerCase();
    const fullName = input.fullName.trim().slice(0, 80);
    db.prepare(
      `INSERT INTO admin_users (id, email, full_name, password_hash, role, created_at, last_login_at)
       VALUES (?, ?, ?, ?, 'owner', ?, ?)`
    ).run(id, email, fullName, input.passwordHash, now, now);
    db.prepare("INSERT OR IGNORE INTO admin_settings (key, value) VALUES ('adminTokenVersion', '1')").run();
    db.exec('COMMIT');
    return {
      id,
      email,
      fullName,
      role: 'owner',
      createdAt: now,
      lastLoginAt: now,
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function createAdminUser(input: {
  email: string;
  fullName: string;
  passwordHash: string;
  role: AdminAccountRole;
}): { user?: AdminUserAccount; error?: string } {
  const email = input.email.trim().toLowerCase();
  const existing = db.prepare('SELECT id FROM admin_users WHERE email = ?').get(email);
  if (existing) {
    return { error: 'An account with this email already exists.' };
  }
  const id = `ADM-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  const fullName = input.fullName.trim().slice(0, 80);
  const role: AdminAccountRole =
    input.role === 'owner' ? 'owner' : input.role === 'sender' ? 'sender' : 'admin';
  db.prepare(
    `INSERT INTO admin_users (id, email, full_name, password_hash, role, created_at, last_login_at)
     VALUES (?, ?, ?, ?, ?, ?, '')`
  ).run(id, email, fullName, input.passwordHash, role, now);
  return {
    user: {
      id,
      email,
      fullName,
      role,
      createdAt: now,
    },
  };
}

export function touchAdminUserLastLogin(id: string): void {
  db.prepare('UPDATE admin_users SET last_login_at = ? WHERE id = ?').run(
    new Date().toISOString(),
    id
  );
}

export function updateAdminUserPassword(id: string, passwordHash: string): number {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE admin_users SET password_hash = ? WHERE id = ?').run(passwordHash, id);
    const verRow = db
      .prepare("SELECT value FROM admin_settings WHERE key = 'adminTokenVersion'")
      .get() as { value?: string } | undefined;
    const nextVersion = (Number(verRow?.value || '1') || 1) + 1;
    db.prepare(
      "INSERT INTO admin_settings (key, value) VALUES ('adminTokenVersion', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run(String(nextVersion));
    db.exec('COMMIT');
    return nextVersion;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function deleteAdminUser(id: string): { deleted: boolean; error?: string } {
  const target = db.prepare('SELECT id, role FROM admin_users WHERE id = ?').get(id) as
    | { id: string; role: string }
    | undefined;
  if (!target) {
    return { deleted: false, error: 'Account not found.' };
  }
  if (target.role === 'owner') {
    const owners = db
      .prepare("SELECT COUNT(*) as c FROM admin_users WHERE role = 'owner'")
      .get() as { c?: number } | undefined;
    if (Number(owners?.c || 0) <= 1) {
      return { deleted: false, error: 'Cannot delete the last owner account.' };
    }
  }
  db.prepare('DELETE FROM admin_users WHERE id = ?').run(id);
  return { deleted: true };
}

export interface AdminPasswordResetRow {
  email: string;
  codeHash: string;
  expiresAt: string;
  attempts: number;
  createdAt: string;
}

export function upsertAdminPasswordReset(
  email: string,
  codeHash: string,
  expiresAt: string
): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO admin_password_resets (email, code_hash, expires_at, attempts, created_at)
     VALUES (?, ?, ?, 0, ?)
     ON CONFLICT(email) DO UPDATE SET
       code_hash = excluded.code_hash,
       expires_at = excluded.expires_at,
       attempts = 0,
       created_at = excluded.created_at`
  ).run(email.trim().toLowerCase(), codeHash, expiresAt, now);
}

export function getAdminPasswordReset(email: string): AdminPasswordResetRow | null {
  const row = db
    .prepare(
      'SELECT email, code_hash, expires_at, attempts, created_at FROM admin_password_resets WHERE email = ?'
    )
    .get(email.trim().toLowerCase()) as
    | {
        email: string;
        code_hash: string;
        expires_at: string;
        attempts: number;
        created_at: string;
      }
    | undefined;
  if (!row) return null;
  return {
    email: row.email,
    codeHash: row.code_hash,
    expiresAt: row.expires_at,
    attempts: Number(row.attempts || 0),
    createdAt: row.created_at,
  };
}

export function incrementAdminPasswordResetAttempts(email: string): number {
  const clean = email.trim().toLowerCase();
  db.prepare('UPDATE admin_password_resets SET attempts = attempts + 1 WHERE email = ?').run(clean);
  const row = db
    .prepare('SELECT attempts FROM admin_password_resets WHERE email = ?')
    .get(clean) as { attempts?: number } | undefined;
  return Number(row?.attempts || 0);
}

export function deleteAdminPasswordReset(email: string): void {
  db.prepare('DELETE FROM admin_password_resets WHERE email = ?').run(email.trim().toLowerCase());
}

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
    emailAlertsEnabled: map.get('emailAlertsEnabled') === 'true',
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

export function getMailerRoutingPolicy(): MailerRoutingPolicy {
  try {
    const row = db
      .prepare("SELECT value FROM admin_settings WHERE key = 'mailerRoutingPolicy' LIMIT 1")
      .get() as { value?: string } | undefined;
    if (row?.value) {
      return normalizeMailerRoutingPolicy(JSON.parse(row.value));
    }
  } catch {
    // Fall back safely to defaults
  }
  return createDefaultMailerRoutingPolicy();
}

export function saveMailerRoutingPolicy(raw: unknown): MailerRoutingPolicy {
  const normalized = normalizeMailerRoutingPolicy(raw);
  const next: MailerRoutingPolicy = {
    ...normalized,
    updatedAt: new Date().toISOString(),
  };
  db.prepare(
    "INSERT INTO admin_settings (key, value) VALUES ('mailerRoutingPolicy', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(JSON.stringify(next));
  return next;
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

function normalizeSubscriberStatus(raw: unknown): SubscriberStatus {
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

function parseTagsJson(raw: unknown): string[] {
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

function mapSubscriberRow(row: Record<string, unknown>): NewsletterSubscriberRecord {
  const status = normalizeSubscriberStatus(row.status);
  const sourceVal = String(row.source ?? '').trim() || String(row.consent_source ?? 'Admin Opt-In Import');
  const createdAt = String(row.created_at);
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name ?? ''),
    status,
    consentSource: sourceVal,
    source: sourceVal,
    tags: parseTagsJson(row.tags),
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

function mapCampaignRow(row: Record<string, unknown>): NewsletterCampaignRecord {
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

export function getSubscriberAggregates(): {
  counts: SubscriberCountsSummary;
  tagCounts: SubscriberTagCount[];
} {
  const statusRows = db
    .prepare('SELECT status, COUNT(*) AS cnt FROM newsletter_subscribers GROUP BY status')
    .all() as Array<{ status: string; cnt: number }>;

  const tagRows = db
    .prepare(
      `SELECT j.value AS tag,
              COUNT(*) AS total,
              SUM(CASE WHEN ns.status = 'subscribed' THEN 1 ELSE 0 END) AS subscribed
       FROM newsletter_subscribers ns, json_each(ns.tags) j
       WHERE json_valid(ns.tags) = 1
       GROUP BY j.value
       ORDER BY total DESC
       LIMIT 200`
    )
    .all() as Array<{ tag: string; total: number; subscribed: number }>;

  const counts: SubscriberCountsSummary = {
    total: 0,
    subscribed: 0,
    pending: 0,
    unsubscribed: 0,
    bounced: 0,
    complained: 0,
  };

  for (const r of statusRows) {
    const cnt = Number(r.cnt ?? 0);
    const st = normalizeSubscriberStatus(r.status);
    counts.total += cnt;
    counts[st] += cnt;
  }

  const tagCounts: SubscriberTagCount[] = tagRows
    .map((r) => ({
      tag: String(r.tag ?? '').trim(),
      total: Number(r.total ?? 0),
      subscribed: Number(r.subscribed ?? 0),
    }))
    .filter((t) => Boolean(t.tag));

  return { counts, tagCounts };
}

export function getProcessEmailProviderConfig(): EmailProviderConfigMap {
  return {
    resendApiKey: process.env.RESEND_API_KEY,
    brevoApiKey: process.env.BREVO_API_KEY,
    elasticemailApiKey: process.env.ELASTICEMAIL_API_KEY,
    elasticemailFromEmail: process.env.ELASTICEMAIL_FROM_EMAIL,
    mailersendApiKey: process.env.MAILERSEND_API_KEY,
    mailtrapApiKey: process.env.MAILTRAP_API_KEY,
    mailgunApiKey: process.env.MAILGUN_API_KEY,
    mailgunDomain: process.env.MAILGUN_DOMAIN,
    mailgunRegion: process.env.MAILGUN_REGION,
  };
}

export function getResendUsage24h(): ResendQuotaStatus {
  const cutoffIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const providerRows = db
    .prepare(
      `SELECT LOWER(COALESCE(NULLIF(provider, ''), 'resend')) AS provider, COUNT(*) AS cnt
       FROM newsletter_send_logs
       WHERE sent_at >= ? AND status IN ('sent', 'delivered')
       GROUP BY LOWER(COALESCE(NULLIF(provider, ''), 'resend'))`
    )
    .all(cutoffIso) as Array<{ provider?: string; cnt?: number }>;
  const alertRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM visitor_alerts
       WHERE email_alert_sent = 1 AND created_at >= ?`
    )
    .get(cutoffIso) as { cnt?: number } | undefined;

  const countsByProvider: Partial<Record<EmailProviderId, number>> = {};
  for (const row of providerRows) {
    const prov = String(row.provider ?? 'resend').toLowerCase();
    if (isEmailProviderId(prov)) {
      countsByProvider[prov] = (countsByProvider[prov] ?? 0) + Number(row.cnt ?? 0);
    } else if (prov === 'mailjet') {
      // Keep legacy Mailjet logs out of active provider caps after Mailjet removal
      continue;
    } else {
      countsByProvider.resend = (countsByProvider.resend ?? 0) + Number(row.cnt ?? 0);
    }
  }

  return buildMultiProviderQuotaStatus(
    countsByProvider,
    Number(alertRow?.cnt ?? 0),
    getProcessEmailProviderConfig()
  );
}

export function resetNewsletterAudienceAndWaves(): {
  deletedCounts: {
    subscribers: number;
    waves: number;
    campaigns: number;
    sendLogs: number;
    dripCampaigns: number;
    dripQueueItems: number;
  };
} {
  const countTable = (table: string): number => {
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  };
  const deletedCounts = {
    subscribers: countTable('newsletter_subscribers'),
    waves: countTable('email_waves'),
    campaigns: countTable('newsletter_campaigns'),
    sendLogs: countTable('newsletter_send_logs'),
    dripCampaigns: countTable('drip_campaigns'),
    dripQueueItems: countTable('drip_queue_items'),
  };
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DELETE FROM newsletter_send_logs');
    db.exec('DELETE FROM drip_queue_items');
    db.exec('DELETE FROM drip_campaigns');
    db.exec('DELETE FROM newsletter_campaigns');
    db.exec('DELETE FROM email_waves');
    db.exec('DELETE FROM newsletter_subscribers');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { deletedCounts };
}

export function listNewsletterSubscribersPaginated(
  limit = 500,
  offset = 0,
  filters?: { search?: string; status?: string; tag?: string }
): {
  subscribers: NewsletterSubscriberRecord[];
  total: number;
  subscribed: number;
  filteredTotal: number;
  limit: number;
  offset: number;
} {
  const safeLimit = Math.min(500, Math.max(1, Math.floor(limit || 500)));
  const safeOffset = Math.max(0, Math.floor(offset || 0));

  const conditions: string[] = [];
  const binds: (string | number)[] = [];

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
    conditions.push('json_valid(tags) = 1 AND EXISTS (SELECT 1 FROM json_each(tags) WHERE value = ?)');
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

  const rows = db
    .prepare(`SELECT * FROM newsletter_subscribers ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(...binds, safeLimit, safeOffset) as Array<Record<string, unknown>>;

  const agg = getSubscriberAggregates();
  const filteredRow = hasFilters
    ? (db
        .prepare(`SELECT COUNT(*) AS cnt FROM newsletter_subscribers ${whereSql}`)
        .get(...binds) as { cnt?: number } | undefined)
    : undefined;

  return {
    subscribers: rows.map(mapSubscriberRow),
    total: agg.counts.total,
    subscribed: agg.counts.subscribed,
    filteredTotal: hasFilters ? Number(filteredRow?.cnt ?? 0) : agg.counts.total,
    limit: safeLimit,
    offset: safeOffset,
  };
}

export function listNewsletterSubscribers(limit = 500): NewsletterSubscriberRecord[] {
  const safeLimit = Math.min(500, Math.max(1, Math.floor(limit || 500)));
  const rows = db
    .prepare('SELECT * FROM newsletter_subscribers ORDER BY created_at DESC LIMIT ?')
    .all(safeLimit) as Array<Record<string, unknown>>;
  return rows.map(mapSubscriberRow);
}

/**
 * Enforces hard suppression at query time: only rows strictly with status = 'subscribed'
 * (never unsubscribed, bounced, complained, or pending) are eligible to receive emails.
 */
export function listActiveSendableSubscribers(
  audienceTag = '',
  onlyIds?: string[]
): NewsletterSubscriberRecord[] {
  const cleanTag = audienceTag.trim().toLowerCase();
  if (onlyIds && onlyIds.length > 0) {
    const placeholders = onlyIds.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT * FROM newsletter_subscribers
         WHERE status = 'subscribed'
           AND status NOT IN ('unsubscribed', 'bounced', 'complained', 'pending')
           AND id IN (${placeholders})
         ORDER BY created_at ASC`
      )
      .all(...onlyIds) as Array<Record<string, unknown>>;
    const mapped = rows.map(mapSubscriberRow);
    return cleanTag ? mapped.filter((s) => s.tags.includes(cleanTag)) : mapped;
  }

  const rows = db
    .prepare(
      `SELECT * FROM newsletter_subscribers
       WHERE status = 'subscribed'
         AND status NOT IN ('unsubscribed', 'bounced', 'complained', 'pending')
       ORDER BY created_at ASC`
    )
    .all() as Array<Record<string, unknown>>;
  const mapped = rows.map(mapSubscriberRow);
  return cleanTag ? mapped.filter((s) => s.tags.includes(cleanTag)) : mapped;
}

export function listNewsletterCampaigns(): NewsletterCampaignRecord[] {
  const rows = db
    .prepare('SELECT * FROM newsletter_campaigns ORDER BY created_at DESC LIMIT 100')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapCampaignRow);
}

export function listNewsletterSendLogs(limit = 300): NewsletterSendLogRecord[] {
  const rows = db
    .prepare('SELECT * FROM newsletter_send_logs ORDER BY sent_at DESC LIMIT ?')
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    campaignId: String(r.campaign_id),
    subscriberId: String(r.subscriber_id ?? ''),
    recipientEmail: String(r.recipient_email),
    resendMessageId: String(r.resend_message_id ?? ''),
    provider: String(r.provider ?? 'resend'),
    waveTag: String(r.wave_tag ?? ''),
    status: String(r.status ?? 'sent') as NewsletterSendLogRecord['status'],
    sentAt: String(r.sent_at),
  }));
}

export function importSubscribersTransactional(
  entries: Array<{ email: string; name?: string; tags?: string[] | string }>,
  sourceLabel = 'Admin Import',
  batchTags: string[] = []
): {
  added: number;
  skippedDuplicate: number;
  skippedSuppressed: number;
  rejectedInvalid: number;
  rejectedRows: RejectedImportRow[];
  subscribers: NewsletterSubscriberRecord[];
} {
  const now = new Date().toISOString();
  const safeSource = sourceLabel.trim().slice(0, 120) || 'Admin Import';
  const normalizedBatchTags = normalizeTagList(batchTags);

  const checkStmt = db.prepare('SELECT id, status FROM newsletter_subscribers WHERE email = ?');
  const insertStmt = db.prepare(
    `INSERT INTO newsletter_subscribers
       (id, email, name, status, consent_source, source, tags, subscribed_at, unsubscribed_at, unsubscribe_reason, last_sent_at, send_count, unsubscribe_token, created_at, updated_at)
     VALUES (?, ?, ?, 'subscribed', ?, ?, ?, ?, '', '', '', 0, ?, ?, ?)`
  );

  let added = 0;
  let skippedDuplicate = 0;
  let skippedSuppressed = 0;
  let rejectedInvalid = 0;
  const rejectedRows: RejectedImportRow[] = [];
  const seenInBatch = new Set<string>();

  db.exec('BEGIN IMMEDIATE');
  try {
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

      const existing = checkStmt.get(email) as { id: string; status: string } | undefined;
      if (existing) {
        const existingStatus = normalizeSubscriberStatus(existing.status);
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
      const id = `sub_${crypto.randomUUID().slice(0, 12)}`;
      const token = crypto.randomBytes(18).toString('hex');
      insertStmt.run(
        id,
        email,
        name,
        safeSource,
        safeSource,
        JSON.stringify(rowTags),
        now,
        token,
        now,
        now
      );
      added += 1;
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    added,
    skippedDuplicate,
    skippedSuppressed,
    rejectedInvalid,
    rejectedRows,
    subscribers: listNewsletterSubscribers(),
  };
}

export function addNewsletterSubscribers(
  entries: Array<{ email: string; name?: string }>,
  consentSource = 'Admin Opt-In Import'
): {
  added: number;
  skipped: number;
  subscribers: NewsletterSubscriberRecord[];
} {
  const res = importSubscribersTransactional(entries, consentSource, []);
  return {
    added: res.added,
    skipped: res.skippedDuplicate + res.skippedSuppressed,
    subscribers: res.subscribers,
  };
}

export function getSubscriberByIdAndEmail(
  id: string,
  email: string
): NewsletterSubscriberRecord | null {
  const cleanEmail = email.trim().toLowerCase();
  const row =
    (db
      .prepare('SELECT * FROM newsletter_subscribers WHERE id = ? AND email = ?')
      .get(id.trim(), cleanEmail) as Record<string, unknown> | undefined) ??
    (db
      .prepare('SELECT * FROM newsletter_subscribers WHERE email = ?')
      .get(cleanEmail) as Record<string, unknown> | undefined);
  return row ? mapSubscriberRow(row) : null;
}

export function updateNewsletterSubscriberStatus(
  id: string,
  status: SubscriberStatus,
  reason = ''
): NewsletterSubscriberRecord | null {
  const now = new Date().toISOString();
  const cleanReason = reason.trim().slice(0, 240);
  const result =
    status === 'unsubscribed'
      ? db
          .prepare(
            `UPDATE newsletter_subscribers
             SET status = 'unsubscribed',
                 unsubscribed_at = CASE WHEN unsubscribed_at = '' THEN ? ELSE unsubscribed_at END,
                 unsubscribe_reason = CASE WHEN ? != '' THEN ? ELSE unsubscribe_reason END,
                 updated_at = ?
             WHERE id = ?`
          )
          .run(now, cleanReason, cleanReason, now, id)
      : status === 'subscribed'
      ? db
          .prepare(
            `UPDATE newsletter_subscribers
             SET status = 'subscribed',
                 subscribed_at = CASE WHEN subscribed_at = '' THEN ? ELSE subscribed_at END,
                 unsubscribed_at = '',
                 unsubscribe_reason = '',
                 updated_at = ?
             WHERE id = ?`
          )
          .run(now, now, id)
      : db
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
  const row = db
    .prepare('SELECT * FROM newsletter_subscribers WHERE unsubscribe_token = ?')
    .get(cleanToken) as Record<string, unknown> | undefined;
  if (!row) return null;
  return updateNewsletterSubscriberStatus(String(row.id), 'unsubscribed');
}

export function deleteNewsletterSubscriber(id: string): boolean {
  const result = db.prepare('DELETE FROM newsletter_subscribers WHERE id = ?').run(id);
  return result.changes > 0;
}

export function getNewsletterCampaignById(campaignId: string): NewsletterCampaignRecord | null {
  const row = db
    .prepare('SELECT * FROM newsletter_campaigns WHERE id = ?')
    .get(campaignId) as Record<string, unknown> | undefined;
  return row ? mapCampaignRow(row) : null;
}

export function recordNewsletterCampaign(input: {
  id?: string;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  subject: string;
  previewText: string;
  bodyText: string;
  physicalAddress: string;
  audienceTag?: string;
  recipientCount: number;
  sentCount: number;
  failedCount: number;
  provider?: string;
  status: NewsletterCampaignRecord['status'];
  errorSummary: string;
}): NewsletterCampaignRecord {
  const id = input.id || `cmp_${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO newsletter_campaigns (id, from_name, from_email, reply_to, subject, preview_text, body_text, physical_address, audience_tag, recipient_count, sent_count, failed_count, provider, status, error_summary, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.fromName,
    input.fromEmail,
    input.replyTo,
    input.subject,
    input.previewText,
    input.bodyText,
    input.physicalAddress,
    input.audienceTag ?? '',
    input.recipientCount,
    input.sentCount,
    input.failedCount,
    input.provider || 'resend',
    input.status,
    input.errorSummary,
    now
  );

  const row = db
    .prepare('SELECT * FROM newsletter_campaigns WHERE id = ?')
    .get(id) as Record<string, unknown>;
  return mapCampaignRow(row);
}

export function updateNewsletterCampaignProgress(
  campaignId: string,
  sentDelta: number,
  failedDelta: number,
  status: NewsletterCampaignRecord['status'],
  errorAppend = '',
  provider?: string
): NewsletterCampaignRecord | null {
  const existing = db
    .prepare('SELECT * FROM newsletter_campaigns WHERE id = ?')
    .get(campaignId) as Record<string, unknown> | undefined;
  if (!existing) return null;

  const nextErr = [String(existing.error_summary ?? ''), errorAppend]
    .filter(Boolean)
    .join('; ')
    .slice(0, 300);
  const prevProv = String(existing.provider ?? '');
  const nextProv =
    provider && prevProv && prevProv !== provider && prevProv !== 'multi'
      ? 'multi'
      : provider || prevProv || 'resend';

  db.prepare(
    `UPDATE newsletter_campaigns
     SET sent_count = sent_count + ?,
         failed_count = failed_count + ?,
         provider = ?,
         status = ?,
         error_summary = ?
     WHERE id = ?`
  ).run(sentDelta, failedDelta, nextProv, status, nextErr, campaignId);

  const row = db
    .prepare('SELECT * FROM newsletter_campaigns WHERE id = ?')
    .get(campaignId) as Record<string, unknown>;
  return mapCampaignRow(row);
}

export function recordSendLogsAndStats(
  logs: Array<{
    campaignId: string;
    subscriberId: string;
    recipientEmail: string;
    resendMessageId: string;
    provider?: string;
    waveTag?: string;
    status: NewsletterSendLogRecord['status'];
  }>
): void {
  if (logs.length === 0) return;
  const now = new Date().toISOString();
  const insertLog = db.prepare(
    `INSERT INTO newsletter_send_logs (id, campaign_id, subscriber_id, recipient_email, resend_message_id, provider, wave_tag, status, sent_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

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

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const item of logs) {
      const logId = `slog_${crypto.randomUUID().slice(0, 12)}`;
      insertLog.run(
        logId,
        item.campaignId,
        item.subscriberId,
        item.recipientEmail.trim().toLowerCase(),
        item.resendMessageId,
        String(item.provider ?? 'resend').trim().toLowerCase().slice(0, 24) || 'resend',
        String(item.waveTag ?? '').trim().slice(0, 64),
        item.status,
        now
      );
    }
    const UPDATE_CHUNK = 80;
    for (let i = 0; i < sentSubscriberIds.length; i += UPDATE_CHUNK) {
      const slice = sentSubscriberIds.slice(i, i + UPDATE_CHUNK);
      const placeholders = slice.map(() => '?').join(', ');
      db.prepare(
        `UPDATE newsletter_subscribers
         SET last_sent_at = ?, send_count = send_count + 1, updated_at = ?
         WHERE id IN (${placeholders})`
      ).run(now, now, ...slice);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function applyResendWebhookEvent(input: {
  eventType: string;
  recipientEmails: string[];
  resendMessageId?: string;
  bounceType?: string;
  occurredAt?: string;
  rawPayload?: string;
}): { updatedCount: number; action: string } {
  const now = input.occurredAt || new Date().toISOString();
  const receivedAt = new Date().toISOString();
  const cleanEmails = input.recipientEmails
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes('@'));

  db.prepare(
    `INSERT INTO email_events (id, event_type, resend_message_id, recipient_email, bounce_type, payload_json, occurred_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `evt_${crypto.randomUUID().slice(0, 12)}`,
    input.eventType || 'unknown',
    input.resendMessageId || '',
    cleanEmails.join(',').slice(0, 320),
    (input.bounceType || '').slice(0, 64),
    (input.rawPayload || '{}').slice(0, 8000),
    now,
    receivedAt
  );

  let updatedCount = 0;
  let action = 'ignored_unknown_event';

  if (input.eventType === 'email.complained') {
    action = 'suppressed_complained';
    for (const email of cleanEmails) {
      const res = db
        .prepare("UPDATE newsletter_subscribers SET status = 'complained', updated_at = ? WHERE email = ?")
        .run(now, email);
      db.prepare("UPDATE subscribers SET status = 'complained', updated_at = ? WHERE email = ?").run(now, email);
      updatedCount += Number(res.changes ?? 0);
    }
    if (input.resendMessageId) {
      db.prepare("UPDATE newsletter_send_logs SET status = 'complained' WHERE resend_message_id = ?").run(
        input.resendMessageId
      );
    }
  } else if (input.eventType === 'email.bounced') {
    const isTransient = /transient|soft/i.test(input.bounceType ?? '');
    if (isTransient) {
      action = 'incremented_transient_bounce';
      for (const email of cleanEmails) {
        const res = db
          .prepare(
            'UPDATE newsletter_subscribers SET bounce_count = bounce_count + 1, updated_at = ? WHERE email = ?'
          )
          .run(now, email);
        db.prepare(
          'UPDATE subscribers SET bounce_count = bounce_count + 1, updated_at = ? WHERE email = ?'
        ).run(now, email);
        updatedCount += Number(res.changes ?? 0);
      }
      if (input.resendMessageId) {
        db.prepare("UPDATE newsletter_send_logs SET status = 'bounced' WHERE resend_message_id = ?").run(
          input.resendMessageId
        );
      }
    } else {
      action = 'suppressed_bounced';
      for (const email of cleanEmails) {
        const res = db
          .prepare(
            "UPDATE newsletter_subscribers SET status = 'bounced', bounce_count = bounce_count + 1, updated_at = ? WHERE email = ?"
          )
          .run(now, email);
        db.prepare(
          "UPDATE subscribers SET status = 'bounced', bounce_count = bounce_count + 1, updated_at = ? WHERE email = ?"
        ).run(now, email);
        updatedCount += Number(res.changes ?? 0);
      }
      if (input.resendMessageId) {
        db.prepare("UPDATE newsletter_send_logs SET status = 'bounced' WHERE resend_message_id = ?").run(
          input.resendMessageId
        );
      }
    }
  } else if (input.eventType === 'email.delivered') {
    action = 'recorded_delivered';
    let alreadyCountedOnSend = false;
    if (input.resendMessageId) {
      const existingLog = db
        .prepare('SELECT status FROM newsletter_send_logs WHERE resend_message_id = ? LIMIT 1')
        .get(input.resendMessageId) as { status?: string } | undefined;
      alreadyCountedOnSend = Boolean(
        existingLog && (existingLog.status === 'sent' || existingLog.status === 'delivered')
      );
    }
    const sendCountIncrement = alreadyCountedOnSend ? 0 : 1;
    for (const email of cleanEmails) {
      const res = db
        .prepare(
          'UPDATE newsletter_subscribers SET last_sent_at = ?, send_count = send_count + ?, updated_at = ? WHERE email = ?'
        )
        .run(now, sendCountIncrement, now, email);
      db.prepare(
        'UPDATE subscribers SET last_sent_at = ?, send_count = send_count + ?, updated_at = ? WHERE email = ?'
      ).run(now, sendCountIncrement, now, email);
      updatedCount += Number(res.changes ?? 0);
    }
    if (input.resendMessageId) {
      db.prepare("UPDATE newsletter_send_logs SET status = 'delivered' WHERE resend_message_id = ?").run(
        input.resendMessageId
      );
    }
  }

  return { updatedCount, action };
}

export function applyNormalizedWebhookEvents(
  events: NormalizedEmailWebhookEvent[],
  rawPayload = '{}'
): { processed: number; updatedCount: number; actions: string[] } {
  const receivedAt = new Date().toISOString();
  const actions: string[] = [];
  let updatedCount = 0;

  for (const ev of events.slice(0, 100)) {
    const cleanEmails = ev.recipientEmails;
    const messageId = ev.messageId;
    const now = ev.occurredAt || receivedAt;

    db.prepare(
      `INSERT INTO email_events (id, event_type, resend_message_id, recipient_email, bounce_type, payload_json, occurred_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `evt_${crypto.randomUUID().slice(0, 12)}`,
      `${ev.provider}:${ev.rawEventType}`,
      messageId,
      cleanEmails.join(',').slice(0, 320),
      ev.bounceType.slice(0, 64),
      rawPayload.slice(0, 8000),
      now,
      receivedAt
    );

    if (ev.normalizedType === 'email.complained') {
      actions.push('suppressed_complained');
      for (const email of cleanEmails) {
        const res = db
          .prepare("UPDATE newsletter_subscribers SET status = 'complained', updated_at = ? WHERE email = ?")
          .run(now, email);
        db.prepare("UPDATE subscribers SET status = 'complained', updated_at = ? WHERE email = ?").run(now, email);
        updatedCount += Number(res.changes ?? 0);
      }
      if (messageId) {
        db.prepare("UPDATE newsletter_send_logs SET status = 'complained' WHERE resend_message_id = ?").run(messageId);
      }
    } else if (ev.normalizedType === 'email.unsubscribed') {
      actions.push('suppressed_unsubscribed');
      for (const email of cleanEmails) {
        const res = db
          .prepare(
            "UPDATE newsletter_subscribers SET status = 'unsubscribed', unsubscribed_at = ?, updated_at = ? WHERE email = ?"
          )
          .run(now, now, email);
        db.prepare(
          "UPDATE subscribers SET status = 'unsubscribed', unsubscribed_at = ?, updated_at = ? WHERE email = ?"
        ).run(now, now, email);
        updatedCount += Number(res.changes ?? 0);
      }
    } else if (ev.normalizedType === 'email.bounced') {
      const isTransient = /transient|soft/i.test(ev.bounceType);
      actions.push(isTransient ? 'incremented_transient_bounce' : 'suppressed_bounced');
      for (const email of cleanEmails) {
        if (isTransient) {
          const res = db
            .prepare(
              'UPDATE newsletter_subscribers SET bounce_count = bounce_count + 1, updated_at = ? WHERE email = ?'
            )
            .run(now, email);
          db.prepare('UPDATE subscribers SET bounce_count = bounce_count + 1, updated_at = ? WHERE email = ?').run(
            now,
            email
          );
          updatedCount += Number(res.changes ?? 0);
        } else {
          const res = db
            .prepare(
              "UPDATE newsletter_subscribers SET status = 'bounced', bounce_count = bounce_count + 1, updated_at = ? WHERE email = ?"
            )
            .run(now, email);
          db.prepare(
            "UPDATE subscribers SET status = 'bounced', bounce_count = bounce_count + 1, updated_at = ? WHERE email = ?"
          ).run(now, email);
          updatedCount += Number(res.changes ?? 0);
        }
      }
      if (messageId) {
        db.prepare("UPDATE newsletter_send_logs SET status = 'bounced' WHERE resend_message_id = ?").run(messageId);
      }
    } else if (ev.normalizedType === 'email.delivered') {
      actions.push('recorded_delivered');
      let alreadyCountedOnSend = false;
      if (messageId) {
        const existingLog = db
          .prepare('SELECT status FROM newsletter_send_logs WHERE resend_message_id = ? LIMIT 1')
          .get(messageId) as { status?: string } | undefined;
        alreadyCountedOnSend = Boolean(
          existingLog && (existingLog.status === 'sent' || existingLog.status === 'delivered')
        );
      }
      const sendCountIncrement = alreadyCountedOnSend ? 0 : 1;
      for (const email of cleanEmails) {
        const res = db
          .prepare(
            'UPDATE newsletter_subscribers SET last_sent_at = ?, send_count = send_count + ?, updated_at = ? WHERE email = ?'
          )
          .run(now, sendCountIncrement, now, email);
        db.prepare(
          'UPDATE subscribers SET last_sent_at = ?, send_count = send_count + ?, updated_at = ? WHERE email = ?'
        ).run(now, sendCountIncrement, now, email);
        updatedCount += Number(res.changes ?? 0);
      }
      if (messageId) {
        db.prepare("UPDATE newsletter_send_logs SET status = 'delivered' WHERE resend_message_id = ?").run(messageId);
      }
    }
  }

  return {
    processed: Math.min(events.length, 100),
    updatedCount,
    actions: Array.from(new Set(actions)),
  };
}

export function listFailedRecipientsForCampaign(
  campaignId: string
): Array<{ id: string; email: string; name: string; waveTag: string }> {
  const rows = db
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
    .all(campaignId, campaignId) as Array<{ subscriber_id: string; recipient_email: string; wave_tag?: string }>;

  const candidates = rows.map((r) => ({
    id: String(r.subscriber_id),
    email: String(r.recipient_email).trim().toLowerCase(),
    waveTag: String(r.wave_tag ?? ''),
  }));

  if (candidates.length === 0) {
    const dripRows = db
      .prepare(
        `SELECT dqi.subscriber_id, dqi.email, dqi.wave_key
         FROM drip_queue_items dqi
         INNER JOIN drip_campaigns dc ON dc.id = dqi.drip_id
         WHERE dc.campaign_id = ? AND dqi.status = 'failed'
         LIMIT 200`
      )
      .all(campaignId) as Array<{ subscriber_id: string; email: string; wave_key?: string }>;
    for (const r of dripRows) {
      candidates.push({
        id: String(r.subscriber_id),
        email: String(r.email).trim().toLowerCase(),
        waveTag: String(r.wave_key ?? ''),
      });
    }
  }

  if (candidates.length === 0) return [];
  const subs = listActiveSendableSubscribers('', candidates.map((c) => c.id));
  const subById = new Map(subs.map((s) => [s.id, s]));
  return candidates
    .map((c) => {
      const sub = subById.get(c.id);
      if (!sub) return null;
      return {
        id: sub.id,
        email: sub.email,
        name: sub.name,
        waveTag: c.waveTag || (sub.tags ?? []).find((t) => t.startsWith('wave-')) || '',
      };
    })
    .filter((x): x is { id: string; email: string; name: string; waveTag: string } => Boolean(x));
}

export function applyCampaignRetryOutcome(
  campaignId: string,
  sentLogs: Array<{
    campaignId: string;
    subscriberId: string;
    recipientEmail: string;
    resendMessageId: string;
    provider?: string;
    waveTag?: string;
    status: NewsletterSendLogRecord['status'];
  }>,
  providersUsed: EmailProviderId[],
  errors: string[]
): NewsletterCampaignRecord | null {
  const existing = db
    .prepare('SELECT * FROM newsletter_campaigns WHERE id = ?')
    .get(campaignId) as Record<string, unknown> | undefined;
  if (!existing) return null;

  const succeededLogs = sentLogs.filter((l) => l.status === 'sent');
  const succeededSubIds = Array.from(
    new Set(succeededLogs.map((l) => l.subscriberId).filter(Boolean))
  );

  if (succeededSubIds.length > 0) {
    const delStmt = db.prepare(
      `DELETE FROM newsletter_send_logs WHERE campaign_id = ? AND subscriber_id = ? AND status = 'failed'`
    );
    const now = new Date().toISOString();
    const updDrip = db.prepare(
      `UPDATE drip_queue_items SET status = 'sent', error_message = '', sent_at = ?, updated_at = ?
       WHERE subscriber_id = ? AND status = 'failed'
         AND drip_id IN (SELECT id FROM drip_campaigns WHERE campaign_id = ?)`
    );
    for (const sid of succeededSubIds) {
      delStmt.run(campaignId, sid);
      updDrip.run(now, now, sid, campaignId);
    }
    recordSendLogsAndStats(succeededLogs);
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
  const nextErr =
    errors.length > 0
      ? errors.join('; ').slice(0, 300)
      : nextFailed === 0
      ? ''
      : String(existing.error_summary ?? '');

  db.prepare(
    `UPDATE newsletter_campaigns
     SET sent_count = ?, failed_count = ?, status = ?, provider = ?, error_summary = ?
     WHERE id = ?`
  ).run(nextSent, nextFailed, nextStatus, nextProv, nextErr, campaignId);

  return getNewsletterCampaignById(campaignId);
}

function mapDripCampaignRow(row: Record<string, unknown>): DripCampaignRecord {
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

export function listDripCampaigns(): DripCampaignRecord[] {
  const rows = db
    .prepare('SELECT * FROM drip_campaigns ORDER BY created_at DESC LIMIT 60')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapDripCampaignRow);
}

export function getDripCampaignById(dripId: string): DripCampaignRecord | null {
  const row = db
    .prepare('SELECT * FROM drip_campaigns WHERE id = ?')
    .get(dripId) as Record<string, unknown> | undefined;
  return row ? mapDripCampaignRow(row) : null;
}

export function createDripCampaign(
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
): DripCampaignRecord {
  const now = new Date().toISOString();
  const dripId = `drip_${crypto.randomUUID().slice(0, 12)}`;
  const campaignId = `cmp_${crypto.randomUUID().slice(0, 12)}`;
  const resolvedRoute = parsePreferredEmailRoute(input.providerRoute);
  const initialProvider = resolvedRoute === 'auto' ? 'resend' : resolvedRoute;

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      `INSERT INTO newsletter_campaigns (id, from_name, from_email, reply_to, subject, preview_text, body_text, physical_address, audience_tag, recipient_count, sent_count, failed_count, provider, status, error_summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 'sending', '', ?)`
    ).run(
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
    );

    db.prepare(
      `INSERT INTO drip_campaigns (
         id, campaign_id, from_name, from_email, reply_to, subject, preview_text, body_text,
         cta_label, cta_url, physical_address, campaign_type, audience_tag, provider_route,
         wave_size, interval_minutes, total_recipients, queued_count, sent_count, failed_count, skipped_count,
         waves_completed, status, next_run_at, last_run_at, last_error, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 'scheduled', ?, '', '', ?, ?)`
    ).run(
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
    );

    const insertItem = db.prepare(
      `INSERT INTO drip_queue_items (id, drip_id, subscriber_id, email, name, wave_key, status, error_message, sent_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', '', '', ?)`
    );
    for (const r of recipients) {
      insertItem.run(
        `dqi_${crypto.randomUUID().slice(0, 12)}`,
        dripId,
        r.id,
        r.email.trim().toLowerCase(),
        r.name.trim(),
        String(r.waveKey ?? input.audienceTag ?? '').trim().slice(0, 48),
        now
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return getDripCampaignById(dripId)!;
}

export function appendDripQueueItems(
  dripId: string,
  recipients: Array<{ id: string; email: string; name: string; waveKey?: string }>
): { queuedAdded: number; drip: DripCampaignRecord | null } {
  const existing = getDripCampaignById(dripId);
  if (!existing) {
    return { queuedAdded: 0, drip: null };
  }
  if (recipients.length === 0) {
    return { queuedAdded: 0, drip: existing };
  }

  const now = new Date().toISOString();
  let queuedAdded = 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    const checkExisting = db.prepare(
      'SELECT 1 FROM drip_queue_items WHERE drip_id = ? AND subscriber_id = ? LIMIT 1'
    );
    const insertItem = db.prepare(
      `INSERT INTO drip_queue_items (id, drip_id, subscriber_id, email, name, wave_key, status, error_message, sent_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', '', '', ?)`
    );
    for (const r of recipients) {
      if (checkExisting.get(dripId, r.id)) continue;
      insertItem.run(
        `dqi_${crypto.randomUUID().slice(0, 12)}`,
        dripId,
        r.id,
        r.email.trim().toLowerCase(),
        r.name.trim(),
        String(r.waveKey ?? existing.audienceTag ?? '').trim().slice(0, 48),
        now
      );
      queuedAdded += 1;
    }

    if (queuedAdded > 0) {
      db.prepare(
        `UPDATE drip_campaigns
         SET total_recipients = total_recipients + ?, queued_count = queued_count + ?, updated_at = ?
         WHERE id = ?`
      ).run(queuedAdded, queuedAdded, now, dripId);
      if (existing.campaignId) {
        db.prepare(
          `UPDATE newsletter_campaigns SET recipient_count = recipient_count + ? WHERE id = ?`
        ).run(queuedAdded, existing.campaignId);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { queuedAdded, drip: getDripCampaignById(dripId) };
}

export function recoverInterruptedDripWaves(): number {
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const itemsRes = db
      .prepare(
        `UPDATE drip_queue_items
         SET status = 'queued', updated_at = ?
         WHERE status = 'processing'`
      )
      .run(now);
    const dripsRes = db
      .prepare(
        `UPDATE drip_campaigns
         SET status = 'scheduled', updated_at = ?
         WHERE status = 'sending'`
      )
      .run(now);
    db.exec('COMMIT');
    return Number(itemsRes.changes ?? 0) + Number(dripsRes.changes ?? 0);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function listDueDripCampaignIds(nowIso = new Date().toISOString()): string[] {
  const rows = db
    .prepare(
      `SELECT id FROM drip_campaigns
       WHERE status = 'scheduled'
         AND queued_count > 0
         AND (next_run_at = '' OR next_run_at <= ?)
       ORDER BY created_at ASC`
    )
    .all(nowIso) as Array<{ id: string }>;
  return rows.map((r) => String(r.id));
}

export interface ClaimedDripItem {
  id: string;
  subscriberId: string;
  email: string;
  name: string;
  waveKey: string;
}

export function claimNextDripWaveItems(
  dripId: string,
  limit: number,
  allowPaused = false
): { drip: DripCampaignRecord; items: ClaimedDripItem[] } | null {
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const dripRow = db
      .prepare('SELECT * FROM drip_campaigns WHERE id = ?')
      .get(dripId) as Record<string, unknown> | undefined;
    if (!dripRow) {
      db.exec('ROLLBACK');
      return null;
    }
    const drip = mapDripCampaignRow(dripRow);
    const eligibleStatus =
      drip.status === 'scheduled' || drip.status === 'sending' || (allowPaused && drip.status === 'paused');
    if (!eligibleStatus) {
      db.exec('ROLLBACK');
      return { drip, items: [] };
    }

    const safeLimit = Math.min(1000, Math.max(1, Math.floor(limit || drip.waveSize)));
    const itemRows = db
      .prepare(
        `SELECT id, subscriber_id, email, name, wave_key
         FROM drip_queue_items
         WHERE drip_id = ? AND status = 'queued'
         ORDER BY rowid ASC
         LIMIT ?`
      )
      .all(dripId, safeLimit) as Array<Record<string, unknown>>;

    if (itemRows.length === 0) {
      db.prepare(
        `UPDATE drip_campaigns
         SET queued_count = 0,
             status = CASE WHEN status IN ('cancelled', 'paused') THEN status ELSE 'completed' END,
             next_run_at = '',
             updated_at = ?
         WHERE id = ?`
      ).run(now, dripId);
      db.exec('COMMIT');
      return { drip: getDripCampaignById(dripId)!, items: [] };
    }

    const markProcessing = db.prepare(
      `UPDATE drip_queue_items SET status = 'processing', updated_at = ? WHERE id = ?`
    );
    const claimed: ClaimedDripItem[] = [];
    for (const r of itemRows) {
      const itemId = String(r.id);
      markProcessing.run(now, itemId);
      claimed.push({
        id: itemId,
        subscriberId: String(r.subscriber_id),
        email: String(r.email),
        name: String(r.name ?? ''),
        waveKey: String(r.wave_key ?? ''),
      });
    }

    db.prepare(
      `UPDATE drip_campaigns
       SET status = 'sending', updated_at = ?
       WHERE id = ?`
    ).run(now, dripId);

    db.exec('COMMIT');
    return { drip: getDripCampaignById(dripId)!, items: claimed };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function finalizeDripWave(
  dripId: string,
  outcomes: Array<{
    itemId: string;
    status: 'sent' | 'failed' | 'skipped' | 'queued';
    errorMessage?: string;
  }>,
  nextRunAtIso: string,
  waveError = '',
  pauseForQuota = false
): DripCampaignRecord | null {
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const dripRow = db
      .prepare('SELECT * FROM drip_campaigns WHERE id = ?')
      .get(dripId) as Record<string, unknown> | undefined;
    if (!dripRow) {
      db.exec('ROLLBACK');
      return null;
    }

    const updateItem = db.prepare(
      `UPDATE drip_queue_items
       SET status = ?, error_message = ?, sent_at = CASE WHEN ? = 'sent' THEN ? ELSE sent_at END, updated_at = ?
       WHERE id = ?`
    );
    for (const o of outcomes) {
      updateItem.run(
        o.status,
        (o.errorMessage ?? '').slice(0, 240),
        o.status,
        now,
        now,
        o.itemId
      );
    }

    const countRows = db
      .prepare('SELECT status, COUNT(*) as cnt FROM drip_queue_items WHERE drip_id = ? GROUP BY status')
      .all(dripId) as Array<{ status: string; cnt: number }>;
    const counts = new Map(countRows.map((r) => [String(r.status), Number(r.cnt)]));
    const queuedCount = (counts.get('queued') ?? 0) + (counts.get('processing') ?? 0);
    const sentCount = counts.get('sent') ?? 0;
    const failedCount = counts.get('failed') ?? 0;
    const skippedCount = counts.get('skipped') ?? 0;

    const currentStatus = String(dripRow.status ?? 'sending');
    let nextStatus: DripCampaignStatus;
    if (currentStatus === 'cancelled') {
      nextStatus = 'cancelled';
    } else if (queuedCount === 0) {
      nextStatus = 'completed';
    } else if (pauseForQuota || currentStatus === 'paused') {
      nextStatus = 'paused';
    } else {
      nextStatus = 'scheduled';
    }

    db.prepare(
      `UPDATE drip_campaigns
       SET queued_count = ?,
           sent_count = ?,
           failed_count = ?,
           skipped_count = ?,
           waves_completed = waves_completed + 1,
           status = ?,
           next_run_at = ?,
           last_run_at = ?,
           last_error = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      queuedCount,
      sentCount,
      failedCount,
      skippedCount,
      nextStatus,
      nextStatus === 'scheduled' ? nextRunAtIso : '',
      now,
      waveError.slice(0, 300),
      now,
      dripId
    );

    const parentCampaignId = String(dripRow.campaign_id ?? '');
    if (parentCampaignId) {
      const parentStatus: NewsletterCampaignRecord['status'] =
        queuedCount > 0 && nextStatus !== 'cancelled'
          ? 'sending'
          : failedCount === 0 && sentCount > 0
          ? 'sent'
          : sentCount > 0
          ? 'partial'
          : 'failed';
      db.prepare(
        `UPDATE newsletter_campaigns
         SET sent_count = ?, failed_count = ?, status = ?, error_summary = ?
         WHERE id = ?`
      ).run(sentCount, failedCount, parentStatus, waveError.slice(0, 300), parentCampaignId);
    }

    db.exec('COMMIT');
    return getDripCampaignById(dripId);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function updateDripCampaignControl(
  dripId: string,
  action: 'pause' | 'resume' | 'cancel'
): DripCampaignRecord | null {
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db
      .prepare('SELECT * FROM drip_campaigns WHERE id = ?')
      .get(dripId) as Record<string, unknown> | undefined;
    if (!existing) {
      db.exec('ROLLBACK');
      return null;
    }

    if (action === 'pause') {
      db.prepare(
        `UPDATE drip_campaigns
         SET status = CASE WHEN status IN ('completed', 'cancelled') THEN status ELSE 'paused' END,
             updated_at = ?
         WHERE id = ?`
      ).run(now, dripId);
    } else if (action === 'resume') {
      const queued = Number(existing.queued_count ?? 0);
      db.prepare(
        `UPDATE drip_campaigns
         SET status = ?, next_run_at = ?, updated_at = ?
         WHERE id = ? AND status IN ('paused', 'scheduled')`
      ).run(queued > 0 ? 'scheduled' : 'completed', queued > 0 ? now : '', now, dripId);
    } else if (action === 'cancel') {
      db.prepare(
        `UPDATE drip_queue_items
         SET status = 'skipped', error_message = 'Cancelled by administrator', updated_at = ?
         WHERE drip_id = ? AND status IN ('queued', 'processing')`
      ).run(now, dripId);
      const countRows = db
        .prepare('SELECT status, COUNT(*) as cnt FROM drip_queue_items WHERE drip_id = ? GROUP BY status')
        .all(dripId) as Array<{ status: string; cnt: number }>;
      const counts = new Map(countRows.map((r) => [String(r.status), Number(r.cnt)]));
      const sentCount = counts.get('sent') ?? 0;
      const failedCount = counts.get('failed') ?? 0;
      const skippedCount = counts.get('skipped') ?? 0;
      db.prepare(
        `UPDATE drip_campaigns
         SET queued_count = 0, sent_count = ?, failed_count = ?, skipped_count = ?, status = 'cancelled', next_run_at = '', updated_at = ?
         WHERE id = ?`
      ).run(sentCount, failedCount, skippedCount, now, dripId);

      const parentId = String(existing.campaign_id ?? '');
      if (parentId) {
        const parentStatus: NewsletterCampaignRecord['status'] =
          sentCount > 0 ? (failedCount > 0 ? 'partial' : 'sent') : 'failed';
        db.prepare(
          `UPDATE newsletter_campaigns SET sent_count = ?, failed_count = ?, status = ? WHERE id = ?`
        ).run(sentCount, failedCount, parentStatus, parentId);
      }
    }

    db.exec('COMMIT');
    return getDripCampaignById(dripId);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function listDripQueueItems(dripId: string, limit = 500): DripQueueItemRecord[] {
  const rows = db
    .prepare(
      `SELECT id, drip_id, subscriber_id, email, name, wave_key, status, error_message, sent_at, updated_at
       FROM drip_queue_items
       WHERE drip_id = ?
       ORDER BY rowid ASC
       LIMIT ?`
    )
    .all(dripId, Math.min(2000, Math.max(1, limit))) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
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

export function updateDripCampaignConfig(
  dripId: string,
  config: { waveSize?: number; intervalMinutes?: number; providerRoute?: EmailDispatchRoute }
): DripCampaignRecord | null {
  const existing = getDripCampaignById(dripId);
  if (!existing) return null;
  if (existing.status === 'completed' || existing.status === 'cancelled') return existing;

  const nextWaveSize =
    config.waveSize !== undefined
      ? Math.min(1000, Math.max(1, Math.floor(Number(config.waveSize) || existing.waveSize)))
      : existing.waveSize;
  const nextInterval =
    config.intervalMinutes !== undefined
      ? Math.min(10080, Math.max(1, Math.floor(Number(config.intervalMinutes) || existing.intervalMinutes)))
      : existing.intervalMinutes;
  const nextRoute =
    config.providerRoute !== undefined
      ? parsePreferredEmailRoute(config.providerRoute)
      : parsePreferredEmailRoute(existing.providerRoute);
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE drip_campaigns
     SET wave_size = ?, interval_minutes = ?, provider_route = ?, updated_at = ?
     WHERE id = ?`
  ).run(nextWaveSize, nextInterval, nextRoute, now, dripId);

  return getDripCampaignById(dripId);
}

export function requeueFailedDripItems(
  dripId: string
): { requeuedCount: number; drip: DripCampaignRecord | null } {
  const existing = getDripCampaignById(dripId);
  if (!existing) return { requeuedCount: 0, drip: null };
  const now = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE');
  try {
    const res = db
      .prepare(
        `UPDATE drip_queue_items
         SET status = 'queued', error_message = 'Queued for retry', updated_at = ?
         WHERE drip_id = ? AND status = 'failed'`
      )
      .run(now, dripId);
    const requeuedCount = Number(res.changes ?? 0);
    if (requeuedCount > 0) {
      const countRows = db
        .prepare('SELECT status, COUNT(*) as cnt FROM drip_queue_items WHERE drip_id = ? GROUP BY status')
        .all(dripId) as Array<{ status: string; cnt: number }>;
      const counts = new Map(countRows.map((r) => [String(r.status), Number(r.cnt)]));
      const queuedCount = (counts.get('queued') ?? 0) + (counts.get('processing') ?? 0);
      const sentCount = counts.get('sent') ?? 0;
      const failedCount = counts.get('failed') ?? 0;
      const skippedCount = counts.get('skipped') ?? 0;

      db.prepare(
        `UPDATE drip_campaigns
         SET queued_count = ?, sent_count = ?, failed_count = ?, skipped_count = ?,
             status = 'scheduled', next_run_at = ?, last_error = '', updated_at = ?
         WHERE id = ?`
      ).run(queuedCount, sentCount, failedCount, skippedCount, now, now, dripId);

      if (existing.campaignId) {
        db.prepare(
          `UPDATE newsletter_campaigns SET failed_count = ?, status = 'sending' WHERE id = ?`
        ).run(failedCount, existing.campaignId);
      }
    }
    db.exec('COMMIT');
    return { requeuedCount, drip: getDripCampaignById(dripId) };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// ============================================================================
// STRUCTURED EMAIL WAVES (PERMANENT DB COHORTS)
// ============================================================================

function normalizeWaveStatus(raw: unknown): EmailWaveStatus {
  const s = String(raw ?? 'ready');
  if (s === 'scheduled' || s === 'sending' || s === 'completed' || s === 'paused') {
    return s;
  }
  return 'ready';
}

export function listEmailWaves(): EmailWaveRecord[] {
  const waveRows = db
    .prepare('SELECT * FROM email_waves ORDER BY wave_order ASC, created_at ASC')
    .all() as Array<Record<string, unknown>>;

  const tagStatsRows = db
    .prepare(
      `SELECT j.value AS tag,
              COUNT(*) AS total,
              SUM(CASE WHEN ns.status = 'subscribed' THEN 1 ELSE 0 END) AS active,
              SUM(CASE WHEN ns.status IN ('unsubscribed', 'bounced', 'complained') THEN 1 ELSE 0 END) AS suppressed,
              SUM(CASE WHEN ns.send_count > 0 THEN 1 ELSE 0 END) AS sent
       FROM newsletter_subscribers ns, json_each(ns.tags) j
       WHERE json_valid(ns.tags) = 1
       GROUP BY j.value`
    )
    .all() as Array<{
      tag: string;
      total: number;
      active: number;
      suppressed: number;
      sent: number;
    }>;

  const statsByKey = new Map<
    string,
    { total: number; active: number; sent: number; suppressed: number }
  >();
  for (const r of tagStatsRows) {
    const key = String(r.tag ?? '').trim();
    if (!key) continue;
    statsByKey.set(key, {
      total: Number(r.total ?? 0),
      active: Number(r.active ?? 0),
      sent: Number(r.sent ?? 0),
      suppressed: Number(r.suppressed ?? 0),
    });
  }

  const mapped: EmailWaveRecord[] = waveRows.map((row) => {
    const waveKey = String(row.wave_key);
    const st = statsByKey.get(waveKey) ?? { total: 0, active: 0, sent: 0, suppressed: 0 };
    return {
      id: String(row.id),
      waveKey,
      label: String(row.label),
      waveOrder: Number(row.wave_order ?? 1),
      targetSize: Number(row.target_size ?? 50),
      recommendedIntervalMinutes: Number(row.recommended_interval_minutes ?? 45),
      status: normalizeWaveStatus(row.status),
      notes: String(row.notes ?? ''),
      totalCount: st.total,
      activeCount: st.active,
      sentCount: st.sent,
      suppressedCount: st.suppressed,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  });

  // Also surface any existing wave-* subscriber tags that aren't in email_waves yet
  const knownKeys = new Set(mapped.map((w) => w.waveKey));
  const now = new Date().toISOString();
  for (const [tag, st] of statsByKey.entries()) {
    if (!knownKeys.has(tag) && /^wave[-_]\d+$/i.test(tag)) {
      const numMatch = tag.match(/\d+/);
      const order = numMatch ? Number(numMatch[0]) : 99;
      mapped.push({
        id: `wave_auto_${tag}`,
        waveKey: tag,
        label: `Wave ${order}`,
        waveOrder: order,
        targetSize: Math.max(50, st.total),
        recommendedIntervalMinutes: 45,
        status: 'ready',
        notes: 'Discovered from subscriber tags',
        totalCount: st.total,
        activeCount: st.active,
        sentCount: st.sent,
        suppressedCount: st.suppressed,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  return mapped.sort((a, b) => a.waveOrder - b.waveOrder || a.waveKey.localeCompare(b.waveKey));
}

export function upsertEmailWaveAndAddEmails(input: {
  waveKey: string;
  label?: string;
  waveOrder?: number;
  targetSize?: number;
  recommendedIntervalMinutes?: number;
  notes?: string;
  entries?: Array<{ email: string; name?: string }>;
  sourceLabel?: string;
  exclusiveWaveTag?: boolean;
}): {
  wave: EmailWaveRecord;
  waves: EmailWaveRecord[];
  added: number;
  assignedExisting: number;
  skippedDuplicate: number;
  skippedSuppressed: number;
  rejectedInvalid: number;
  rejectedRows: RejectedImportRow[];
  subscribers: NewsletterSubscriberRecord[];
} {
  const waveKey = normalizeWaveKey(input.waveKey);
  if (!waveKey) {
    throw new Error('Wave key is required (e.g. wave-1).');
  }
  const now = new Date().toISOString();
  const safeLabel = (input.label ?? '').trim().slice(0, 80) || waveKey.toUpperCase();
  const safeTarget = Math.min(5000, Math.max(10, Math.floor(Number(input.targetSize ?? 50) || 50)));
  const safeInterval = Math.min(
    10080,
    Math.max(5, Math.floor(Number(input.recommendedIntervalMinutes ?? 45) || 45))
  );
  const safeNotes = (input.notes ?? '').trim().slice(0, 240);
  const safeSource = (input.sourceLabel ?? `Wave Import (${waveKey})`).trim().slice(0, 120);
  const exclusiveWave = input.exclusiveWaveTag !== false;

  let added = 0;
  let assignedExisting = 0;
  let skippedDuplicate = 0;
  let skippedSuppressed = 0;
  let rejectedInvalid = 0;
  const rejectedRows: RejectedImportRow[] = [];

  db.exec('BEGIN IMMEDIATE');
  try {
    const existingWave = db
      .prepare('SELECT * FROM email_waves WHERE wave_key = ?')
      .get(waveKey) as Record<string, unknown> | undefined;

    if (existingWave) {
      db.prepare(
        `UPDATE email_waves
         SET label = ?, target_size = ?, recommended_interval_minutes = ?, notes = ?, updated_at = ?
         WHERE wave_key = ?`
      ).run(
        input.label?.trim() ? safeLabel : String(existingWave.label),
        input.targetSize !== undefined ? safeTarget : Number(existingWave.target_size ?? 50),
        input.recommendedIntervalMinutes !== undefined
          ? safeInterval
          : Number(existingWave.recommended_interval_minutes ?? 45),
        input.notes !== undefined ? safeNotes : String(existingWave.notes ?? ''),
        now,
        waveKey
      );
    } else {
      const maxOrderRow = db
        .prepare('SELECT COALESCE(MAX(wave_order), 0) as max_ord FROM email_waves')
        .get() as { max_ord?: number };
      const orderNum =
        input.waveOrder !== undefined
          ? Math.max(1, Math.floor(Number(input.waveOrder) || 1))
          : Number(maxOrderRow?.max_ord ?? 0) + 1;
      db.prepare(
        `INSERT INTO email_waves (id, wave_key, label, wave_order, target_size, recommended_interval_minutes, status, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?)`
      ).run(
        `wav_${crypto.randomUUID().slice(0, 12)}`,
        waveKey,
        safeLabel,
        orderNum,
        safeTarget,
        safeInterval,
        safeNotes,
        now,
        now
      );
    }

    const entries = Array.isArray(input.entries) ? input.entries : [];
    if (entries.length > 0) {
      const checkStmt = db.prepare('SELECT id, name, status, tags FROM newsletter_subscribers WHERE email = ?');
      const insertStmt = db.prepare(
        `INSERT INTO newsletter_subscribers
           (id, email, name, status, consent_source, source, tags, subscribed_at, unsubscribed_at, unsubscribe_reason, last_sent_at, send_count, unsubscribe_token, created_at, updated_at)
         VALUES (?, ?, ?, 'subscribed', ?, ?, ?, ?, '', '', '', 0, ?, ?, ?)`
      );
      const updateTagsStmt = db.prepare(
        `UPDATE newsletter_subscribers
         SET tags = ?, name = CASE WHEN name = '' AND ? != '' THEN ? ELSE name END, updated_at = ?
         WHERE id = ?`
      );
      const seenInBatch = new Set<string>();

      entries.forEach((item, idx) => {
        const rawInput = String(item.email ?? '').trim();
        const email = cleanEmailCandidate(rawInput).slice(0, 160);
        const name = String(item.name ?? '').trim().slice(0, 120);

        if (!isValidSubscriberEmail(email)) {
          rejectedInvalid += 1;
          rejectedRows.push({
            rowNumber: idx + 1,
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

        const existing = checkStmt.get(email) as
          | { id: string; name: string; status: string; tags: string }
          | undefined;

        if (existing) {
          const existingStatus = normalizeSubscriberStatus(existing.status);
          if (SUPPRESSED_SUBSCRIBER_STATUSES.has(existingStatus)) {
            skippedSuppressed += 1;
            return;
          }
          const currentTags = parseTagsJson(existing.tags);
          if (currentTags.includes(waveKey)) {
            skippedDuplicate += 1;
            return;
          }
          const baseTags = exclusiveWave
            ? currentTags.filter((t) => !/^wave[-_]\d+$/i.test(t))
            : currentTags;
          const nextTags = normalizeTagList([...baseTags, waveKey]);
          updateTagsStmt.run(JSON.stringify(nextTags), name, name, now, existing.id);
          assignedExisting += 1;
          return;
        }

        const id = `sub_${crypto.randomUUID().slice(0, 12)}`;
        const token = crypto.randomBytes(18).toString('hex');
        insertStmt.run(
          id,
          email,
          name,
          safeSource,
          safeSource,
          JSON.stringify([waveKey]),
          now,
          token,
          now,
          now
        );
        added += 1;
      });
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const waves = listEmailWaves();
  const wave = waves.find((w) => w.waveKey === waveKey)!;
  return {
    wave,
    waves,
    added,
    assignedExisting,
    skippedDuplicate,
    skippedSuppressed,
    rejectedInvalid,
    rejectedRows,
    subscribers: listNewsletterSubscribers(),
  };
}

export function autoStructureEmailWaves(input: {
  strategy: WavePartitionStrategy;
  fixedBatchSize?: number;
  includeAlreadyWaved?: boolean;
}): {
  wavesCreated: number;
  subscribersAssigned: number;
  waves: EmailWaveRecord[];
  subscribers: NewsletterSubscriberRecord[];
} {
  const now = new Date().toISOString();
  const activeSubs = listActiveSendableSubscribers();
  const eligible = input.includeAlreadyWaved
    ? activeSubs
    : activeSubs.filter((s) => !(s.tags ?? []).some((t) => /^wave[-_]\d+$/i.test(t)));

  if (eligible.length === 0) {
    return {
      wavesCreated: 0,
      subscribersAssigned: 0,
      waves: listEmailWaves(),
      subscribers: listNewsletterSubscribers(),
    };
  }

  const plan = computeWavePartitionPlan(
    eligible.length,
    input.strategy,
    input.fixedBatchSize ?? 50
  );

  db.exec('BEGIN IMMEDIATE');
  try {
    const upsertWaveStmt = db.prepare(
      `INSERT INTO email_waves (id, wave_key, label, wave_order, target_size, recommended_interval_minutes, status, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?)
       ON CONFLICT(wave_key) DO UPDATE SET
         label = excluded.label,
         wave_order = excluded.wave_order,
         target_size = excluded.target_size,
         recommended_interval_minutes = excluded.recommended_interval_minutes,
         updated_at = excluded.updated_at`
    );
    const updateSubTagsStmt = db.prepare(
      `UPDATE newsletter_subscribers SET tags = ?, updated_at = ? WHERE id = ?`
    );

    let cursor = 0;
    for (const bucket of plan) {
      upsertWaveStmt.run(
        `wav_${crypto.randomUUID().slice(0, 12)}`,
        bucket.waveKey,
        bucket.label,
        bucket.waveOrder,
        bucket.targetSize,
        bucket.recommendedIntervalMinutes,
        input.strategy === 'progressive_warmup'
          ? 'Auto-structured progressive domain warm-up cohort'
          : `Auto-structured fixed ${bucket.targetSize}-email batch`,
        now,
        now
      );

      const slice = eligible.slice(cursor, cursor + bucket.assignedCount);
      cursor += slice.length;
      for (const sub of slice) {
        const cleanedTags = (sub.tags ?? []).filter((t) => !/^wave[-_]\d+$/i.test(t));
        const nextTags = normalizeTagList([...cleanedTags, bucket.waveKey]);
        updateSubTagsStmt.run(JSON.stringify(nextTags), now, sub.id);
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    wavesCreated: plan.length,
    subscribersAssigned: eligible.length,
    waves: listEmailWaves(),
    subscribers: listNewsletterSubscribers(),
  };
}

export function deleteEmailWave(
  waveKey: string,
  clearSubscriberTags = false
): { deleted: boolean; waves: EmailWaveRecord[]; subscribers: NewsletterSubscriberRecord[] } {
  const cleanKey = normalizeWaveKey(waveKey);
  if (!cleanKey) {
    return { deleted: false, waves: listEmailWaves(), subscribers: listNewsletterSubscribers() };
  }
  const now = new Date().toISOString();
  let deleted = false;
  db.exec('BEGIN IMMEDIATE');
  try {
    const res = db.prepare('DELETE FROM email_waves WHERE wave_key = ?').run(cleanKey);
    deleted = Number(res.changes ?? 0) > 0;
    if (clearSubscriberTags) {
      const taggedRows = db
        .prepare(
          `SELECT id, tags FROM newsletter_subscribers
           WHERE json_valid(tags) = 1
             AND EXISTS (SELECT 1 FROM json_each(tags) WHERE value = ?)`
        )
        .all(cleanKey) as Array<{ id: string; tags: string }>;
      const upd = db.prepare('UPDATE newsletter_subscribers SET tags = ?, updated_at = ? WHERE id = ?');
      for (const row of taggedRows) {
        const next = parseTagsJson(row.tags).filter((t) => t !== cleanKey);
        upd.run(JSON.stringify(next), now, String(row.id));
        deleted = true;
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    deleted,
    waves: listEmailWaves(),
    subscribers: listNewsletterSubscribers(),
  };
}

// ============================================================================
// EMAIL BLACKLIST & BULK PRE-DISPATCH SUPPRESSION
// ============================================================================

function mapEmailBlacklistRow(row: Record<string, unknown>): EmailBlacklistEntry {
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

export function listEmailBlacklist(): EmailBlacklistEntry[] {
  const rows = db
    .prepare('SELECT * FROM email_blacklist ORDER BY created_at DESC LIMIT 5000')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapEmailBlacklistRow);
}

export function addEmailBlacklistEntries(
  entries: Array<{ pattern: string; matchType: EmailBlacklistMatchType }>,
  reason = '',
  source = 'Admin Blacklist'
): { added: number; skippedDuplicate: number; blacklist: EmailBlacklistEntry[] } {
  const now = new Date().toISOString();
  const cleanReason = reason.trim().slice(0, 240);
  const cleanSource = source.trim().slice(0, 120) || 'Admin Blacklist';
  let added = 0;
  let skippedDuplicate = 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    const insertStmt = db.prepare(
      `INSERT OR IGNORE INTO email_blacklist (id, pattern, match_type, reason, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const item of entries.slice(0, 1000)) {
      const pattern = item.pattern.trim().toLowerCase().replace(/^@/, '');
      if (!pattern) continue;
      const matchType: EmailBlacklistMatchType =
        item.matchType === 'domain' || !pattern.includes('@') ? 'domain' : 'email';
      const info = insertStmt.run(
        `blk_${crypto.randomUUID().slice(0, 12)}`,
        pattern,
        matchType,
        cleanReason,
        cleanSource,
        now
      );
      if (Number(info.changes ?? 0) > 0) {
        added += 1;
      } else {
        skippedDuplicate += 1;
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    added,
    skippedDuplicate,
    blacklist: listEmailBlacklist(),
  };
}

export function deleteEmailBlacklistEntry(id: string): {
  deleted: boolean;
  blacklist: EmailBlacklistEntry[];
} {
  const info = db.prepare('DELETE FROM email_blacklist WHERE id = ?').run(id);
  return {
    deleted: Number(info.changes ?? 0) > 0,
    blacklist: listEmailBlacklist(),
  };
}

export function listSubscriberEmailsByIds(ids: string[]): string[] {
  const cleanIds = Array.from(new Set(ids.map((id) => String(id).trim()).filter(Boolean))).slice(0, 2000);
  if (cleanIds.length === 0) return [];
  const emails: string[] = [];
  for (let i = 0; i < cleanIds.length; i += 80) {
    const slice = cleanIds.slice(i, i + 80);
    const placeholders = slice.map(() => '?').join(', ');
    const rows = db
      .prepare(`SELECT email FROM newsletter_subscribers WHERE id IN (${placeholders})`)
      .all(...slice) as Array<{ email?: string }>;
    for (const r of rows) {
      const e = String(r.email ?? '').trim().toLowerCase();
      if (e) emails.push(e);
    }
  }
  return emails;
}

export function bulkSuppressSubscribers(
  subscriberIds: string[],
  action: 'bounced' | 'unsubscribed' | 'delete',
  reason = 'Flagged by pre-dispatch spam & bounce check'
): { updatedCount: number; subscribers: NewsletterSubscriberRecord[] } {
  const cleanIds = Array.from(new Set(subscriberIds.map((id) => String(id).trim()).filter(Boolean))).slice(
    0,
    2000
  );
  if (cleanIds.length === 0) {
    return { updatedCount: 0, subscribers: listNewsletterSubscribers() };
  }

  const now = new Date().toISOString();
  const cleanReason = reason.trim().slice(0, 240);
  let updatedCount = 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    if (action === 'delete') {
      const delStmt = db.prepare('DELETE FROM newsletter_subscribers WHERE id = ?');
      for (const id of cleanIds) {
        const info = delStmt.run(id);
        updatedCount += Number(info.changes ?? 0);
      }
    } else {
      const updStmt = db.prepare(
        `UPDATE newsletter_subscribers
         SET status = ?,
             unsubscribed_at = CASE WHEN ? = 'unsubscribed' AND unsubscribed_at = '' THEN ? ELSE unsubscribed_at END,
             unsubscribe_reason = ?,
             updated_at = ?
         WHERE id = ?`
      );
      for (const id of cleanIds) {
        const info = updStmt.run(action, action, now, cleanReason, now, id);
        updatedCount += Number(info.changes ?? 0);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    updatedCount,
    subscribers: listNewsletterSubscribers(),
  };
}

export function listRecentPortalVisits(
  hoursBack = 72,
  limit = 250
): Array<{ id: string; eventType: VisitorAlertRecord['eventType']; createdAt: string }> {
  const safeHours = Math.min(168, Math.max(1, Math.floor(hoursBack)));
  const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
  const sinceIso = new Date(Date.now() - safeHours * 60 * 60 * 1000).toISOString();
  const rows = db
    .prepare(
      `SELECT id, event_type, created_at
       FROM visitor_alerts
       WHERE created_at >= ?
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .all(sinceIso, safeLimit) as Array<{
    id: string;
    event_type: string;
    created_at: string;
  }>;
  return rows.map((row) => ({
    id: String(row.id),
    eventType: String(row.event_type) as VisitorAlertRecord['eventType'],
    createdAt: String(row.created_at),
  }));
}

export function getAdminDashboardData(): {
  sessions: ClaimantSessionRecord[];
  verificationLogs: VerificationLogRecord[];
  alerts: VisitorAlertRecord[];
  accounts: RegisteredAccountRecord[];
  newsletterSubscribers: NewsletterSubscriberRecord[];
  newsletterCampaigns: NewsletterCampaignRecord[];
  newsletterSendLogs: NewsletterSendLogRecord[];
  dripCampaigns: DripCampaignRecord[];
  emailWaves: EmailWaveRecord[];
  resendConfigured: boolean;
  configuredProviders: EmailProviderId[];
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
    newsletterSendLogs: listNewsletterSendLogs(300),
    dripCampaigns: listDripCampaigns(),
    emailWaves: listEmailWaves(),
    resendConfigured: hasAnyEmailProviderConfigured(getProcessEmailProviderConfig()),
    configuredProviders: getConfiguredEmailProviders(getProcessEmailProviderConfig()),
    defaultFromEmail:
      (process.env.RESEND_DEFAULT_FROM || '').trim() ||
      'news@mail.departmentofworkforceservices.com.ng',
    settings: getAdminSettings(),
    portalConfig: getPortalConfig(),
  };
}
