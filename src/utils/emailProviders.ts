import type {
  EmailDispatchRoute,
  EmailProviderDiagnosticItem,
  EmailProviderId,
  EmailProviderQuotaDetail,
  MailerPolicyPresetId,
  MailerProviderPolicy,
  MailerRoutingMode,
  MailerRoutingPolicy,
  MailerSendAllocationMap,
  NewsletterSendLogRecord,
  ResendQuotaStatus,
} from '../types/portal';
import {
  buildResendEmailPayload,
  CANONICAL_SITE_URL,
  REQUIRED_FROM_NAME,
} from './portalLogic';
import { importUnsubscribeSigningKey, signUnsubscribeToken } from './unsubscribeToken';

export interface EmailProviderConfigMap {
  resendApiKey?: string;
  brevoApiKey?: string;
  elasticemailApiKey?: string;
  elasticemailFromEmail?: string;
  mailersendApiKey?: string;
  mailtrapApiKey?: string;
  mailgunApiKey?: string;
  mailgunDomain?: string;
  mailgunRegion?: string;
}

export interface EmailRecipientTarget {
  id: string;
  email: string;
  name: string;
  waveTag?: string;
}

export interface MultiProviderSendLogItem {
  campaignId: string;
  subscriberId: string;
  recipientEmail: string;
  resendMessageId: string;
  provider: EmailProviderId;
  waveTag?: string;
  status: NewsletterSendLogRecord['status'];
}

export interface ProviderBatchDispatchResult {
  sentCount: number;
  failedCount: number;
  dailyQuotaExceeded?: boolean;
  authFailed?: boolean;
  providerUnavailable?: boolean;
  rateLimited?: boolean;
  errors: string[];
  logs: MultiProviderSendLogItem[];
  providersUsed: EmailProviderId[];
  providerCounts?: Partial<Record<EmailProviderId, number>>;
}

const INDIVIDUAL_CALL_PROVIDERS = new Set<EmailProviderId>([
  'elasticemail',
  'mailersend',
  'mailtrap',
]);
const INDIVIDUAL_PROVIDER_SAFE_SLICE_MAX = 15;

export const EMAIL_PROVIDER_ORDER: EmailProviderId[] = [
  'resend',
  'brevo',
  'elasticemail',
  'mailersend',
  'mailtrap',
  'mailgun',
];

export const EMAIL_PROVIDER_META: Record<
  EmailProviderId,
  { id: EmailProviderId; label: string; dailyLimit: number }
> = {
  resend: { id: 'resend', label: 'Resend', dailyLimit: 100 },
  brevo: { id: 'brevo', label: 'Brevo', dailyLimit: 300 },
  elasticemail: { id: 'elasticemail', label: 'Elastic Email', dailyLimit: 100 },
  mailersend: { id: 'mailersend', label: 'MailerSend', dailyLimit: 100 },
  mailtrap: { id: 'mailtrap', label: 'Mailtrap', dailyLimit: 150 },
  mailgun: { id: 'mailgun', label: 'Mailgun', dailyLimit: 100 },
};

export const DEFAULT_MAILGUN_DOMAIN = 'mail.departmentofworkforceservices.com.ng';

export function sanitizeProviderCredential(raw?: string): string {
  let cleaned = String(raw ?? '')
    .replace(/[\r\n\t\u200B-\u200D\uFEFF]/g, '')
    .trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")) ||
      (cleaned.startsWith('`') && cleaned.endsWith('`')))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

export function normalizeProviderCredentials(env: EmailProviderConfigMap) {
  const resendApiKey = sanitizeProviderCredential(env.resendApiKey).replace(/^Bearer\s+/i, '');
  const brevoApiKey = sanitizeProviderCredential(env.brevoApiKey);
  const elasticemailApiKey = sanitizeProviderCredential(env.elasticemailApiKey);
  const elasticemailFromEmail = sanitizeProviderCredential(env.elasticemailFromEmail).toLowerCase();
  const mailersendApiKey = sanitizeProviderCredential(env.mailersendApiKey).replace(/^Bearer\s+/i, '');
  const mailtrapApiKey = sanitizeProviderCredential(env.mailtrapApiKey).replace(/^Bearer\s+/i, '');
  const mailgunApiKey = sanitizeProviderCredential(env.mailgunApiKey);
  const rawDomain = sanitizeProviderCredential(env.mailgunDomain).toLowerCase();
  const mailgunDomain = rawDomain || DEFAULT_MAILGUN_DOMAIN;
  const rawRegion = sanitizeProviderCredential(env.mailgunRegion).toLowerCase();
  const mailgunRegion: 'us' | 'eu' = rawRegion === 'eu' ? 'eu' : 'us';

  return {
    resendApiKey,
    brevoApiKey,
    elasticemailApiKey,
    elasticemailFromEmail,
    mailersendApiKey,
    mailtrapApiKey,
    mailgunApiKey,
    mailgunDomain,
    mailgunRegion,
  };
}

export function resolveElasticEmailFromEmail(
  fromEmail: string,
  overrideFromEmail?: string
): string {
  const explicit = sanitizeProviderCredential(overrideFromEmail).toLowerCase();
  if (explicit && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(explicit)) {
    return explicit;
  }
  const normalized = String(fromEmail ?? '').trim().toLowerCase();
  // Elastic Email verifies the direct root domain (e.g. departmentofworkforceservices.com.ng)
  // while the other 5 mailers send from the mail. subdomain.
  return normalized.replace(/@mail\./i, '@');
}

export function isEmailProviderConfigured(
  provider: EmailProviderId,
  env: EmailProviderConfigMap
): boolean {
  const creds = normalizeProviderCredentials(env);
  switch (provider) {
    case 'resend':
      return Boolean(creds.resendApiKey);
    case 'brevo':
      return Boolean(creds.brevoApiKey);
    case 'elasticemail':
      return Boolean(creds.elasticemailApiKey);
    case 'mailersend':
      return Boolean(creds.mailersendApiKey);
    case 'mailtrap':
      return Boolean(creds.mailtrapApiKey);
    case 'mailgun':
      return Boolean(creds.mailgunApiKey);
    default:
      return false;
  }
}

export function getConfiguredEmailProviders(env: EmailProviderConfigMap): EmailProviderId[] {
  return EMAIL_PROVIDER_ORDER.filter((id) => isEmailProviderConfigured(id, env));
}

export function hasAnyEmailProviderConfigured(env: EmailProviderConfigMap): boolean {
  return getConfiguredEmailProviders(env).length > 0;
}

export function isEmailProviderId(val: unknown): val is EmailProviderId {
  const cleaned = String(val ?? '').trim().toLowerCase();
  return (EMAIL_PROVIDER_ORDER as string[]).includes(cleaned);
}

export function parsePreferredEmailRoute(raw: unknown): EmailDispatchRoute {
  const cleaned = String(raw ?? 'auto').trim().toLowerCase();
  if (isEmailProviderId(cleaned)) {
    return cleaned;
  }
  return 'auto';
}

export function parseOptionalPrimaryProvider(raw: unknown): EmailProviderId | undefined {
  const cleaned = String(raw ?? '').trim().toLowerCase();
  if (isEmailProviderId(cleaned)) {
    return cleaned;
  }
  return undefined;
}

export const WAVE_ROTATION_ORDER: EmailProviderId[] = [
  'resend',
  'brevo',
  'elasticemail',
  'mailersend',
  'mailtrap',
  'mailgun',
];

export const DEFAULT_MAILER_PROVIDER_POLICIES: Record<EmailProviderId, MailerProviderPolicy> = {
  resend: { mode: 'active', dailyCap: 85, maxPerBatch: 50, pacingMs: 350 },
  brevo: { mode: 'active', dailyCap: 250, maxPerBatch: 50, pacingMs: 300 },
  // Elastic Email starts in Warm-Up mode so new accounts never blast bulk on day 1
  elasticemail: { mode: 'warmup', dailyCap: 15, maxPerBatch: 10, pacingMs: 1200 },
  // MailerSend starts Paused by default (free accounts frequently return HTTP 401 when tokens are revoked/paused)
  mailersend: { mode: 'paused', dailyCap: 0, maxPerBatch: 15, pacingMs: 750 },
  mailtrap: { mode: 'active', dailyCap: 120, maxPerBatch: 15, pacingMs: 650 },
  mailgun: { mode: 'active', dailyCap: 85, maxPerBatch: 50, pacingMs: 350 },
};

const PROVIDER_AUTH_COOLDOWN_MS = 30 * 60 * 1000;
const providerAuthCooldownMap = new Map<string, number>();

function getProviderCredentialFingerprint(
  provider: EmailProviderId,
  env: EmailProviderConfigMap
): string {
  const creds = normalizeProviderCredentials(env);
  const raw =
    provider === 'resend'
      ? creds.resendApiKey
      : provider === 'brevo'
      ? creds.brevoApiKey
      : provider === 'elasticemail'
      ? creds.elasticemailApiKey
      : provider === 'mailersend'
      ? creds.mailersendApiKey
      : provider === 'mailtrap'
      ? creds.mailtrapApiKey
      : `${creds.mailgunApiKey}:${creds.mailgunDomain}`;
  const tail = raw.length > 8 ? raw.slice(-8) : raw;
  return `${provider}:${raw.length}:${tail}`;
}

export function isProviderInAuthCooldown(
  provider: EmailProviderId,
  env: EmailProviderConfigMap,
  nowMs = Date.now()
): boolean {
  const key = getProviderCredentialFingerprint(provider, env);
  const until = providerAuthCooldownMap.get(key) ?? 0;
  if (until <= nowMs) {
    if (until > 0) providerAuthCooldownMap.delete(key);
    return false;
  }
  return true;
}

export function markProviderAuthCooldown(
  provider: EmailProviderId,
  env: EmailProviderConfigMap,
  nowMs = Date.now()
): void {
  const key = getProviderCredentialFingerprint(provider, env);
  providerAuthCooldownMap.set(key, nowMs + PROVIDER_AUTH_COOLDOWN_MS);
}

export function clearProviderAuthCooldown(
  provider: EmailProviderId,
  env: EmailProviderConfigMap
): void {
  const key = getProviderCredentialFingerprint(provider, env);
  providerAuthCooldownMap.delete(key);
}

export function parseProviderAllocations(raw: unknown): MailerSendAllocationMap | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const result: MailerSendAllocationMap = {};
  let hasAnyKey = false;
  for (const id of EMAIL_PROVIDER_ORDER) {
    if (!(id in obj)) continue;
    const val = Number(obj[id]);
    if (!Number.isFinite(val)) continue;
    result[id] = Math.max(0, Math.min(1000, Math.floor(val)));
    hasAnyKey = true;
  }
  return hasAnyKey ? result : undefined;
}

export function createDefaultMailerRoutingPolicy(): MailerRoutingPolicy {
  const providers = {} as Record<EmailProviderId, MailerProviderPolicy>;
  for (const id of EMAIL_PROVIDER_ORDER) {
    providers[id] = { ...DEFAULT_MAILER_PROVIDER_POLICIES[id] };
  }
  return {
    defaultRoute: 'auto',
    autoBenchOnError: true,
    providers,
    updatedAt: '',
  };
}

export function buildMailerPolicyPreset(presetId: MailerPolicyPresetId): MailerRoutingPolicy {
  const base = createDefaultMailerRoutingPolicy();
  if (presetId === 'pause_new') {
    base.providers.resend = { mode: 'active', dailyCap: 75, maxPerBatch: 50, pacingMs: 400 };
    base.providers.brevo = { mode: 'active', dailyCap: 225, maxPerBatch: 50, pacingMs: 350 };
    base.providers.elasticemail = { mode: 'paused', dailyCap: 0, maxPerBatch: 10, pacingMs: 1200 };
    base.providers.mailersend = { mode: 'paused', dailyCap: 0, maxPerBatch: 15, pacingMs: 800 };
    base.providers.mailtrap = { mode: 'active', dailyCap: 110, maxPerBatch: 15, pacingMs: 700 };
    base.providers.mailgun = { mode: 'active', dailyCap: 75, maxPerBatch: 50, pacingMs: 400 };
    return base;
  }
  if (presetId === 'full_balanced') {
    base.providers.resend = { mode: 'active', dailyCap: 90, maxPerBatch: 50, pacingMs: 300 };
    base.providers.brevo = { mode: 'active', dailyCap: 270, maxPerBatch: 50, pacingMs: 250 };
    base.providers.elasticemail = { mode: 'active', dailyCap: 90, maxPerBatch: 15, pacingMs: 750 };
    base.providers.mailersend = { mode: 'active', dailyCap: 90, maxPerBatch: 15, pacingMs: 650 };
    base.providers.mailtrap = { mode: 'active', dailyCap: 135, maxPerBatch: 15, pacingMs: 550 };
    base.providers.mailgun = { mode: 'active', dailyCap: 90, maxPerBatch: 50, pacingMs: 300 };
    return base;
  }
  // 'safe_warmup'
  return base;
}

export function normalizeMailerRoutingPolicy(raw: unknown): MailerRoutingPolicy {
  const defaults = createDefaultMailerRoutingPolicy();
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const rawProviders =
    obj.providers && typeof obj.providers === 'object'
      ? (obj.providers as Record<string, unknown>)
      : {};

  const providers = {} as Record<EmailProviderId, MailerProviderPolicy>;
  for (const id of EMAIL_PROVIDER_ORDER) {
    const def = defaults.providers[id];
    const hardLimit = EMAIL_PROVIDER_META[id].dailyLimit;
    const item =
      rawProviders[id] && typeof rawProviders[id] === 'object'
        ? (rawProviders[id] as Record<string, unknown>)
        : {};
    const rawMode = String(item.mode ?? def.mode).trim().toLowerCase();
    const mode: MailerRoutingMode =
      rawMode === 'active' || rawMode === 'warmup' || rawMode === 'paused'
        ? rawMode
        : def.mode;

    const rawCap = Number(item.dailyCap);
    const defaultCap = mode === 'paused' ? 0 : mode === 'warmup' ? Math.min(20, hardLimit) : def.dailyCap;
    const dailyCap =
      mode === 'paused'
        ? 0
        : Number.isFinite(rawCap)
        ? Math.max(1, Math.min(hardLimit, Math.floor(rawCap)))
        : defaultCap;

    const rawBatch = Number(item.maxPerBatch);
    const maxBatchCeiling = INDIVIDUAL_CALL_PROVIDERS.has(id) ? 25 : 100;
    const maxPerBatch = Number.isFinite(rawBatch)
      ? Math.max(1, Math.min(maxBatchCeiling, Math.floor(rawBatch)))
      : def.maxPerBatch;

    const rawPacing = Number(item.pacingMs);
    const pacingMs = Number.isFinite(rawPacing)
      ? Math.max(0, Math.min(5000, Math.floor(rawPacing)))
      : def.pacingMs;

    providers[id] = { mode, dailyCap, maxPerBatch, pacingMs };
  }

  return {
    defaultRoute: parsePreferredEmailRoute(obj.defaultRoute ?? defaults.defaultRoute),
    autoBenchOnError: obj.autoBenchOnError !== false,
    providers,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt.slice(0, 64) : '',
  };
}

export function getEffectiveProviderSafeRemaining(
  provider: EmailProviderId,
  quotaStatus: ResendQuotaStatus | null | undefined,
  policy?: MailerRoutingPolicy | null
): number {
  const detail = quotaStatus?.providers?.[provider];
  if (detail && !detail.configured) return 0;
  const hardLimit = detail?.dailyLimit ?? EMAIL_PROVIDER_META[provider].dailyLimit;
  const used = detail?.usedLast24h ?? 0;
  const hardRemaining = detail ? Math.max(0, detail.remainingLast24h) : Math.max(0, hardLimit - used);
  if (!policy) return hardRemaining;
  const provPolicy = policy.providers?.[provider];
  if (!provPolicy || provPolicy.mode === 'paused') return 0;
  const safeCap = Math.max(0, Math.min(hardLimit, provPolicy.dailyCap));
  const safeRemaining = Math.max(0, safeCap - used);
  return Math.min(hardRemaining, safeRemaining);
}

export function computeEffectiveMailerPoolSummary(
  quotaStatus: ResendQuotaStatus | null | undefined,
  policy?: MailerRoutingPolicy | null
) {
  const normalized = normalizeMailerRoutingPolicy(policy);
  const configured = quotaStatus?.configuredProviders ?? [];
  let activeCount = 0;
  let warmupCount = 0;
  let pausedCount = 0;
  let totalHardDailyLimit = 0;
  let totalSafeDailyCap = 0;
  let totalSafeRemaining = 0;

  for (const id of configured) {
    const provPolicy = normalized.providers[id];
    const hardLimit = quotaStatus?.providers?.[id]?.dailyLimit ?? EMAIL_PROVIDER_META[id].dailyLimit;
    totalHardDailyLimit += hardLimit;
    if (provPolicy.mode === 'paused') {
      pausedCount += 1;
    } else if (provPolicy.mode === 'warmup') {
      warmupCount += 1;
      totalSafeDailyCap += Math.min(hardLimit, provPolicy.dailyCap);
      totalSafeRemaining += getEffectiveProviderSafeRemaining(id, quotaStatus, normalized);
    } else {
      activeCount += 1;
      totalSafeDailyCap += Math.min(hardLimit, provPolicy.dailyCap);
      totalSafeRemaining += getEffectiveProviderSafeRemaining(id, quotaStatus, normalized);
    }
  }

  return {
    activeCount,
    warmupCount,
    pausedCount,
    enabledCount: activeCount + warmupCount,
    totalHardDailyLimit,
    totalSafeDailyCap,
    totalSafeRemaining,
    defaultRoute: normalized.defaultRoute,
  };
}

/**
 * Assigns a dedicated primary mailer per wave across configured providers
 * (cycling across healthy configured providers with remaining 24h headroom,
 * while automatically skipping paused mailers and preferring bulk-active mailers over warm-up accounts).
 */
export function assignWaveRotationProviders(
  waveCount: number,
  configuredProviders: EmailProviderId[],
  quotaStatus?: ResendQuotaStatus | null,
  mailerPolicy?: MailerRoutingPolicy | null
): Array<EmailProviderId | undefined> {
  const normalizedPolicy = mailerPolicy ? normalizeMailerRoutingPolicy(mailerPolicy) : null;
  if (normalizedPolicy && normalizedPolicy.defaultRoute !== 'auto') {
    const pinned = normalizedPolicy.defaultRoute;
    const usable =
      configuredProviders.includes(pinned) && normalizedPolicy.providers[pinned].mode !== 'paused';
    return Array.from({ length: Math.max(0, waveCount) }, () => (usable ? pinned : undefined));
  }

  const baseOrdered = WAVE_ROTATION_ORDER.filter((id) => {
    if (!configuredProviders.includes(id)) return false;
    if (normalizedPolicy && normalizedPolicy.providers[id].mode === 'paused') return false;
    return true;
  });

  // Put bulk-ready ('active') mailers ahead of 'warmup' mailers so new accounts stay gentle
  const ordered = normalizedPolicy
    ? [
        ...baseOrdered.filter((id) => normalizedPolicy.providers[id].mode === 'active'),
        ...baseOrdered.filter((id) => normalizedPolicy.providers[id].mode === 'warmup'),
      ]
    : baseOrdered;

  if (ordered.length === 0 || waveCount <= 0) {
    return Array.from({ length: Math.max(0, waveCount) }, () => undefined);
  }
  const simRemaining: Record<EmailProviderId, number> = {
    resend: getEffectiveProviderSafeRemaining('resend', quotaStatus, normalizedPolicy),
    brevo: getEffectiveProviderSafeRemaining('brevo', quotaStatus, normalizedPolicy),
    elasticemail: getEffectiveProviderSafeRemaining('elasticemail', quotaStatus, normalizedPolicy),
    mailersend: getEffectiveProviderSafeRemaining('mailersend', quotaStatus, normalizedPolicy),
    mailtrap: getEffectiveProviderSafeRemaining('mailtrap', quotaStatus, normalizedPolicy),
    mailgun: getEffectiveProviderSafeRemaining('mailgun', quotaStatus, normalizedPolicy),
  };

  const result: Array<EmailProviderId | undefined> = [];
  let cursor = 0;
  for (let i = 0; i < waveCount; i++) {
    let chosen: EmailProviderId | undefined;
    let chosenIdx = cursor;
    for (let offset = 0; offset < ordered.length; offset++) {
      const idx = (cursor + offset) % ordered.length;
      const candidate = ordered[idx];
      if (simRemaining[candidate] > 0) {
        chosen = candidate;
        chosenIdx = idx;
        const stepCost =
          normalizedPolicy?.providers[candidate].mode === 'warmup'
            ? Math.max(1, normalizedPolicy.providers[candidate].maxPerBatch)
            : 50;
        simRemaining[candidate] = Math.max(0, simRemaining[candidate] - stepCost);
        break;
      }
    }
    const assigned = chosen ?? ordered[cursor % ordered.length];
    result.push(assigned);
    cursor = (chosen ? chosenIdx + 1 : cursor + 1) % ordered.length;
  }
  return result;
}

export function buildMultiProviderQuotaStatus(
  sentCountsByProvider: Partial<Record<EmailProviderId, number>>,
  alertEmailsLast24h: number,
  env: EmailProviderConfigMap = {}
): ResendQuotaStatus {
  const configuredProviders = getConfiguredEmailProviders(env);
  const providers = {} as Record<EmailProviderId, EmailProviderQuotaDetail>;

  let activeLimitSum = 0;
  let totalSentLogs24h = 0;

  for (const id of EMAIL_PROVIDER_ORDER) {
    const meta = EMAIL_PROVIDER_META[id];
    const configured = configuredProviders.includes(id);
    const sent = Math.max(0, Number(sentCountsByProvider[id] ?? 0));
    const alerts = id === 'resend' ? Math.max(0, Number(alertEmailsLast24h || 0)) : 0;
    const used = sent + alerts;
    providers[id] = {
      id,
      label: meta.label,
      configured,
      dailyLimit: meta.dailyLimit,
      sentLast24h: sent,
      alertEmailsLast24h: alerts,
      usedLast24h: used,
      remainingLast24h: configured ? Math.max(0, meta.dailyLimit - used) : 0,
    };
    totalSentLogs24h += sent;
    if (configured) {
      activeLimitSum += meta.dailyLimit;
    }
  }

  return {
    sentLast24h: totalSentLogs24h,
    alertEmailsLast24h: Math.max(0, Number(alertEmailsLast24h || 0)),
    totalLast24h: totalSentLogs24h + Math.max(0, Number(alertEmailsLast24h || 0)),
    dailyLimit: activeLimitSum > 0 ? activeLimitSum : 100,
    configuredProviders,
    providers,
  };
}

export type QuotaThresholdSeverity = 'healthy' | 'warning' | 'critical' | 'exhausted';

export interface DailyQuotaThresholdSummary {
  route: EmailDispatchRoute;
  routeLabel: string;
  dailyLimit: number;
  usedLast24h: number;
  remainingLast24h: number;
  percentUsed: number;
  alertEmailsLast24h: number;
  exceedsPlannedDispatch: boolean;
  plannedDispatchCount: number;
  severity: QuotaThresholdSeverity;
  headline: string;
  guidance: string;
}

export function evaluateDailyQuotaThreshold(
  quotaStatus: ResendQuotaStatus | null | undefined,
  route: EmailDispatchRoute = 'auto',
  plannedDispatchCount = 0
): DailyQuotaThresholdSummary {
  const selectedDetail = route !== 'auto' ? quotaStatus?.providers?.[route] : undefined;
  const dailyLimit = Math.max(
    1,
    selectedDetail ? selectedDetail.dailyLimit : Number(quotaStatus?.dailyLimit ?? 100) || 100
  );
  const usedLast24h = Math.max(
    0,
    selectedDetail ? selectedDetail.usedLast24h : Number(quotaStatus?.totalLast24h ?? 0) || 0
  );
  const remainingLast24h = Math.max(0, dailyLimit - usedLast24h);
  const percentUsed = Math.min(100, Math.round((usedLast24h / dailyLimit) * 100));
  const alertEmailsLast24h = Math.max(
    0,
    route !== 'auto' && route !== 'resend'
      ? 0
      : Number(quotaStatus?.alertEmailsLast24h ?? 0) || 0
  );
  const safePlanned = Math.max(0, Math.floor(Number(plannedDispatchCount) || 0));
  const exceedsPlannedDispatch = safePlanned > remainingLast24h;
  const routeLabel =
    route === 'auto'
      ? 'Combined 24h Sending Quota'
      : `${selectedDetail?.label ?? EMAIL_PROVIDER_META[route].label} 24h Quota`;

  let severity: QuotaThresholdSeverity = 'healthy';
  if (remainingLast24h === 0 || percentUsed >= 100) {
    severity = 'exhausted';
  } else if (percentUsed >= 90 || (dailyLimit >= 50 && remainingLast24h <= 15)) {
    severity = 'critical';
  } else if (percentUsed >= 75 || exceedsPlannedDispatch) {
    severity = 'warning';
  }

  let headline = 'Nominal sending capacity';
  let guidance = `${remainingLast24h.toLocaleString()} of ${dailyLimit.toLocaleString()} daily sends available across the rolling 24-hour window.`;

  if (severity === 'exhausted') {
    headline = 'Daily quota exhausted (100% used)';
    guidance =
      route !== 'auto'
        ? `${EMAIL_PROVIDER_META[route].label} hit its ${dailyLimit}/day cap. Switch Sending Route to Balanced Auto or wait for the 24h rollover.`
        : `All configured capacity (${dailyLimit.toLocaleString()}/day) is used. New dispatches pause cleanly until the 24h window rolls over.`;
  } else if (severity === 'critical') {
    headline = `Critical quota threshold (${percentUsed}% used)`;
    guidance = `Only ${remainingLast24h.toLocaleString()} sends remain before hitting the ${dailyLimit.toLocaleString()}/day cap. Use Automated Batches or reduce wave size to prevent quota lockouts.`;
  } else if (percentUsed >= 75) {
    headline = `Approaching daily quota limit (${percentUsed}% used)`;
    guidance = `${remainingLast24h.toLocaleString()} sends left today. Keep batch pacing conservative or schedule remaining recipients across staggered waves.`;
  } else if (exceedsPlannedDispatch) {
    headline = 'Planned batch exceeds remaining 24h headroom';
    guidance = `Planned dispatch (${safePlanned.toLocaleString()}) exceeds today's ${remainingLast24h.toLocaleString()} remaining slots. Split into Automated Batches or wait for rollover.`;
  }

  return {
    route,
    routeLabel,
    dailyLimit,
    usedLast24h,
    remainingLast24h,
    percentUsed,
    alertEmailsLast24h,
    exceedsPlannedDispatch,
    plannedDispatchCount: safePlanned,
    severity,
    headline,
    guidance,
  };
}

/**
 * Distributes `totalCount` sends proportionally across all providers with remaining
 * daily quota (up to 1,150/day across 6 free HTTPS-API mailers), guaranteeing that
 * every configured provider shares traffic smoothly instead of draining Resend alone.
 */
export function allocateProviderBatchCounts(
  totalCount: number,
  remainingByProvider: Partial<Record<EmailProviderId, number>>,
  providerOrder: EmailProviderId[] = EMAIL_PROVIDER_ORDER
): Array<{ provider: EmailProviderId; count: number }> {
  const safeTotal = Math.max(0, Math.floor(Number(totalCount) || 0));
  if (safeTotal === 0) return [];

  const available = providerOrder
    .map((provider, orderIdx) => ({
      provider,
      orderIdx,
      cap: Math.max(0, Math.floor(Number(remainingByProvider[provider] ?? 0) || 0)),
    }))
    .filter((entry) => entry.cap > 0);

  const totalRemaining = available.reduce((sum, entry) => sum + entry.cap, 0);
  if (totalRemaining <= 0) return [];

  const target = Math.min(safeTotal, totalRemaining);
  const allocations = available.map((entry) => {
    const exact = (target * entry.cap) / totalRemaining;
    const base = Math.min(entry.cap, Math.floor(exact));
    return {
      ...entry,
      count: base,
      remainder: exact - base,
    };
  });

  let assigned = allocations.reduce((sum, entry) => sum + entry.count, 0);
  let leftover = target - assigned;

  if (leftover > 0) {
    const ranked = [...allocations].sort((a, b) => {
      if (Math.abs(b.remainder - a.remainder) > 1e-9) {
        return b.remainder - a.remainder;
      }
      if (b.cap !== a.cap) return b.cap - a.cap;
      return a.orderIdx - b.orderIdx;
    });
    let guard = 0;
    while (leftover > 0 && guard < ranked.length * 4) {
      let progressed = false;
      for (const item of ranked) {
        if (leftover <= 0) break;
        if (item.count < item.cap) {
          item.count += 1;
          leftover -= 1;
          progressed = true;
        }
      }
      if (!progressed) break;
      guard += 1;
    }
  }

  assigned = allocations.reduce((sum, entry) => sum + entry.count, 0);
  if (assigned === 0) return [];

  return allocations
    .filter((entry) => entry.count > 0)
    .sort((a, b) => a.orderIdx - b.orderIdx)
    .map((entry) => ({ provider: entry.provider, count: entry.count }));
}

/**
 * Verifies live API connectivity for all 7 configured HTTPS-API mailers without sending emails
 * or deducting daily transactional quota.
 */
export async function probeEmailProvidersHealth(
  env: EmailProviderConfigMap
): Promise<EmailProviderDiagnosticItem[]> {
  const creds = normalizeProviderCredentials(env);

  const checkResend = async (): Promise<EmailProviderDiagnosticItem> => {
    const meta = EMAIL_PROVIDER_META.resend;
    if (!creds.resendApiKey) {
      return {
        id: 'resend',
        label: meta.label,
        configured: false,
        ok: false,
        dailyLimit: meta.dailyLimit,
        summary: 'Missing RESEND_API_KEY',
        detail: 'Add RESEND_API_KEY to environment variables/Secrets to activate Resend (100/day).',
      };
    }
    try {
      const resp = await fetch('https://api.resend.com/domains', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${creds.resendApiKey}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(7000),
      });
      const raw = await resp.text().catch(() => '');
      if (resp.ok) {
        const json = (() => {
          try {
            return JSON.parse(raw) as { data?: Array<{ name?: string; status?: string }> };
          } catch {
            return {};
          }
        })();
        const domains = Array.isArray(json.data) ? json.data : [];
        const verified = domains.filter((d) => String(d.status ?? '').toLowerCase() === 'verified');
        return {
          id: 'resend',
          label: meta.label,
          configured: true,
          ok: true,
          httpStatus: resp.status,
          dailyLimit: meta.dailyLimit,
          summary:
            verified.length > 0
              ? `Connected · ${verified.length} verified domain${verified.length === 1 ? '' : 's'}`
              : `Connected · ${domains.length} domain${domains.length === 1 ? '' : 's'} registered`,
          detail: verified.map((d) => d.name).filter(Boolean).join(', ') || undefined,
        };
      }
      if (resp.status === 401 && raw.includes('restricted_api_key')) {
        return {
          id: 'resend',
          label: meta.label,
          configured: true,
          ok: true,
          httpStatus: resp.status,
          dailyLimit: meta.dailyLimit,
          summary: 'Key active (Sending-only scope)',
          detail: 'Key format is valid for sending; full-access key needed only for domain listing/contact sync.',
        };
      }
      return {
        id: 'resend',
        label: meta.label,
        configured: true,
        ok: false,
        httpStatus: resp.status,
        dailyLimit: meta.dailyLimit,
        summary: `Rejected (HTTP ${resp.status})`,
        detail: extractApiErrorMessage(raw, 'Verify RESEND_API_KEY in dashboard.'),
      };
    } catch (err) {
      return {
        id: 'resend',
        label: meta.label,
        configured: true,
        ok: false,
        dailyLimit: meta.dailyLimit,
        summary: 'Network check failed',
        detail: err instanceof Error ? err.message : 'Unable to reach api.resend.com',
      };
    }
  };

  const checkBrevo = async (): Promise<EmailProviderDiagnosticItem> => {
    const meta = EMAIL_PROVIDER_META.brevo;
    if (!creds.brevoApiKey) {
      return {
        id: 'brevo',
        label: meta.label,
        configured: false,
        ok: false,
        dailyLimit: meta.dailyLimit,
        summary: 'Missing BREVO_API_KEY',
        detail: 'Add BREVO_API_KEY (xkeysib-...) in environment variables/Secrets for +300/day.',
      };
    }
    try {
      const resp = await fetch('https://api.brevo.com/v3/account', {
        method: 'GET',
        headers: {
          'api-key': creds.brevoApiKey,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(7000),
      });
      const raw = await resp.text().catch(() => '');
      if (resp.ok) {
        const json = (() => {
          try {
            return JSON.parse(raw) as {
              email?: string;
              plan?: Array<{ type?: string; credits?: number }>;
            };
          } catch {
            return {};
          }
        })();
        const freePlan = Array.isArray(json.plan) ? json.plan[0] : undefined;
        const planInfo = freePlan?.type
          ? ` (${freePlan.type}${typeof freePlan.credits === 'number' ? `, ${freePlan.credits} credits` : ''})`
          : '';
        return {
          id: 'brevo',
          label: meta.label,
          configured: true,
          ok: true,
          httpStatus: resp.status,
          dailyLimit: meta.dailyLimit,
          summary: `Connected${json.email ? ` · ${json.email}` : ''}`,
          detail: planInfo ? `Account plan: ${planInfo.trim()}` : 'Ready for balanced transactional sends.',
        };
      }
      if (
        resp.status === 403 &&
        (raw.toLowerCase().includes('permission_denied') ||
          raw.toLowerCase().includes('not authorized for resource'))
      ) {
        // Sending-only / scoped Brevo v3 keys authenticate cleanly (not 401) but restrict /v3/account.
        // Try /v3/senders to read verified sender info; if that is also scope-restricted, report active sending-only key.
        try {
          const sendersResp = await fetch('https://api.brevo.com/v3/senders', {
            method: 'GET',
            headers: {
              'api-key': creds.brevoApiKey,
              Accept: 'application/json',
            },
            signal: AbortSignal.timeout(6000),
          });
          if (sendersResp.ok) {
            const sJson = (await sendersResp.json().catch(() => ({}))) as {
              senders?: Array<{ email?: string; active?: boolean }>;
            };
            const list = Array.isArray(sJson.senders) ? sJson.senders : [];
            const activeSenders = list.filter((s) => s.active !== false);
            return {
              id: 'brevo',
              label: meta.label,
              configured: true,
              ok: true,
              httpStatus: sendersResp.status,
              dailyLimit: meta.dailyLimit,
              summary:
                activeSenders.length > 0
                  ? `Connected · ${activeSenders.length} active sender${activeSenders.length === 1 ? '' : 's'}`
                  : 'Connected · Sending-only key active',
              detail:
                activeSenders.map((s) => s.email).filter(Boolean).slice(0, 3).join(', ') ||
                'Key is authenticated and ready for transactional sends.',
            };
          }
          if (sendersResp.status === 401) {
            return {
              id: 'brevo',
              label: meta.label,
              configured: true,
              ok: false,
              httpStatus: 401,
              dailyLimit: meta.dailyLimit,
              summary: 'Unauthorized (HTTP 401)',
              detail: 'Verify BREVO_API_KEY (must be a v3 xkeysib- API key, not SMTP password).',
            };
          }
        } catch {
          // Fall through to sending-only confirmation below
        }
        return {
          id: 'brevo',
          label: meta.label,
          configured: true,
          ok: true,
          httpStatus: resp.status,
          dailyLimit: meta.dailyLimit,
          summary: 'Connected · Sending-only key active',
          detail:
            'Your Brevo API key is valid for sending emails (account summary is restricted by key permissions).',
        };
      }
      return {
        id: 'brevo',
        label: meta.label,
        configured: true,
        ok: false,
        httpStatus: resp.status,
        dailyLimit: meta.dailyLimit,
        summary: resp.status === 401 ? 'Unauthorized (HTTP 401)' : `Rejected (HTTP ${resp.status})`,
        detail: extractApiErrorMessage(raw, 'Verify BREVO_API_KEY (must be a v3 xkeysib- API key, not SMTP password).'),
      };
    } catch (err) {
      return {
        id: 'brevo',
        label: meta.label,
        configured: true,
        ok: false,
        dailyLimit: meta.dailyLimit,
        summary: 'Network check failed',
        detail: err instanceof Error ? err.message : 'Unable to reach api.brevo.com',
      };
    }
  };

  const checkElasticEmail = async (): Promise<EmailProviderDiagnosticItem> => {
    const meta = EMAIL_PROVIDER_META.elasticemail;
    if (!creds.elasticemailApiKey) {
      return {
        id: 'elasticemail',
        label: meta.label,
        configured: false,
        ok: false,
        dailyLimit: meta.dailyLimit,
        summary: 'Missing ELASTICEMAIL_API_KEY',
        detail: 'Add ELASTICEMAIL_API_KEY to activate Elastic Email (+100/day free).',
      };
    }
    try {
      const domResp = await fetch('https://api.elasticemail.com/v4/domains', {
        method: 'GET',
        headers: {
          'X-ElasticEmail-ApiKey': creds.elasticemailApiKey,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(7000),
      });
      if (domResp.ok) {
        const list = (await domResp.json().catch(() => [])) as Array<{
          Domain?: string;
          domain?: string;
        }>;
        const domains = Array.isArray(list) ? list : [];
        const names = domains
          .map((d) => d.Domain || d.domain)
          .filter((x): x is string => Boolean(x));
        return {
          id: 'elasticemail',
          label: meta.label,
          configured: true,
          ok: true,
          httpStatus: domResp.status,
          dailyLimit: meta.dailyLimit,
          summary:
            names.length > 0
              ? `Connected · ${names.length} domain${names.length === 1 ? '' : 's'}`
              : 'Connected · API key active',
          detail:
            names.slice(0, 3).join(', ') ||
            'Ready for Elastic Email v4 transactional API dispatch.',
        };
      }
      if (domResp.status === 403) {
        const acctResp = await fetch('https://api.elasticemail.com/v4/account', {
          method: 'GET',
          headers: {
            'X-ElasticEmail-ApiKey': creds.elasticemailApiKey,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(6000),
        });
        if (acctResp.ok || acctResp.status === 403) {
          return {
            id: 'elasticemail',
            label: meta.label,
            configured: true,
            ok: true,
            httpStatus: acctResp.status,
            dailyLimit: meta.dailyLimit,
            summary: 'Connected · Sending key active',
            detail: 'Key is authorized for Elastic Email HTTP transactional sending.',
          };
        }
      }
      const raw = await domResp.text().catch(() => '');
      return {
        id: 'elasticemail',
        label: meta.label,
        configured: true,
        ok: false,
        httpStatus: domResp.status,
        dailyLimit: meta.dailyLimit,
        summary:
          domResp.status === 401 ? 'Unauthorized (HTTP 401)' : `Rejected (HTTP ${domResp.status})`,
        detail: extractApiErrorMessage(raw, 'Verify ELASTICEMAIL_API_KEY in Cloudflare Pages.'),
      };
    } catch (err) {
      return {
        id: 'elasticemail',
        label: meta.label,
        configured: true,
        ok: false,
        dailyLimit: meta.dailyLimit,
        summary: 'Network check failed',
        detail: err instanceof Error ? err.message : 'Unable to reach api.elasticemail.com',
      };
    }
  };

  const checkMailerSend = async (): Promise<EmailProviderDiagnosticItem> => {
    const meta = EMAIL_PROVIDER_META.mailersend;
    if (!creds.mailersendApiKey) {
      return {
        id: 'mailersend',
        label: meta.label,
        configured: false,
        ok: false,
        dailyLimit: meta.dailyLimit,
        summary: 'Missing MAILERSEND_API_KEY',
        detail: 'Add MAILERSEND_API_KEY (mlsn...) to activate MailerSend (+100/day free, 500/mo).',
      };
    }
    try {
      const resp = await fetch('https://api.mailersend.com/v1/api-quota', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${creds.mailersendApiKey}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(7000),
      });
      const raw = await resp.text().catch(() => '');
      if (resp.ok) {
        const json = (() => {
          try {
            return JSON.parse(raw) as { remaining?: number; quota?: number };
          } catch {
            return {};
          }
        })();
        const remainingLabel =
          typeof json.remaining === 'number'
            ? `Connected · ${json.remaining.toLocaleString()} API calls left`
            : 'Connected · API token active';
        return {
          id: 'mailersend',
          label: meta.label,
          configured: true,
          ok: true,
          httpStatus: resp.status,
          dailyLimit: meta.dailyLimit,
          summary: remainingLabel,
          detail: 'Ready for live MailerSend Email API dispatch.',
        };
      }
      if (resp.status === 403) {
        return {
          id: 'mailersend',
          label: meta.label,
          configured: true,
          ok: true,
          httpStatus: resp.status,
          dailyLimit: meta.dailyLimit,
          summary: 'Connected · Email-only token',
          detail: 'Token is valid for api.mailersend.com/v1/email (quota endpoint scope restricted).',
        };
      }
      return {
        id: 'mailersend',
        label: meta.label,
        configured: true,
        ok: false,
        httpStatus: resp.status,
        dailyLimit: meta.dailyLimit,
        summary: resp.status === 401 ? 'Unauthorized (HTTP 401)' : `Rejected (HTTP ${resp.status})`,
        detail: extractApiErrorMessage(raw, 'Verify MAILERSEND_API_KEY in MailerSend -> API tokens.'),
      };
    } catch (err) {
      return {
        id: 'mailersend',
        label: meta.label,
        configured: true,
        ok: false,
        dailyLimit: meta.dailyLimit,
        summary: 'Network check failed',
        detail: err instanceof Error ? err.message : 'Unable to reach api.mailersend.com',
      };
    }
  };

  const checkMailtrap = async (): Promise<EmailProviderDiagnosticItem> => {
    const meta = EMAIL_PROVIDER_META.mailtrap;
    if (!creds.mailtrapApiKey) {
      return {
        id: 'mailtrap',
        label: meta.label,
        configured: false,
        ok: false,
        dailyLimit: meta.dailyLimit,
        summary: 'Missing MAILTRAP_API_KEY',
        detail: 'Add MAILTRAP_API_KEY to activate Mailtrap Email Sending (+150/day free).',
      };
    }
    try {
      const resp = await fetch('https://mailtrap.io/api/accounts', {
        method: 'GET',
        headers: {
          'Api-Token': creds.mailtrapApiKey,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(7000),
      });
      const raw = await resp.text().catch(() => '');
      if (resp.ok) {
        const list = (() => {
          try {
            return JSON.parse(raw) as Array<{ name?: string }>;
          } catch {
            return [];
          }
        })();
        const firstAcc = Array.isArray(list) ? list[0]?.name : undefined;
        return {
          id: 'mailtrap',
          label: meta.label,
          configured: true,
          ok: true,
          httpStatus: resp.status,
          dailyLimit: meta.dailyLimit,
          summary: firstAcc ? `Connected · ${firstAcc}` : 'Connected · Token active',
          detail: 'Ready for live Mailtrap Email Sending API dispatch.',
        };
      }
      if (resp.status === 403) {
        return {
          id: 'mailtrap',
          label: meta.label,
          configured: true,
          ok: true,
          httpStatus: resp.status,
          dailyLimit: meta.dailyLimit,
          summary: 'Connected · Sending-only token',
          detail: 'Token is valid for send.api.mailtrap.io (account list scope restricted).',
        };
      }
      return {
        id: 'mailtrap',
        label: meta.label,
        configured: true,
        ok: false,
        httpStatus: resp.status,
        dailyLimit: meta.dailyLimit,
        summary: resp.status === 401 ? 'Unauthorized (HTTP 401)' : `Rejected (HTTP ${resp.status})`,
        detail: extractApiErrorMessage(raw, 'Verify MAILTRAP_API_KEY in Mailtrap -> Sending Domains -> Integration.'),
      };
    } catch (err) {
      return {
        id: 'mailtrap',
        label: meta.label,
        configured: true,
        ok: false,
        dailyLimit: meta.dailyLimit,
        summary: 'Network check failed',
        detail: err instanceof Error ? err.message : 'Unable to reach mailtrap.io',
      };
    }
  };

  const checkMailgun = async (): Promise<EmailProviderDiagnosticItem> => {
    const meta = EMAIL_PROVIDER_META.mailgun;
    if (!creds.mailgunApiKey) {
      return {
        id: 'mailgun',
        label: meta.label,
        configured: false,
        ok: false,
        dailyLimit: meta.dailyLimit,
        summary: 'Missing MAILGUN_API_KEY',
        detail: 'Add MAILGUN_API_KEY (plus optional MAILGUN_DOMAIN & MAILGUN_REGION) for +100/day free.',
      };
    }
    const baseUrl =
      creds.mailgunRegion === 'eu' ? 'https://api.eu.mailgun.net' : 'https://api.mailgun.net';
    try {
      const resp = await fetch(
        `${baseUrl}/v3/domains/${encodeURIComponent(creds.mailgunDomain)}`,
        {
          method: 'GET',
          headers: {
            Authorization: `Basic ${btoa(`api:${creds.mailgunApiKey}`)}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(7000),
        }
      );
      const raw = await resp.text().catch(() => '');
      if (resp.ok) {
        const json = (() => {
          try {
            return JSON.parse(raw) as { domain?: { name?: string; state?: string } };
          } catch {
            return {};
          }
        })();
        const state = json.domain?.state || 'active';
        return {
          id: 'mailgun',
          label: meta.label,
          configured: true,
          ok: true,
          httpStatus: resp.status,
          dailyLimit: meta.dailyLimit,
          summary: `Connected · ${creds.mailgunDomain} (${state})`,
          detail: `Region: ${creds.mailgunRegion.toUpperCase()} · Batched recipient-variables enabled.`,
        };
      }
      if (resp.status === 404) {
        return {
          id: 'mailgun',
          label: meta.label,
          configured: true,
          ok: false,
          httpStatus: 404,
          dailyLimit: meta.dailyLimit,
          summary: `Domain not found (${creds.mailgunDomain})`,
          detail: `Verify MAILGUN_DOMAIN and MAILGUN_REGION (${creds.mailgunRegion.toUpperCase()}) in Cloudflare Pages.`,
        };
      }
      return {
        id: 'mailgun',
        label: meta.label,
        configured: true,
        ok: false,
        httpStatus: resp.status,
        dailyLimit: meta.dailyLimit,
        summary: resp.status === 401 ? 'Unauthorized (HTTP 401)' : `Rejected (HTTP ${resp.status})`,
        detail: extractApiErrorMessage(raw, 'Verify MAILGUN_API_KEY and MAILGUN_REGION (us or eu).'),
      };
    } catch (err) {
      return {
        id: 'mailgun',
        label: meta.label,
        configured: true,
        ok: false,
        dailyLimit: meta.dailyLimit,
        summary: 'Network check failed',
        detail: err instanceof Error ? err.message : `Unable to reach ${baseUrl}`,
      };
    }
  };

  return Promise.all([
    checkResend(),
    checkBrevo(),
    checkElasticEmail(),
    checkMailerSend(),
    checkMailtrap(),
    checkMailgun(),
  ]);
}

interface PreparedRecipientMessage {
  recipient: EmailRecipientTarget;
  unsubUrl: string;
  resendPayload: ReturnType<typeof buildResendEmailPayload>;
  fromEmail: string;
  fromName: string;
  replyTo: string;
}

async function prepareRecipientMessages(options: {
  unsubSecret: string;
  recipients: EmailRecipientTarget[];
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
}): Promise<PreparedRecipientMessage[]> {
  if (!options.isTest && !options.unsubSecret) {
    throw new Error('UNSUBSCRIBE_SECRET is not configured in environment variables.');
  }
  const safeFromName =
    options.fromName.replace(/[\r\n"<>]/g, '').trim() || REQUIRED_FROM_NAME;
  const safeFromEmail = options.fromEmail.trim().toLowerCase();
  const signingKey = options.isTest
    ? undefined
    : await importUnsubscribeSigningKey(options.unsubSecret);

  return Promise.all(
    options.recipients.map(async (r) => {
      const signedToken = options.isTest
        ? 'test-preview'
        : await signUnsubscribeToken(r.id, r.email, options.unsubSecret, signingKey);
      const unsubUrl = `${CANONICAL_SITE_URL}/unsubscribe?token=${encodeURIComponent(signedToken)}`;
      const resendPayload = buildResendEmailPayload({
        fromName: safeFromName,
        fromEmail: safeFromEmail,
        replyTo: options.replyTo,
        toEmail: r.email,
        recipientName: r.name,
        waveTag: r.waveTag || options.waveTag || '',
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
      return {
        recipient: r,
        unsubUrl,
        resendPayload,
        fromEmail: safeFromEmail,
        fromName: safeFromName,
        replyTo: options.replyTo,
      };
    })
  );
}

export const EMAIL_PROVIDER_MIN_DELAY_MS: Record<EmailProviderId, number> = {
  // Resend enforces 2 requests/sec on standard plans; 600ms keeps sequential chunks safely under limit
  resend: 600,
  brevo: 180,
  elasticemail: 180,
  mailersend: 200,
  mailtrap: 180,
  mailgun: 150,
};

function resolveProviderChunkDelayMs(provider: EmailProviderId, requestedDelayMs: number): number {
  const safeRequested = Math.max(0, Number(requestedDelayMs) || 0);
  if (provider === 'resend') {
    return Math.max(safeRequested, EMAIL_PROVIDER_MIN_DELAY_MS.resend);
  }
  return Math.max(Math.min(safeRequested || EMAIL_PROVIDER_MIN_DELAY_MS[provider], 450), EMAIL_PROVIDER_MIN_DELAY_MS[provider]);
}

function sleepWithJitter(baseMs: number, jitterMaxMs = 90): Promise<void> {
  if (baseMs <= 0) return Promise.resolve();
  const jitter = jitterMaxMs > 0 ? Math.floor(Math.random() * jitterMaxMs) : 0;
  return new Promise((resolve) => setTimeout(resolve, baseMs + jitter));
}

export function parseRetryAfterMs(
  headers: Pick<Headers, 'get'> | null | undefined,
  fallbackMs = 700,
  minMs = 250,
  maxMs = 4000
): number {
  const clampedFallback = Math.min(maxMs, Math.max(minMs, fallbackMs));
  if (!headers) return clampedFallback;

  const retryAfter = headers.get('retry-after');
  if (retryAfter) {
    const trimmed = retryAfter.trim();
    const numericSeconds = Number(trimmed);
    if (Number.isFinite(numericSeconds) && numericSeconds >= 0) {
      return Math.min(maxMs, Math.max(minMs, Math.round(numericSeconds * 1000)));
    }
    const targetEpoch = Date.parse(trimmed);
    if (Number.isFinite(targetEpoch)) {
      const delta = targetEpoch - Date.now();
      return Math.min(maxMs, Math.max(minMs, delta));
    }
  }

  const rateLimitReset = headers.get('x-ratelimit-reset');
  if (rateLimitReset) {
    const numericReset = Number(rateLimitReset.trim());
    if (Number.isFinite(numericReset) && numericReset > 0) {
      // Handle either relative seconds (<= 10^6) or Unix epoch seconds
      const deltaMs =
        numericReset > 1_000_000_000
          ? numericReset * 1000 - Date.now()
          : numericReset * 1000;
      if (Number.isFinite(deltaMs) && deltaMs > 0) {
        return Math.min(maxMs, Math.max(minMs, Math.round(deltaMs)));
      }
    }
  }

  return clampedFallback;
}

export function isQuotaErrorText(status: number, bodyText: string): boolean {
  const lower = bodyText.toLowerCase();
  if (
    lower.includes('daily_quota') ||
    lower.includes('daily quota') ||
    lower.includes('monthly_quota') ||
    lower.includes('monthly quota') ||
    lower.includes('quota limit') ||
    lower.includes('daily email sending quota') ||
    lower.includes('not_enough_credits') ||
    lower.includes('insufficient_credits') ||
    lower.includes('daily limit') ||
    lower.includes('plan limit') ||
    lower.includes('too many emails') ||
    lower.includes('sending limit')
  ) {
    return true;
  }
  return status === 402;
}

export function isTransientRateLimitOrUpstreamStatus(status: number, bodyText: string): boolean {
  if (isQuotaErrorText(status, bodyText)) return false;
  if (status === 429) return true;
  return status === 502 || status === 503 || status === 504;
}

export function addSentLogsToQuotaStatus(
  quotaStatus: ResendQuotaStatus,
  logs: ReadonlyArray<{ provider?: string; status: string }>
): ResendQuotaStatus {
  const addedByProvider: Partial<Record<EmailProviderId, number>> = {};
  for (const log of logs) {
    if (log.status !== 'sent' && log.status !== 'delivered') continue;
    const rawProv = String(log.provider ?? 'resend').toLowerCase();
    const prov: EmailProviderId = isEmailProviderId(rawProv) ? rawProv : 'resend';
    addedByProvider[prov] = (addedByProvider[prov] ?? 0) + 1;
  }

  const nextSentCounts: Partial<Record<EmailProviderId, number>> = {};
  let totalAdded = 0;
  for (const id of EMAIL_PROVIDER_ORDER) {
    const prevSent = quotaStatus.providers?.[id]?.sentLast24h ?? 0;
    const delta = addedByProvider[id] ?? 0;
    nextSentCounts[id] = prevSent + delta;
    totalAdded += delta;
  }
  if (totalAdded === 0) return quotaStatus;

  const envFlags: EmailProviderConfigMap = {
    resendApiKey: quotaStatus.providers?.resend?.configured ? 'configured' : '',
    brevoApiKey: quotaStatus.providers?.brevo?.configured ? 'configured' : '',
    elasticemailApiKey: quotaStatus.providers?.elasticemail?.configured ? 'configured' : '',
    mailersendApiKey: quotaStatus.providers?.mailersend?.configured ? 'configured' : '',
    mailtrapApiKey: quotaStatus.providers?.mailtrap?.configured ? 'configured' : '',
    mailgunApiKey: quotaStatus.providers?.mailgun?.configured ? 'configured' : '',
  };
  return buildMultiProviderQuotaStatus(
    nextSentCounts,
    quotaStatus.alertEmailsLast24h ?? 0,
    envFlags
  );
}

interface RateLimitRetryFetchResult {
  resp: Response | null;
  rawText: string;
  isDailyQuota: boolean;
  errorMessage: string;
  attempts: number;
}

function extractApiErrorMessage(rawText: string, fallback: string): string {
  let msg = rawText.slice(0, 220).trim() || fallback;
  let codeOrName = '';
  try {
    const parsed = JSON.parse(rawText) as {
      message?: string;
      name?: string;
      code?: string;
      ErrorMessage?: string;
    };
    if (parsed?.message) msg = parsed.message;
    else if (parsed?.ErrorMessage) msg = parsed.ErrorMessage;
    if (parsed?.name) codeOrName = parsed.name;
    else if (parsed?.code) codeOrName = parsed.code;
  } catch {
    // Keep rawText slice
  }
  return codeOrName && !msg.toLowerCase().includes(codeOrName.toLowerCase())
    ? `${codeOrName}: ${msg}`.slice(0, 220)
    : msg.slice(0, 220);
}

export async function fetchWithRateLimitRetry(
  requestFn: () => Promise<Response>,
  options: {
    providerLabel: string;
    maxRetries?: number;
    baseDelayMs?: number;
    extraQuotaMatcher?: (status: number, bodyText: string) => boolean;
  }
): Promise<RateLimitRetryFetchResult> {
  const maxRetries = Math.min(3, Math.max(0, options.maxRetries ?? 2));
  const baseDelayMs = Math.max(250, options.baseDelayMs ?? 650);
  let lastErrorMessage = `Network error contacting ${options.providerLabel}.`;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const resp = await requestFn();
      if (resp.ok) {
        return {
          resp,
          rawText: '',
          isDailyQuota: false,
          errorMessage: '',
          attempts: attempt + 1,
        };
      }

      const rawText = await resp.text().catch(() => '');
      const isQuota =
        isQuotaErrorText(resp.status, rawText) ||
        Boolean(options.extraQuotaMatcher?.(resp.status, rawText));

      if (isQuota) {
        return {
          resp,
          rawText,
          isDailyQuota: true,
          errorMessage: extractApiErrorMessage(rawText, `${options.providerLabel} quota reached`),
          attempts: attempt + 1,
        };
      }

      const retryable = isTransientRateLimitOrUpstreamStatus(resp.status, rawText);
      if (retryable && attempt < maxRetries) {
        const expDelay = Math.min(3200, baseDelayMs * Math.pow(2, attempt));
        const waitMs = parseRetryAfterMs(resp.headers, expDelay, 350, 4000);
        await sleepWithJitter(waitMs, 110);
        continue;
      }

      return {
        resp,
        rawText,
        isDailyQuota: false,
        errorMessage: extractApiErrorMessage(
          rawText,
          `${options.providerLabel} HTTP ${resp.status}`
        ),
        attempts: attempt + 1,
      };
    } catch (err) {
      lastErrorMessage =
        err instanceof Error ? err.message : `Network error contacting ${options.providerLabel}.`;
      if (attempt < maxRetries) {
        const waitMs = Math.min(2400, baseDelayMs * Math.pow(2, attempt));
        await sleepWithJitter(waitMs, 100);
        continue;
      }
      return {
        resp: null,
        rawText: '',
        isDailyQuota: false,
        errorMessage: lastErrorMessage,
        attempts: attempt + 1,
      };
    }
  }

  return {
    resp: null,
    rawText: '',
    isDailyQuota: false,
    errorMessage: lastErrorMessage,
    attempts: maxRetries + 1,
  };
}

async function dispatchResendMessages(
  apiKey: string,
  messages: PreparedRecipientMessage[],
  options: { campaignId: string; waveTag?: string; delayMs: number }
): Promise<ProviderBatchDispatchResult> {
  let sentCount = 0;
  let failedCount = 0;
  let dailyQuotaExceeded = false;
  let authFailed = false;
  let providerUnavailable = false;
  const errors: string[] = [];
  const logs: MultiProviderSendLogItem[] = [];
  const chunkDelayMs = resolveProviderChunkDelayMs('resend', options.delayMs);

  try {
    if (messages.length === 1) {
      const item = messages[0];
      const attemptRes = await fetchWithRateLimitRetry(
        () =>
          fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(item.resendPayload),
            signal: AbortSignal.timeout(15000),
          }),
        { providerLabel: 'Resend', maxRetries: 2, baseDelayMs: 650 }
      );

      if (attemptRes.resp?.ok) {
        const json = (await attemptRes.resp.json().catch(() => ({}))) as { id?: string };
        sentCount = 1;
        logs.push({
          campaignId: options.campaignId,
          subscriberId: item.recipient.id,
          recipientEmail: item.recipient.email,
          resendMessageId: String(json.id ?? ''),
          provider: 'resend',
          status: 'sent',
          waveTag: item.recipient.waveTag || options.waveTag || '',
        });
      } else {
        failedCount = 1;
        const status = attemptRes.resp?.status ?? 0;
        if (attemptRes.isDailyQuota) {
          dailyQuotaExceeded = true;
          errors.push('Resend daily quota (100/24h) reached.');
        } else {
          if (status === 401 || status === 403) authFailed = true;
          else if (!attemptRes.resp || status >= 500) providerUnavailable = true;
          const statusLabel = attemptRes.resp ? `HTTP ${attemptRes.resp.status}: ` : '';
          errors.push(`Resend ${statusLabel}${attemptRes.errorMessage}`);
        }
        logs.push({
          campaignId: options.campaignId,
          subscriberId: item.recipient.id,
          recipientEmail: item.recipient.email,
          resendMessageId: '',
          provider: 'resend',
          status: 'failed',
          waveTag: item.recipient.waveTag || options.waveTag || '',
        });
      }
    } else {
      for (let i = 0; i < messages.length; i += 100) {
        if (i > 0) {
          await sleepWithJitter(chunkDelayMs, 60);
        }
        const chunk = messages.slice(i, i + 100);
        const attemptRes = await fetchWithRateLimitRetry(
          () =>
            fetch('https://api.resend.com/emails/batch', {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(chunk.map((c) => c.resendPayload)),
              signal: AbortSignal.timeout(15000),
            }),
          { providerLabel: 'Resend', maxRetries: 2, baseDelayMs: 700 }
        );

        if (attemptRes.resp?.ok) {
          const json = (await attemptRes.resp.json().catch(() => ({}))) as {
            data?: Array<{ id?: string }>;
          };
          const ids = Array.isArray(json.data) ? json.data : [];
          sentCount += chunk.length;
          chunk.forEach((m, idx) => {
            logs.push({
              campaignId: options.campaignId,
              subscriberId: m.recipient.id,
              recipientEmail: m.recipient.email,
              resendMessageId: String(ids[idx]?.id ?? ''),
              provider: 'resend',
              status: 'sent',
              waveTag: m.recipient.waveTag || options.waveTag || '',
            });
          });
        } else {
          const status = attemptRes.resp?.status ?? 0;
          const isAuth = status === 401 || status === 403;
          if (attemptRes.isDailyQuota || isAuth) {
            if (attemptRes.isDailyQuota) {
              dailyQuotaExceeded = true;
              errors.push('Resend daily quota (100/24h) reached.');
            } else {
              authFailed = true;
              errors.push(`Resend HTTP ${status}: ${attemptRes.errorMessage}`);
            }
            const remaining = messages.slice(i);
            failedCount += remaining.length;
            remaining.forEach((m) => {
              logs.push({
                campaignId: options.campaignId,
                subscriberId: m.recipient.id,
                recipientEmail: m.recipient.email,
                resendMessageId: '',
                provider: 'resend',
                status: 'failed',
                waveTag: m.recipient.waveTag || options.waveTag || '',
              });
            });
            break;
          }
          if (!attemptRes.resp || status >= 500) providerUnavailable = true;
          failedCount += chunk.length;
          const statusLabel = attemptRes.resp ? `HTTP ${attemptRes.resp.status}: ` : '';
          errors.push(`Resend batch ${statusLabel}${attemptRes.errorMessage}`);
          chunk.forEach((m) => {
            logs.push({
              campaignId: options.campaignId,
              subscriberId: m.recipient.id,
              recipientEmail: m.recipient.email,
              resendMessageId: '',
              provider: 'resend',
              status: 'failed',
              waveTag: m.recipient.waveTag || options.waveTag || '',
            });
          });
        }
      }
    }
  } catch (err) {
    providerUnavailable = true;
    failedCount = messages.length - sentCount;
    errors.push(err instanceof Error ? err.message : 'Network error contacting Resend.');
  }

  return {
    sentCount,
    failedCount,
    dailyQuotaExceeded,
    authFailed,
    providerUnavailable,
    errors,
    logs,
    providersUsed: sentCount > 0 ? ['resend'] : [],
    providerCounts: sentCount > 0 ? { resend: sentCount } : {},
  };
}

async function dispatchBrevoMessages(
  apiKey: string,
  messages: PreparedRecipientMessage[],
  options: { campaignId: string; waveTag?: string; delayMs: number }
): Promise<ProviderBatchDispatchResult> {
  let sentCount = 0;
  let failedCount = 0;
  let dailyQuotaExceeded = false;
  let authFailed = false;
  let providerUnavailable = false;
  const errors: string[] = [];
  const logs: MultiProviderSendLogItem[] = [];
  const chunkDelayMs = resolveProviderChunkDelayMs('brevo', options.delayMs);
  const brevoQuotaMatcher = (status: number, bodyText: string) =>
    status === 402 ||
    (status === 429 && bodyText.toLowerCase().includes('credit'));

  try {
    if (messages.length === 1) {
      const item = messages[0];
      const attemptRes = await fetchWithRateLimitRetry(
        () =>
          fetch('https://api.brevo.com/v3/smtp/email', {
            method: 'POST',
            headers: {
              accept: 'application/json',
              'content-type': 'application/json',
              'api-key': apiKey,
            },
            body: JSON.stringify({
              sender: { name: item.fromName, email: item.fromEmail },
              replyTo: { email: item.replyTo },
              to: [
                {
                  email: item.recipient.email,
                  ...(item.recipient.name ? { name: item.recipient.name } : {}),
                },
              ],
              subject: item.resendPayload.subject,
              htmlContent: item.resendPayload.html,
              textContent: item.resendPayload.text,
              headers: {
                'List-Unsubscribe': `<${item.unsubUrl}>`,
                'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
              },
            }),
            signal: AbortSignal.timeout(15000),
          }),
        {
          providerLabel: 'Brevo',
          maxRetries: 2,
          baseDelayMs: 600,
          extraQuotaMatcher: brevoQuotaMatcher,
        }
      );

      if (attemptRes.resp?.ok) {
        const json = (await attemptRes.resp.json().catch(() => ({}))) as { messageId?: string };
        sentCount = 1;
        logs.push({
          campaignId: options.campaignId,
          subscriberId: item.recipient.id,
          recipientEmail: item.recipient.email,
          resendMessageId: String(json.messageId ?? ''),
          provider: 'brevo',
          status: 'sent',
          waveTag: item.recipient.waveTag || options.waveTag || '',
        });
      } else {
        failedCount = 1;
        const status = attemptRes.resp?.status ?? 0;
        if (attemptRes.isDailyQuota) {
          dailyQuotaExceeded = true;
          errors.push('Brevo daily quota (300/day) reached.');
        } else {
          if (status === 401 || status === 403) authFailed = true;
          else if (!attemptRes.resp || status >= 500) providerUnavailable = true;
          const statusLabel = attemptRes.resp ? `HTTP ${attemptRes.resp.status}: ` : '';
          errors.push(`Brevo ${statusLabel}${attemptRes.errorMessage}`);
        }
        logs.push({
          campaignId: options.campaignId,
          subscriberId: item.recipient.id,
          recipientEmail: item.recipient.email,
          resendMessageId: '',
          provider: 'brevo',
          status: 'failed',
          waveTag: item.recipient.waveTag || options.waveTag || '',
        });
      }
    } else {
      // Chunk into 100-recipient messageVersions API calls with per-recipient List-Unsubscribe tokens
      for (let i = 0; i < messages.length; i += 100) {
        if (i > 0) {
          await sleepWithJitter(chunkDelayMs, 50);
        }
        const chunk = messages.slice(i, i + 100);
        const first = chunk[0];
        const attemptRes = await fetchWithRateLimitRetry(
          () =>
            fetch('https://api.brevo.com/v3/smtp/email', {
              method: 'POST',
              headers: {
                accept: 'application/json',
                'content-type': 'application/json',
                'api-key': apiKey,
              },
              body: JSON.stringify({
                sender: { name: first.fromName, email: first.fromEmail },
                replyTo: { email: first.replyTo },
                subject: first.resendPayload.subject,
                htmlContent: first.resendPayload.html,
                textContent: first.resendPayload.text,
                headers: {
                  'List-Unsubscribe': `<${CANONICAL_SITE_URL}/unsubscribe>`,
                  'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
                },
                messageVersions: chunk.map((m) => ({
                  to: [
                    {
                      email: m.recipient.email,
                      ...(m.recipient.name ? { name: m.recipient.name } : {}),
                    },
                  ],
                  subject: m.resendPayload.subject,
                  htmlContent: m.resendPayload.html,
                  textContent: m.resendPayload.text,
                  headers: {
                    'List-Unsubscribe': `<${m.unsubUrl}>`,
                    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
                  },
                })),
              }),
              signal: AbortSignal.timeout(20000),
            }),
          {
            providerLabel: 'Brevo',
            maxRetries: 2,
            baseDelayMs: 650,
            extraQuotaMatcher: brevoQuotaMatcher,
          }
        );

        if (attemptRes.resp?.ok) {
          const json = (await attemptRes.resp.json().catch(() => ({}))) as {
            messageIds?: string[];
            messageId?: string;
          };
          const ids = Array.isArray(json.messageIds) ? json.messageIds : [];
          sentCount += chunk.length;
          chunk.forEach((m, idx) => {
            logs.push({
              campaignId: options.campaignId,
              subscriberId: m.recipient.id,
              recipientEmail: m.recipient.email,
              resendMessageId: String(ids[idx] ?? json.messageId ?? ''),
              provider: 'brevo',
              status: 'sent',
              waveTag: m.recipient.waveTag || options.waveTag || '',
            });
          });
        } else {
          const status = attemptRes.resp?.status ?? 0;
          const isAuth = status === 401 || status === 403;
          if (attemptRes.isDailyQuota || isAuth) {
            if (attemptRes.isDailyQuota) {
              dailyQuotaExceeded = true;
              errors.push('Brevo daily quota (300/day) reached.');
            } else {
              authFailed = true;
              errors.push(`Brevo HTTP ${status}: ${attemptRes.errorMessage}`);
            }
            const remaining = messages.slice(i);
            failedCount += remaining.length;
            remaining.forEach((m) => {
              logs.push({
                campaignId: options.campaignId,
                subscriberId: m.recipient.id,
                recipientEmail: m.recipient.email,
                resendMessageId: '',
                provider: 'brevo',
                status: 'failed',
                waveTag: m.recipient.waveTag || options.waveTag || '',
              });
            });
            break;
          }
          if (!attemptRes.resp || status >= 500) providerUnavailable = true;
          failedCount += chunk.length;
          const statusLabel = attemptRes.resp ? `HTTP ${attemptRes.resp.status}: ` : '';
          errors.push(`Brevo batch ${statusLabel}${attemptRes.errorMessage}`);
          chunk.forEach((m) => {
            logs.push({
              campaignId: options.campaignId,
              subscriberId: m.recipient.id,
              recipientEmail: m.recipient.email,
              resendMessageId: '',
              provider: 'brevo',
              status: 'failed',
              waveTag: m.recipient.waveTag || options.waveTag || '',
            });
          });
        }
      }
    }
  } catch (err) {
    providerUnavailable = true;
    failedCount = messages.length - sentCount;
    errors.push(err instanceof Error ? err.message : 'Network error contacting Brevo.');
  }

  return {
    sentCount,
    failedCount,
    dailyQuotaExceeded,
    authFailed,
    providerUnavailable,
    errors,
    logs,
    providersUsed: sentCount > 0 ? ['brevo'] : [],
    providerCounts: sentCount > 0 ? { brevo: sentCount } : {},
  };
}

async function runBoundedIndividualDispatch(
  provider: EmailProviderId,
  providerLabel: string,
  dailyLimitLabel: string,
  messages: PreparedRecipientMessage[],
  options: { campaignId: string; waveTag?: string; delayMs: number; concurrency?: number },
  sendOne: (
    item: PreparedRecipientMessage
  ) => Promise<{
    resp: Response | null;
    rawText: string;
    isDailyQuota: boolean;
    errorMessage: string;
  }>,
  extractMessageId: (json: Record<string, unknown>, resp?: Response) => string
): Promise<ProviderBatchDispatchResult> {
  let sentCount = 0;
  let failedCount = 0;
  let dailyQuotaExceeded = false;
  let authFailed = false;
  let providerUnavailable = false;
  let rateLimited = false;
  let haltRemaining = false;
  let consecutiveFailures = 0;
  const errors: string[] = [];
  const logsByIndex: Array<MultiProviderSendLogItem | undefined> = new Array(messages.length);
  const concurrency = Math.max(1, Math.min(5, options.concurrency ?? 5));
  const chunkDelayMs = resolveProviderChunkDelayMs(provider, options.delayMs);

  for (let i = 0; i < messages.length; ) {
    if (haltRemaining) {
      for (let j = i; j < messages.length; j++) {
        const m = messages[j];
        failedCount += 1;
        logsByIndex[j] = {
          campaignId: options.campaignId,
          subscriberId: m.recipient.id,
          recipientEmail: m.recipient.email,
          resendMessageId: '',
          provider,
          status: 'failed',
          waveTag: m.recipient.waveTag || options.waveTag || '',
        };
      }
      break;
    }
    if (i > 0) {
      await sleepWithJitter(chunkDelayMs, 50);
    }
    // Canary probe first message singly so HTTP 401/403/quota/429 disables provider after 1 call
    const stepSize = i === 0 ? 1 : concurrency;
    const slice = messages.slice(i, i + stepSize);
    const baseIndex = i;
    i += slice.length;
    await Promise.all(
      slice.map(async (item, offset) => {
        const idx = baseIndex + offset;
        try {
          const attemptRes = await sendOne(item);
          if (attemptRes.resp?.ok) {
            const json = (await attemptRes.resp.json().catch(() => ({}))) as Record<string, unknown>;
            sentCount += 1;
            consecutiveFailures = 0;
            logsByIndex[idx] = {
              campaignId: options.campaignId,
              subscriberId: item.recipient.id,
              recipientEmail: item.recipient.email,
              resendMessageId: extractMessageId(json, attemptRes.resp),
              provider,
              status: 'sent',
              waveTag: item.recipient.waveTag || options.waveTag || '',
            };
          } else {
            failedCount += 1;
            consecutiveFailures += 1;
            const status = attemptRes.resp?.status ?? 0;
            if (attemptRes.isDailyQuota) {
              dailyQuotaExceeded = true;
              haltRemaining = true;
              const msg = `${providerLabel} daily quota (${dailyLimitLabel}) reached.`;
              if (!errors.includes(msg)) errors.push(msg);
            } else {
              if (status === 401 || status === 403) {
                authFailed = true;
                haltRemaining = true;
              } else if (status === 429) {
                rateLimited = true;
                haltRemaining = true;
              } else if (!attemptRes.resp || status >= 500) {
                providerUnavailable = true;
                haltRemaining = true;
              } else if (consecutiveFailures >= 2) {
                providerUnavailable = true;
                haltRemaining = true;
              }
              const statusLabel = attemptRes.resp ? `HTTP ${attemptRes.resp.status}: ` : '';
              const msg = `${providerLabel} ${statusLabel}${attemptRes.errorMessage}`;
              if (!errors.includes(msg)) errors.push(msg);
            }
            logsByIndex[idx] = {
              campaignId: options.campaignId,
              subscriberId: item.recipient.id,
              recipientEmail: item.recipient.email,
              resendMessageId: '',
              provider,
              status: 'failed',
              waveTag: item.recipient.waveTag || options.waveTag || '',
            };
          }
        } catch (err) {
          failedCount += 1;
          consecutiveFailures += 1;
          providerUnavailable = true;
          haltRemaining = true;
          const msg =
            err instanceof Error ? err.message : `Network error contacting ${providerLabel}.`;
          if (!errors.includes(msg)) errors.push(msg);
          logsByIndex[idx] = {
            campaignId: options.campaignId,
            subscriberId: item.recipient.id,
            recipientEmail: item.recipient.email,
            resendMessageId: '',
            provider,
            status: 'failed',
            waveTag: item.recipient.waveTag || options.waveTag || '',
          };
        }
      })
    );
  }

  return {
    sentCount,
    failedCount,
    dailyQuotaExceeded,
    authFailed,
    providerUnavailable,
    rateLimited,
    errors,
    logs: logsByIndex.filter((l): l is MultiProviderSendLogItem => Boolean(l)),
    providersUsed: sentCount > 0 ? [provider] : [],
    providerCounts: sentCount > 0 ? { [provider]: sentCount } : {},
  };
}

async function dispatchElasticEmailMessages(
  apiKey: string,
  messages: PreparedRecipientMessage[],
  options: { campaignId: string; waveTag?: string; delayMs: number },
  overrideFromEmail?: string
): Promise<ProviderBatchDispatchResult> {
  return runBoundedIndividualDispatch(
    'elasticemail',
    'Elastic Email',
    '100/day',
    messages,
    { ...options, concurrency: 5 },
    (item) => {
      const elasticFrom = resolveElasticEmailFromEmail(item.fromEmail, overrideFromEmail);
      return fetchWithRateLimitRetry(
        () =>
          fetch('https://api.elasticemail.com/v4/emails/transactional', {
            method: 'POST',
            headers: {
              'X-ElasticEmail-ApiKey': apiKey,
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({
              Recipients: {
                To: [item.recipient.email],
              },
              Content: {
                From: `${item.fromName} <${elasticFrom}>`,
                ReplyTo: item.replyTo,
                Subject: item.resendPayload.subject,
                Body: [
                  { ContentType: 'HTML', Content: item.resendPayload.html, Charset: 'utf-8' },
                  { ContentType: 'PlainText', Content: item.resendPayload.text, Charset: 'utf-8' },
                ],
              },
            }),
            signal: AbortSignal.timeout(15000),
          }),
        { providerLabel: 'Elastic Email', maxRetries: 1, baseDelayMs: 500 }
      );
    },
    (json) => String(json.MessageID ?? json.TransactionID ?? json.messageId ?? json.transactionId ?? '')
  );
}

async function dispatchMailerSendMessages(
  apiKey: string,
  messages: PreparedRecipientMessage[],
  options: { campaignId: string; waveTag?: string; delayMs: number }
): Promise<ProviderBatchDispatchResult> {
  return runBoundedIndividualDispatch(
    'mailersend',
    'MailerSend',
    '100/day',
    messages,
    { ...options, concurrency: 5 },
    (item) =>
      fetchWithRateLimitRetry(
        () =>
          fetch('https://api.mailersend.com/v1/email', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
              Accept: 'application/json',
            },
            body: JSON.stringify({
              from: { email: item.fromEmail, name: item.fromName },
              reply_to: { email: item.replyTo },
              to: [
                {
                  email: item.recipient.email,
                  ...(item.recipient.name ? { name: item.recipient.name } : {}),
                },
              ],
              subject: item.resendPayload.subject,
              html: item.resendPayload.html,
              text: item.resendPayload.text,
              headers: [
                { name: 'List-Unsubscribe', value: `<${item.unsubUrl}>` },
                { name: 'List-Unsubscribe-Post', value: 'List-Unsubscribe=One-Click' },
              ],
            }),
            signal: AbortSignal.timeout(15000),
          }),
        {
          providerLabel: 'MailerSend',
          maxRetries: 1,
          baseDelayMs: 550,
          extraQuotaMatcher: (status, body) =>
            status === 422 && body.toLowerCase().includes('limit'),
        }
      ),
    (json, resp) =>
      String(
        resp?.headers?.get('x-message-id') ??
          json.message_id ??
          json.id ??
          ''
      )
  );
}

async function dispatchMailtrapMessages(
  apiKey: string,
  messages: PreparedRecipientMessage[],
  options: { campaignId: string; waveTag?: string; delayMs: number }
): Promise<ProviderBatchDispatchResult> {
  return runBoundedIndividualDispatch(
    'mailtrap',
    'Mailtrap',
    '150/day',
    messages,
    { ...options, concurrency: 5 },
    (item) =>
      fetchWithRateLimitRetry(
        () =>
          fetch('https://send.api.mailtrap.io/api/send', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({
              from: { email: item.fromEmail, name: item.fromName },
              reply_to: { email: item.replyTo },
              to: [
                {
                  email: item.recipient.email,
                  ...(item.recipient.name ? { name: item.recipient.name } : {}),
                },
              ],
              subject: item.resendPayload.subject,
              html: item.resendPayload.html,
              text: item.resendPayload.text,
              headers: {
                'List-Unsubscribe': `<${item.unsubUrl}>`,
                'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
              },
            }),
            signal: AbortSignal.timeout(15000),
          }),
        { providerLabel: 'Mailtrap', maxRetries: 1, baseDelayMs: 500 }
      ),
    (json) => {
      const ids = Array.isArray(json.message_ids) ? (json.message_ids as string[]) : [];
      return String(ids[0] ?? '');
    }
  );
}

function extractUnsubToken(unsubUrl: string): string {
  try {
    const parsed = new URL(unsubUrl);
    return parsed.searchParams.get('token') || '';
  } catch {
    return '';
  }
}

async function dispatchMailgunMessages(
  apiKey: string,
  domain: string,
  region: 'us' | 'eu',
  messages: PreparedRecipientMessage[],
  options: { campaignId: string; waveTag?: string; delayMs: number }
): Promise<ProviderBatchDispatchResult> {
  const baseUrl = region === 'eu' ? 'https://api.eu.mailgun.net' : 'https://api.mailgun.net';
  const authHeader = `Basic ${btoa(`api:${apiKey}`)}`;
  const endpoint = `${baseUrl}/v3/${encodeURIComponent(domain)}/messages`;

  // Attempt single-request batched send via Mailgun recipient-variables (up to 50 recipients/request)
  // This keeps Cloudflare Workers subrequest usage tiny!
  const first = messages[0];
  const canBatchCheck = (chunk: PreparedRecipientMessage[]) => {
    if (chunk.length <= 1) return false;
    const baseUnsub = chunk[0].unsubUrl;
    const baseHtml = chunk[0].resendPayload.html.split(baseUnsub).join('__UNSUB_PLACEHOLDER__');
    const baseText = chunk[0].resendPayload.text.split(baseUnsub).join('__UNSUB_PLACEHOLDER__');
    const baseSubj = chunk[0].resendPayload.subject;
    return chunk.every((m) => {
      if (!extractUnsubToken(m.unsubUrl)) return false;
      return (
        m.resendPayload.subject === baseSubj &&
        m.resendPayload.html.split(m.unsubUrl).join('__UNSUB_PLACEHOLDER__') === baseHtml &&
        m.resendPayload.text.split(m.unsubUrl).join('__UNSUB_PLACEHOLDER__') === baseText
      );
    });
  };

  if (canBatchCheck(messages.slice(0, 50))) {
    let sentCount = 0;
    let failedCount = 0;
    let dailyQuotaExceeded = false;
    let authFailed = false;
    let providerUnavailable = false;
    const errors: string[] = [];
    const logs: MultiProviderSendLogItem[] = [];

    for (let i = 0; i < messages.length; i += 50) {
      if (i > 0) await sleepWithJitter(resolveProviderChunkDelayMs('mailgun', options.delayMs), 40);
      const chunk = messages.slice(i, i + 50);
      if (!canBatchCheck(chunk)) {
        const sub = await dispatchMailgunIndividual(
          endpoint,
          authHeader,
          chunk,
          options
        );
        sentCount += sub.sentCount;
        failedCount += sub.failedCount;
        if (sub.dailyQuotaExceeded) dailyQuotaExceeded = true;
        if (sub.authFailed) authFailed = true;
        if (sub.providerUnavailable) providerUnavailable = true;
        errors.push(...sub.errors);
        logs.push(...sub.logs);
        if (dailyQuotaExceeded || authFailed) {
          const rest = messages.slice(i + 50);
          failedCount += rest.length;
          rest.forEach((m) =>
            logs.push({
              campaignId: options.campaignId,
              subscriberId: m.recipient.id,
              recipientEmail: m.recipient.email,
              resendMessageId: '',
              provider: 'mailgun',
              status: 'failed',
              waveTag: m.recipient.waveTag || options.waveTag || '',
            })
          );
          break;
        }
        continue;
      }

      const recipientVars: Record<string, { unsub_token: string }> = {};
      chunk.forEach((m) => {
        recipientVars[m.recipient.email] = { unsub_token: extractUnsubToken(m.unsubUrl) };
      });
      const templateUrl = `${CANONICAL_SITE_URL}/unsubscribe?token=%recipient.unsub_token%`;
      const form = new URLSearchParams();
      form.set('from', `${first.fromName} <${first.fromEmail}>`);
      form.set('h:Reply-To', first.replyTo);
      chunk.forEach((m) => form.append('to', m.recipient.email));
      form.set('subject', chunk[0].resendPayload.subject);
      form.set('html', chunk[0].resendPayload.html.split(chunk[0].unsubUrl).join(templateUrl));
      form.set('text', chunk[0].resendPayload.text.split(chunk[0].unsubUrl).join(templateUrl));
      form.set('h:List-Unsubscribe', `<${templateUrl}>`);
      form.set('h:List-Unsubscribe-Post', 'List-Unsubscribe=One-Click');
      form.set('recipient-variables', JSON.stringify(recipientVars));

      const attemptRes = await fetchWithRateLimitRetry(
        () =>
          fetch(endpoint, {
            method: 'POST',
            headers: {
              Authorization: authHeader,
              'Content-Type': 'application/x-www-form-urlencoded',
              Accept: 'application/json',
            },
            body: form.toString(),
            signal: AbortSignal.timeout(20000),
          }),
        { providerLabel: 'Mailgun', maxRetries: 2, baseDelayMs: 650 }
      );

      if (attemptRes.resp?.ok) {
        const json = (await attemptRes.resp.json().catch(() => ({}))) as { id?: string };
        sentCount += chunk.length;
        chunk.forEach((m) =>
          logs.push({
            campaignId: options.campaignId,
            subscriberId: m.recipient.id,
            recipientEmail: m.recipient.email,
            resendMessageId: String(json.id ?? ''),
            provider: 'mailgun',
            status: 'sent',
            waveTag: m.recipient.waveTag || options.waveTag || '',
          })
        );
      } else {
        const status = attemptRes.resp?.status ?? 0;
        const isAuth = status === 401 || status === 403;
        if (attemptRes.isDailyQuota || isAuth) {
          if (attemptRes.isDailyQuota) {
            dailyQuotaExceeded = true;
            errors.push('Mailgun daily quota (100/day) reached.');
          } else {
            authFailed = true;
            errors.push(`Mailgun HTTP ${status}: ${attemptRes.errorMessage}`);
          }
          const rest = messages.slice(i);
          failedCount += rest.length;
          rest.forEach((m) =>
            logs.push({
              campaignId: options.campaignId,
              subscriberId: m.recipient.id,
              recipientEmail: m.recipient.email,
              resendMessageId: '',
              provider: 'mailgun',
              status: 'failed',
              waveTag: m.recipient.waveTag || options.waveTag || '',
            })
          );
          break;
        }
        if (!attemptRes.resp || status >= 500) providerUnavailable = true;
        failedCount += chunk.length;
        errors.push(`Mailgun batch HTTP ${status}: ${attemptRes.errorMessage}`);
        chunk.forEach((m) =>
          logs.push({
            campaignId: options.campaignId,
            subscriberId: m.recipient.id,
            recipientEmail: m.recipient.email,
            resendMessageId: '',
            provider: 'mailgun',
            status: 'failed',
            waveTag: m.recipient.waveTag || options.waveTag || '',
          })
        );
      }
    }

    return {
      sentCount,
      failedCount,
      dailyQuotaExceeded,
      authFailed,
      providerUnavailable,
      errors,
      logs,
      providersUsed: sentCount > 0 ? ['mailgun'] : [],
      providerCounts: sentCount > 0 ? { mailgun: sentCount } : {},
    };
  }

  return dispatchMailgunIndividual(endpoint, authHeader, messages, options);
}

async function dispatchMailgunIndividual(
  endpoint: string,
  authHeader: string,
  messages: PreparedRecipientMessage[],
  options: { campaignId: string; waveTag?: string; delayMs: number }
): Promise<ProviderBatchDispatchResult> {
  return runBoundedIndividualDispatch(
    'mailgun',
    'Mailgun',
    '100/day',
    messages,
    { ...options, concurrency: 5 },
    (item) => {
      const form = new URLSearchParams();
      form.set('from', `${item.fromName} <${item.fromEmail}>`);
      form.set('h:Reply-To', item.replyTo);
      form.set('to', item.recipient.email);
      form.set('subject', item.resendPayload.subject);
      form.set('html', item.resendPayload.html);
      form.set('text', item.resendPayload.text);
      form.set('h:List-Unsubscribe', `<${item.unsubUrl}>`);
      form.set('h:List-Unsubscribe-Post', 'List-Unsubscribe=One-Click');
      return fetchWithRateLimitRetry(
        () =>
          fetch(endpoint, {
            method: 'POST',
            headers: {
              Authorization: authHeader,
              'Content-Type': 'application/x-www-form-urlencoded',
              Accept: 'application/json',
            },
            body: form.toString(),
            signal: AbortSignal.timeout(15000),
          }),
        { providerLabel: 'Mailgun', maxRetries: 2, baseDelayMs: 600 }
      );
    },
    (json) => String(json.id ?? '')
  );
}

async function runSingleProviderDispatch(
  provider: EmailProviderId,
  env: EmailProviderConfigMap,
  messages: PreparedRecipientMessage[],
  options: { campaignId: string; waveTag?: string; delayMs: number }
): Promise<ProviderBatchDispatchResult> {
  const creds = normalizeProviderCredentials(env);
  switch (provider) {
    case 'resend':
      return dispatchResendMessages(creds.resendApiKey, messages, options);
    case 'brevo':
      return dispatchBrevoMessages(creds.brevoApiKey, messages, options);
    case 'elasticemail':
      return dispatchElasticEmailMessages(
        creds.elasticemailApiKey,
        messages,
        options,
        creds.elasticemailFromEmail
      );
    case 'mailersend':
      return dispatchMailerSendMessages(creds.mailersendApiKey, messages, options);
    case 'mailtrap':
      return dispatchMailtrapMessages(creds.mailtrapApiKey, messages, options);
    case 'mailgun':
      return dispatchMailgunMessages(
        creds.mailgunApiKey,
        creds.mailgunDomain,
        creds.mailgunRegion,
        messages,
        options
      );
  }
}

/**
 * Dispatches emails across up to 6 configured HTTPS-API mailers (850/day free tiers)
 * with automatic daily-quota overflow and seamless failover on HTTP 401/429/5xx.
 */
export async function dispatchWithProviderOverflow(options: {
  env: EmailProviderConfigMap;
  quotaStatus: ResendQuotaStatus;
  preferredRoute?: EmailDispatchRoute;
  primaryProvider?: EmailProviderId;
  mailerPolicy?: MailerRoutingPolicy | null;
  providerAllocations?: MailerSendAllocationMap;
  unsubSecret: string;
  campaignId: string;
  recipients: EmailRecipientTarget[];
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
}): Promise<ProviderBatchDispatchResult> {
  if (options.recipients.length === 0) {
    return {
      sentCount: 0,
      failedCount: 0,
      dailyQuotaExceeded: false,
      errors: [],
      logs: [],
      providersUsed: [],
    };
  }

  const allConfigured = getConfiguredEmailProviders(options.env);
  if (allConfigured.length === 0) {
    return {
      sentCount: 0,
      failedCount: options.recipients.length,
      dailyQuotaExceeded: false,
      errors: [
        'No email provider API key is configured. Set RESEND_API_KEY, BREVO_API_KEY, ELASTICEMAIL_API_KEY, MAILERSEND_API_KEY, MAILTRAP_API_KEY, or MAILGUN_API_KEY in environment variables.',
      ],
      logs: [],
      providersUsed: [],
    };
  }

  const activePolicy = options.mailerPolicy
    ? normalizeMailerRoutingPolicy(options.mailerPolicy)
    : null;
  const customAllocations = !options.isTest
    ? parseProviderAllocations(options.providerAllocations)
    : undefined;
  const requestedRoute = options.preferredRoute ?? 'auto';
  const route: EmailDispatchRoute = customAllocations
    ? 'auto'
    : requestedRoute !== 'auto'
    ? requestedRoute
    : activePolicy
    ? activePolicy.defaultRoute
    : 'auto';

  if (route !== 'auto' && !allConfigured.includes(route)) {
    return {
      sentCount: 0,
      failedCount: options.recipients.length,
      dailyQuotaExceeded: false,
      errors: [
        `${EMAIL_PROVIDER_META[route].label} is not configured in server environment variables.`,
      ],
      logs: [],
      providersUsed: [],
    };
  }

  if (route !== 'auto' && activePolicy && !options.isTest && activePolicy.providers[route].mode === 'paused') {
    return {
      sentCount: 0,
      failedCount: options.recipients.length,
      dailyQuotaExceeded: false,
      errors: [
        `${EMAIL_PROVIDER_META[route].label} is currently Paused in Admin Mailer Controls. Switch it to Active or Warm-Up, or switch Default Route back to Smart Auto.`,
      ],
      logs: [],
      providersUsed: [],
    };
  }

  const nonPausedConfigured =
    activePolicy && !options.isTest
      ? allConfigured.filter((id) => activePolicy.providers[id].mode !== 'paused')
      : allConfigured;

  // Auto-skip providers that recently failed authentication (HTTP 401/403) when healthy backups exist
  const healthyWithoutAuthCooldown = nonPausedConfigured.filter(
    (id) => !isProviderInAuthCooldown(id, options.env)
  );
  const configured =
    route === 'auto' && !options.isTest && healthyWithoutAuthCooldown.length > 0
      ? healthyWithoutAuthCooldown
      : nonPausedConfigured;

  if (route === 'auto' && configured.length === 0) {
    return {
      sentCount: 0,
      failedCount: options.recipients.length,
      dailyQuotaExceeded: false,
      errors: [
        'All configured email accounts are currently Paused in Admin Mailer Controls. Enable at least one mailer to send.',
      ],
      logs: [],
      providersUsed: [],
    };
  }

  // Pre-compute remaining safe daily quota BEFORE generating HMAC signatures and full HTML emails
  const remainingQuotaMap = new Map<EmailProviderId, number>();
  let totalRemainingCapacity = 0;
  for (const id of configured) {
    const remaining = options.isTest
      ? options.recipients.length
      : getEffectiveProviderSafeRemaining(id, options.quotaStatus, activePolicy);
    const clamped = Math.max(0, remaining);
    remainingQuotaMap.set(id, clamped);
    totalRemainingCapacity += clamped;
  }

  if (route === 'auto' && !options.isTest && totalRemainingCapacity <= 0) {
    const summaryQuotaMsg = activePolicy
      ? `Safe daily cap reached across active mailers (${configured
          .map((id) => `${EMAIL_PROVIDER_META[id].label} (${activePolicy.providers[id].dailyCap}/d)`)
          .join(' + ')}). Remaining recipients paused cleanly.`
      : `Combined daily quota reached across ${configured
          .map((id) => `${EMAIL_PROVIDER_META[id].label} (${EMAIL_PROVIDER_META[id].dailyLimit}/d)`)
          .join(' + ')}. Remaining recipients paused cleanly.`;
    return {
      sentCount: 0,
      failedCount: options.recipients.length,
      dailyQuotaExceeded: true,
      errors: [summaryQuotaMsg],
      logs: [],
      providersUsed: [],
    };
  }

  const getProviderDelayMs = (id: EmailProviderId): number => {
    const policyPacing = activePolicy ? activePolicy.providers[id].pacingMs : 0;
    return Math.max(options.delayMs, policyPacing);
  };

  const allPrepared = await prepareRecipientMessages({
    unsubSecret: options.unsubSecret,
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
  });

  // Explicit or pinned single-provider route (no cross-provider overflow, honors warm-up & safe caps!)
  if (route !== 'auto') {
    const provPolicy = activePolicy?.providers[route];
    const safeRemaining = options.isTest
      ? allPrepared.length
      : getEffectiveProviderSafeRemaining(route, options.quotaStatus, activePolicy);

    if (activePolicy && !options.isTest && safeRemaining <= 0) {
      return {
        sentCount: 0,
        failedCount: allPrepared.length,
        dailyQuotaExceeded: true,
        errors: [
          `${EMAIL_PROVIDER_META[route].label} reached its safe daily cap (${provPolicy?.dailyCap ?? EMAIL_PROVIDER_META[route].dailyLimit}/day). Increase the cap in Admin Mailer Controls or switch to Smart Auto.`,
        ],
        logs: [],
        providersUsed: [],
      };
    }

    const batchLimit =
      activePolicy && !options.isTest && provPolicy
        ? provPolicy.mode === 'warmup'
          ? Math.min(safeRemaining, provPolicy.maxPerBatch)
          : Math.min(safeRemaining, allPrepared.length)
        : allPrepared.length;

    const allowedBatch = allPrepared.slice(0, Math.max(0, batchLimit));
    const heldBack = allPrepared.slice(allowedBatch.length);

    const singleRes = await runSingleProviderDispatch(route, options.env, allowedBatch, {
      campaignId: options.campaignId,
      waveTag: options.waveTag,
      delayMs: getProviderDelayMs(route),
    });

    if (heldBack.length > 0) {
      const capReason =
        provPolicy?.mode === 'warmup'
          ? `${EMAIL_PROVIDER_META[route].label} is in Warm-Up mode (max ${provPolicy.maxPerBatch}/batch, ${provPolicy.dailyCap}/day). ${heldBack.length} remaining recipients were held back to protect the account.`
          : `${EMAIL_PROVIDER_META[route].label} reached its safe daily cap (${provPolicy?.dailyCap}/day). ${heldBack.length} remaining recipients were paused cleanly.`;
      const heldLogs: MultiProviderSendLogItem[] = heldBack.map((m) => ({
        campaignId: options.campaignId,
        subscriberId: m.recipient.id,
        recipientEmail: m.recipient.email,
        resendMessageId: '',
        provider: route,
        status: 'failed',
        waveTag: m.recipient.waveTag || options.waveTag || '',
      }));
      return {
        ...singleRes,
        failedCount: singleRes.failedCount + heldBack.length,
        dailyQuotaExceeded:
          singleRes.dailyQuotaExceeded ||
          (provPolicy ? safeRemaining <= allowedBatch.length : false),
        errors: [...singleRes.errors, capReason],
        logs: [...singleRes.logs, ...heldLogs],
      };
    }

    return singleRes;
  }

  const pendingQueue = [...allPrepared];
  const finalLogsBySubscriber = new Map<string, MultiProviderSendLogItem>();
  const aggregatedErrors: string[] = [];
  const providersUsedSet = new Set<EmailProviderId>();
  const providerCounts: Partial<Record<EmailProviderId, number>> = {};
  const disabledProviders = new Set<EmailProviderId>();
  const sliceCappedInThisRequest = new Set<EmailProviderId>();
  const autoBenchOnError = activePolicy ? activePolicy.autoBenchOnError : true;
  let anyProviderHitQuota = false;
  let totalSent = 0;

  const hasOtherHealthyProvider = (excludeProvider: EmailProviderId): boolean =>
    configured.some(
      (id) =>
        id !== excludeProvider &&
        !disabledProviders.has(id) &&
        !sliceCappedInThisRequest.has(id) &&
        (remainingQuotaMap.get(id) ?? 0) > 0
    );

  const computeProviderSliceCap = (
    id: EmailProviderId,
    rawRem: number,
    queueLen: number
  ): number => {
    let cap = rawRem;
    const provPolicy = activePolicy?.providers[id];
    if (provPolicy && !options.isTest) {
      // Warm-up accounts strictly never exceed their maxPerBatch cap (even if no backup exists)
      if (provPolicy.mode === 'warmup') {
        cap = Math.min(cap, provPolicy.maxPerBatch);
      } else if (queueLen > provPolicy.maxPerBatch && hasOtherHealthyProvider(id)) {
        cap = Math.min(cap, provPolicy.maxPerBatch);
      }
    }
    if (
      INDIVIDUAL_CALL_PROVIDERS.has(id) &&
      queueLen > INDIVIDUAL_PROVIDER_SAFE_SLICE_MAX &&
      hasOtherHealthyProvider(id)
    ) {
      cap = Math.min(cap, INDIVIDUAL_PROVIDER_SAFE_SLICE_MAX);
    }
    return Math.max(0, cap);
  };

  const runAllocationSlice = async (
    provider: EmailProviderId,
    batchForProvider: PreparedRecipientMessage[]
  ) => {
    if (batchForProvider.length === 0) return;
    const res = await runSingleProviderDispatch(provider, options.env, batchForProvider, {
      campaignId: options.campaignId,
      waveTag: options.waveTag,
      delayMs: getProviderDelayMs(provider),
    });

    if (res.sentCount > 0) {
      clearProviderAuthCooldown(provider, options.env);
      providersUsedSet.add(provider);
      providerCounts[provider] = (providerCounts[provider] ?? 0) + res.sentCount;
      totalSent += res.sentCount;
      const prevRem = remainingQuotaMap.get(provider) ?? 0;
      remainingQuotaMap.set(provider, Math.max(0, prevRem - res.sentCount));
    }

    if (res.authFailed) {
      markProviderAuthCooldown(provider, options.env);
    }

    const shouldFailoverAllUnsent = Boolean(
      autoBenchOnError &&
        (res.dailyQuotaExceeded ||
          res.authFailed ||
          res.providerUnavailable ||
          res.rateLimited ||
          (res.sentCount === 0 && res.failedCount === batchForProvider.length))
    );

    if (res.dailyQuotaExceeded) {
      anyProviderHitQuota = true;
      remainingQuotaMap.set(provider, 0);
      disabledProviders.add(provider);
    } else if (
      autoBenchOnError &&
      (res.authFailed || res.providerUnavailable || res.rateLimited || shouldFailoverAllUnsent)
    ) {
      remainingQuotaMap.set(provider, 0);
      disabledProviders.add(provider);
    }

    for (const err of res.errors) {
      if (err && !aggregatedErrors.includes(err)) {
        aggregatedErrors.push(err);
      }
    }

    const overflowed: PreparedRecipientMessage[] = [];
    batchForProvider.forEach((m, idx) => {
      const log = res.logs[idx];
      if (log && log.status === 'sent') {
        finalLogsBySubscriber.set(`${m.recipient.id}:${m.recipient.email}`, log);
      } else if (shouldFailoverAllUnsent) {
        overflowed.push(m);
      } else if (log) {
        finalLogsBySubscriber.set(`${m.recipient.id}:${m.recipient.email}`, log);
      }
    });

    if (overflowed.length > 0) {
      pendingQueue.push(...overflowed);
    }
  };

  // Phase 1: Explicit Per-Mailer Allocations OR Dedicated primaryProvider OR proportional split
  const dedicatedPrimary =
    options.primaryProvider && configured.includes(options.primaryProvider)
      ? options.primaryProvider
      : undefined;

  if (customAllocations) {
    // Any mailer explicitly set to 0 in customAllocations is excluded from this entire send & overflow
    for (const id of configured) {
      if (id in customAllocations && (customAllocations[id] ?? 0) === 0) {
        disabledProviders.add(id);
      }
    }

    const allocatedTasks: Array<{ provider: EmailProviderId; batch: PreparedRecipientMessage[] }> = [];
    for (const id of configured) {
      if (pendingQueue.length === 0) break;
      if (disabledProviders.has(id)) continue;
      const requested = Math.max(0, customAllocations[id] ?? 0);
      if (requested <= 0) continue;
      const rem = remainingQuotaMap.get(id) ?? 0;
      if (rem <= 0) continue;
      const safeCap = computeProviderSliceCap(id, rem, pendingQueue.length);
      const take = Math.min(requested, safeCap, pendingQueue.length);
      if (take <= 0) continue;
      const provPolicy = activePolicy?.providers[id];
      if (
        provPolicy?.mode === 'warmup' ||
        (INDIVIDUAL_CALL_PROVIDERS.has(id) && take >= INDIVIDUAL_PROVIDER_SAFE_SLICE_MAX)
      ) {
        sliceCappedInThisRequest.add(id);
      }
      allocatedTasks.push({
        provider: id,
        batch: pendingQueue.splice(0, take),
      });
    }

    if (allocatedTasks.length > 0) {
      await Promise.all(allocatedTasks.map((task) => runAllocationSlice(task.provider, task.batch)));
    }
  } else if (dedicatedPrimary) {
    const rawPrimaryCap = remainingQuotaMap.get(dedicatedPrimary) ?? 0;
    const safeSliceCap = computeProviderSliceCap(
      dedicatedPrimary,
      rawPrimaryCap,
      pendingQueue.length
    );

    if (safeSliceCap > 0 && pendingQueue.length > 0) {
      if (
        safeSliceCap < Math.min(rawPrimaryCap, pendingQueue.length) ||
        activePolicy?.providers[dedicatedPrimary]?.mode === 'warmup'
      ) {
        sliceCappedInThisRequest.add(dedicatedPrimary);
      }
      const batchForPrimary = pendingQueue.splice(0, safeSliceCap);
      await runAllocationSlice(dedicatedPrimary, batchForPrimary);
    }
  } else {
    const remainingObj: Partial<Record<EmailProviderId, number>> = {};
    for (const id of configured) {
      const rem = remainingQuotaMap.get(id) ?? 0;
      remainingObj[id] = computeProviderSliceCap(id, rem, pendingQueue.length);
    }
    const balancedPlan = allocateProviderBatchCounts(pendingQueue.length, remainingObj, configured);
    const phase1Tasks = balancedPlan
      .map((slice) => {
        const provPolicy = activePolicy?.providers[slice.provider];
        if (
          (INDIVIDUAL_CALL_PROVIDERS.has(slice.provider) &&
            slice.count >= INDIVIDUAL_PROVIDER_SAFE_SLICE_MAX) ||
          (provPolicy && slice.count >= provPolicy.maxPerBatch) ||
          provPolicy?.mode === 'warmup'
        ) {
          sliceCappedInThisRequest.add(slice.provider);
        }
        return {
          provider: slice.provider,
          batch: pendingQueue.splice(0, slice.count),
        };
      })
      .filter((task) => task.batch.length > 0);

    if (phase1Tasks.length > 0) {
      await Promise.all(phase1Tasks.map((task) => runAllocationSlice(task.provider, task.batch)));
    }
  }

  // Phase 2: Fast failover recovery across remaining healthy providers (prefers active batch mailers first)
  for (let round = 0; round < configured.length + 1 && pendingQueue.length > 0; round++) {
    const healthyRemaining: Partial<Record<EmailProviderId, number>> = {};
    const eligibleProviders: EmailProviderId[] = [];
    let healthyTotal = 0;

    // Prefer active batch-capable providers first, then active individual, then warmup accounts last
    const isWarmup = (id: EmailProviderId) => activePolicy?.providers[id]?.mode === 'warmup';
    const orderedCandidates = [
      ...configured.filter((id) => !isWarmup(id) && !INDIVIDUAL_CALL_PROVIDERS.has(id)),
      ...configured.filter((id) => !isWarmup(id) && INDIVIDUAL_CALL_PROVIDERS.has(id)),
      ...configured.filter((id) => isWarmup(id)),
    ];

    for (const id of orderedCandidates) {
      if (disabledProviders.has(id) || sliceCappedInThisRequest.has(id)) continue;
      const rem = remainingQuotaMap.get(id) ?? 0;
      if (rem <= 0) continue;
      const cap = computeProviderSliceCap(id, rem, pendingQueue.length);
      if (cap > 0) {
        healthyRemaining[id] = cap;
        eligibleProviders.push(id);
        healthyTotal += cap;
      }
    }
    if (healthyTotal <= 0) break;

    const batchProvidersAvailable = eligibleProviders.filter(
      (id) => !isWarmup(id) && !INDIVIDUAL_CALL_PROVIDERS.has(id)
    );
    const activeProvidersAvailable = eligibleProviders.filter((id) => !isWarmup(id));
    const targetPool =
      batchProvidersAvailable.length > 0
        ? batchProvidersAvailable
        : activeProvidersAvailable.length > 0
        ? activeProvidersAvailable
        : eligibleProviders;

    const recoveryPlan = allocateProviderBatchCounts(
      pendingQueue.length,
      healthyRemaining,
      targetPool
    );
    const recoveryTasks = recoveryPlan
      .map((slice) => {
        const provPolicy = activePolicy?.providers[slice.provider];
        if (
          (INDIVIDUAL_CALL_PROVIDERS.has(slice.provider) &&
            slice.count >= INDIVIDUAL_PROVIDER_SAFE_SLICE_MAX) ||
          (provPolicy && slice.count >= provPolicy.maxPerBatch) ||
          provPolicy?.mode === 'warmup'
        ) {
          sliceCappedInThisRequest.add(slice.provider);
        }
        return {
          provider: slice.provider,
          batch: pendingQueue.splice(0, slice.count),
        };
      })
      .filter((task) => task.batch.length > 0);

    if (recoveryTasks.length === 0) break;
    await Promise.all(recoveryTasks.map((task) => runAllocationSlice(task.provider, task.batch)));
  }

  // Any remaining items in pendingQueue mean no healthy providers with remaining capacity could accept them
  let dailyQuotaExceeded = false;
  if (pendingQueue.length > 0) {
    const remainingHealthyCapacity = configured.reduce(
      (sum, id) =>
        sum +
        (disabledProviders.has(id) || sliceCappedInThisRequest.has(id)
          ? 0
          : remainingQuotaMap.get(id) ?? 0),
      0
    );
    dailyQuotaExceeded = anyProviderHitQuota || remainingHealthyCapacity <= 0;
    if (!anyProviderHitQuota && disabledProviders.size === configured.length && totalSent === 0) {
      dailyQuotaExceeded = false;
    }
    const fallbackProvider = configured[configured.length - 1];
    for (const m of pendingQueue) {
      finalLogsBySubscriber.set(`${m.recipient.id}:${m.recipient.email}`, {
        campaignId: options.campaignId,
        subscriberId: m.recipient.id,
        recipientEmail: m.recipient.email,
        resendMessageId: '',
        provider: fallbackProvider,
        status: 'failed',
        waveTag: m.recipient.waveTag || options.waveTag || '',
      });
    }
    if (dailyQuotaExceeded) {
      const summaryQuotaMsg = activePolicy
        ? `Safe daily cap or warm-up batch cap reached across active mailers (${configured
            .map((id) => `${EMAIL_PROVIDER_META[id].label} (${activePolicy.providers[id].dailyCap}/d)`)
            .join(' + ')}). Remaining recipients paused cleanly.`
        : `Combined daily quota reached across ${configured
            .map((id) => `${EMAIL_PROVIDER_META[id].label} (${EMAIL_PROVIDER_META[id].dailyLimit}/d)`)
            .join(' + ')}. Remaining recipients paused cleanly.`;
      if (
        !aggregatedErrors.some(
          (e) =>
            e.toLowerCase().includes('combined daily quota') ||
            e.toLowerCase().includes('safe daily cap')
        )
      ) {
        aggregatedErrors.push(summaryQuotaMsg);
      }
    }
  }

  const orderedLogs = allPrepared
    .map((m) => finalLogsBySubscriber.get(`${m.recipient.id}:${m.recipient.email}`))
    .filter((l): l is MultiProviderSendLogItem => Boolean(l));

  return {
    sentCount: totalSent,
    failedCount: Math.max(0, allPrepared.length - totalSent),
    dailyQuotaExceeded,
    errors: aggregatedErrors,
    logs: orderedLogs,
    providersUsed: Array.from(providersUsedSet),
    providerCounts,
  };
}
