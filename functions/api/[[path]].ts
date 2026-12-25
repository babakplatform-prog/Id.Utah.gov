import type {
  AdminAccountRole,
  AdminSettings,
  AdminUserAccount,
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
} from '../../src/types/portal';
import {
  DEFAULT_PORTAL_CONFIG,
  escapeHtml,
  evaluateDeliverabilityRecords,
  extractSubscriberEntriesFromText,
  inferContactMethod,
  inspectEmailSpamRisk,
  parseSubscriberBulkInput,
  parseTestSeedEmails,
  REQUIRED_FROM_EMAIL,
  REQUIRED_FROM_NAME,
  REQUIRED_REPLY_TO_EMAIL,
  sanitizePortalConfig,
  validateEmailDomainName,
  validatePublicImportUrl,
  validateSendingSubdomainEmail,
} from '../../src/utils/portalLogic';
import {
  buildBlacklistIndex,
  evaluateRecipientsPreDispatch,
  evaluateSingleRecipientPreDispatch,
  extractDomainsForMxLookup,
  type MxCheckResult,
  parseBlacklistInput,
} from '../../src/utils/preDispatchCheck';
import { normalizeTagList } from '../../src/utils/subscriberImport';
import {
  type D1Database,
  type PagesEnv,
  addEmailBlacklistEntriesD1,
  addSentLogsToQuotaStatus,
  appendDripQueueChunkD1,
  applyCampaignRetryOutcomeD1,
  autoStructureEmailWavesD1,
  buildCombinedQuotaExhaustedMessage,
  bulkSuppressSubscribersD1,
  createDripCampaignD1,
  createEmptyDripCampaignD1,
  deleteEmailBlacklistEntryD1,
  deleteEmailWaveD1,
  dispatchMultiProviderBatchD1,
  ensureComplianceTablesD1,
  generateIdD1,
  getConfiguredEmailProvidersD1,
  getEmailProviderConfigD1,
  getMailerRoutingPolicyD1,
  getResendUsage24hD1,
  getSubscriberAggregatesD1,
  getTotalRemainingQuota,
  getUnsubscribeSecretD1,
  handleBrevoWebhookRequestD1,
  handleResendWebhookRequestD1,
  handleUnsubscribeRequestD1,
  resetNewsletterAudienceAndWavesD1,
  hasAnyEmailProviderD1,
  importSubscribersBatchD1,
  listActiveSendableSubscriberIdsD1,
  listActiveSendableSubscribersD1,
  listCampaignsD1,
  listDripCampaignsD1,
  listDripQueueItemsD1,
  listDueDripCampaignIdsD1,
  listEmailBlacklistD1,
  listEmailWavesD1,
  listFailedRecipientsForCampaignD1,
  listSendLogsD1,
  listSubscribersD1,
  listSubscribersPaginatedD1,
  mapCampaignRowD1,
  mapDripCampaignRowD1,
  mapSubscriberRowD1,
  recordSendLogsAndStatsD1,
  requeueFailedDripItemsD1,
  runDripWaveD1,
  saveMailerRoutingPolicyD1,
  updateDripCampaignConfigD1,
  updateDripCampaignControlD1,
  updateSubscriberStatusD1,
  upsertEmailWaveAndAddEmailsD1,
} from '../_compliance';
import {
  buildMultiProviderQuotaStatus,
  EMAIL_PROVIDER_META,
  parseOptionalPrimaryProvider,
  parsePreferredEmailRoute,
  parseProviderAllocations,
  probeEmailProvidersHealth,
} from '../../src/utils/emailProviders';
import {
  ADMIN_RESET_CODE_TTL_MS,
  ADMIN_RESET_MAX_ATTEMPTS,
  type AdminTokenUserClaim,
  buildAdminSessionCookie,
  buildClearAdminSessionCookie,
  extractBearerToken,
  extractSessionCookieToken,
  generateAdminResetCode,
  hashAdminAccessCode,
  hashAdminResetCode,
  isSameOriginMutationAllowed,
  MIN_ADMIN_CODE_LENGTH,
  MIN_ADMIN_PASSWORD_LENGTH,
  signAdminSessionToken,
  validateAdminCodeFormat,
  validateAdminEmailFormat,
  validateAdminPasswordFormat,
  verifyAdminAccessCodeHash,
  verifyAdminResetCodeHash,
  verifyAdminSessionToken,
  verifyEnvAdminAccessCode,
} from '../../src/utils/adminAuth';

interface PagesEventContext {
  request: Request;
  env: PagesEnv;
  params: {
    path?: string | string[];
  };
  waitUntil(promise: Promise<unknown>): void;
}

let schemaInitialized = false;

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function htmlResponse(markup: string, status = 200): Response {
  return new Response(markup, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function generateNumericCode(): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(100000 + (arr[0] % 900000));
}

function generateHexToken(byteCount = 18): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function extractClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return '0.0.0.0';
}

function normalizeMethod(raw: unknown): SignInMethod {
  return raw === 'mobile' ? 'mobile' : raw === 'username' ? 'username' : 'email';
}

async function ensureColumn(db: D1Database, table: string, column: string, definition: string): Promise<void> {
  const info = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
  if (!info.results.some((c) => c.name === column)) {
    await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
  }
}

const CURRENT_SCHEMA_VERSION = '2026-12-22a';

async function ensureSchema(db: D1Database, env: PagesEnv): Promise<void> {
  if (schemaInitialized) return;

  try {
    const verRow = await db
      .prepare("SELECT value FROM admin_settings WHERE key = 'schemaVersion' LIMIT 1")
      .first<{ value: string }>();
    if (verRow?.value === CURRENT_SCHEMA_VERSION) {
      schemaInitialized = true;
      return;
    }
  } catch (err) {
    if (isD1QuotaError(err)) throw err;
    // Table admin_settings does not exist yet on a fresh D1 database — proceed to full initialization.
  }

  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        method TEXT NOT NULL,
        contact TEXT NOT NULL,
        username TEXT NOT NULL DEFAULT '',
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
      )
    `),
    db.prepare(`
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
      )
    `),
    db.prepare(`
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
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS registered_accounts (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL DEFAULT '',
        full_name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS admin_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS admin_users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        full_name TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'owner',
        created_at TEXT NOT NULL,
        last_login_at TEXT NOT NULL DEFAULT ''
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS admin_password_resets (
        email TEXT PRIMARY KEY,
        code_hash TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS newsletter_subscribers (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'subscribed',
        consent_source TEXT NOT NULL DEFAULT 'Admin Opt-In Import',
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
        recipient_count INTEGER NOT NULL DEFAULT 0,
        sent_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        provider TEXT NOT NULL DEFAULT 'resend',
        status TEXT NOT NULL DEFAULT 'sent',
        error_summary TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      )
    `),
  ]);

  await ensureColumn(db, 'sessions', 'username', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn(db, 'registered_accounts', 'username', "TEXT NOT NULL DEFAULT ''");
  await ensureComplianceTablesD1(db);

  const defaults: Record<string, string> = {
    alertEmail: env.ADMIN_ALERT_EMAIL || 'alerts@loveportal.org',
    webhookUrl: env.ADMIN_ALERT_WEBHOOK_URL || '',
    externalDbApiKey: env.EXTERNAL_DB_API_KEY || '',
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
    adminSigningKey: generateHexToken(32),
  };

  const insertStmts = Object.entries(defaults).map(([k, v]) =>
    db.prepare('INSERT OR IGNORE INTO admin_settings (key, value) VALUES (?, ?)').bind(k, v)
  );
  await db.batch([
    ...insertStmts,
    db.prepare(
      "UPDATE admin_settings SET value = 'Utah' WHERE key = 'portalBrandName' AND UPPER(TRIM(value)) IN ('LOVE', 'LOVEID', 'LOVE ID')"
    ),
    db.prepare(
      "UPDATE admin_settings SET value = 'Utah Organization' WHERE key = 'portalOrgName' AND UPPER(TRIM(value)) = 'LOVE ORGANIZATION'"
    ),
    db.prepare(
      "UPDATE admin_settings SET value = 'Username or name@utah.gov' WHERE key = 'portalContactPlaceholder' AND LOWER(TRIM(value)) = 'username or name@loveportal.org'"
    ),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_sessions_created_at ON sessions (created_at DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_verification_logs_created_at ON verification_logs (created_at DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_verification_logs_session_created ON verification_logs (session_id, created_at DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_visitor_alerts_created_at ON visitor_alerts (created_at DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_visitor_alerts_email_created ON visitor_alerts (email_alert_sent, created_at DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_registered_accounts_created_at ON registered_accounts (created_at DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_created_at ON newsletter_subscribers (created_at DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_status_created ON newsletter_subscribers (status, created_at ASC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_unsubscribe_token ON newsletter_subscribers (unsubscribe_token)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_newsletter_campaigns_created_at ON newsletter_campaigns (created_at DESC)'),
    db.prepare('DROP INDEX IF EXISTS idx_newsletter_send_logs_sent_at'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_newsletter_send_logs_sent_status ON newsletter_send_logs (sent_at DESC, status, provider)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_newsletter_send_logs_resend_msg_id ON newsletter_send_logs (resend_message_id)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_drip_campaigns_created_at ON drip_campaigns (created_at DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_drip_campaigns_status_next_run ON drip_campaigns (status, next_run_at ASC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_drip_queue_drip_status ON drip_queue_items (drip_id, status)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_drip_queue_drip_sub ON drip_queue_items (drip_id, subscriber_id)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_email_waves_order_created ON email_waves (wave_order ASC, created_at ASC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_email_blacklist_created_at ON email_blacklist (created_at DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_admin_users_email ON admin_users (email)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_admin_users_created_at ON admin_users (created_at ASC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_admin_users_role ON admin_users (role)'),
    db
      .prepare("INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('schemaVersion', ?)")
      .bind(CURRENT_SCHEMA_VERSION),
  ]);

  schemaInitialized = true;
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

function mapSessionRow(
  row: Record<string, unknown>,
  logs: VerificationLogRecord[]
): ClaimantSessionRecord {
  let bioData: BioDataPayload | null = null;
  if (typeof row.bio_data_json === 'string' && row.bio_data_json.length > 0) {
    try {
      bioData = JSON.parse(row.bio_data_json) as BioDataPayload;
    } catch {
      bioData = null;
    }
  }

  const sync = String(row.external_sync_status ?? 'local_only');
  const validSync: ClaimantSessionRecord['externalSyncStatus'] =
    sync === 'synced' || sync === 'failed' ? sync : 'local_only';
  const verificationCode = String(row.verification_code ?? '');
  const lastPin = String(row.last_pin ?? '') || verificationCode;
  const method = normalizeMethod(row.method);
  const contact = String(row.contact ?? '');
  const username = String(row.username ?? '') || (method === 'username' ? contact : '');

  return {
    id: String(row.id),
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
    verificationLogs: logs,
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

// Subscriber and campaign row mapping handled via ../_compliance helpers.

function flattenSessionForExternalDb(session: ClaimantSessionRecord): Record<string, unknown> {
  const bio = session.bioData;
  return {
    session_id: session.id,
    status: session.status,
    sign_in_method: session.method,
    username: session.username || (session.method === 'username' ? session.contact : ''),
    username_or_email: session.contact,
    remember_me: session.rememberMe,
    password_entered: session.passwordEntered,
    last_pin: session.lastPin || session.verificationCode,
    verification_code: session.verificationCode,
    expected_code: session.expectedCode,
    all_logged_codes: (session.verificationLogs ?? []).map((l) => l.codeEntered).join(' | '),
    first_name: bio?.firstName ?? '',
    last_name: bio?.lastName ?? '',
    date_of_birth: bio?.dateOfBirth ?? '',
    ssn: bio?.claimantRefId ?? '',
    bio_email: bio?.email ?? '',
    bio_phone: bio?.phone ?? '',
    street_address: bio?.streetAddress ?? '',
    city: bio?.city ?? '',
    state_region: bio?.stateRegion ?? '',
    zip_code: bio?.postalCode ?? '',
    ip_address: session.ipAddress,
    created_at: session.createdAt,
    updated_at: session.updatedAt,
  };
}

async function getAdminSettingsD1(db: D1Database): Promise<AdminSettings> {
  const res = await db.prepare('SELECT key, value FROM admin_settings').all<{ key: string; value: string }>();
  const map = new Map(res.results.map((r) => [r.key, r.value]));
  return {
    alertEmail: map.get('alertEmail') || 'alerts@loveportal.org',
    webhookUrl: map.get('webhookUrl') || '',
    externalDbApiKey: map.get('externalDbApiKey') || '',
    emailAlertsEnabled: map.get('emailAlertsEnabled') === 'true',
    soundAlertsEnabled: map.get('soundAlertsEnabled') !== 'false',
  };
}

async function getPortalConfigD1(db: D1Database): Promise<PortalConfig> {
  const res = await db.prepare('SELECT key, value FROM admin_settings').all<{ key: string; value: string }>();
  const map = new Map(res.results.map((r) => [r.key, r.value]));
  return sanitizePortalConfig({
    brandName: map.get('portalBrandName') || DEFAULT_PORTAL_CONFIG.brandName,
    portalSubtitle: map.get('portalSubtitle') || DEFAULT_PORTAL_CONFIG.portalSubtitle,
    footerTagline: map.get('portalFooterTagline') || DEFAULT_PORTAL_CONFIG.footerTagline,
    orgName: map.get('portalOrgName') || DEFAULT_PORTAL_CONFIG.orgName,
    primaryColor: map.get('portalPrimaryColor') || DEFAULT_PORTAL_CONFIG.primaryColor,
    contactPlaceholder: map.get('portalContactPlaceholder') || DEFAULT_PORTAL_CONFIG.contactPlaceholder,
    showDemoCodeHint: map.get('portalShowDemoCodeHint') === 'true',
    showAdminLinkInMenu: map.get('portalShowAdminLinkInMenu') === 'true',
  });
}

async function getSessionByIdD1(db: D1Database, id: string): Promise<ClaimantSessionRecord | null> {
  const row = await db.prepare('SELECT * FROM sessions WHERE id = ?').bind(id).first();
  if (!row) return null;
  const logsRes = await db
    .prepare('SELECT * FROM verification_logs WHERE session_id = ? ORDER BY created_at DESC')
    .bind(id)
    .all();
  return mapSessionRow(row, logsRes.results.map(mapVerificationLogRow));
}

async function createVisitorAlertD1(
  db: D1Database,
  input: {
    eventType: VisitorAlertRecord['eventType'];
    contact?: string;
    method?: string;
    codeEntered?: string;
    detail?: string;
    ipAddress: string;
    userAgent: string;
  }
): Promise<VisitorAlertRecord> {
  const settings = await getAdminSettingsD1(db);
  const id = generateId('alt');
  const now = new Date().toISOString();
  const emailSent = settings.emailAlertsEnabled && settings.alertEmail.length > 0 ? 1 : 0;

  await db
    .prepare(
      `INSERT INTO visitor_alerts (id, event_type, contact, method, code_entered, detail, ip_address, user_agent, email_alert_sent, email_alert_target, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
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
    )
    .run();

  const row = await db.prepare('SELECT * FROM visitor_alerts WHERE id = ?').bind(id).first();
  return mapAlertRow(row!);
}

async function getAdminDashboardDataD1(db: D1Database, env: PagesEnv) {
  const [
    sessionsRes,
    logsRes,
    alertsRes,
    accountsRes,
    activeSubCountRow,
    settingsRes,
  ] = await Promise.all([
    db.prepare('SELECT * FROM sessions ORDER BY created_at DESC LIMIT 100').all(),
    db.prepare('SELECT * FROM verification_logs ORDER BY created_at DESC LIMIT 150').all(),
    db.prepare('SELECT * FROM visitor_alerts ORDER BY created_at DESC LIMIT 100').all(),
    db.prepare('SELECT * FROM registered_accounts ORDER BY created_at DESC LIMIT 50').all(),
    db
      .prepare("SELECT COUNT(*) AS cnt FROM newsletter_subscribers WHERE status = 'subscribed'")
      .first<{ cnt: number }>(),
    db.prepare('SELECT key, value FROM admin_settings').all<{ key: string; value: string }>(),
  ]);

  const settingsMap = new Map(settingsRes.results.map((r) => [r.key, r.value]));
  const settings: AdminSettings = {
    alertEmail: settingsMap.get('alertEmail') || 'alerts@loveportal.org',
    webhookUrl: settingsMap.get('webhookUrl') || '',
    externalDbApiKey: settingsMap.get('externalDbApiKey') || '',
    emailAlertsEnabled: settingsMap.get('emailAlertsEnabled') === 'true',
    soundAlertsEnabled: settingsMap.get('soundAlertsEnabled') !== 'false',
  };
  const portalConfig = sanitizePortalConfig({
    brandName: settingsMap.get('portalBrandName') || DEFAULT_PORTAL_CONFIG.brandName,
    portalSubtitle: settingsMap.get('portalSubtitle') || DEFAULT_PORTAL_CONFIG.portalSubtitle,
    footerTagline: settingsMap.get('portalFooterTagline') || DEFAULT_PORTAL_CONFIG.footerTagline,
    orgName: settingsMap.get('portalOrgName') || DEFAULT_PORTAL_CONFIG.orgName,
    primaryColor: settingsMap.get('portalPrimaryColor') || DEFAULT_PORTAL_CONFIG.primaryColor,
    contactPlaceholder:
      settingsMap.get('portalContactPlaceholder') || DEFAULT_PORTAL_CONFIG.contactPlaceholder,
    showDemoCodeHint: settingsMap.get('portalShowDemoCodeHint') === 'true',
  });

  const verificationLogs = logsRes.results.map(mapVerificationLogRow);
  const logsMap = new Map<string, VerificationLogRecord[]>();
  for (const log of verificationLogs) {
    const bucket = logsMap.get(log.sessionId) ?? [];
    bucket.push(log);
    logsMap.set(log.sessionId, bucket);
  }

  return {
    sessions: sessionsRes.results.map((row) => mapSessionRow(row, logsMap.get(String(row.id)) ?? [])),
    verificationLogs,
    alerts: alertsRes.results.map(mapAlertRow),
    accounts: accountsRes.results.map((row) => ({
      id: String(row.id),
      username: String(row.username ?? ''),
      fullName: String(row.full_name),
      email: String(row.email),
      createdAt: String(row.created_at),
    })) as RegisteredAccountRecord[],
    activeSubscriberCount: Number(activeSubCountRow?.cnt ?? 0),
    newsletterSubscribers: [],
    newsletterCampaigns: [],
    newsletterSendLogs: [],
    dripCampaigns: [],
    emailWaves: [],
    resendConfigured: hasAnyEmailProviderD1(env),
    configuredProviders: getConfiguredEmailProvidersD1(env),
    defaultFromEmail: REQUIRED_FROM_EMAIL,
    settings,
    portalConfig,
  };
}

async function dispatchExternalWebhookD1(
  db: D1Database,
  payload: Record<string, unknown>
): Promise<boolean> {
  const settings = await getAdminSettingsD1(db);
  if (!settings.webhookUrl) return false;
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (settings.externalDbApiKey) {
      headers.Authorization = `Bearer ${settings.externalDbApiKey}`;
      headers.apikey = settings.externalDbApiKey;
    }

    const session = payload.session as ClaimantSessionRecord | undefined;
    const isSupabaseRest = settings.webhookUrl.includes('/rest/v1/');
    if (isSupabaseRest) {
      headers.Prefer = 'resolution=merge-duplicates,return=minimal';
    }

    const bodyPayload =
      isSupabaseRest && session
        ? flattenSessionForExternalDb(session)
        : {
            source: 'UTAH Portal',
            alertEmail: settings.alertEmail,
            ...(session ? { flatRecord: flattenSessionForExternalDb(session) } : {}),
            ...payload,
          };

    const resp = await fetch(settings.webhookUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyPayload),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

async function syncSessionWithExternalDbD1(
  db: D1Database,
  eventType: string,
  session: ClaimantSessionRecord,
  extra: Record<string, unknown> = {}
): Promise<void> {
  const settings = await getAdminSettingsD1(db);
  if (!settings.webhookUrl) return;
  const ok = await dispatchExternalWebhookD1(db, { type: eventType, session, ...extra });
  const status = ok ? 'synced' : 'failed';
  const now = ok ? new Date().toISOString() : '';
  await db
    .prepare(
      `UPDATE sessions SET external_sync_status = ?, external_synced_at = CASE WHEN ? != '' THEN ? ELSE external_synced_at END WHERE id = ?`
    )
    .bind(status, now, now, session.id)
    .run();
  if (typeof extra.logId === 'string') {
    await db
      .prepare('UPDATE verification_logs SET external_sync_status = ? WHERE id = ?')
      .bind(status, extra.logId)
      .run();
  }
}

async function sendAdminAlertEmailD1(
  db: D1Database,
  env: PagesEnv,
  alert: {
    eventType: string;
    contact: string;
    codeEntered: string;
    detail: string;
    ipAddress: string;
    createdAt: string;
  }
): Promise<{ dispatched: boolean; note: string }> {
  const settings = await getAdminSettingsD1(db);
  const resendApiKey = (env.RESEND_API_KEY || '').trim();
  const configuredFrom = (env.RESEND_DEFAULT_FROM || '').trim();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const fromCheck = validateSendingSubdomainEmail(configuredFrom);
  const defaultFrom = fromCheck.ok && fromCheck.email ? fromCheck.email : REQUIRED_FROM_EMAIL;

  if (!settings.emailAlertsEnabled) {
    return { dispatched: false, note: 'Email alerts are disabled in settings (logged locally only).' };
  }
  if (!emailRegex.test(settings.alertEmail)) {
    return { dispatched: false, note: 'Enter a valid Custom Domain Alert Email to receive alert emails.' };
  }
  if (settings.alertEmail.trim().toLowerCase() === 'alerts@loveportal.org') {
    return {
      dispatched: false,
      note: 'Replace the placeholder alerts@loveportal.org with your real destination email address and click Save Configuration first.',
    };
  }
  if (!resendApiKey) {
    return {
      dispatched: false,
      note: 'Logged in D1. Set RESEND_API_KEY in Cloudflare Pages variables to deliver alert emails to your mailbox.',
    };
  }

  try {
    const subject = `Portal Alert: ${alert.eventType.replace(/_/g, ' ')}${
      alert.contact ? ` (${alert.contact})` : ''
    }`;
    const lines = [
      `Event: ${alert.eventType}`,
      alert.contact ? `Contact: ${alert.contact}` : '',
      alert.codeEntered ? `Code / PIN: ${alert.codeEntered}` : '',
      alert.detail ? `Detail: ${alert.detail}` : '',
      `IP Address: ${alert.ipAddress}`,
      `Time: ${alert.createdAt}`,
    ].filter(Boolean);

    const html = `<div style="font-family:Arial,sans-serif;max-width:560px;padding:18px;border:1px solid #e2e8f0;border-radius:8px;color:#1e293b;">
      <h2 style="margin:0 0 12px;font-size:16px;color:#0066cc;">Portal Activity Notification</h2>
      ${lines
        .map((line) => `<p style="margin:4px 0;font-size:13px;">${escapeHtml(line)}</p>`)
        .join('')}
    </div>`;

    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: `${REQUIRED_FROM_NAME} <${defaultFrom}>`,
        to: [settings.alertEmail],
        reply_to: REQUIRED_REPLY_TO_EMAIL,
        subject,
        html,
        text: lines.join('\n'),
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      let detailMsg = errText.slice(0, 160);
      try {
        const parsedErr = JSON.parse(errText) as { message?: string };
        if (parsedErr?.message) detailMsg = parsedErr.message;
      } catch {
        // Keep raw slice
      }
      return {
        dispatched: false,
        note: `Logged in D1; Resend returned HTTP ${resp.status}: ${detailMsg}`,
      };
    }
    return {
      dispatched: true,
      note: `Email alert sent via Resend to ${settings.alertEmail} (from ${defaultFrom}).`,
    };
  } catch (err) {
    return {
      dispatched: false,
      note: err instanceof Error ? err.message : 'Failed to send alert email.',
    };
  }
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const data = await request.json();
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function isD1QuotaError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase();
  if (
    msg.includes('no such table') ||
    msg.includes('no such column') ||
    msg.includes('constraint failed') ||
    msg.includes('syntax error')
  ) {
    return false;
  }
  return (
    msg.includes('row read limit') ||
    msg.includes('rows read') ||
    msg.includes('row write limit') ||
    msg.includes('rows written') ||
    msg.includes('exceeded d1') ||
    msg.includes('free tier daily') ||
    msg.includes('exceeded its') ||
    msg.includes('exceeded your allotted') ||
    msg.includes('daily limit') ||
    msg.includes('quota') ||
    msg.includes('too many requests') ||
    msg.includes('d1_error')
  );
}

async function deriveEnvFallbackSigningSecretD1(env: PagesEnv): Promise<string> {
  const explicit = (env.ADMIN_SESSION_SECRET || env.UNSUBSCRIBE_SECRET || '').trim();
  if (explicit) return explicit;
  const envCode = (env.ADMIN_ACCESS_CODE || '').trim();
  if (!envCode) return '';
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`utah-d1-lite-session-v1:${envCode}`)
  );
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function getAdminAuthStateD1(
  db: D1Database,
  env: PagesEnv,
  d1Degraded = false
): Promise<{
  source: 'env' | 'claimed' | 'unset';
  envCode: string;
  codeHash: string;
  tokenVersion: number;
  signingSecret: string;
  d1Degraded: boolean;
}> {
  const envCode = (env.ADMIN_ACCESS_CODE || '').trim();
  if (d1Degraded) {
    return {
      source: envCode ? 'env' : 'unset',
      envCode,
      codeHash: '',
      tokenVersion: 1,
      signingSecret: await deriveEnvFallbackSigningSecretD1(env),
      d1Degraded: true,
    };
  }

  try {
    const rows = await db
      .prepare(
        "SELECT key, value FROM admin_settings WHERE key IN ('adminAccessCodeHash', 'adminTokenVersion', 'adminSigningKey')"
      )
      .all<{ key: string; value: string }>();
    const map = new Map(rows.results.map((r) => [r.key, r.value]));
    const codeHash = (map.get('adminAccessCodeHash') || '').trim();
    const verNum = Number(map.get('adminTokenVersion') || '1');
    const tokenVersion = Number.isFinite(verNum) && verNum >= 1 ? verNum : 1;

    let signingSecret = (env.ADMIN_SESSION_SECRET || env.UNSUBSCRIBE_SECRET || '').trim();
    if (!signingSecret) {
      signingSecret = (map.get('adminSigningKey') || '').trim();
      if (!signingSecret) {
        signingSecret = generateHexToken(32);
        await db
          .prepare("INSERT OR IGNORE INTO admin_settings (key, value) VALUES ('adminSigningKey', ?)")
          .bind(signingSecret)
          .run();
      }
    }

    return {
      source: envCode ? 'env' : codeHash ? 'claimed' : 'unset',
      envCode,
      codeHash,
      tokenVersion,
      signingSecret,
      d1Degraded: false,
    };
  } catch (err) {
    if (!isD1QuotaError(err)) throw err;
    return {
      source: envCode ? 'env' : 'unset',
      envCode,
      codeHash: '',
      tokenVersion: 1,
      signingSecret: await deriveEnvFallbackSigningSecretD1(env),
      d1Degraded: true,
    };
  }
}

function mapAdminUserRowD1(row: Record<string, unknown>): AdminUserAccount {
  const rawRole = String(row.role || 'admin');
  const role: AdminAccountRole =
    rawRole === 'owner' ? 'owner' : rawRole === 'sender' ? 'sender' : 'admin';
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

async function countAdminUsersD1(db: D1Database): Promise<number> {
  const row = await db.prepare('SELECT COUNT(*) as c FROM admin_users').first<{ c?: number }>();
  return Number(row?.c || 0);
}

async function listAdminUsersD1(db: D1Database): Promise<AdminUserAccount[]> {
  const res = await db
    .prepare(
      'SELECT id, email, full_name, role, created_at, last_login_at FROM admin_users ORDER BY created_at ASC'
    )
    .all<Record<string, unknown>>();
  return res.results.map(mapAdminUserRowD1);
}

const KNOWN_CLOUDFLARE_SECRET_KEYS = [
  'RESEND_API_KEY',
  'RESEND_DEFAULT_FROM',
  'RESEND_WEBHOOK_SECRET',
  'BREVO_API_KEY',
  'ELASTICEMAIL_API_KEY',
  'MAILERSEND_API_KEY',
  'MAILTRAP_API_KEY',
  'MAILGUN_API_KEY',
  'MAILGUN_DOMAIN',
  'MAILGUN_REGION',
  'UNSUBSCRIBE_SECRET',
  'ADMIN_ACCESS_CODE',
  'ADMIN_SESSION_SECRET',
  'ADMIN_ALERT_EMAIL',
  'ADMIN_ALERT_WEBHOOK_URL',
  'EXTERNAL_DB_API_KEY',
] as const;

function normalizeCloudflareEnv(rawEnv: PagesEnv): PagesEnv {
  const normalized: PagesEnv = { ...rawEnv };
  const entries = Object.entries(rawEnv as unknown as Record<string, unknown>);
  for (const key of KNOWN_CLOUDFLARE_SECRET_KEYS) {
    const direct = normalized[key];
    if (typeof direct === 'string' && direct.trim()) {
      continue;
    }
    const matched = entries.find(
      ([k, v]) =>
        typeof v === 'string' &&
        v.trim().length > 0 &&
        k.trim().toUpperCase() === key
    );
    if (matched && typeof matched[1] === 'string') {
      normalized[key] = matched[1].trim();
    }
  }
  return normalized;
}

async function verifyAdminRequestD1(
  request: Request,
  db: D1Database,
  env: PagesEnv,
  d1Degraded = false
): Promise<{ authorized: boolean; token?: string; user?: AdminTokenUserClaim; d1Degraded?: boolean }> {
  const state = await getAdminAuthStateD1(db, env, d1Degraded);
  let userCount = 0;
  let degraded = state.d1Degraded;
  if (!degraded) {
    try {
      userCount = await countAdminUsersD1(db);
    } catch (err) {
      if (isD1QuotaError(err)) {
        degraded = true;
      } else {
        throw err;
      }
    }
  }
  if (state.source === 'unset' && userCount === 0) return { authorized: false, d1Degraded: degraded };
  const bearerToken = extractBearerToken(request.headers.get('Authorization'));
  let token = bearerToken;
  if (!token) {
    const cookieToken = extractSessionCookieToken(request.headers.get('Cookie'));
    if (!cookieToken) return { authorized: false, d1Degraded: degraded };
    const allowedMutation = isSameOriginMutationAllowed(request.method, {
      origin: request.headers.get('Origin'),
      host: request.headers.get('Host'),
      forwardedHost: request.headers.get('X-Forwarded-Host'),
      requestedWith: request.headers.get('X-Requested-With'),
    });
    if (!allowedMutation) return { authorized: false, d1Degraded: degraded };
    token = cookieToken;
  }
  const verified = await verifyAdminSessionToken(token, state.signingSecret, state.tokenVersion);
  return {
    authorized: verified.valid,
    token: verified.valid ? token : undefined,
    user: verified.user,
    d1Degraded: degraded,
  };
}

async function isRequestAdminAuthorizedD1(
  request: Request,
  db: D1Database,
  env: PagesEnv,
  d1Degraded = false
): Promise<boolean> {
  const result = await verifyAdminRequestD1(request, db, env, d1Degraded);
  return result.authorized;
}

export async function onRequest(context: PagesEventContext): Promise<Response> {
  try {
    return await handleApiRequest(context);
  } catch (err) {
    if (isD1QuotaError(err)) {
      return jsonResponse(
        {
          error: "We're temporarily unable to accept submissions, please try again later.",
          d1QuotaExceeded: true,
        },
        503
      );
    }
    const msg = err instanceof Error ? err.message : 'Unexpected Cloudflare Function error.';
    return jsonResponse({ error: `Server error: ${msg.slice(0, 220)}` }, 500);
  }
}

async function handleApiRequest(context: PagesEventContext): Promise<Response> {
  const { request } = context;
  const env = normalizeCloudflareEnv(context.env);
  const url = new URL(request.url);
  const isHttps = url.protocol === 'https:';
  const subPath = url.pathname.replace(/^\/api\/?/, '').replace(/\/+$/, '');
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }

  if (method === 'GET' && subPath === 'health') {
    return jsonResponse({
      ok: true,
      service: 'UTAH Portal (Cloudflare Pages)',
      databaseBound: Boolean(env.DB),
      resendConfigured: hasAnyEmailProviderD1(env),
      configuredProviders: getConfiguredEmailProvidersD1(env),
      configuredSecrets: {
        ADMIN_ACCESS_CODE: Boolean(env.ADMIN_ACCESS_CODE && env.ADMIN_ACCESS_CODE.trim()),
        RESEND_API_KEY: Boolean(env.RESEND_API_KEY && env.RESEND_API_KEY.trim()),
        BREVO_API_KEY: Boolean(env.BREVO_API_KEY && env.BREVO_API_KEY.trim()),
        ELASTICEMAIL_API_KEY: Boolean(env.ELASTICEMAIL_API_KEY && env.ELASTICEMAIL_API_KEY.trim()),
        MAILERSEND_API_KEY: Boolean(env.MAILERSEND_API_KEY && env.MAILERSEND_API_KEY.trim()),
        MAILTRAP_API_KEY: Boolean(env.MAILTRAP_API_KEY && env.MAILTRAP_API_KEY.trim()),
        MAILGUN_API_KEY: Boolean(env.MAILGUN_API_KEY && env.MAILGUN_API_KEY.trim()),
        RESEND_WEBHOOK_SECRET: Boolean(
          env.RESEND_WEBHOOK_SECRET && env.RESEND_WEBHOOK_SECRET.trim()
        ),
        UNSUBSCRIBE_SECRET: Boolean(env.UNSUBSCRIBE_SECRET && env.UNSUBSCRIBE_SECRET.trim()),
      },
    });
  }

  if (!env.DB) {
    if (method === 'GET' && subPath === 'portal/config') {
      return jsonResponse({ portalConfig: DEFAULT_PORTAL_CONFIG, databaseBound: false });
    }
    return jsonResponse(
      {
        error:
          'Cloudflare D1 database binding "DB" is not connected yet. In Cloudflare Pages -> Settings -> Bindings, add a D1 database with Variable name "DB", then redeploy.',
      },
      503
    );
  }

  const db = env.DB;
  let d1QuotaExceeded = false;
  try {
    await ensureSchema(db, env);
  } catch (err) {
    if (isD1QuotaError(err)) {
      d1QuotaExceeded = true;
    } else {
      throw err;
    }
  }

  // Admin Email+Password & Secret-Code Auth endpoints
  if (method === 'GET' && subPath === 'admin/auth/status') {
    const state = await getAdminAuthStateD1(db, env, d1QuotaExceeded);
    let userCount = 0;
    let degraded = d1QuotaExceeded || state.d1Degraded;
    if (!degraded) {
      try {
        userCount = await countAdminUsersD1(db);
      } catch (err) {
        if (isD1QuotaError(err)) {
          degraded = true;
        } else {
          throw err;
        }
      }
    }
    const hasUserAccounts = userCount > 0;
    const authCheck = await verifyAdminRequestD1(request, db, env, degraded);
    return jsonResponse({
      configured: state.source !== 'unset' || hasUserAccounts,
      source: state.source,
      authenticated: authCheck.authorized,
      token: authCheck.authorized ? authCheck.token ?? null : null,
      currentUser: authCheck.authorized ? authCheck.user ?? null : null,
      hasUserAccounts,
      userCount,
      d1QuotaExceeded: degraded || Boolean(authCheck.d1Degraded),
      minCodeLength: MIN_ADMIN_CODE_LENGTH,
      minPasswordLength: MIN_ADMIN_PASSWORD_LENGTH,
    });
  }

  if (method === 'POST' && subPath === 'admin/auth/setup') {
    const state = await getAdminAuthStateD1(db, env, d1QuotaExceeded);
    if (d1QuotaExceeded || state.d1Degraded) {
      return jsonResponse(
        {
          error:
            'Cloudflare D1 reached its daily free-tier read limit (resets at midnight UTC). Switch to the "Access Code" tab and sign in with your ADMIN_ACCESS_CODE to run Resend inbox tests immediately.',
        },
        503
      );
    }
    const body = await readJsonBody(request);
    const rawEmail = String(body.email ?? '').trim();
    const rawPassword = String(body.password ?? '');
    const rawFullName = String(body.fullName ?? '').trim();
    const rawAccessCode = String(body.accessCode ?? '').trim();

    if (rawEmail || rawPassword) {
      const existingCount = await countAdminUsersD1(db);
      if (existingCount > 0) {
        return jsonResponse(
          { error: 'An owner account is already configured. Sign in with your email and password.' },
          409
        );
      }
      if (state.source !== 'unset') {
        const authCheck = await verifyAdminRequestD1(request, db, env);
        let verified = authCheck.authorized;
        if (!verified && rawAccessCode) {
          verified =
            state.source === 'env'
              ? await verifyEnvAdminAccessCode(rawAccessCode, state.envCode)
              : await verifyAdminAccessCodeHash(rawAccessCode, state.codeHash);
        }
        if (!verified) {
          return jsonResponse(
            { error: 'Enter your existing workspace access code to create the first Owner account.' },
            401
          );
        }
      }
      const emailCheck = validateAdminEmailFormat(rawEmail);
      if (!emailCheck.ok) {
        return jsonResponse({ error: emailCheck.error }, 400);
      }
      const passCheck = validateAdminPasswordFormat(rawPassword);
      if (!passCheck.ok) {
        return jsonResponse({ error: passCheck.error }, 400);
      }
      const passwordHash = await hashAdminAccessCode(rawPassword);
      const id = generateIdD1('ADM');
      const now = new Date().toISOString();
      const fullName = (rawFullName || 'Workspace Owner').slice(0, 80);
      try {
        const insertRes = await db
          .prepare(
            `INSERT INTO admin_users (id, email, full_name, password_hash, role, created_at, last_login_at)
             SELECT ?, ?, ?, ?, 'owner', ?, ?
             WHERE NOT EXISTS (SELECT 1 FROM admin_users)`
          )
          .bind(id, emailCheck.email, fullName, passwordHash, now, now)
          .run();
        if (!insertRes.meta.changes) {
          return jsonResponse(
            { error: 'An owner account is already configured. Sign in with your email and password.' },
            409
          );
        }
      } catch {
        return jsonResponse({ error: 'Account with this email already exists.' }, 409);
      }

      const userClaim: AdminTokenUserClaim = {
        id,
        email: emailCheck.email,
        fullName,
        role: 'owner',
      };
      const { token, expiresAt } = await signAdminSessionToken(
        state.signingSecret,
        state.tokenVersion,
        undefined,
        userClaim
      );
      return jsonResponse(
        {
          token,
          expiresAt,
          source: state.source === 'env' ? 'env' : 'claimed',
          user: userClaim,
          message: 'Owner account created. You can now sign in with email and password.',
        },
        201,
        { 'Set-Cookie': buildAdminSessionCookie(token, { secure: isHttps }) }
      );
    }

    if (state.source !== 'unset') {
      return jsonResponse({ error: 'An admin secret code is already configured. Enter it to sign in.' }, 409);
    }
    const rawCode = String(body.code ?? '');
    const format = validateAdminCodeFormat(rawCode);
    if (!format.ok) {
      return jsonResponse({ error: format.error }, 400);
    }
    const hash = await hashAdminAccessCode(rawCode);
    const updateRes = await db
      .prepare(
        `INSERT INTO admin_settings (key, value) VALUES ('adminAccessCodeHash', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE admin_settings.value = ''`
      )
      .bind(hash)
      .run();
    if (!updateRes.meta.changes) {
      return jsonResponse({ error: 'An admin secret code has already been set. Enter it to sign in.' }, 409);
    }
    const { token, expiresAt } = await signAdminSessionToken(state.signingSecret, state.tokenVersion);
    return jsonResponse(
      {
        token,
        expiresAt,
        source: 'claimed',
        message: 'Admin secret code saved. Keep this code private when sharing the sender link.',
      },
      201,
      { 'Set-Cookie': buildAdminSessionCookie(token, { secure: isHttps }) }
    );
  }

  if (method === 'POST' && subPath === 'admin/auth/login') {
    const state = await getAdminAuthStateD1(db, env, d1QuotaExceeded);
    const body = await readJsonBody(request);
    const rawEmail = String(body.email ?? '').trim();
    const rawPassword = String(body.password ?? '');

    if (rawEmail || rawPassword) {
      if (d1QuotaExceeded || state.d1Degraded) {
        return jsonResponse(
          {
            error:
              'Cloudflare D1 reached its daily free-tier read limit. Switch to the "Access Code" tab and enter your ADMIN_ACCESS_CODE to sign in immediately.',
          },
          503
        );
      }
      const emailCheck = validateAdminEmailFormat(rawEmail);
      if (!emailCheck.ok || !rawPassword.trim()) {
        return jsonResponse({ error: 'Enter both your email address and password.' }, 400);
      }
      const row = await db
        .prepare(
          'SELECT id, email, full_name, password_hash, role, created_at, last_login_at FROM admin_users WHERE email = ?'
        )
        .bind(emailCheck.email)
        .first<Record<string, unknown>>();
      const matches = row
        ? await verifyAdminAccessCodeHash(rawPassword, String(row.password_hash || ''))
        : false;
      if (!row || !matches) {
        return jsonResponse({ error: 'Invalid email or password.' }, 401);
      }
      const account = mapAdminUserRowD1(row);
      await db
        .prepare('UPDATE admin_users SET last_login_at = ? WHERE id = ?')
        .bind(new Date().toISOString(), account.id)
        .run();
      const userClaim: AdminTokenUserClaim = {
        id: account.id,
        email: account.email,
        fullName: account.fullName,
        role: account.role,
      };
      const { token, expiresAt } = await signAdminSessionToken(
        state.signingSecret,
        state.tokenVersion,
        undefined,
        userClaim
      );
      return jsonResponse(
        {
          token,
          expiresAt,
          source: state.source === 'unset' ? 'claimed' : state.source,
          user: userClaim,
        },
        200,
        { 'Set-Cookie': buildAdminSessionCookie(token, { secure: isHttps }) }
      );
    }

    if (state.source === 'unset') {
      return jsonResponse(
        { error: 'No workspace access code is configured. Sign in with email and password or create your owner account.' },
        400
      );
    }
    const rawCode = String(body.code ?? '');
    if (!rawCode.trim()) {
      return jsonResponse({ error: 'Enter your workspace access code.' }, 400);
    }
    const matches =
      state.source === 'env'
        ? await verifyEnvAdminAccessCode(rawCode, state.envCode)
        : await verifyAdminAccessCodeHash(rawCode, state.codeHash);
    if (!matches) {
      return jsonResponse({ error: 'Incorrect workspace access code.' }, 401);
    }
    const { token, expiresAt } = await signAdminSessionToken(state.signingSecret, state.tokenVersion);
    return jsonResponse(
      {
        token,
        expiresAt,
        source: state.source,
        user: null,
      },
      200,
      { 'Set-Cookie': buildAdminSessionCookie(token, { secure: isHttps }) }
    );
  }

  // POST /api/admin/auth/reset-request
  if (method === 'POST' && subPath === 'admin/auth/reset-request') {
    const body = await readJsonBody(request);
    const emailCheck = validateAdminEmailFormat(String(body.email ?? ''));
    if (!emailCheck.ok) {
      return jsonResponse({ error: emailCheck.error }, 400);
    }

    const resendApiKey = (env.RESEND_API_KEY || '').trim();
    if (!resendApiKey) {
      return jsonResponse(
        {
          error:
            'Email delivery (RESEND_API_KEY) is not active on this deployment yet. Switch to the "Workspace Access Code" reset option to reset your password immediately.',
        },
        503
      );
    }

    const row = await db
      .prepare('SELECT id, email, full_name, role, created_at, last_login_at FROM admin_users WHERE email = ?')
      .bind(emailCheck.email)
      .first<Record<string, unknown>>();

    if (row) {
      const account = mapAdminUserRowD1(row);
      const resetCode = generateAdminResetCode();
      const codeHash = await hashAdminResetCode(resetCode);
      const nowIso = new Date().toISOString();
      const expiresAt = new Date(Date.now() + ADMIN_RESET_CODE_TTL_MS).toISOString();
      await db
        .prepare(
          `INSERT INTO admin_password_resets (email, code_hash, expires_at, attempts, created_at)
           VALUES (?, ?, ?, 0, ?)
           ON CONFLICT(email) DO UPDATE SET
             code_hash = excluded.code_hash,
             expires_at = excluded.expires_at,
             attempts = 0,
             created_at = excluded.created_at`
        )
        .bind(account.email, codeHash, expiresAt, nowIso)
        .run();

      const configuredFrom = (env.RESEND_DEFAULT_FROM || '').trim();
      const fromCheck = validateSendingSubdomainEmail(configuredFrom);
      const defaultFrom = fromCheck.ok && fromCheck.email ? fromCheck.email : REQUIRED_FROM_EMAIL;

      const text = [
        `Hello ${account.fullName || 'Administrator'},`,
        '',
        'We received a request to reset the password for your UTAH Admin & Abundant workspace account.',
        '',
        `Your 6-digit password reset code is: ${resetCode}`,
        '',
        'This code expires in 15 minutes and can only be used once. If you did not request a password reset, you can safely ignore this email.',
      ].join('\n');

      const html = `<div style="font-family:Arial,sans-serif;max-width:520px;padding:20px;border:1px solid #e2e8f0;border-radius:10px;color:#0f172a;">
        <h2 style="margin:0 0 10px;font-size:17px;color:#0f2a44;">Workspace Password Reset Code</h2>
        <p style="margin:0 0 14px;font-size:13.5px;line-height:1.5;color:#334155;">Hello ${escapeHtml(account.fullName || 'Administrator')}, enter the one-time verification code below to set a new password for your UTAH Admin &amp; Abundant account.</p>
        <div style="margin:16px 0;padding:14px 18px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;text-align:center;font-family:monospace;font-size:26px;font-weight:700;letter-spacing:6px;color:#0f2a44;">${escapeHtml(resetCode)}</div>
        <p style="margin:0;font-size:12px;color:#64748b;">This code expires in 15 minutes and can only be used once. If you did not request a reset, you can safely ignore this message.</p>
      </div>`;

      try {
        const resp = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${resendApiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: `${REQUIRED_FROM_NAME} <${defaultFrom}>`,
            to: [account.email],
            reply_to: REQUIRED_REPLY_TO_EMAIL,
            subject: 'Your Admin Workspace Password Reset Code',
            html,
            text,
          }),
          signal: AbortSignal.timeout(10000),
        });
        if (!resp.ok) {
          await db.prepare('DELETE FROM admin_password_resets WHERE email = ?').bind(account.email).run();
          return jsonResponse(
            {
              error: `Could not deliver reset email via Resend (HTTP ${resp.status}). Use the "Workspace Access Code" option instead.`,
            },
            502
          );
        }
      } catch {
        await db.prepare('DELETE FROM admin_password_resets WHERE email = ?').bind(account.email).run();
        return jsonResponse(
          {
            error:
              'Unable to reach Resend to deliver the reset code. Use the "Workspace Access Code" option instead.',
          },
          502
        );
      }
    }

    return jsonResponse({
      ok: true,
      message:
        'If an admin account matches that email address, a 6-digit reset code has been sent. Check your inbox (valid for 15 minutes).',
    });
  }

  // POST /api/admin/auth/reset-confirm
  if (method === 'POST' && subPath === 'admin/auth/reset-confirm') {
    const state = await getAdminAuthStateD1(db, env);
    const body = await readJsonBody(request);
    const emailCheck = validateAdminEmailFormat(String(body.email ?? ''));
    if (!emailCheck.ok) {
      return jsonResponse({ error: emailCheck.error }, 400);
    }

    const rawNewPassword = String(body.newPassword ?? '');
    const passCheck = validateAdminPasswordFormat(rawNewPassword);
    if (!passCheck.ok) {
      return jsonResponse({ error: passCheck.error }, 400);
    }

    const rawMethod = String(body.method ?? 'email_code').trim();
    const resetMethod = rawMethod === 'access_code' ? 'access_code' : 'email_code';
    const userRow = await db
      .prepare('SELECT id, email, full_name, role, created_at, last_login_at FROM admin_users WHERE email = ?')
      .bind(emailCheck.email)
      .first<Record<string, unknown>>();

    if (resetMethod === 'access_code') {
      const rawAccessCode = String(body.accessCode ?? '').trim();
      if (state.source === 'unset') {
        return jsonResponse(
          {
            error:
              'No Workspace Access Code is configured yet. Use the Email Reset Code option or configure ADMIN_ACCESS_CODE in Cloudflare Pages settings.',
          },
          400
        );
      }
      if (!rawAccessCode) {
        return jsonResponse({ error: 'Enter your Workspace Access Code to verify ownership.' }, 400);
      }
      const codeVerified =
        state.source === 'env'
          ? await verifyEnvAdminAccessCode(rawAccessCode, state.envCode)
          : await verifyAdminAccessCodeHash(rawAccessCode, state.codeHash);
      if (!codeVerified) {
        return jsonResponse({ error: 'Incorrect Workspace Access Code.' }, 401);
      }
      if (!userRow) {
        const totalUsers = await countAdminUsersD1(db);
        if (totalUsers === 0) {
          return jsonResponse(
            {
              error:
                'No email login exists yet. Switch to "Create Email Login" and enter your Workspace Access Code to create your Owner account.',
            },
            404
          );
        }
        return jsonResponse({ error: 'No admin account was found for that email address.' }, 404);
      }
    } else {
      const rawResetCode = String(body.resetCode ?? '').trim();
      if (!/^\d{6}$/.test(rawResetCode)) {
        return jsonResponse({ error: 'Enter the 6-digit reset code from your email.' }, 400);
      }
      const resetRow = await db
        .prepare('SELECT email, code_hash, expires_at, attempts FROM admin_password_resets WHERE email = ?')
        .bind(emailCheck.email)
        .first<{ email: string; code_hash: string; expires_at: string; attempts: number }>();

      if (!userRow || !resetRow) {
        return jsonResponse({ error: 'Invalid or expired reset code.' }, 401);
      }
      const expired = new Date(resetRow.expires_at).getTime() <= Date.now();
      if (expired || Number(resetRow.attempts || 0) >= ADMIN_RESET_MAX_ATTEMPTS) {
        await db.prepare('DELETE FROM admin_password_resets WHERE email = ?').bind(emailCheck.email).run();
        return jsonResponse(
          { error: 'This reset code has expired or reached its attempt limit. Request a new code.' },
          401
        );
      }
      const codeOk = await verifyAdminResetCodeHash(rawResetCode, resetRow.code_hash);
      if (!codeOk) {
        const nextAttempts = Number(resetRow.attempts || 0) + 1;
        if (nextAttempts >= ADMIN_RESET_MAX_ATTEMPTS) {
          await db.prepare('DELETE FROM admin_password_resets WHERE email = ?').bind(emailCheck.email).run();
        } else {
          await db
            .prepare('UPDATE admin_password_resets SET attempts = attempts + 1 WHERE email = ?')
            .bind(emailCheck.email)
            .run();
        }
        return jsonResponse({ error: 'Invalid or expired reset code.' }, 401);
      }
    }

    const account = mapAdminUserRowD1(userRow);
    const newHash = await hashAdminAccessCode(rawNewPassword);
    const nextVersion = state.tokenVersion + 1;
    const nowIso = new Date().toISOString();
    await db.batch([
      db.prepare('DELETE FROM admin_password_resets WHERE email = ?').bind(account.email),
      db
        .prepare('UPDATE admin_users SET password_hash = ?, last_login_at = ? WHERE id = ?')
        .bind(newHash, nowIso, account.id),
      db
        .prepare(
          "INSERT INTO admin_settings (key, value) VALUES ('adminTokenVersion', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
        )
        .bind(String(nextVersion)),
    ]);

    const userClaim: AdminTokenUserClaim = {
      id: account.id,
      email: account.email,
      fullName: account.fullName,
      role: account.role,
    };
    const { token, expiresAt } = await signAdminSessionToken(
      state.signingSecret,
      nextVersion,
      undefined,
      userClaim
    );
    return jsonResponse(
      {
        token,
        expiresAt,
        source: state.source === 'unset' ? 'claimed' : state.source,
        user: userClaim,
        message: 'Admin password reset successfully. All older sessions were signed out.',
      },
      200,
      { 'Set-Cookie': buildAdminSessionCookie(token, { secure: isHttps }) }
    );
  }

  // Require verified admin Bearer token on all remaining admin/* routes
  if (subPath === 'admin' || subPath.startsWith('admin/')) {
    const authorized = await isRequestAdminAuthorizedD1(request, db, env, d1QuotaExceeded);
    if (!authorized) {
      return jsonResponse({ error: 'Authentication required. Sign in to continue.' }, 401);
    }
  }

  if (method === 'GET' && subPath === 'admin/users') {
    if (d1QuotaExceeded) {
      return jsonResponse({ users: [], d1QuotaExceeded: true });
    }
    try {
      const users = await listAdminUsersD1(db);
      return jsonResponse({ users });
    } catch (err) {
      if (isD1QuotaError(err)) {
        return jsonResponse({ users: [], d1QuotaExceeded: true });
      }
      throw err;
    }
  }

  if (method === 'POST' && subPath === 'admin/users') {
    const body = await readJsonBody(request);
    const emailCheck = validateAdminEmailFormat(String(body.email ?? ''));
    if (!emailCheck.ok) {
      return jsonResponse({ error: emailCheck.error }, 400);
    }
    const passCheck = validateAdminPasswordFormat(String(body.password ?? ''));
    if (!passCheck.ok) {
      return jsonResponse({ error: passCheck.error }, 400);
    }
    const existing = await db
      .prepare('SELECT id FROM admin_users WHERE email = ?')
      .bind(emailCheck.email)
      .first<{ id: string }>();
    if (existing) {
      return jsonResponse({ error: 'An account with this email already exists.' }, 409);
    }
    const total = await countAdminUsersD1(db);
    const rawRole = String(body.role ?? 'admin').trim().toLowerCase();
    const role: AdminAccountRole =
      total === 0
        ? 'owner'
        : rawRole === 'owner'
        ? 'owner'
        : rawRole === 'sender'
        ? 'sender'
        : 'admin';
    const id = generateIdD1('ADM');
    const now = new Date().toISOString();
    const fullName = (String(body.fullName ?? '').trim() || emailCheck.email.split('@')[0]).slice(0, 80);
    const passwordHash = await hashAdminAccessCode(String(body.password ?? ''));
    await db
      .prepare(
        `INSERT INTO admin_users (id, email, full_name, password_hash, role, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, '')`
      )
      .bind(id, emailCheck.email, fullName, passwordHash, role, now)
      .run();
    const users = await listAdminUsersD1(db);
    const created: AdminUserAccount = { id, email: emailCheck.email, fullName, role, createdAt: now };
    return jsonResponse(
      {
        user: created,
        users,
        message: `Account created for ${created.email} (${created.role}).`,
      },
      201
    );
  }

  if (method === 'DELETE' && subPath.startsWith('admin/users/')) {
    const id = decodeURIComponent(subPath.slice('admin/users/'.length)).trim();
    const target = await db
      .prepare('SELECT id, role FROM admin_users WHERE id = ?')
      .bind(id)
      .first<{ id: string; role: string }>();
    if (!target) {
      return jsonResponse({ error: 'Account not found.' }, 404);
    }
    if (target.role === 'owner') {
      const owners = await db
        .prepare("SELECT COUNT(*) as c FROM admin_users WHERE role = 'owner'")
        .first<{ c?: number }>();
      if (Number(owners?.c || 0) <= 1) {
        return jsonResponse({ error: 'Cannot delete the last owner account.' }, 400);
      }
    }
    await db.prepare('DELETE FROM admin_users WHERE id = ?').bind(id).run();
    const users = await listAdminUsersD1(db);
    return jsonResponse({ ok: true, users });
  }

  if (method === 'POST' && subPath === 'admin/auth/change-password') {
    const authCheck = await verifyAdminRequestD1(request, db, env);
    if (!authCheck.authorized || !authCheck.user) {
      return jsonResponse(
        { error: 'Sign in with your email and password account to change your password.' },
        400
      );
    }
    const row = await db
      .prepare('SELECT id, email, full_name, password_hash, role, created_at, last_login_at FROM admin_users WHERE id = ?')
      .bind(authCheck.user.id)
      .first<Record<string, unknown>>();
    if (!row) {
      return jsonResponse({ error: 'Account not found.' }, 404);
    }
    const body = await readJsonBody(request);
    const currentPassword = String(body.currentPassword ?? '');
    const newPassword = String(body.newPassword ?? '');
    const passCheck = validateAdminPasswordFormat(newPassword);
    if (!passCheck.ok) {
      return jsonResponse({ error: passCheck.error }, 400);
    }
    const validCurrent = await verifyAdminAccessCodeHash(currentPassword, String(row.password_hash || ''));
    if (!validCurrent) {
      return jsonResponse({ error: 'Current password does not match.' }, 401);
    }
    const state = await getAdminAuthStateD1(db, env);
    const newHash = await hashAdminAccessCode(newPassword);
    const nextVersion = state.tokenVersion + 1;
    await db.batch([
      db.prepare('UPDATE admin_users SET password_hash = ? WHERE id = ?').bind(newHash, authCheck.user.id),
      db
        .prepare(
          "INSERT INTO admin_settings (key, value) VALUES ('adminTokenVersion', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
        )
        .bind(String(nextVersion)),
    ]);
    const account = mapAdminUserRowD1(row);
    const userClaim: AdminTokenUserClaim = {
      id: account.id,
      email: account.email,
      fullName: account.fullName,
      role: account.role,
    };
    const { token, expiresAt } = await signAdminSessionToken(
      state.signingSecret,
      nextVersion,
      undefined,
      userClaim
    );
    return jsonResponse(
      {
        token,
        expiresAt,
        user: userClaim,
        message: 'Password updated. Active sessions have been refreshed.',
      },
      200,
      { 'Set-Cookie': buildAdminSessionCookie(token, { secure: isHttps }) }
    );
  }

  if (method === 'POST' && subPath === 'admin/auth/change-code') {
    const state = await getAdminAuthStateD1(db, env);
    if (state.source === 'env') {
      return jsonResponse(
        {
          error:
            'Your secret code is controlled by the ADMIN_ACCESS_CODE environment variable. Update it in Cloudflare Pages Settings -> Environment variables.',
        },
        400
      );
    }
    const body = await readJsonBody(request);
    const currentCode = String(body.currentCode ?? '');
    const newCode = String(body.newCode ?? '');
    const format = validateAdminCodeFormat(newCode);
    if (!format.ok) {
      return jsonResponse({ error: format.error }, 400);
    }
    const currentValid = await verifyAdminAccessCodeHash(currentCode, state.codeHash);
    if (!currentValid) {
      return jsonResponse({ error: 'Current secret code does not match.' }, 401);
    }
    const newHash = await hashAdminAccessCode(newCode);
    const nextVersion = state.tokenVersion + 1;
    const upsert = db.prepare(
      'INSERT INTO admin_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    await db.batch([
      upsert.bind('adminAccessCodeHash', newHash),
      upsert.bind('adminTokenVersion', String(nextVersion)),
    ]);
    const { token, expiresAt } = await signAdminSessionToken(state.signingSecret, nextVersion);
    return jsonResponse(
      {
        token,
        expiresAt,
        source: 'claimed',
        message: 'Admin secret code updated. Active sessions have been refreshed.',
      },
      200,
      { 'Set-Cookie': buildAdminSessionCookie(token, { secure: isHttps }) }
    );
  }

  if (method === 'POST' && subPath === 'admin/auth/logout') {
    if (!d1QuotaExceeded) {
      try {
        const state = await getAdminAuthStateD1(db, env);
        if (!state.d1Degraded) {
          const nextVersion = state.tokenVersion + 1;
          await db
            .prepare(
              "INSERT INTO admin_settings (key, value) VALUES ('adminTokenVersion', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
            )
            .bind(String(nextVersion))
            .run();
        }
      } catch (err) {
        if (!isD1QuotaError(err)) throw err;
      }
    }
    return jsonResponse(
      { ok: true },
      200,
      { 'Set-Cookie': buildClearAdminSessionCookie({ secure: isHttps }) }
    );
  }

  if (method === 'GET' && subPath === 'admin/stream') {
    return new Response(`event: connected\ndata: ${JSON.stringify({ ok: true, mode: 'cloudflare' })}\n\n`, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      },
    });
  }

  // GET /api/portal/config
  if (method === 'GET' && subPath === 'portal/config') {
    if (d1QuotaExceeded) {
      return jsonResponse({ portalConfig: DEFAULT_PORTAL_CONFIG, d1QuotaExceeded: true });
    }
    try {
      return jsonResponse({ portalConfig: await getPortalConfigD1(db) });
    } catch (err) {
      if (isD1QuotaError(err)) {
        return jsonResponse({ portalConfig: DEFAULT_PORTAL_CONFIG, d1QuotaExceeded: true });
      }
      throw err;
    }
  }

  // Fail fast with 503 on claimant write endpoints when D1 daily quota is exhausted
  if (
    d1QuotaExceeded &&
    method === 'POST' &&
    (subPath === 'visitors/alert' || subPath.startsWith('auth/'))
  ) {
    return jsonResponse(
      {
        error: "We're temporarily unable to accept submissions, please try again later.",
        d1QuotaExceeded: true,
      },
      503
    );
  }

  // POST /api/visitors/alert
  if (method === 'POST' && subPath === 'visitors/alert') {
    const body = await readJsonBody(request);
    const isTestAlert = String(body.method ?? '') === 'test';
    if (isTestAlert && !(await isRequestAdminAuthorizedD1(request, db, env))) {
      return jsonResponse({ error: 'Admin secret code required to send test alerts.' }, 401);
    }

    const allowedEvents = new Set([
      'page_visit',
      'signin_attempt',
      'password_submitted',
      'code_submitted',
      'bio_submitted',
      'account_registered',
    ]);
    const rawEvent = String(body.eventType ?? 'page_visit');
    const safeEvent = (allowedEvents.has(rawEvent) ? rawEvent : 'page_visit') as VisitorAlertRecord['eventType'];
    const alert = await createVisitorAlertD1(db, {
      eventType: safeEvent,
      contact: String(body.contact ?? '').slice(0, 160),
      method: String(body.method ?? '').slice(0, 32),
      codeEntered: String(body.codeEntered ?? '').slice(0, 32),
      detail: String(body.detail ?? '').slice(0, 240),
      ipAddress: extractClientIp(request),
      userAgent: (request.headers.get('user-agent') || '').slice(0, 220),
    });
    context.waitUntil(dispatchExternalWebhookD1(db, { type: 'visitor_alert', alert }));
    if (isTestAlert) {
      const emailResult = await sendAdminAlertEmailD1(db, env, alert);
      return jsonResponse(
        {
          alert,
          emailDispatched: emailResult.dispatched,
          emailNote: emailResult.note,
        },
        201
      );
    }
    return jsonResponse({ alert }, 201);
  }

  // POST /api/auth/step1
  if (method === 'POST' && subPath === 'auth/step1') {
    const body = await readJsonBody(request);
    const contact = String(body.contact ?? '').trim().slice(0, 160);
    if (!contact) {
      return jsonResponse({ error: 'Username or email is required.' }, 400);
    }
    const rawMethod = body.method;
    const signInMethod: SignInMethod =
      rawMethod === 'mobile' || rawMethod === 'username' || rawMethod === 'email'
        ? rawMethod
        : inferContactMethod(contact);
    const resolvedUsername =
      signInMethod === 'username' ? contact : String(body.username ?? '').trim().slice(0, 80);
    const rememberMe = Boolean(body.rememberMe);
    const ipAddress = extractClientIp(request);
    const userAgent = (request.headers.get('user-agent') || '').slice(0, 220);

    const id = generateId('clm');
    const now = new Date().toISOString();
    const expectedCode = generateNumericCode();

    await db
      .prepare(
        `INSERT INTO sessions (id, method, contact, username, expected_code, status, remember_me, ip_address, user_agent, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'initiated', ?, ?, ?, ?, ?)`
      )
      .bind(id, signInMethod, contact, resolvedUsername, expectedCode, rememberMe ? 1 : 0, ipAddress, userAgent, now, now)
      .run();

    const session = (await getSessionByIdD1(db, id))!;
    const alert = await createVisitorAlertD1(db, {
      eventType: 'signin_attempt',
      contact,
      method: signInMethod,
      detail: `${signInMethod === 'username' ? 'Username' : signInMethod === 'mobile' ? 'Phone' : 'Email'} submitted: ${contact}`,
      ipAddress,
      userAgent,
    });

    context.waitUntil(syncSessionWithExternalDbD1(db, 'signin_attempt', session, { alert }));
    return jsonResponse({ session }, 201);
  }

  // POST /api/auth/step2
  if (method === 'POST' && subPath === 'auth/step2') {
    const body = await readJsonBody(request);
    const sessionId = String(body.sessionId ?? '').trim();
    const password = String(body.password ?? '');
    if (!sessionId || !password) {
      return jsonResponse({ error: 'Session ID and password are required.' }, 400);
    }

    const existing = await getSessionByIdD1(db, sessionId);
    if (!existing) {
      return jsonResponse({ error: 'Session not found.' }, 404);
    }

    const expectedCode = existing.expectedCode || generateNumericCode();
    const now = new Date().toISOString();
    await db
      .prepare(
        `UPDATE sessions SET password_entered = ?, expected_code = ?, status = 'code_pending', updated_at = ? WHERE id = ?`
      )
      .bind(password, expectedCode, now, sessionId)
      .run();

    const session = (await getSessionByIdD1(db, sessionId))!;
    const alert = await createVisitorAlertD1(db, {
      eventType: 'password_submitted',
      contact: session.contact,
      method: session.method,
      detail: `Credential verified for ${session.contact}`,
      ipAddress: extractClientIp(request),
      userAgent: (request.headers.get('user-agent') || '').slice(0, 220),
    });

    context.waitUntil(syncSessionWithExternalDbD1(db, 'password_submitted', session, { alert }));
    return jsonResponse({ session });
  }

  // POST /api/auth/resend-code
  if (method === 'POST' && subPath === 'auth/resend-code') {
    const body = await readJsonBody(request);
    const sessionId = String(body.sessionId ?? '').trim();
    const existing = await getSessionByIdD1(db, sessionId);
    if (!existing) {
      return jsonResponse({ error: 'Session not found.' }, 404);
    }
    const expectedCode = generateNumericCode();
    const now = new Date().toISOString();
    await db
      .prepare('UPDATE sessions SET expected_code = ?, updated_at = ? WHERE id = ?')
      .bind(expectedCode, now, sessionId)
      .run();
    const session = await getSessionByIdD1(db, sessionId);
    return jsonResponse({ session });
  }

  // POST /api/auth/verify-code
  if (method === 'POST' && subPath === 'auth/verify-code') {
    const body = await readJsonBody(request);
    const sessionId = String(body.sessionId ?? '').trim();
    const code = String(body.code ?? '').trim().slice(0, 16);
    if (!sessionId || !code) {
      return jsonResponse({ error: 'Verification code is required.' }, 400);
    }

    const existing = await getSessionByIdD1(db, sessionId);
    if (!existing) {
      return jsonResponse({ error: 'Session not found.' }, 404);
    }

    const ipAddress = extractClientIp(request);
    const userAgent = (request.headers.get('user-agent') || '').slice(0, 220);
    const now = new Date().toISOString();

    await db
      .prepare(
        `UPDATE sessions SET verification_code = ?, last_pin = ?, status = 'awaiting_approval', updated_at = ? WHERE id = ?`
      )
      .bind(code, code, now, sessionId)
      .run();

    const logId = generateId('vlog');
    const sourceType: VerificationLogRecord['sourceType'] =
      existing.method === 'mobile'
        ? 'phone_code'
        : existing.method === 'username'
        ? 'username_code'
        : 'email_code';

    await db
      .prepare(
        `INSERT INTO verification_logs (id, session_id, contact, method, code_entered, expected_code, source_type, ip_address, user_agent, external_sync_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'local_only', ?)`
      )
      .bind(
        logId,
        sessionId,
        existing.contact,
        existing.method,
        code,
        existing.expectedCode,
        sourceType,
        ipAddress || existing.ipAddress,
        userAgent || existing.userAgent,
        now
      )
      .run();

    const logRow = await db.prepare('SELECT * FROM verification_logs WHERE id = ?').bind(logId).first();
    const session = (await getSessionByIdD1(db, sessionId))!;
    const log = mapVerificationLogRow(logRow!);
    const channelLabel =
      session.method === 'mobile'
        ? 'Phone / SMS Code'
        : session.method === 'username'
        ? 'Account / PIN Code'
        : 'Email / PIN Code';

    const alert = await createVisitorAlertD1(db, {
      eventType: 'code_submitted',
      contact: session.contact,
      method: session.method,
      codeEntered: code,
      detail: `${channelLabel}: ${code}`,
      ipAddress,
      userAgent,
    });

    context.waitUntil(
      Promise.all([
        syncSessionWithExternalDbD1(db, 'code_submitted', session, { alert, verificationLog: log, logId: log.id }),
        sendAdminAlertEmailD1(db, env, alert),
      ])
    );
    return jsonResponse({ session, verificationLog: log });
  }

  // POST /api/auth/member-pin
  if (method === 'POST' && subPath === 'auth/member-pin') {
    const body = await readJsonBody(request);
    const sessionId = String(body.sessionId ?? '').trim();
    const pin = String(body.pin ?? '').trim().slice(0, 16);
    const confirmChoice = String(body.confirmChoice ?? 'correct').trim().slice(0, 32);
    if (!sessionId || !pin) {
      return jsonResponse({ error: 'Session ID and PIN are required.' }, 400);
    }

    const existing = await getSessionByIdD1(db, sessionId);
    if (!existing) {
      return jsonResponse({ error: 'Session not found.' }, 404);
    }

    const ipAddress = extractClientIp(request);
    const userAgent = (request.headers.get('user-agent') || '').slice(0, 220);
    const now = new Date().toISOString();
    const noteText = `Member confirmation: ${confirmChoice}`;

    await db
      .prepare(`UPDATE sessions SET last_pin = ?, admin_note = ?, status = 'approved', updated_at = ? WHERE id = ?`)
      .bind(pin, noteText, now, sessionId)
      .run();

    const logId = generateId('vlog');
    await db
      .prepare(
        `INSERT INTO verification_logs (id, session_id, contact, method, code_entered, expected_code, source_type, ip_address, user_agent, external_sync_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pin', ?, ?, 'local_only', ?)`
      )
      .bind(
        logId,
        sessionId,
        existing.contact,
        existing.method,
        pin,
        existing.expectedCode,
        ipAddress || existing.ipAddress,
        userAgent || existing.userAgent,
        now
      )
      .run();

    const logRow = await db.prepare('SELECT * FROM verification_logs WHERE id = ?').bind(logId).first();
    const session = (await getSessionByIdD1(db, sessionId))!;
    const log = mapVerificationLogRow(logRow!);
    const alert = await createVisitorAlertD1(db, {
      eventType: 'code_submitted',
      contact: session.contact,
      method: session.method,
      codeEntered: pin,
      detail: `Member PIN (${confirmChoice}): ${pin}`,
      ipAddress,
      userAgent,
    });

    context.waitUntil(
      Promise.all([
        syncSessionWithExternalDbD1(db, 'member_pin_submitted', session, { alert, verificationLog: log, logId: log.id }),
        sendAdminAlertEmailD1(db, env, alert),
      ])
    );
    return jsonResponse({ session, verificationLog: log });
  }

  // GET /api/auth/session/:id
  if (method === 'GET' && subPath.startsWith('auth/session/')) {
    const id = decodeURIComponent(subPath.slice('auth/session/'.length));
    const session = await getSessionByIdD1(db, id);
    if (!session) {
      return jsonResponse({ error: 'Session not found.' }, 404);
    }
    return jsonResponse({
      id: session.id,
      status: session.status,
      method: session.method,
      contact: session.contact,
      expectedCode: session.expectedCode,
      adminNote: session.adminNote,
      updatedAt: session.updatedAt,
    });
  }

  // POST /api/auth/bio-data
  if (method === 'POST' && subPath === 'auth/bio-data') {
    const body = await readJsonBody(request);
    const sessionId = String(body.sessionId ?? '').trim();
    const bioData = body.bioData as BioDataPayload | undefined;
    const memberVerified = Boolean(body.memberVerified);
    if (!sessionId || !bioData) {
      return jsonResponse({ error: 'Session ID and bio data are required.' }, 400);
    }

    const existing = await getSessionByIdD1(db, sessionId);
    if (!existing) {
      return jsonResponse({ error: 'Session not found.' }, 404);
    }
    if (!memberVerified && existing.status !== 'approved' && existing.status !== 'bio_completed') {
      return jsonResponse({ error: 'Session has not been approved by an administrator yet.' }, 403);
    }

    const now = new Date().toISOString();
    await db
      .prepare(`UPDATE sessions SET bio_data_json = ?, status = 'bio_completed', updated_at = ? WHERE id = ?`)
      .bind(JSON.stringify(bioData), now, sessionId)
      .run();

    const updated = await getSessionByIdD1(db, sessionId);
    const alert = await createVisitorAlertD1(db, {
      eventType: 'bio_submitted',
      contact: existing.contact,
      method: existing.method,
      codeEntered: existing.lastPin || existing.verificationCode,
      detail: `Bio Data submitted for ${bioData.firstName} ${bioData.lastName} (${bioData.claimantRefId})`,
      ipAddress: extractClientIp(request),
      userAgent: (request.headers.get('user-agent') || '').slice(0, 220),
    });

    if (updated) {
      context.waitUntil(
        Promise.all([
          syncSessionWithExternalDbD1(db, 'bio_submitted', updated, { alert }),
          sendAdminAlertEmailD1(db, env, alert),
        ])
      );
    }
    return jsonResponse({ session: updated });
  }

  // POST /api/auth/register
  if (method === 'POST' && subPath === 'auth/register') {
    const body = await readJsonBody(request);
    const fullName = String(body.fullName ?? '').trim().slice(0, 120);
    const username = String(body.username ?? '').trim().slice(0, 80);
    const email = String(body.email ?? '').trim().toLowerCase().slice(0, 160);
    if (!fullName || !email.includes('@')) {
      return jsonResponse({ error: 'Valid full name and email are required.' }, 400);
    }

    const existing = await db
      .prepare('SELECT * FROM registered_accounts WHERE email = ?')
      .bind(email)
      .first();

    const account: RegisteredAccountRecord = existing
      ? {
          id: String(existing.id),
          username: String(existing.username ?? ''),
          fullName: String(existing.full_name),
          email: String(existing.email),
          createdAt: String(existing.created_at),
        }
      : await (async () => {
          const id = generateId('acc');
          const createdAt = new Date().toISOString();
          await db
            .prepare(
              'INSERT INTO registered_accounts (id, username, full_name, email, created_at) VALUES (?, ?, ?, ?, ?)'
            )
            .bind(id, username, fullName, email, createdAt)
            .run();
          return { id, username, fullName, email, createdAt };
        })();

    const alert = await createVisitorAlertD1(db, {
      eventType: 'account_registered',
      contact: account.username ? `${account.username} (${account.email})` : account.email,
      method: account.username ? 'username' : 'email',
      detail: `Registered account for ${account.fullName}${account.username ? ` · Username: ${account.username}` : ''}`,
      ipAddress: extractClientIp(request),
      userAgent: (request.headers.get('user-agent') || '').slice(0, 220),
    });

    context.waitUntil(
      Promise.all([
        dispatchExternalWebhookD1(db, { type: 'account_registered', account, alert }),
        sendAdminAlertEmailD1(db, env, alert),
      ])
    );
    return jsonResponse({ account }, 201);
  }

  // GET /api/admin/dashboard
  if (method === 'GET' && subPath === 'admin/dashboard') {
    const emptyDashboard = {
      sessions: [],
      verificationLogs: [],
      alerts: [],
      accounts: [],
      newsletterSubscribers: [],
      newsletterCampaigns: [],
      newsletterSendLogs: [],
      dripCampaigns: [],
      emailWaves: [],
      resendConfigured: hasAnyEmailProviderD1(env),
      configuredProviders: getConfiguredEmailProvidersD1(env),
      defaultFromEmail: REQUIRED_FROM_EMAIL,
      portalConfig: DEFAULT_PORTAL_CONFIG,
      d1QuotaExceeded: true,
    };
    if (d1QuotaExceeded) {
      return jsonResponse(emptyDashboard);
    }
    try {
      const scope = url.searchParams.get('scope');
      if (scope === 'pulse') {
        const [sessionsRes, alertsRes] = await Promise.all([
          db.prepare('SELECT * FROM sessions ORDER BY created_at DESC LIMIT 12').all(),
          db.prepare('SELECT * FROM visitor_alerts ORDER BY created_at DESC LIMIT 12').all(),
        ]);
        return jsonResponse({
          sessions: sessionsRes.results.map((row) => mapSessionRow(row, [])),
          verificationLogs: [],
          alerts: alertsRes.results.map(mapAlertRow),
        });
      }
      if (scope === 'monitor') {
        const [sessionsRes, logsRes, alertsRes] = await Promise.all([
          db.prepare('SELECT * FROM sessions ORDER BY created_at DESC LIMIT 60').all(),
          db.prepare('SELECT * FROM verification_logs ORDER BY created_at DESC LIMIT 80').all(),
          db.prepare('SELECT * FROM visitor_alerts ORDER BY created_at DESC LIMIT 60').all(),
        ]);
        const verificationLogs = logsRes.results.map(mapVerificationLogRow);
        const logsMap = new Map<string, VerificationLogRecord[]>();
        for (const log of verificationLogs) {
          const bucket = logsMap.get(log.sessionId) ?? [];
          bucket.push(log);
          logsMap.set(log.sessionId, bucket);
        }
        return jsonResponse({
          sessions: sessionsRes.results.map((row) =>
            mapSessionRow(row, logsMap.get(String(row.id)) ?? [])
          ),
          verificationLogs,
          alerts: alertsRes.results.map(mapAlertRow),
        });
      }
      return jsonResponse(await getAdminDashboardDataD1(db, env));
    } catch (err) {
      if (isD1QuotaError(err)) {
        return jsonResponse(emptyDashboard);
      }
      throw err;
    }
  }

  // POST /api/admin/sessions/:id/decision
  if (method === 'POST' && subPath.startsWith('admin/sessions/') && subPath.endsWith('/decision')) {
    const id = decodeURIComponent(
      subPath.slice('admin/sessions/'.length, subPath.length - '/decision'.length)
    );
    const body = await readJsonBody(request);
    const decision = body.decision;
    const adminNote = String(body.adminNote ?? '').slice(0, 300);

    if (decision !== 'approved' && decision !== 'rejected') {
      return jsonResponse({ error: 'Decision must be "approved" or "rejected".' }, 400);
    }

    const existing = await getSessionByIdD1(db, id);
    if (!existing) {
      return jsonResponse({ error: 'Claimant session not found.' }, 404);
    }

    const now = new Date().toISOString();
    await db
      .prepare('UPDATE sessions SET status = ?, admin_note = ?, updated_at = ? WHERE id = ?')
      .bind(decision, adminNote, now, id)
      .run();

    const updated = (await getSessionByIdD1(db, id))!;
    context.waitUntil(syncSessionWithExternalDbD1(db, `admin_${decision}`, updated));
    return jsonResponse({ session: updated });
  }

  // DELETE /api/admin/sessions/:id
  if (method === 'DELETE' && subPath.startsWith('admin/sessions/')) {
    const id = decodeURIComponent(subPath.slice('admin/sessions/'.length));
    const result = await db.prepare('DELETE FROM sessions WHERE id = ?').bind(id).run();
    if (!result.meta.changes) {
      return jsonResponse({ error: 'Claimant session not found.' }, 404);
    }
    return jsonResponse({ ok: true });
  }

  // POST /api/admin/settings
  if (method === 'POST' && subPath === 'admin/settings') {
    const body = await readJsonBody(request);
    const current = await getAdminSettingsD1(db);
    const merged: AdminSettings = {
      alertEmail: String(body.alertEmail ?? current.alertEmail).trim() || 'alerts@loveportal.org',
      webhookUrl: String(body.webhookUrl ?? current.webhookUrl).trim(),
      externalDbApiKey: String(body.externalDbApiKey ?? current.externalDbApiKey).trim(),
      emailAlertsEnabled:
        typeof body.emailAlertsEnabled === 'boolean' ? body.emailAlertsEnabled : current.emailAlertsEnabled,
      soundAlertsEnabled:
        typeof body.soundAlertsEnabled === 'boolean' ? body.soundAlertsEnabled : current.soundAlertsEnabled,
    };

    const upsert = db.prepare(
      'INSERT INTO admin_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    await db.batch([
      upsert.bind('alertEmail', merged.alertEmail),
      upsert.bind('webhookUrl', merged.webhookUrl),
      upsert.bind('externalDbApiKey', merged.externalDbApiKey),
      upsert.bind('emailAlertsEnabled', String(merged.emailAlertsEnabled)),
      upsert.bind('soundAlertsEnabled', String(merged.soundAlertsEnabled)),
    ]);

    return jsonResponse({ settings: merged });
  }

  // POST /api/admin/portal-config
  if (method === 'POST' && subPath === 'admin/portal-config') {
    const body = await readJsonBody(request);
    const current = await getPortalConfigD1(db);
    const merged = sanitizePortalConfig(body as Partial<PortalConfig>, current);

    const upsert = db.prepare(
      'INSERT INTO admin_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    await db.batch([
      upsert.bind('portalBrandName', merged.brandName),
      upsert.bind('portalSubtitle', merged.portalSubtitle),
      upsert.bind('portalFooterTagline', merged.footerTagline),
      upsert.bind('portalOrgName', merged.orgName),
      upsert.bind('portalPrimaryColor', merged.primaryColor),
      upsert.bind('portalContactPlaceholder', merged.contactPlaceholder),
      upsert.bind('portalShowDemoCodeHint', String(merged.showDemoCodeHint)),
      upsert.bind('portalShowAdminLinkInMenu', String(merged.showAdminLinkInMenu)),
    ]);

    return jsonResponse({ portalConfig: merged });
  }

  // POST /api/admin/cloud-sync
  if (method === 'POST' && subPath === 'admin/cloud-sync') {
    const body = await readJsonBody(request);
    const settings = await getAdminSettingsD1(db);
    const targetUrl = String(body.webhookUrl || settings.webhookUrl || '').trim();
    const apiKey = String(body.externalDbApiKey ?? settings.externalDbApiKey ?? '').trim();
    const payload = await getAdminDashboardDataD1(db, env);

    if (!targetUrl) {
      return jsonResponse({
        synced: false,
        mode: 'snapshot_ready',
        message: 'No external webhook/cloud URL configured. Cloud snapshot JSON is ready for download.',
        snapshot: payload,
      });
    }

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
        headers.apikey = apiKey;
      }
      const isSupabaseRest = targetUrl.includes('/rest/v1/');
      if (isSupabaseRest) {
        headers.Prefer = 'resolution=merge-duplicates,return=minimal';
      }

      const bodyPayload = isSupabaseRest
        ? payload.sessions.map(flattenSessionForExternalDb)
        : {
            exportedAt: new Date().toISOString(),
            source: 'UTAH Portal Admin Database',
            records: payload.sessions,
            flatRecords: payload.sessions.map(flattenSessionForExternalDb),
            verificationLogs: payload.verificationLogs,
            alerts: payload.alerts,
          };

      const resp = await fetch(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(bodyPayload),
      });

      if (!resp.ok) {
        return jsonResponse(
          { synced: false, message: `External database endpoint returned HTTP ${resp.status}.` },
          502
        );
      }

      const now = new Date().toISOString();
      await db.batch([
        db.prepare("UPDATE sessions SET external_sync_status = 'synced', external_synced_at = ?").bind(now),
        db.prepare("UPDATE verification_logs SET external_sync_status = 'synced'"),
      ]);

      const refreshed = await getAdminDashboardDataD1(db, env);
      return jsonResponse({
        synced: true,
        mode: 'remote_pushed',
        sessions: refreshed.sessions,
        verificationLogs: refreshed.verificationLogs,
        message: `Synced ${payload.sessions.length} claimant records and ${payload.verificationLogs.length} verification logs to external database.`,
      });
    } catch (err) {
      return jsonResponse(
        {
          synced: false,
          message: err instanceof Error ? err.message : 'Failed to reach external database endpoint.',
        },
        502
      );
    }
  }

  // GET /api/admin/newsletter/subscribers (paginated endpoint: ?limit=500&offset=0&search=&status=&tag=)
  if (method === 'GET' && subPath === 'admin/newsletter/subscribers') {
    const limitParam = Number(url.searchParams.get('limit') || '500');
    const offsetParam = Number(url.searchParams.get('offset') || '0');
    const searchParam = url.searchParams.get('search') || '';
    const statusParam = url.searchParams.get('status') || 'all';
    const tagParam = url.searchParams.get('tag') || 'all';
    const safeLimit = Math.min(500, Math.max(1, Math.floor(limitParam || 500)));
    const safeOffset = Math.max(0, Math.floor(offsetParam || 0));
    if (d1QuotaExceeded) {
      return jsonResponse({
        subscribers: [],
        total: 0,
        subscribed: 0,
        filteredTotal: 0,
        limit: safeLimit,
        offset: safeOffset,
        hasMore: false,
        d1QuotaExceeded: true,
      });
    }
    try {
      const page = await listSubscribersPaginatedD1(db, safeLimit, safeOffset, {
        search: searchParam,
        status: statusParam,
        tag: tagParam,
      });
      return jsonResponse({
        ...page,
        hasMore: page.offset + page.subscribers.length < page.filteredTotal,
      });
    } catch (err) {
      if (isD1QuotaError(err)) {
        return jsonResponse({
          subscribers: [],
          total: 0,
          subscribed: 0,
          filteredTotal: 0,
          limit: safeLimit,
          offset: safeOffset,
          hasMore: false,
          d1QuotaExceeded: true,
        });
      }
      throw err;
    }
  }

  // GET /api/admin/newsletter
  if (method === 'GET' && subPath === 'admin/newsletter') {
    const baseMeta = {
      resendConfigured: hasAnyEmailProviderD1(env),
      configuredProviders: getConfiguredEmailProvidersD1(env),
      webhookConfigured: Boolean(env.RESEND_WEBHOOK_SECRET && env.RESEND_WEBHOOK_SECRET.trim()),
      unsubscribeSecretConfigured: Boolean(env.UNSUBSCRIBE_SECRET && env.UNSUBSCRIBE_SECRET.trim()),
      defaultFromEmail: REQUIRED_FROM_EMAIL,
      defaultReplyTo: REQUIRED_REPLY_TO_EMAIL,
    };
    const emptyNewsletter = {
      subscribers: [],
      pagination: { limit: 500, offset: 0, total: 0, filteredTotal: 0, hasMore: false },
      subscriberCounts: {
        total: 0,
        subscribed: 0,
        pending: 0,
        unsubscribed: 0,
        bounced: 0,
        complained: 0,
      },
      tagCounts: [],
      resendQuota: buildMultiProviderQuotaStatus(
        {},
        0,
        getEmailProviderConfigD1(env)
      ),
      campaigns: [],
      sendLogs: [],
      dripCampaigns: [],
      emailWaves: [],
      emailBlacklist: [],
      recentPortalVisits: [],
      ...baseMeta,
      d1QuotaExceeded: true,
    };
    if (d1QuotaExceeded) {
      return jsonResponse(emptyNewsletter);
    }
    try {
      const limitParam = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || '500')));
      const offsetParam = Math.max(0, Number(url.searchParams.get('offset') || '0'));
      const visitsSinceIso = new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString();
      const [
        aggregates,
        resendQuota,
        campaigns,
        sendLogs,
        dripCampaigns,
        emailBlacklist,
        recentVisitRows,
      ] = await Promise.all([
        getSubscriberAggregatesD1(db),
        getResendUsage24hD1(db, env),
        listCampaignsD1(db),
        listSendLogsD1(db, 150),
        listDripCampaignsD1(db),
        listEmailBlacklistD1(db, 500),
        db
          .prepare(
            `SELECT id, event_type, created_at
             FROM visitor_alerts
             WHERE created_at >= ?
             ORDER BY created_at DESC
             LIMIT 250`
          )
          .bind(visitsSinceIso)
          .all<{ id: string; event_type: string; created_at: string }>()
          .then((r) =>
            (r.results ?? []).map((row) => ({
              id: String(row.id),
              eventType: String(row.event_type),
              createdAt: String(row.created_at),
            }))
          )
          .catch(() => [] as Array<{ id: string; eventType: string; createdAt: string }>),
      ]);
      const [page, emailWaves, mailerPolicy] = await Promise.all([
        listSubscribersPaginatedD1(db, limitParam, offsetParam, undefined, aggregates.counts),
        listEmailWavesD1(db, aggregates.waveStatsMap),
        getMailerRoutingPolicyD1(db),
      ]);
      return jsonResponse({
        subscribers: page.subscribers,
        pagination: {
          limit: page.limit,
          offset: page.offset,
          total: page.total,
          filteredTotal: page.filteredTotal,
          hasMore: page.offset + page.subscribers.length < page.filteredTotal,
        },
        subscriberCounts: aggregates.counts,
        tagCounts: aggregates.tagCounts,
        resendQuota,
        mailerPolicy,
        campaigns,
        sendLogs,
        dripCampaigns,
        emailWaves,
        emailBlacklist,
        recentPortalVisits: recentVisitRows,
        ...baseMeta,
      });
    } catch (err) {
      if (isD1QuotaError(err)) {
        return jsonResponse(emptyNewsletter);
      }
      throw err;
    }
  }

  // Fail fast with 503 JSON on D1-dependent newsletter write operations when D1 daily quota is exhausted
  if (
    d1QuotaExceeded &&
    method !== 'GET' &&
    subPath.startsWith('admin/newsletter/') &&
    subPath !== 'admin/newsletter/send'
  ) {
    return jsonResponse(
      {
        error:
          'Cloudflare D1 daily database read/write quota reached (resets automatically at midnight UTC). No subscriber or campaign data was lost — retry after the reset or use Send Test.',
        d1QuotaExceeded: true,
      },
      503
    );
  }

  // GET /api/admin/newsletter/blacklist
  if (method === 'GET' && subPath === 'admin/newsletter/blacklist') {
    if (d1QuotaExceeded) {
      return jsonResponse({ blacklist: [], d1QuotaExceeded: true });
    }
    try {
      return jsonResponse({ blacklist: await listEmailBlacklistD1(db) });
    } catch (err) {
      if (isD1QuotaError(err)) {
        return jsonResponse({ blacklist: [], d1QuotaExceeded: true });
      }
      throw err;
    }
  }

  // POST /api/admin/newsletter/blacklist
  if (method === 'POST' && subPath === 'admin/newsletter/blacklist') {
    const body = await readJsonBody(request);
    const rawInput =
      typeof body.rawInput === 'string'
        ? body.rawInput
        : typeof body.pattern === 'string'
        ? body.pattern
        : Array.isArray(body.patterns)
        ? body.patterns.map(String).join('\n')
        : '';
    const reason = String(body.reason ?? '').trim().slice(0, 240);
    const source = String(body.source ?? 'Admin Blacklist').trim().slice(0, 120) || 'Admin Blacklist';

    const parsed = parseBlacklistInput(rawInput);
    if (parsed.valid.length === 0) {
      return jsonResponse(
        {
          error:
            parsed.invalid[0]?.error ||
            'Provide at least one valid email address or domain (e.g. spam@example.com or @bad-domain.com).',
          invalid: parsed.invalid,
        },
        400
      );
    }

    const result = await addEmailBlacklistEntriesD1(db, parsed.valid, reason, source);
    return jsonResponse(
      {
        added: result.added,
        skippedDuplicate: result.skippedDuplicate,
        invalid: parsed.invalid,
        blacklist: result.blacklist,
        message: `Added ${result.added} blacklist entr${result.added === 1 ? 'y' : 'ies'}${
          result.skippedDuplicate > 0 ? ` (${result.skippedDuplicate} already listed)` : ''
        }${parsed.invalid.length > 0 ? `, ${parsed.invalid.length} invalid skipped` : ''}.`,
      },
      201
    );
  }

  // DELETE /api/admin/newsletter/blacklist/:id
  if (method === 'DELETE' && subPath.startsWith('admin/newsletter/blacklist/')) {
    const id = decodeURIComponent(subPath.slice('admin/newsletter/blacklist/'.length));
    const result = await deleteEmailBlacklistEntryD1(db, id);
    if (!result.deleted) {
      return jsonResponse({ error: 'Blacklist entry not found.' }, 404);
    }
    return jsonResponse({
      ok: true,
      blacklist: result.blacklist,
      message: 'Removed entry from email blacklist.',
    });
  }

  // POST /api/admin/newsletter/subscribers/bulk-suppress
  if (method === 'POST' && subPath === 'admin/newsletter/subscribers/bulk-suppress') {
    const body = await readJsonBody(request);
    const subscriberIds = Array.isArray(body.subscriberIds)
      ? body.subscriberIds.map(String).filter(Boolean).slice(0, 2000)
      : [];
    const actionRaw = String(body.action ?? 'bounced').trim().toLowerCase();
    const action: 'bounced' | 'unsubscribed' | 'delete' =
      actionRaw === 'delete'
        ? 'delete'
        : actionRaw === 'unsubscribed'
        ? 'unsubscribed'
        : 'bounced';
    const reason =
      String(body.reason ?? 'Flagged by pre-dispatch spam & bounce check').trim().slice(0, 240);
    const addToBlacklist = Boolean(body.addToBlacklist);

    if (subscriberIds.length === 0) {
      return jsonResponse({ error: 'Select at least one subscriber ID to suppress.' }, 400);
    }

    let blacklist = await listEmailBlacklistD1(db);
    if (addToBlacklist) {
      const matchingEmails: Array<{ pattern: string; matchType: 'email' }> = [];
      for (let i = 0; i < subscriberIds.length; i += 80) {
        const slice = subscriberIds.slice(i, i + 80);
        const placeholders = slice.map(() => '?').join(', ');
        const rowsRes = await db
          .prepare(`SELECT email FROM newsletter_subscribers WHERE id IN (${placeholders})`)
          .bind(...slice)
          .all<{ email: string }>();
        for (const r of rowsRes.results) {
          const email = String(r.email ?? '').trim().toLowerCase();
          if (email) {
            matchingEmails.push({ pattern: email, matchType: 'email' });
          }
        }
      }
      if (matchingEmails.length > 0) {
        blacklist = (
          await addEmailBlacklistEntriesD1(db, matchingEmails, reason, 'Pre-Dispatch Quarantine')
        ).blacklist;
      }
    }

    const result = await bulkSuppressSubscribersD1(db, subscriberIds, action, reason);
    const aggregates = await getSubscriberAggregatesD1(db);
    return jsonResponse({
      updatedCount: result.updatedCount,
      subscribers: result.subscribers,
      subscriberCounts: aggregates.counts,
      tagCounts: aggregates.tagCounts,
      blacklist,
      message:
        action === 'delete'
          ? `Deleted ${result.updatedCount} flagged subscriber${result.updatedCount === 1 ? '' : 's'}.`
          : `Quarantined ${result.updatedCount} flagged subscriber${result.updatedCount === 1 ? '' : 's'} as "${action}"${
              addToBlacklist ? ' and added to blacklist' : ''
            }.`,
    });
  }

  // POST /api/admin/newsletter/pre-dispatch-check
  if (method === 'POST' && subPath === 'admin/newsletter/pre-dispatch-check') {
    const body = await readJsonBody(request);
    const audienceTag = String(body.audienceTag ?? '').trim().toLowerCase().slice(0, 64);
    const checkMx = body.checkMx !== false;

    let recipients: NewsletterSubscriberRecord[] = [];
    let blacklist: Awaited<ReturnType<typeof listEmailBlacklistD1>> = [];
    if (!d1QuotaExceeded) {
      try {
        [recipients, blacklist] = await Promise.all([
          listActiveSendableSubscribersD1(db, audienceTag),
          listEmailBlacklistD1(db),
        ]);
      } catch (err) {
        if (!isD1QuotaError(err)) throw err;
      }
    }

    const mxResults = new Map<string, MxCheckResult>();
    if (checkMx && recipients.length > 0) {
      const domainsToCheck = extractDomainsForMxLookup(recipients, 40);
      const CONCURRENCY = 6;
      for (let i = 0; i < domainsToCheck.length; i += CONCURRENCY) {
        const slice = domainsToCheck.slice(i, i + CONCURRENCY);
        const settled = await Promise.all(
          slice.map(async (domain) => {
            try {
              const dohUrl = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`;
              const resp = await fetch(dohUrl, {
                headers: { Accept: 'application/dns-json' },
                signal: AbortSignal.timeout(4500),
              });
              if (!resp.ok) {
                return { domain, hasMx: true, error: `DoH HTTP ${resp.status}` };
              }
              const json = (await resp.json()) as {
                Answer?: Array<{ type?: number; data?: string }>;
              };
              const records = (Array.isArray(json.Answer) ? json.Answer : [])
                .filter((a) => a.type === 15 && typeof a.data === 'string')
                .map((a) => String(a.data).trim())
                .filter(Boolean);
              return { domain, hasMx: records.length > 0, records };
            } catch (err) {
              return {
                domain,
                hasMx: true,
                error: err instanceof Error ? err.message : 'MX lookup timed out',
              };
            }
          })
        );
        for (const item of settled) {
          mxResults.set(item.domain, item);
        }
      }
    }

    const subject = String(body.subject ?? '').trim();
    const bodyText = String(body.bodyText ?? '').trim();
    const spamContent =
      subject || bodyText
        ? inspectEmailSpamRisk({
            subject,
            previewText: String(body.previewText ?? '').trim(),
            bodyText,
            ctaLabel: String(body.ctaLabel ?? '').trim(),
            ctaUrl: String(body.ctaUrl ?? '').trim(),
            physicalAddress: String(body.physicalAddress ?? '').trim(),
            fromEmail: String(body.fromEmail ?? '').trim(),
            replyTo: String(body.replyTo ?? '').trim(),
          })
        : null;

    const report = evaluateRecipientsPreDispatch({
      recipients,
      blacklist,
      audienceTag,
      mxResults: checkMx ? mxResults : undefined,
      mxChecked: checkMx,
      contentSpamScore: spamContent?.score,
      contentSpamStatus: spamContent?.status,
    });

    return jsonResponse({ report, blacklist });
  }

  // GET /api/admin/newsletter/waves
  if (method === 'GET' && subPath === 'admin/newsletter/waves') {
    if (d1QuotaExceeded) {
      return jsonResponse({ emailWaves: [], d1QuotaExceeded: true });
    }
    try {
      return jsonResponse({ emailWaves: await listEmailWavesD1(db) });
    } catch (err) {
      if (isD1QuotaError(err)) {
        return jsonResponse({ emailWaves: [], d1QuotaExceeded: true });
      }
      throw err;
    }
  }

  // POST /api/admin/newsletter/waves
  if (method === 'POST' && subPath === 'admin/newsletter/waves') {
    const body = await readJsonBody(request);
    const waveKey = String(body.waveKey ?? '').trim();
    if (!waveKey) {
      return jsonResponse({ error: 'waveKey is required (e.g. wave-1).' }, 400);
    }

    const entries: Array<{ email: string; name?: string }> = [];
    if (Array.isArray(body.entries)) {
      for (const raw of body.entries.slice(0, 5000)) {
        if (raw && typeof raw === 'object') {
          const rec = raw as Record<string, unknown>;
          entries.push({ email: String(rec.email ?? ''), name: String(rec.name ?? '') });
        }
      }
    }
    const rawBulk = String(body.bulkText ?? '').trim();
    if (rawBulk) {
      const parsed = parseSubscriberBulkInput(rawBulk);
      for (const item of parsed.valid) {
        entries.push({ email: item.email, name: item.name });
      }
    }

    const skipListReturn = Boolean(body.skipListReturn);
    const result = await upsertEmailWaveAndAddEmailsD1(db, {
      waveKey,
      label: typeof body.label === 'string' ? body.label : undefined,
      waveOrder: body.waveOrder !== undefined ? Number(body.waveOrder) : undefined,
      targetSize: body.targetSize !== undefined ? Number(body.targetSize) : undefined,
      recommendedIntervalMinutes:
        body.recommendedIntervalMinutes !== undefined ? Number(body.recommendedIntervalMinutes) : undefined,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
      entries,
      sourceLabel: typeof body.sourceLabel === 'string' ? body.sourceLabel : undefined,
      skipListReturn,
    });

    const aggregates = !skipListReturn ? await getSubscriberAggregatesD1(db) : null;
    return jsonResponse(
      {
        wave: result.wave,
        addedNew: result.addedNew,
        assignedExisting: result.assignedExisting,
        skippedSuppressed: result.skippedSuppressed,
        rejectedInvalid: result.rejectedInvalid,
        ...(result.waves ? { emailWaves: result.waves } : {}),
        ...(result.subscribers ? { subscribers: result.subscribers } : {}),
        ...(aggregates ? { subscriberCounts: aggregates.counts, tagCounts: aggregates.tagCounts } : {}),
        message: `Wave "${result.wave.label}" saved permanently (${result.addedNew} new added, ${result.assignedExisting} existing assigned${result.skippedSuppressed > 0 ? `, ${result.skippedSuppressed} suppressed skipped` : ''}).`,
      },
      201
    );
  }

  // POST /api/admin/newsletter/reset-audience
  if (method === 'POST' && subPath === 'admin/newsletter/reset-audience') {
    const authCheck = await verifyAdminRequestD1(request, db, env, d1QuotaExceeded);
    if (!authCheck.authorized) {
      return jsonResponse({ error: 'Admin authentication required.' }, 401);
    }
    if (authCheck.user && authCheck.user.role === 'sender') {
      return jsonResponse(
        { error: 'Only Admin or Owner accounts can run Start Fresh to reset audience and waves.' },
        403
      );
    }
    const body = await readJsonBody(request);
    const confirmText = String(body.confirmText ?? '').trim();
    if (confirmText !== 'START FRESH') {
      return jsonResponse(
        {
          error: 'Type START FRESH exactly to confirm resetting subscribers, waves, and send history.',
        },
        400
      );
    }
    const { deletedCounts } = await resetNewsletterAudienceAndWavesD1(db);
    const [aggregates, resendQuota] = await Promise.all([
      getSubscriberAggregatesD1(db),
      getResendUsage24hD1(db, env),
    ]);
    return jsonResponse({
      ok: true,
      deletedCounts,
      subscribers: [],
      emailWaves: [],
      campaigns: [],
      sendLogs: [],
      dripCampaigns: [],
      subscriberCounts: aggregates.counts,
      tagCounts: aggregates.tagCounts,
      resendQuota,
      message: `Start Fresh complete. Cleared ${deletedCounts.subscribers.toLocaleString()} subscribers, ${deletedCounts.waves.toLocaleString()} waves, and ${deletedCounts.sendLogs.toLocaleString()} send logs. Your mailer keys, logins, blacklist, and portal logs were kept safe.`,
    });
  }

  // POST /api/admin/newsletter/waves/auto-structure
  if (method === 'POST' && subPath === 'admin/newsletter/waves/auto-structure') {
    const authCheck = await verifyAdminRequestD1(request, db, env, d1QuotaExceeded);
    if (!authCheck.authorized) {
      return jsonResponse({ error: 'Admin authentication required.' }, 401);
    }
    const body = await readJsonBody(request);
    const onlyUnassigned = Boolean(body.onlyUnassigned);
    if (authCheck.user && authCheck.user.role === 'sender' && !onlyUnassigned) {
      return jsonResponse(
        { error: 'Only Admin or Owner accounts can re-split the entire contact list into groups.' },
        403
      );
    }
    const strategy = body.strategy === 'fixed_size' ? 'fixed_size' : 'progressive_warmup';
    const rawFixed = body.fixedSize ?? body.fixedBatchSize;
    const fixedSize = rawFixed !== undefined ? Number(rawFixed) : 50;
    const recommendedIntervalMinutes =
      body.recommendedIntervalMinutes !== undefined ? Number(body.recommendedIntervalMinutes) : 45;
    const replaceExistingWaveTags = body.replaceExistingWaveTags !== false;

    const result = await autoStructureEmailWavesD1(db, {
      strategy,
      fixedSize,
      recommendedIntervalMinutes,
      onlyUnassigned,
      replaceExistingWaveTags,
    });

    if (result.subscribersAssigned === 0) {
      return jsonResponse(
        { error: 'No active subscribers matched for wave assignment. Import subscribers first.' },
        400
      );
    }

    const aggregates = await getSubscriberAggregatesD1(db);
    return jsonResponse({
      wavesCreated: result.wavesCreated,
      subscribersAssigned: result.subscribersAssigned,
      emailWaves: result.waves,
      waves: result.waves,
      subscribers: result.subscribers,
      subscriberCounts: aggregates.counts,
      tagCounts: aggregates.tagCounts,
      message: `Structured ${result.subscribersAssigned} active subscribers into ${result.wavesCreated} permanent wave${result.wavesCreated === 1 ? '' : 's'} in the database.`,
    });
  }

  // DELETE /api/admin/newsletter/waves/:waveKey
  if (method === 'DELETE' && subPath.startsWith('admin/newsletter/waves/')) {
    const waveKey = decodeURIComponent(subPath.slice('admin/newsletter/waves/'.length));
    const urlObj = new URL(request.url);
    const clearTags = urlObj.searchParams.get('clearTags') === '1' || urlObj.searchParams.get('clearTags') === 'true';
    const result = await deleteEmailWaveD1(db, waveKey, clearTags);
    if (!result.deleted) {
      return jsonResponse({ error: 'Email wave not found.' }, 404);
    }
    const aggregates = await getSubscriberAggregatesD1(db);
    return jsonResponse({
      ok: true,
      emailWaves: result.waves,
      subscribers: result.subscribers,
      subscriberCounts: aggregates.counts,
      tagCounts: aggregates.tagCounts,
      message: `Deleted wave "${waveKey}"${clearTags ? ' and cleared its subscriber tags' : ''}.`,
    });
  }

  // POST /api/admin/newsletter/import-batch
  if (method === 'POST' && subPath === 'admin/newsletter/import-batch') {
    const body = await readJsonBody(request);
    const rawEntries = Array.isArray(body.entries) ? body.entries : [];
    const sourceLabel = String(body.source ?? 'Admin Import').trim().slice(0, 120) || 'Admin Import';
    const batchTags = normalizeTagList(body.batchTags as string | string[] | undefined);

    if (rawEntries.length === 0) {
      return jsonResponse({ error: 'No subscriber entries provided in import batch.' }, 400);
    }
    if (rawEntries.length > 5000) {
      return jsonResponse(
        { error: 'Single import batch exceeds 5,000 rows. Split larger imports into chunks.' },
        400
      );
    }

    const normalizedEntries = rawEntries.map((item: unknown) => {
      const rec = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
      return {
        email: String(rec.email ?? ''),
        name: String(rec.name ?? ''),
        tags: Array.isArray(rec.tags) ? rec.tags.map(String) : normalizeTagList(String(rec.tags ?? '')),
      };
    });

    const skipListReturn = Boolean(body.skipListReturn);
    const result = await importSubscribersBatchD1(db, normalizedEntries, sourceLabel, batchTags, {
      skipListReturn,
    });
    const aggregates = !skipListReturn ? await getSubscriberAggregatesD1(db) : null;
    return jsonResponse(
      {
        ...result,
        ...(aggregates ? { subscriberCounts: aggregates.counts, tagCounts: aggregates.tagCounts } : {}),
        message: `Imported ${result.added} subscriber${result.added === 1 ? '' : 's'} (${result.skippedDuplicate} duplicates, ${result.skippedSuppressed} suppressed preserved, ${result.rejectedInvalid} invalid rejected).`,
      },
      201
    );
  }

  // POST /api/admin/newsletter/subscribers
  if (method === 'POST' && subPath === 'admin/newsletter/subscribers') {
    const body = await readJsonBody(request);
    const rawBulk = String(body.bulkText ?? '').trim();
    const singleEmail = String(body.email ?? '').trim();
    const singleName = String(body.name ?? '').trim();
    const consentSource =
      String(body.consentSource ?? body.source ?? 'Admin Manual Entry').trim() ||
      'Admin Manual Entry';
    const batchTags = normalizeTagList((body.tags ?? body.batchTags) as string | string[] | undefined);

    const entries: Array<{ email: string; name: string; tags?: string[] }> = [];
    const invalid: string[] = [];

    if (rawBulk) {
      const parsed = parseSubscriberBulkInput(rawBulk);
      entries.push(...parsed.valid);
      invalid.push(...parsed.invalid);
    } else if (singleEmail) {
      entries.push({ email: singleEmail, name: singleName, tags: batchTags });
    }

    if (entries.length === 0) {
      return jsonResponse(
        {
          error:
            invalid.length > 0
              ? `No valid email addresses found (${invalid[0]}).`
              : 'Please enter at least one valid email address.',
        },
        400
      );
    }

    const result = await importSubscribersBatchD1(db, entries, consentSource, batchTags);
    const aggregates = await getSubscriberAggregatesD1(db);
    return jsonResponse(
      {
        added: result.added,
        skipped: result.skippedDuplicate + result.skippedSuppressed,
        skippedDuplicate: result.skippedDuplicate,
        skippedSuppressed: result.skippedSuppressed,
        rejectedInvalid: result.rejectedInvalid + invalid.length,
        rejectedRows: result.rejectedRows,
        subscribers: result.subscribers,
        subscriberCounts: aggregates.counts,
        tagCounts: aggregates.tagCounts,
      },
      201
    );
  }

  // POST /api/admin/newsletter/import-resend
  if (method === 'POST' && subPath === 'admin/newsletter/import-resend') {
    const resendApiKey = (env.RESEND_API_KEY || '').trim();
    if (!resendApiKey) {
      return jsonResponse(
        { error: 'RESEND_API_KEY is not configured in Cloudflare Pages Environment Variables.' },
        400
      );
    }

    try {
      const headers = { Authorization: `Bearer ${resendApiKey}` };
      const entries: Array<{ email: string; name: string }> = [];
      let unsubscribedSkipped = 0;

      const collectContacts = (items: unknown[]) => {
        for (const raw of items) {
          if (!raw || typeof raw !== 'object') continue;
          const c = raw as Record<string, unknown>;
          if (c.unsubscribed === true) {
            unsubscribedSkipped += 1;
            continue;
          }
          const email = String(c.email ?? '').trim().toLowerCase();
          if (!email.includes('@')) continue;
          const name = [c.first_name, c.last_name]
            .map((v) => String(v ?? '').trim())
            .filter(Boolean)
            .join(' ');
          entries.push({ email, name });
        }
      };

      const audResp = await fetch('https://api.resend.com/audiences', {
        headers,
        signal: AbortSignal.timeout(8000),
      });

      if (audResp.ok) {
        const audJson = (await audResp.json()) as { data?: Array<{ id?: string }> };
        const audiences = Array.isArray(audJson.data) ? audJson.data : [];
        for (const aud of audiences) {
          if (!aud?.id) continue;
          const cResp = await fetch(
            `https://api.resend.com/audiences/${encodeURIComponent(aud.id)}/contacts`,
            { headers, signal: AbortSignal.timeout(8000) }
          );
          if (cResp.ok) {
            const cJson = (await cResp.json()) as { data?: unknown[] };
            if (Array.isArray(cJson.data)) collectContacts(cJson.data);
          }
        }
      }

      if (entries.length === 0) {
        const flatResp = await fetch('https://api.resend.com/contacts', {
          headers,
          signal: AbortSignal.timeout(8000),
        });
        if (flatResp.ok) {
          const flatJson = (await flatResp.json()) as { data?: unknown[] };
          if (Array.isArray(flatJson.data)) collectContacts(flatJson.data);
        } else if (!audResp.ok) {
          const errText = await flatResp.text();
          if (flatResp.status === 401 && errText.includes('restricted_api_key')) {
            return jsonResponse(
              {
                error:
                  'Your RESEND_API_KEY is restricted to "Sending access" only. Sending emails works, while syncing Resend Contacts requires a "Full access" Resend API key (or import subscribers via File Upload, Paste List, or Single Entry).',
              },
              400
            );
          }
          return jsonResponse({ error: `Resend API error (${flatResp.status}): ${errText.slice(0, 180)}` }, 502);
        }
      }

      if (entries.length === 0) {
        return jsonResponse({
          added: 0,
          skipped: 0,
          unsubscribedSkipped,
          totalFetched: 0,
          subscribers: await listSubscribersD1(db),
          message: 'No active Resend contacts found in your Resend account yet.',
        });
      }

      const result = await importSubscribersBatchD1(db, entries, 'Resend Contacts Sync', []);
      const aggregates = await getSubscriberAggregatesD1(db);

      return jsonResponse({
        added: result.added,
        skipped: result.skippedDuplicate + result.skippedSuppressed,
        skippedDuplicate: result.skippedDuplicate,
        skippedSuppressed: result.skippedSuppressed,
        unsubscribedSkipped,
        totalFetched: entries.length,
        subscribers: result.subscribers,
        subscriberCounts: aggregates.counts,
        tagCounts: aggregates.tagCounts,
        message: `Synced from Resend: ${result.added} added, ${result.skippedDuplicate} duplicates, ${result.skippedSuppressed} suppressed preserved.`,
      });
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : 'Failed to fetch contacts from Resend.' },
        502
      );
    }
  }

  // POST /api/admin/newsletter/import-url
  if (method === 'POST' && subPath === 'admin/newsletter/import-url') {
    const body = await readJsonBody(request);
    const rawUrl = String(body.url ?? '').trim();
    const consentSource =
      String(body.consentSource ?? 'Google Drive / External Import').trim().slice(0, 120) ||
      'Google Drive / External Import';

    const check = validatePublicImportUrl(rawUrl);
    if (!check.ok || !check.normalizedUrl) {
      return jsonResponse({ error: check.error || 'Invalid import URL.' }, 400);
    }

    try {
      let currentUrl = check.normalizedUrl;
      let resp: Response | null = null;

      for (let hop = 0; hop < 4; hop += 1) {
        resp = await fetch(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          headers: { Accept: 'text/csv, text/plain, application/json;q=0.9, */*;q=0.5' },
          signal: AbortSignal.timeout(8000),
        });
        if (resp.status >= 300 && resp.status < 400) {
          const location = resp.headers.get('location');
          if (!location) break;
          const resolvedNext = new URL(location, currentUrl).toString();
          const nextCheck = validatePublicImportUrl(resolvedNext);
          if (!nextCheck.ok || !nextCheck.normalizedUrl) {
            return jsonResponse({ error: nextCheck.error || 'Blocked redirect target URL.' }, 400);
          }
          currentUrl = nextCheck.normalizedUrl;
          continue;
        }
        break;
      }

      if (!resp || !resp.ok) {
        return jsonResponse(
          {
            error: `Could not fetch subscriber file (HTTP ${resp?.status ?? 502}). Make sure the link is publicly readable ('Anyone with the link').`,
          },
          400
        );
      }

      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      const rawBody = await resp.text();
      if (rawBody.length > 2_000_000) {
        return jsonResponse({ error: 'Remote subscriber file exceeds 2 MB limit.' }, 400);
      }
      if (contentType.includes('text/html') && /^\s*<(?:!doctype|html)/i.test(rawBody)) {
        return jsonResponse(
          {
            error:
              'That link returned an HTML sign-in/preview page instead of CSV/JSON. Set Google Drive/Sheets sharing to "Anyone with the link" (Viewer) or download the CSV and click Upload CSV/TXT.',
          },
          400
        );
      }

      const extracted = extractSubscriberEntriesFromText(rawBody);
      if (extracted.valid.length === 0) {
        return jsonResponse({ error: 'No valid email addresses were found at that URL.' }, 400);
      }

      const result = await importSubscribersBatchD1(db, extracted.valid, consentSource, []);
      const aggregates = await getSubscriberAggregatesD1(db);

      return jsonResponse({
        added: result.added,
        skipped: result.skippedDuplicate + result.skippedSuppressed,
        skippedDuplicate: result.skippedDuplicate,
        skippedSuppressed: result.skippedSuppressed,
        invalidCount: extracted.invalidCount,
        unsubscribedSkipped: extracted.unsubscribedSkipped,
        subscribers: result.subscribers,
        subscriberCounts: aggregates.counts,
        tagCounts: aggregates.tagCounts,
        message: `Imported ${result.added} subscriber${result.added === 1 ? '' : 's'} from URL${
          result.skippedDuplicate > 0 ? ` (${result.skippedDuplicate} duplicates)` : ''
        }.`,
      });
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : 'Failed to fetch subscribers from URL.' },
        502
      );
    }
  }

  // PATCH / DELETE /api/admin/newsletter/subscribers/:id
  if (subPath.startsWith('admin/newsletter/subscribers/')) {
    const id = decodeURIComponent(subPath.slice('admin/newsletter/subscribers/'.length));

    if (method === 'PATCH') {
      const body = await readJsonBody(request);
      const status = body.status as SubscriberStatus;
      const reason = String(body.reason ?? '').trim().slice(0, 240);
      const allowed: SubscriberStatus[] = [
        'pending',
        'subscribed',
        'unsubscribed',
        'bounced',
        'complained',
      ];
      if (!allowed.includes(status)) {
        return jsonResponse({ error: 'Invalid subscriber status.' }, 400);
      }
      const updated = await updateSubscriberStatusD1(db, id, status, reason);
      if (!updated) {
        return jsonResponse({ error: 'Subscriber not found.' }, 404);
      }
      const [subscribers, aggregates] = await Promise.all([
        listSubscribersD1(db, 500),
        getSubscriberAggregatesD1(db),
      ]);
      return jsonResponse({
        subscriber: updated,
        subscribers,
        subscriberCounts: aggregates.counts,
        tagCounts: aggregates.tagCounts,
      });
    }

    if (method === 'DELETE') {
      const result = await db.prepare('DELETE FROM newsletter_subscribers WHERE id = ?').bind(id).run();
      if (!result.meta.changes) {
        return jsonResponse({ error: 'Subscriber not found.' }, 404);
      }
      const [subscribers, aggregates] = await Promise.all([
        listSubscribersD1(db, 500),
        getSubscriberAggregatesD1(db),
      ]);
      return jsonResponse({
        ok: true,
        subscribers,
        subscriberCounts: aggregates.counts,
        tagCounts: aggregates.tagCounts,
      });
    }
  }

  // GET /api/admin/newsletter/quota (lightweight real-time 24h quota poll)
  if (method === 'GET' && subPath === 'admin/newsletter/quota') {
    const [resendQuota, mailerPolicy] = await Promise.all([
      getResendUsage24hD1(db, env),
      getMailerRoutingPolicyD1(db),
    ]);
    return jsonResponse({
      resendQuota,
      mailerPolicy,
      checkedAt: new Date().toISOString(),
    });
  }

  // GET /api/admin/newsletter/mailer-policy
  if (method === 'GET' && subPath === 'admin/newsletter/mailer-policy') {
    const [mailerPolicy, resendQuota] = await Promise.all([
      getMailerRoutingPolicyD1(db),
      getResendUsage24hD1(db, env),
    ]);
    return jsonResponse({ mailerPolicy, resendQuota });
  }

  // PUT /api/admin/newsletter/mailer-policy (Admin/Owner only — 1 D1 row write on save)
  if (method === 'PUT' && subPath === 'admin/newsletter/mailer-policy') {
    const authCheck = await verifyAdminRequestD1(request, db, env, d1QuotaExceeded);
    if (!authCheck.authorized) {
      return jsonResponse({ error: 'Admin authentication required.' }, 401);
    }
    if (authCheck.user && authCheck.user.role === 'sender') {
      return jsonResponse(
        { error: 'Only Admin or Owner accounts can modify Mailer Controls and Warm-Up limits.' },
        403
      );
    }
    const body = await readJsonBody(request);
    const payload =
      body.mailerPolicy && typeof body.mailerPolicy === 'object' ? body.mailerPolicy : body;
    const mailerPolicy = await saveMailerRoutingPolicyD1(db, payload);
    const resendQuota = await getResendUsage24hD1(db, env);
    return jsonResponse({
      ok: true,
      mailerPolicy,
      resendQuota,
      message: 'Mailer routing controls and warm-up caps saved.',
    });
  }

  // POST /api/admin/newsletter/providers/check (live non-sending key connectivity verification)
  if (method === 'POST' && subPath === 'admin/newsletter/providers/check') {
    const providers = await probeEmailProvidersHealth(getEmailProviderConfigD1(env));
    return jsonResponse({
      checkedAt: new Date().toISOString(),
      providers,
    });
  }

  // POST /api/admin/newsletter/deliverability-check
  if (method === 'POST' && subPath === 'admin/newsletter/deliverability-check') {
    const body = await readJsonBody(request);
    const rawDomain = String(body.domain ?? body.fromEmail ?? '').trim();
    const domainCheck = validateEmailDomainName(rawDomain);
    if (!domainCheck.ok || !domainCheck.domain || !domainCheck.rootDomain) {
      return jsonResponse(
        { error: domainCheck.error || 'Please provide a valid sending domain or email address.' },
        400
      );
    }

    const { domain, rootDomain, isSubdomain = false } = domainCheck;
    const fromEmail = String(body.fromEmail ?? '').trim().slice(0, 160);
    const replyTo = String(body.replyTo ?? '').trim().slice(0, 160);
    const subject = String(body.subject ?? '').trim().slice(0, 200);
    const bodyText = String(body.bodyText ?? '').trim().slice(0, 20000);
    const physicalAddress = String(body.physicalAddress ?? '').trim().slice(0, 300);

    const parseDohTxtData = (raw: string): string => {
      const parts = Array.from(raw.matchAll(/"((?:[^"\\]|\\.)*)"/g)).map((m) =>
        m[1].replace(/\\"/g, '"')
      );
      if (parts.length > 0) return parts.join('');
      return raw.replace(/^"|"$/g, '').trim();
    };

    const queryDoh = async (
      hostname: string,
      rrType: 'TXT' | 'MX'
    ): Promise<{ records: string[]; error?: string }> => {
      try {
        const dohUrl = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=${rrType}`;
        const resp = await fetch(dohUrl, {
          headers: { Accept: 'application/dns-json' },
          signal: AbortSignal.timeout(5000),
        });
        if (!resp.ok) {
          return { records: [], error: `DoH HTTP ${resp.status}` };
        }
        const json = (await resp.json()) as {
          Answer?: Array<{ type?: number; data?: string }>;
        };
        const expectedType = rrType === 'TXT' ? 16 : 15;
        const answers = Array.isArray(json.Answer) ? json.Answer : [];
        return {
          records: answers
            .filter((a) => a.type === expectedType && typeof a.data === 'string')
            .map((a) => (rrType === 'TXT' ? parseDohTxtData(a.data!) : String(a.data!).trim()))
            .filter(Boolean),
        };
      } catch (err) {
        return {
          records: [],
          error: err instanceof Error ? err.message : 'DNS query failed',
        };
      }
    };

    const [
      domainTxtRes,
      sendTxtRes,
      sendMxRes,
      domainMxRes,
      dmarcDomainRes,
      dmarcRootRes,
      dkimRes,
      rootTxtRes,
      resendDomainInfo,
    ] = await Promise.all([
      queryDoh(domain, 'TXT'),
      queryDoh(`send.${domain}`, 'TXT'),
      queryDoh(`send.${domain}`, 'MX'),
      queryDoh(domain, 'MX'),
      queryDoh(`_dmarc.${domain}`, 'TXT'),
      isSubdomain ? queryDoh(`_dmarc.${rootDomain}`, 'TXT') : Promise.resolve({ records: [] as string[] }),
      queryDoh(`resend._domainkey.${domain}`, 'TXT'),
      isSubdomain ? queryDoh(rootDomain, 'TXT') : Promise.resolve({ records: [] as string[] }),
      (async () => {
        const resendApiKey = (env.RESEND_API_KEY || '').trim();
        if (!resendApiKey) return { configured: false, found: false };
        try {
          const resp = await fetch('https://api.resend.com/domains', {
            headers: { Authorization: `Bearer ${resendApiKey}` },
            signal: AbortSignal.timeout(5000),
          });
          if (!resp.ok) {
            const errBody = await resp.text().catch(() => '');
            if (resp.status === 401 && errBody.includes('restricted_api_key')) {
              return { configured: true, found: false, error: 'restricted_api_key' };
            }
            return { configured: true, found: false, error: `HTTP ${resp.status}` };
          }
          const json = (await resp.json()) as {
            data?: Array<{ name?: string; status?: string; region?: string }>;
          };
          const domains = Array.isArray(json.data) ? json.data : [];
          const match =
            domains.find((d) => String(d.name ?? '').toLowerCase() === domain) ||
            domains.find((d) => String(d.name ?? '').toLowerCase() === rootDomain);
          if (!match) return { configured: true, found: false };
          return {
            configured: true,
            found: true,
            name: match.name,
            status: match.status,
            region: match.region,
          };
        } catch (err) {
          return {
            configured: true,
            found: false,
            error: err instanceof Error ? err.message : 'Resend lookup failed',
          };
        }
      })(),
    ]);

    const dnsErrors = [
      domainTxtRes.error,
      sendTxtRes.error,
      dmarcDomainRes.error,
      dkimRes.error,
    ].filter(Boolean);

    const report = evaluateDeliverabilityRecords({
      domain,
      rootDomain,
      isSubdomain,
      fromEmail,
      replyTo,
      subject,
      bodyText,
      physicalAddress,
      dns: {
        domainTxt: domainTxtRes.records,
        sendSubdomainTxt: sendTxtRes.records,
        sendSubdomainMx: sendMxRes.records,
        domainMx: domainMxRes.records,
        dmarcDomainTxt: dmarcDomainRes.records,
        dmarcRootTxt: dmarcRootRes.records,
        dkimTxt: dkimRes.records,
        rootTxt: rootTxtRes.records,
        dnsLookupError: dnsErrors.length >= 3 ? dnsErrors[0] : undefined,
      },
      resendDomain: resendDomainInfo,
    });

    return jsonResponse({ report });
  }

  const parseCampaignBodyD1 = (body: Record<string, unknown>) => {
    const mode = body.mode === 'test' ? 'test' : 'broadcast';
    const campaignType: 'newsletter' | 'promotion' =
      body.campaignType === 'promotion' ? 'promotion' : 'newsletter';
    const fromName = String(body.fromName ?? REQUIRED_FROM_NAME).trim().slice(0, 120) || REQUIRED_FROM_NAME;
    const fromEmail =
      String(body.fromEmail ?? '').trim().toLowerCase().slice(0, 160) || REQUIRED_FROM_EMAIL;
    const replyTo =
      String(body.replyTo ?? '').trim().toLowerCase().slice(0, 160) || REQUIRED_REPLY_TO_EMAIL;
    const subject = String(body.subject ?? '').trim().slice(0, 200);
    const previewText = String(body.previewText ?? '').trim().slice(0, 200);
    const bodyText = String(body.bodyText ?? '').trim().slice(0, 20000);
    const ctaLabel = String(body.ctaLabel ?? '').trim().slice(0, 60);
    const ctaUrl = String(body.ctaUrl ?? '').trim().slice(0, 400);
    const physicalAddress = String(body.physicalAddress ?? '').trim().slice(0, 300);
    const audienceTag = String(body.audienceTag ?? '').trim().toLowerCase().slice(0, 64);
    const delayMs = Math.min(3000, Math.max(250, Number(body.batchDelayMs ?? 600) || 600));
    const rawTestInput = (body.testEmails ?? body.testEmail ?? '') as string | string[];
    const providerRoute = parsePreferredEmailRoute(body.providerRoute ?? body.provider);
    return {
      mode,
      campaignType,
      fromName,
      fromEmail,
      replyTo,
      subject,
      previewText,
      bodyText,
      ctaLabel,
      ctaUrl,
      physicalAddress,
      audienceTag,
      delayMs,
      rawTestInput,
      providerRoute,
    };
  };

  // POST /api/admin/newsletter/campaigns/prepare
  if (method === 'POST' && subPath === 'admin/newsletter/campaigns/prepare') {
    if (!hasAnyEmailProviderD1(env)) {
      return jsonResponse(
        {
          error:
            'No email provider API key is active on this Cloudflare Pages deployment. Add RESEND_API_KEY, BREVO_API_KEY, ELASTICEMAIL_API_KEY, MAILERSEND_API_KEY, MAILTRAP_API_KEY, or MAILGUN_API_KEY under Settings -> Environment variables (for BOTH Production and Preview), then click Deployments -> ••• -> Retry deployment.',
        },
        500
      );
    }
    const unsubSecret = getUnsubscribeSecretD1(env);
    if (!unsubSecret) {
      return jsonResponse({ error: 'UNSUBSCRIBE_SECRET is not configured in Cloudflare Pages variables.' }, 500);
    }
    const body = await readJsonBody(request);
    const parsed = parseCampaignBodyD1(body);
    const domainCheck = validateSendingSubdomainEmail(parsed.fromEmail);
    if (!domainCheck.ok || !domainCheck.email) {
      return jsonResponse({ error: domainCheck.error }, 400);
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(parsed.replyTo)) {
      return jsonResponse({ error: 'Please provide a valid Reply-To email address.' }, 400);
    }
    if (!parsed.subject || !parsed.bodyText) {
      return jsonResponse({ error: 'Subject line and message body are required.' }, 400);
    }

    const rawRecipients = await listActiveSendableSubscribersD1(db, parsed.audienceTag);
    if (rawRecipients.length === 0) {
      return jsonResponse({ error: 'No active subscribed contacts matched your audience filter.' }, 400);
    }

    const excludeFlagged = body.excludeFlagged !== false;
    const preCheck = evaluateRecipientsPreDispatch({
      recipients: rawRecipients,
      blacklist: await listEmailBlacklistD1(db),
      audienceTag: parsed.audienceTag,
    });
    const blockedIdSet = new Set(preCheck.blockedRecipientIds);
    const recipients = excludeFlagged
      ? rawRecipients.filter((r) => !blockedIdSet.has(r.id))
      : rawRecipients;
    const preDispatchExcludedCount = rawRecipients.length - recipients.length;

    if (recipients.length === 0) {
      return jsonResponse(
        {
          error: `All ${rawRecipients.length} active recipients were flagged by the pre-dispatch spam & bounce check (invalid syntax, disposable domains, or blacklisted). Review or clean your list before sending.`,
          preDispatchExcludedCount,
        },
        400
      );
    }

    const cmpId = generateIdD1('cmp');
    const now = new Date().toISOString();
    const initialProvider =
      parsed.providerRoute === 'auto'
        ? getConfiguredEmailProvidersD1(env).length > 1
          ? 'multi'
          : getConfiguredEmailProvidersD1(env)[0] ?? 'resend'
        : parsed.providerRoute;
    await db
      .prepare(
        `INSERT INTO newsletter_campaigns (id, from_name, from_email, reply_to, subject, preview_text, body_text, physical_address, audience_tag, recipient_count, sent_count, failed_count, provider, status, error_summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 'sending', '', ?)`
      )
      .bind(
        cmpId,
        parsed.fromName,
        domainCheck.email,
        parsed.replyTo,
        parsed.subject,
        parsed.previewText,
        parsed.bodyText,
        parsed.physicalAddress,
        parsed.audienceTag,
        recipients.length,
        initialProvider,
        now
      )
      .run();
    const row = await db.prepare('SELECT * FROM newsletter_campaigns WHERE id = ?').bind(cmpId).first();
    const campaign = mapCampaignRowD1(row!);

    return jsonResponse(
      {
        campaignId: cmpId,
        campaign,
        recipientIds: recipients.map((r) => r.id),
        totalRecipients: recipients.length,
        preDispatchExcludedCount,
      },
      201
    );
  }

  // POST /api/admin/newsletter/campaigns/send-batch
  if (method === 'POST' && subPath === 'admin/newsletter/campaigns/send-batch') {
    if (!hasAnyEmailProviderD1(env)) {
      return jsonResponse({ error: 'No email provider API key is configured in Cloudflare Pages variables.' }, 500);
    }
    const unsubSecret = getUnsubscribeSecretD1(env);
    if (!unsubSecret) {
      return jsonResponse({ error: 'UNSUBSCRIBE_SECRET is not configured in Cloudflare Pages variables.' }, 500);
    }
    const body = await readJsonBody(request);
    const campaignId = String(body.campaignId ?? '').trim();
    const recipientIds = Array.isArray(body.recipientIds)
      ? body.recipientIds.map(String).slice(0, 100)
      : [];
    if (!campaignId || recipientIds.length === 0) {
      return jsonResponse({ error: 'campaignId and recipientIds are required.' }, 400);
    }
    const parsed = parseCampaignBodyD1(body);
    const domainCheck = validateSendingSubdomainEmail(parsed.fromEmail);
    if (!domainCheck.ok || !domainCheck.email) {
      return jsonResponse({ error: domainCheck.error }, 400);
    }

    const excludeFlagged = body.excludeFlagged !== false;
    const preflightQuotaStatus = await getResendUsage24hD1(db, env);
    if (parsed.providerRoute === 'auto' && getTotalRemainingQuota(preflightQuotaStatus) <= 0) {
      const quotaErr = buildCombinedQuotaExhaustedMessage(preflightQuotaStatus);
      return jsonResponse({
        sentCount: 0,
        failedCount: 0,
        suppressedSkipped: 0,
        dailyQuotaExceeded: true,
        providersUsed: [],
        resendQuota: preflightQuotaStatus,
        errors: [quotaErr],
        campaign: null,
      });
    }

    const [activeBatchRaw, blacklistEntries] = await Promise.all([
      listActiveSendableSubscribersD1(db, parsed.audienceTag, recipientIds),
      excludeFlagged ? listEmailBlacklistD1(db) : Promise.resolve([]),
    ]);
    const blacklistIndex = buildBlacklistIndex(blacklistEntries);
    const activeBatch = excludeFlagged
      ? activeBatchRaw.filter((s) => {
          const flagged = evaluateSingleRecipientPreDispatch(s, blacklistIndex);
          return !(flagged && flagged.severity === 'block');
        })
      : activeBatchRaw;
    const suppressedSkipped = recipientIds.length - activeBatch.length;
    if (activeBatch.length === 0) {
      return jsonResponse({ sentCount: 0, failedCount: 0, suppressedSkipped, resendQuota: preflightQuotaStatus });
    }

    const providerAllocations = parseProviderAllocations(body.providerAllocations);
    const result = await dispatchMultiProviderBatchD1(db, env, {
      preferredRoute: parsed.providerRoute,
      precomputedQuotaStatus: preflightQuotaStatus,
      providerAllocations,
      unsubSecret,
      campaignId,
      recipients: activeBatch.map((s) => ({
        id: s.id,
        email: s.email,
        name: s.name,
        waveTag: parsed.audienceTag || s.tags.find((t) => t.startsWith('wave-')) || '',
      })),
      fromName: parsed.fromName,
      fromEmail: domainCheck.email,
      replyTo: parsed.replyTo,
      subject: parsed.subject,
      previewText: parsed.previewText,
      bodyText: parsed.bodyText,
      physicalAddress: parsed.physicalAddress,
      campaignType: parsed.campaignType,
      ctaLabel: parsed.ctaLabel,
      ctaUrl: parsed.ctaUrl,
      waveTag: parsed.audienceTag,
      isTest: false,
      delayMs: parsed.delayMs,
    });

    // Skip persisting bogus 'failed' rows for recipients cleanly paused at quota limit
    const logsToPersist = result.dailyQuotaExceeded
      ? result.logs.filter((l) => l.status === 'sent')
      : result.logs;
    if (logsToPersist.length > 0) {
      await recordSendLogsAndStatsD1(db, logsToPersist);
    }

    const existing = await db.prepare('SELECT provider, error_summary FROM newsletter_campaigns WHERE id = ?').bind(campaignId).first();
    const nextErr = [String(existing?.error_summary ?? ''), result.errors.join('; ')]
      .filter(Boolean)
      .join('; ')
      .slice(0, 300);
    const prevProv = String(existing?.provider ?? '');
    const batchProv =
      result.providersUsed.length > 1
        ? 'multi'
        : result.providersUsed.length === 1
        ? prevProv && prevProv !== result.providersUsed[0] && prevProv !== 'multi'
          ? 'multi'
          : result.providersUsed[0]
        : prevProv || 'resend';

    const recordedFailedDelta = result.dailyQuotaExceeded ? 0 : result.failedCount;
    await db
      .prepare(
        `UPDATE newsletter_campaigns
         SET sent_count = sent_count + ?,
             failed_count = failed_count + ?,
             provider = ?,
             status = 'sending',
             error_summary = ?
         WHERE id = ?`
      )
      .bind(result.sentCount, recordedFailedDelta, batchProv, nextErr, campaignId)
      .run();

    const updatedRow = await db.prepare('SELECT * FROM newsletter_campaigns WHERE id = ?').bind(campaignId).first();
    const resendQuota = addSentLogsToQuotaStatus(preflightQuotaStatus, result.logs);
    return jsonResponse({
      sentCount: result.sentCount,
      failedCount: recordedFailedDelta,
      suppressedSkipped,
      dailyQuotaExceeded: Boolean(result.dailyQuotaExceeded),
      providersUsed: result.providersUsed,
      providerCounts: result.providerCounts ?? {},
      resendQuota,
      errors: result.errors,
      campaign: updatedRow ? mapCampaignRowD1(updatedRow) : null,
    });
  }

  // POST /api/admin/newsletter/campaigns/complete
  if (method === 'POST' && subPath === 'admin/newsletter/campaigns/complete') {
    const body = await readJsonBody(request);
    const campaignId = String(body.campaignId ?? '').trim();
    if (!campaignId) {
      return jsonResponse({ error: 'campaignId is required.' }, 400);
    }
    const existing = await db.prepare('SELECT * FROM newsletter_campaigns WHERE id = ?').bind(campaignId).first();
    if (!existing) {
      return jsonResponse({ error: 'Campaign not found.' }, 404);
    }
    const sent = Number(existing.sent_count ?? 0);
    const failed = Number(existing.failed_count ?? 0);
    const finalStatus: NewsletterCampaignRecord['status'] =
      failed === 0 && sent > 0 ? 'sent' : sent > 0 ? 'partial' : 'failed';
    await db
      .prepare('UPDATE newsletter_campaigns SET status = ? WHERE id = ?')
      .bind(finalStatus, campaignId)
      .run();
    const updatedRow = await db.prepare('SELECT * FROM newsletter_campaigns WHERE id = ?').bind(campaignId).first();
    return jsonResponse({ campaign: updatedRow ? mapCampaignRowD1(updatedRow) : null });
  }

  // POST /api/admin/newsletter/campaigns/:id/retry-failed
  if (method === 'POST' && subPath.startsWith('admin/newsletter/campaigns/') && subPath.endsWith('/retry-failed')) {
    if (!hasAnyEmailProviderD1(env)) {
      return jsonResponse({ error: 'No email provider API key is active on this deployment.' }, 500);
    }
    const unsubSecret = getUnsubscribeSecretD1(env);
    if (!unsubSecret) {
      return jsonResponse({ error: 'UNSUBSCRIBE_SECRET is not configured in environment variables.' }, 500);
    }
    const campaignId = decodeURIComponent(
      subPath.slice('admin/newsletter/campaigns/'.length, -'/retry-failed'.length)
    );
    if (!campaignId) return jsonResponse({ error: 'campaignId is required.' }, 400);

    const existing = await db.prepare('SELECT * FROM newsletter_campaigns WHERE id = ?').bind(campaignId).first();
    if (!existing) return jsonResponse({ error: 'Campaign not found.' }, 404);
    const campaignRecord = mapCampaignRowD1(existing);

    const failedRecipients = await listFailedRecipientsForCampaignD1(db, campaignId);
    if (failedRecipients.length === 0) {
      return jsonResponse(
        { error: 'No retryable failed active recipients remain on this campaign.' },
        400
      );
    }

    const body = await readJsonBody(request);
    const preferredRoute = parsePreferredEmailRoute(body.providerRoute ?? 'auto');
    const blacklistIndex = buildBlacklistIndex(await listEmailBlacklistD1(db));
    const eligible = failedRecipients.filter((r) => {
      const flagged = evaluateSingleRecipientPreDispatch(
        {
          id: r.id,
          email: r.email,
          name: r.name,
          tags: r.waveTag ? [r.waveTag] : [],
        },
        blacklistIndex
      );
      return !(flagged && flagged.severity === 'block');
    });

    if (eligible.length === 0) {
      return jsonResponse(
        { error: 'All failed recipients are currently suppressed or blacklisted.' },
        400
      );
    }

    const result = await dispatchMultiProviderBatchD1(db, env, {
      preferredRoute,
      unsubSecret,
      campaignId,
      recipients: eligible,
      fromName: campaignRecord.fromName || REQUIRED_FROM_NAME,
      fromEmail: campaignRecord.fromEmail || REQUIRED_FROM_EMAIL,
      replyTo: campaignRecord.replyTo || REQUIRED_REPLY_TO_EMAIL,
      subject: campaignRecord.subject,
      previewText: campaignRecord.previewText,
      bodyText: campaignRecord.bodyText,
      physicalAddress: campaignRecord.physicalAddress,
      campaignType: 'newsletter',
      ctaLabel: '',
      ctaUrl: '',
      waveTag: campaignRecord.audienceTag,
      isTest: false,
      delayMs: 600,
    });

    const updatedCampaign = await applyCampaignRetryOutcomeD1(
      db,
      campaignId,
      result.logs,
      result.providersUsed,
      result.errors
    );

    const [campaigns, sendLogs, resendQuota] = await Promise.all([
      listCampaignsD1(db),
      listSendLogsD1(db, 300),
      getResendUsage24hD1(db, env),
    ]);

    return jsonResponse({
      sentCount: result.sentCount,
      failedCount: result.failedCount,
      dailyQuotaExceeded: Boolean(result.dailyQuotaExceeded),
      providersUsed: result.providersUsed,
      providerCounts: result.providerCounts ?? {},
      errors: result.errors,
      campaign: updatedCampaign,
      campaigns,
      sendLogs,
      resendQuota,
      message:
        result.sentCount > 0
          ? `Retried failed recipients: ${result.sentCount} recovered${result.failedCount > 0 ? `, ${result.failedCount} still failing` : ''}.`
          : result.errors[0] || 'Retry failed did not recover any recipients.',
    });
  }

  // POST /api/admin/newsletter/send
  if (method === 'POST' && subPath === 'admin/newsletter/send') {
    if (!hasAnyEmailProviderD1(env)) {
      return jsonResponse(
        {
          error:
            'No email provider API key is active on this Cloudflare Pages deployment. Add RESEND_API_KEY, BREVO_API_KEY, ELASTICEMAIL_API_KEY, MAILERSEND_API_KEY, MAILTRAP_API_KEY, or MAILGUN_API_KEY under Settings -> Environment variables (for BOTH Production and Preview) and click Retry deployment in Cloudflare Deployments.',
        },
        500
      );
    }

    const body = await readJsonBody(request);
    const parsed = parseCampaignBodyD1(body);
    if (d1QuotaExceeded && parsed.mode !== 'test') {
      return jsonResponse(
        {
          error:
            'Cloudflare D1 daily database read/write quota reached (resets automatically at midnight UTC). Retry live broadcasts after the reset, or use Send Test.',
          d1QuotaExceeded: true,
        },
        503
      );
    }
    const unsubSecret = getUnsubscribeSecretD1(env);
    if (parsed.mode !== 'test' && !unsubSecret) {
      return jsonResponse(
        {
          error:
            'UNSUBSCRIBE_SECRET is not configured in Cloudflare Pages Environment Variables. Live broadcasts require UNSUBSCRIBE_SECRET to sign one-click unsubscribe links.',
        },
        500
      );
    }
    const domainCheck = validateSendingSubdomainEmail(parsed.fromEmail);
    if (!domainCheck.ok || !domainCheck.email) {
      return jsonResponse({ error: domainCheck.error }, 400);
    }
    if (parsed.replyTo && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(parsed.replyTo)) {
      return jsonResponse({ error: 'Please provide a valid Reply-To email address.' }, 400);
    }
    if (!parsed.subject || !parsed.bodyText) {
      return jsonResponse({ error: 'Subject line and message body are required.' }, 400);
    }

    const parsedSeeds =
      parsed.mode === 'test' ? parseTestSeedEmails(parsed.rawTestInput) : { valid: [], invalid: [] };
    if (parsed.mode === 'test' && parsedSeeds.valid.length === 0) {
      return jsonResponse(
        {
          error:
            parsedSeeds.invalid.length > 0
              ? `Invalid test email address: ${parsedSeeds.invalid[0]}`
              : 'Please enter at least one valid seed test email address (up to 5).',
        },
        400
      );
    }

    const excludeFlagged = body.excludeFlagged !== false;
    const skipAlreadySent = body.skipAlreadySent === true;
    const rawMaxRecipients = Number(body.maxRecipients ?? 0);
    const maxRecipients =
      Number.isFinite(rawMaxRecipients) && rawMaxRecipients > 0
        ? Math.min(500, Math.max(1, Math.floor(rawMaxRecipients)))
        : 0;
    const primaryProvider = parseOptionalPrimaryProvider(body.primaryProvider);
    const rawMonitorInput = Array.isArray(body.monitorEmails)
      ? body.monitorEmails.map(String).join(', ')
      : String(body.monitorEmails ?? '');
    const parsedMonitors =
      parsed.mode !== 'test' && rawMonitorInput.trim()
        ? parseTestSeedEmails(rawMonitorInput)
        : { valid: [], invalid: [] };
    if (parsedMonitors.invalid.length > 0) {
      return jsonResponse(
        { error: `Invalid personal inbox monitor email: ${parsedMonitors.invalid[0]}` },
        400
      );
    }
    const monitorEmailList = parsedMonitors.valid.slice(0, 3);
    const monitorEmailSet = new Set(monitorEmailList.map((e) => e.toLowerCase()));

    const blacklistIndex =
      parsed.mode === 'test'
        ? buildBlacklistIndex([])
        : buildBlacklistIndex(await listEmailBlacklistD1(db));

    let alreadySentSkipped = 0;
    let recipients: Array<{ id: string; email: string; name: string; waveTag?: string }> = [];

    if (parsed.mode === 'test') {
      recipients = parsedSeeds.valid.map((email) => ({
        id: 'test',
        email,
        name: 'Inbox Placement Test',
      }));
    } else {
      const activeWaveSubs = (await listActiveSendableSubscribersD1(db, parsed.audienceTag)).filter(
        (s) => {
          if (!excludeFlagged) return true;
          const flagged = evaluateSingleRecipientPreDispatch(s, blacklistIndex);
          return !(flagged && flagged.severity === 'block');
        }
      );

      const filteredSubs = skipAlreadySent
        ? activeWaveSubs.filter((s) => {
            const alreadySent = (s.sendCount ?? 0) > 0 || Boolean(s.lastSentAt);
            if (alreadySent) {
              alreadySentSkipped += 1;
              return false;
            }
            return true;
          })
        : activeWaveSubs;

      if (filteredSubs.length === 0 && alreadySentSkipped > 0) {
        return jsonResponse({
          sentCount: 0,
          failedCount: 0,
          recipientCount: 0,
          alreadySentSkipped,
          skippedAllAlreadySent: true,
          dailyQuotaExceeded: false,
          providersUsed: [],
          providerCounts: {},
          monitorDeliveries: [],
          sampleDeliveries: [],
          errors: [],
          resendQuota: await getResendUsage24hD1(db, env),
          campaign: null,
          message: `All ${alreadySentSkipped} active contacts in this wave were already emailed previously — skipped automatically to prevent duplicates.`,
        });
      }

      const cappedSubs =
        maxRecipients > 0 ? filteredSubs.slice(0, maxRecipients) : filteredSubs;

      recipients = cappedSubs.map((s) => ({
        id: s.id,
        email: s.email,
        name: s.name,
        waveTag: parsed.audienceTag || (s.tags ?? []).find((t) => /^wave[-_]\d+$/i.test(t)) || '',
      }));

      const existingEmails = new Set(recipients.map((r) => r.email.toLowerCase()));
      monitorEmailList.forEach((email, idx) => {
        if (!existingEmails.has(email.toLowerCase())) {
          recipients.push({
            id: `monitor_${idx + 1}`,
            email,
            name: 'Personal Inbox Monitor',
            waveTag: parsed.audienceTag || 'monitor',
          });
        }
      });
    }

    if (recipients.length === 0) {
      return jsonResponse(
        {
          error:
            'No eligible active subscribed contacts remain after suppression and pre-dispatch hygiene checks.',
        },
        400
      );
    }

    const providerAllocations = parseProviderAllocations(body.providerAllocations);
    const campaignId = parsed.mode === 'test' ? 'test' : generateIdD1('cmp');
    const result = await dispatchMultiProviderBatchD1(db, env, {
      preferredRoute: parsed.providerRoute,
      primaryProvider,
      providerAllocations,
      unsubSecret,
      campaignId,
      recipients,
      fromName: parsed.fromName,
      fromEmail: domainCheck.email,
      replyTo: parsed.replyTo || REQUIRED_REPLY_TO_EMAIL,
      subject: parsed.subject,
      previewText: parsed.previewText,
      bodyText: parsed.bodyText,
      physicalAddress: parsed.physicalAddress,
      campaignType: parsed.campaignType,
      ctaLabel: parsed.ctaLabel,
      ctaUrl: parsed.ctaUrl,
      waveTag: parsed.audienceTag,
      isTest: parsed.mode === 'test',
      delayMs: parsed.delayMs,
    });

    const usedLabels = result.providersUsed.map((id) => EMAIL_PROVIDER_META[id].label).join(' + ') || 'Email Provider';
    const recordedProvider =
      result.providersUsed.length > 1
        ? 'multi'
        : result.providersUsed[0] ?? (parsed.providerRoute === 'auto' ? 'resend' : parsed.providerRoute);

    const campaignStatus: NewsletterCampaignRecord['status'] =
      result.failedCount === 0 ? 'sent' : result.sentCount > 0 ? 'partial' : 'failed';

    let campaign: NewsletterCampaignRecord | null = null;
    if (parsed.mode !== 'test') {
      const now = new Date().toISOString();
      await db
        .prepare(
          `INSERT INTO newsletter_campaigns (id, from_name, from_email, reply_to, subject, preview_text, body_text, physical_address, audience_tag, recipient_count, sent_count, failed_count, provider, status, error_summary, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          campaignId,
          parsed.fromName,
          domainCheck.email,
          parsed.replyTo || REQUIRED_REPLY_TO_EMAIL,
          parsed.subject,
          parsed.previewText,
          parsed.bodyText,
          parsed.physicalAddress,
          parsed.audienceTag,
          recipients.length,
          result.sentCount,
          result.failedCount,
          recordedProvider,
          campaignStatus,
          result.errors.join('; ').slice(0, 300),
          now
        )
        .run();
      if (result.logs.length > 0) {
        await recordSendLogsAndStatsD1(db, result.logs);
      }
      const row = await db.prepare('SELECT * FROM newsletter_campaigns WHERE id = ?').bind(campaignId).first();
      campaign = row ? mapCampaignRowD1(row) : null;
    }

    const resendQuota = parsed.mode !== 'test' ? await getResendUsage24hD1(db, env) : undefined;
    if (result.sentCount === 0) {
      return jsonResponse(
        {
          error:
            result.errors[0] ||
            'Email provider rejected the campaign request. Verify your sending domain and API keys.',
          dailyQuotaExceeded: Boolean(result.dailyQuotaExceeded),
          alreadySentSkipped,
          ...(resendQuota ? { resendQuota } : {}),
          campaign,
        },
        result.dailyQuotaExceeded ? 429 : 502
      );
    }

    const monitorDeliveries = result.logs
      .filter(
        (l) =>
          l.subscriberId.startsWith('monitor_') ||
          monitorEmailSet.has(l.recipientEmail.toLowerCase())
      )
      .map((l) => ({
        email: l.recipientEmail,
        provider: l.provider,
        messageId: l.resendMessageId,
        status: l.status,
      }));

    return jsonResponse({
      sentCount: result.sentCount,
      failedCount: result.failedCount,
      recipientCount: recipients.length,
      alreadySentSkipped,
      skippedAllAlreadySent: false,
      dailyQuotaExceeded: Boolean(result.dailyQuotaExceeded),
      providersUsed: result.providersUsed,
      providerCounts: result.providerCounts ?? {},
      errors: result.errors,
      monitorDeliveries,
      sampleDeliveries: result.logs
        .filter((l) => l.status === 'sent' && !l.subscriberId.startsWith('monitor_'))
        .slice(0, 6)
        .map((l) => ({
          email: l.recipientEmail,
          provider: l.provider,
          messageId: l.resendMessageId,
        })),
      ...(resendQuota ? { resendQuota } : {}),
      testedAddresses: parsed.mode === 'test' ? parsedSeeds.valid : undefined,
      campaign,
      message:
        parsed.mode === 'test'
          ? `Sent inbox placement test to ${parsedSeeds.valid.join(', ')} via ${usedLabels}.`
          : `Wave dispatched via ${usedLabels}: ${result.sentCount}/${recipients.length} accepted by mailer${
              alreadySentSkipped > 0 ? ` (${alreadySentSkipped} duplicate skipped)` : ''
            }${result.failedCount > 0 ? `, ${result.failedCount} failed` : ''}.`,
    });
  }

  // GET /api/admin/newsletter/drip
  if (method === 'GET' && subPath === 'admin/newsletter/drip') {
    if (d1QuotaExceeded) {
      return jsonResponse({ dripCampaigns: [], d1QuotaExceeded: true });
    }
    try {
      return jsonResponse({ dripCampaigns: await listDripCampaignsD1(db) });
    } catch (err) {
      if (isD1QuotaError(err)) {
        return jsonResponse({ dripCampaigns: [], d1QuotaExceeded: true });
      }
      throw err;
    }
  }

  // POST /api/admin/newsletter/drip/prepare (Step 1 of chunked drip automation — zero heavy writes)
  if (method === 'POST' && subPath === 'admin/newsletter/drip/prepare') {
    if (!hasAnyEmailProviderD1(env)) {
      return jsonResponse(
        {
          error:
            'No email provider API key is configured in Cloudflare Pages variables (RESEND_API_KEY, BREVO_API_KEY, ELASTICEMAIL_API_KEY, MAILERSEND_API_KEY, MAILTRAP_API_KEY, or MAILGUN_API_KEY).',
        },
        500
      );
    }
    const unsubSecret = getUnsubscribeSecretD1(env);
    if (!unsubSecret) {
      return jsonResponse({ error: 'UNSUBSCRIBE_SECRET is not configured in Cloudflare Pages variables.' }, 500);
    }
    const body = await readJsonBody(request);
    const parsed = parseCampaignBodyD1(body);
    const domainCheck = validateSendingSubdomainEmail(parsed.fromEmail);
    if (!domainCheck.ok || !domainCheck.email) {
      return jsonResponse({ error: domainCheck.error }, 400);
    }
    if (parsed.replyTo && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(parsed.replyTo)) {
      return jsonResponse({ error: 'Please provide a valid Reply-To email address.' }, 400);
    }
    if (!parsed.subject || !parsed.bodyText) {
      return jsonResponse({ error: 'Subject line and message body are required.' }, 400);
    }

    const waveSize = Math.min(1000, Math.max(1, Math.floor(Number(body.waveSize ?? 50) || 50)));
    const intervalMinutes = Math.min(10080, Math.max(1, Math.floor(Number(body.intervalMinutes ?? 45) || 45)));
    const startDelayMinutes = Math.min(10080, Math.max(0, Math.floor(Number(body.startDelayMinutes ?? 0) || 0)));
    const orderByWaves = Boolean(body.orderByWaves);

    const recipientIds = await listActiveSendableSubscriberIdsD1(db, parsed.audienceTag, orderByWaves);
    if (recipientIds.length === 0) {
      return jsonResponse({ error: 'No active subscribed contacts matched your audience filter.' }, 400);
    }

    const nextRunAt = new Date(Date.now() + startDelayMinutes * 60_000).toISOString();
    const drip = await createEmptyDripCampaignD1(db, {
      fromName: parsed.fromName,
      fromEmail: domainCheck.email,
      replyTo: parsed.replyTo || REQUIRED_REPLY_TO_EMAIL,
      subject: parsed.subject,
      previewText: parsed.previewText,
      bodyText: parsed.bodyText,
      ctaLabel: parsed.ctaLabel,
      ctaUrl: parsed.ctaUrl,
      physicalAddress: parsed.physicalAddress,
      campaignType: parsed.campaignType,
      audienceTag: parsed.audienceTag,
      providerRoute: parsed.providerRoute,
      waveSize,
      intervalMinutes,
      nextRunAt,
    });

    return jsonResponse(
      {
        dripId: drip.id,
        drip,
        recipientIds,
        totalRecipients: recipientIds.length,
      },
      201
    );
  }

  // POST /api/admin/newsletter/drip/:id/enqueue (Step 2 of chunked drip automation — <=200 IDs/request)
  if (method === 'POST' && subPath.startsWith('admin/newsletter/drip/') && subPath.endsWith('/enqueue')) {
    const rest = subPath.slice('admin/newsletter/drip/'.length, -'/enqueue'.length);
    const dripId = decodeURIComponent(rest);
    if (!dripId) return jsonResponse({ error: 'Invalid drip id.' }, 400);
    const body = await readJsonBody(request);
    const subscriberIds = Array.isArray(body.subscriberIds)
      ? body.subscriberIds.map(String).filter(Boolean).slice(0, 200)
      : [];
    const excludeFlagged = body.excludeFlagged !== false;
    if (subscriberIds.length === 0) {
      return jsonResponse({ error: 'subscriberIds chunk is required.' }, 400);
    }

    const result = await appendDripQueueChunkD1(db, dripId, subscriberIds, excludeFlagged);
    if (!result.drip) {
      return jsonResponse({ error: 'Drip campaign not found.' }, 404);
    }
    return jsonResponse({
      queuedAdded: result.queuedAdded,
      excludedCount: result.excludedCount,
      drip: result.drip,
    });
  }

  // POST /api/admin/newsletter/drip
  if (method === 'POST' && subPath === 'admin/newsletter/drip') {
    if (!hasAnyEmailProviderD1(env)) {
      return jsonResponse(
        {
          error:
            'No email provider API key is configured in Cloudflare Pages variables (RESEND_API_KEY, BREVO_API_KEY, ELASTICEMAIL_API_KEY, MAILERSEND_API_KEY, MAILTRAP_API_KEY, or MAILGUN_API_KEY).',
        },
        500
      );
    }
    const unsubSecret = getUnsubscribeSecretD1(env);
    if (!unsubSecret) {
      return jsonResponse({ error: 'UNSUBSCRIBE_SECRET is not configured in Cloudflare Pages variables.' }, 500);
    }

    const body = await readJsonBody(request);
    const parsed = parseCampaignBodyD1(body);
    const domainCheck = validateSendingSubdomainEmail(parsed.fromEmail);
    if (!domainCheck.ok || !domainCheck.email) {
      return jsonResponse({ error: domainCheck.error }, 400);
    }
    if (parsed.replyTo && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(parsed.replyTo)) {
      return jsonResponse({ error: 'Please provide a valid Reply-To email address.' }, 400);
    }
    if (!parsed.subject || !parsed.bodyText) {
      return jsonResponse({ error: 'Subject line and message body are required.' }, 400);
    }

    const waveSize = Math.min(1000, Math.max(1, Math.floor(Number(body.waveSize ?? 50) || 50)));
    const intervalMinutes = Math.min(10080, Math.max(1, Math.floor(Number(body.intervalMinutes ?? 45) || 45)));
    const startDelayMinutes = Math.min(10080, Math.max(0, Math.floor(Number(body.startDelayMinutes ?? 0) || 0)));
    const orderByWaves = Boolean(body.orderByWaves);

    const rawRecipients = await listActiveSendableSubscribersD1(db, parsed.audienceTag);
    if (rawRecipients.length === 0) {
      return jsonResponse({ error: 'No active subscribed contacts matched your audience filter.' }, 400);
    }

    const excludeFlagged = body.excludeFlagged !== false;
    const preCheck = evaluateRecipientsPreDispatch({
      recipients: rawRecipients,
      blacklist: await listEmailBlacklistD1(db),
      audienceTag: parsed.audienceTag,
    });
    const blockedIdSet = new Set(preCheck.blockedRecipientIds);
    const recipients = excludeFlagged
      ? rawRecipients.filter((r) => !blockedIdSet.has(r.id))
      : rawRecipients;
    const preDispatchExcludedCount = rawRecipients.length - recipients.length;

    if (recipients.length === 0) {
      return jsonResponse(
        {
          error: `All ${rawRecipients.length} active recipients were flagged by the pre-dispatch spam & bounce check (invalid syntax, disposable domains, or blacklisted). Clean or review flagged emails before queuing.`,
          preDispatchExcludedCount,
        },
        400
      );
    }

    let orderedRecipients = recipients.map((s) => ({
      id: s.id,
      email: s.email,
      name: s.name,
      waveKey: parsed.audienceTag || s.tags.find((t) => t.startsWith('wave-')) || '',
    }));

    if (orderByWaves && !parsed.audienceTag) {
      const waves = await listEmailWavesD1(db);
      const orderByKey = new Map(waves.map((w) => [w.waveKey, w.waveOrder]));
      orderedRecipients = [...orderedRecipients].sort((a, b) => {
        const oa = a.waveKey && orderByKey.has(a.waveKey) ? orderByKey.get(a.waveKey)! : 9999;
        const ob = b.waveKey && orderByKey.has(b.waveKey) ? orderByKey.get(b.waveKey)! : 9999;
        return oa - ob;
      });
    }

    const nextRunAt = new Date(Date.now() + startDelayMinutes * 60_000).toISOString();
    const created = await createDripCampaignD1(
      db,
      {
        fromName: parsed.fromName,
        fromEmail: domainCheck.email,
        replyTo: parsed.replyTo || REQUIRED_REPLY_TO_EMAIL,
        subject: parsed.subject,
        previewText: parsed.previewText,
        bodyText: parsed.bodyText,
        ctaLabel: parsed.ctaLabel,
        ctaUrl: parsed.ctaUrl,
        physicalAddress: parsed.physicalAddress,
        campaignType: parsed.campaignType,
        audienceTag: parsed.audienceTag,
        providerRoute: parsed.providerRoute,
        waveSize,
        intervalMinutes,
        nextRunAt,
      },
      orderedRecipients
    );

    let finalDrip = created;
    if (startDelayMinutes === 0) {
      const waveRes = await runDripWaveD1(db, env, created.id, true);
      if (waveRes.drip) finalDrip = waveRes.drip;
    }

    const excludedNote =
      preDispatchExcludedCount > 0
        ? ` (${preDispatchExcludedCount} flagged email${preDispatchExcludedCount === 1 ? '' : 's'} auto-excluded by pre-dispatch check)`
        : '';

    return jsonResponse(
      {
        drip: finalDrip,
        dripCampaigns: await listDripCampaignsD1(db),
        preDispatchExcludedCount,
        message:
          startDelayMinutes === 0
            ? `Scheduled batch automation for ${orderedRecipients.length} recipients (${waveSize}/batch every ${intervalMinutes}m)${excludedNote}. Batch 1 dispatched.`
            : `Scheduled batch automation for ${orderedRecipients.length} recipients (${waveSize}/batch every ${intervalMinutes}m)${excludedNote}.`,
      },
      201
    );
  }

  // POST /api/admin/newsletter/drip/tick
  if (method === 'POST' && subPath === 'admin/newsletter/drip/tick') {
    const dueIds = await listDueDripCampaignIdsD1(db);
    let executed = 0;
    for (const id of dueIds) {
      const res = await runDripWaveD1(db, env, id, false);
      if (res.ok) executed += 1;
    }
    return jsonResponse({
      dueCount: dueIds.length,
      executed,
      dripCampaigns: await listDripCampaignsD1(db),
      campaigns: await listCampaignsD1(db),
      sendLogs: await listSendLogsD1(db, 300),
      resendQuota: await getResendUsage24hD1(db, env),
      message:
        executed > 0
          ? `Processed ${executed} due batch${executed === 1 ? '' : 'es'}.`
          : 'No batches are due right now.',
    });
  }

  // GET /api/admin/newsletter/drip/:id/items
  if (method === 'GET' && subPath.startsWith('admin/newsletter/drip/') && subPath.endsWith('/items')) {
    const rest = subPath.slice('admin/newsletter/drip/'.length, -'/items'.length);
    const dripId = decodeURIComponent(rest);
    if (!dripId) return jsonResponse({ error: 'Invalid drip id.' }, 400);
    const items = await listDripQueueItemsD1(db, dripId, 500);
    return jsonResponse({ items });
  }

  // PATCH /api/admin/newsletter/drip/:id/config
  if (method === 'PATCH' && subPath.startsWith('admin/newsletter/drip/') && subPath.endsWith('/config')) {
    const rest = subPath.slice('admin/newsletter/drip/'.length, -'/config'.length);
    const dripId = decodeURIComponent(rest);
    if (!dripId) return jsonResponse({ error: 'Invalid drip id.' }, 400);
    const body = await readJsonBody(request);
    const updated = await updateDripCampaignConfigD1(db, dripId, {
      waveSize: body.waveSize !== undefined ? Number(body.waveSize) : undefined,
      intervalMinutes: body.intervalMinutes !== undefined ? Number(body.intervalMinutes) : undefined,
      nextRunAt: typeof body.nextRunAt === 'string' ? body.nextRunAt : undefined,
      providerRoute:
        body.providerRoute !== undefined
          ? parsePreferredEmailRoute(body.providerRoute)
          : undefined,
    });
    if (!updated) return jsonResponse({ error: 'Drip campaign not found.' }, 404);
    return jsonResponse({
      drip: updated,
      dripCampaigns: await listDripCampaignsD1(db),
      message: `Updated automation cadence to ${updated.waveSize}/batch every ${updated.intervalMinutes}m (${updated.providerRoute || 'auto'}).`,
    });
  }

  // POST /api/admin/newsletter/drip/:id/(run-now|pause|resume|cancel)
  if (method === 'POST' && subPath.startsWith('admin/newsletter/drip/')) {
    const rest = subPath.slice('admin/newsletter/drip/'.length);
    const parts = rest.split('/');
    const dripId = decodeURIComponent(parts[0] || '');
    const action = parts[1] || '';

    if (!dripId || !action) {
      return jsonResponse({ error: 'Invalid drip route.' }, 400);
    }

    if (action === 'run-now') {
      const waveRes = await runDripWaveD1(db, env, dripId, true);
      if (!waveRes.ok && waveRes.errors.length > 0) {
        return jsonResponse(
          {
            error: waveRes.errors[0],
            dailyQuotaExceeded: Boolean(waveRes.dailyQuotaExceeded),
            drip: waveRes.drip,
            dripCampaigns: await listDripCampaignsD1(db),
          },
          waveRes.dailyQuotaExceeded ? 429 : 400
        );
      }
      return jsonResponse({
        drip: waveRes.drip,
        dripCampaigns: await listDripCampaignsD1(db),
        resendQuota: await getResendUsage24hD1(db, env),
        sentCount: waveRes.sentCount,
        failedCount: waveRes.failedCount,
        skippedCount: waveRes.skippedCount,
        dailyQuotaExceeded: Boolean(waveRes.dailyQuotaExceeded),
        errors: waveRes.errors,
        message: `Wave executed: ${waveRes.sentCount} sent, ${waveRes.failedCount} failed.`,
      });
    }

    if (action === 'retry-failed') {
      const requeued = await requeueFailedDripItemsD1(db, dripId);
      if (!requeued.drip) {
        return jsonResponse({ error: 'Drip campaign not found.' }, 404);
      }
      if (requeued.requeuedCount === 0) {
        return jsonResponse({ error: 'No failed queue items remain to retry on this wave.' }, 400);
      }
      const waveRes = await runDripWaveD1(db, env, dripId, true);
      return jsonResponse({
        requeuedCount: requeued.requeuedCount,
        sentCount: waveRes.sentCount,
        failedCount: waveRes.failedCount,
        dailyQuotaExceeded: Boolean(waveRes.dailyQuotaExceeded),
        drip: waveRes.drip ?? requeued.drip,
        dripCampaigns: await listDripCampaignsD1(db),
        campaigns: await listCampaignsD1(db),
        sendLogs: await listSendLogsD1(db, 300),
        resendQuota: await getResendUsage24hD1(db, env),
        message: `Re-queued ${requeued.requeuedCount} failed item${requeued.requeuedCount === 1 ? '' : 's'} — Batch retry dispatched (${waveRes.sentCount} sent, ${waveRes.failedCount} failed).`,
      });
    }

    if (action === 'pause' || action === 'resume' || action === 'cancel') {
      const updated = await updateDripCampaignControlD1(db, dripId, action);
      if (!updated) {
        return jsonResponse({ error: 'Drip campaign not found.' }, 404);
      }
      return jsonResponse({
        drip: updated,
        dripCampaigns: await listDripCampaignsD1(db),
        message:
          action === 'pause'
            ? 'Drip queue paused.'
            : action === 'resume'
            ? 'Drip queue resumed.'
            : 'Drip queue cancelled.',
      });
    }
  }

  // POST / GET /api/newsletter/unsubscribe
  if (subPath === 'newsletter/unsubscribe') {
    return handleUnsubscribeRequestD1(request, env);
  }

  // POST /api/webhooks/resend
  if (method === 'POST' && subPath === 'webhooks/resend') {
    return handleResendWebhookRequestD1(request, env);
  }

  // GET / POST /api/webhooks/brevo
  if (subPath === 'webhooks/brevo') {
    if (method === 'GET') {
      return jsonResponse({ ok: true, provider: 'brevo' });
    }
    if (method === 'POST') {
      return handleBrevoWebhookRequestD1(request, env);
    }
  }



  // GET | POST /api/cron/drip (optional external Cron / Cloudflare Worker trigger for closed-tab automation)
  if ((method === 'GET' || method === 'POST') && subPath === 'cron/drip') {
    const expectedSecret = (env.CRON_SECRET || env.ADMIN_ACCESS_CODE || '').trim();
    if (!expectedSecret) {
      return jsonResponse({ error: 'Cron secret not configured.' }, 503);
    }
    const supplied =
      extractBearerToken(request.headers.get('Authorization')) ||
      (request.headers.get('x-cron-secret') || '').trim();
    const okSecret = await verifyEnvAdminAccessCode(supplied, expectedSecret);
    if (!okSecret) {
      return jsonResponse({ error: 'Unauthorized cron trigger.' }, 401);
    }
    const dueIds = await listDueDripCampaignIdsD1(db);
    let executed = 0;
    for (const id of dueIds) {
      const res = await runDripWaveD1(db, env, id, false);
      if (res.ok) executed += 1;
    }
    return jsonResponse({
      ok: true,
      dueCount: dueIds.length,
      executed,
      checkedAt: new Date().toISOString(),
    });
  }

  return jsonResponse({ error: `API route not found: ${method} /api/${subPath}` }, 404);
}
