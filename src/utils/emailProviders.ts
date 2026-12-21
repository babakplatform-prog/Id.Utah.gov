import type {
  EmailDispatchRoute,
  EmailProviderDiagnosticItem,
  EmailProviderId,
  EmailProviderQuotaDetail,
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
  mailjetApiKey?: string;
  mailjetSecretKey?: string;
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
  errors: string[];
  logs: MultiProviderSendLogItem[];
  providersUsed: EmailProviderId[];
  providerCounts?: Partial<Record<EmailProviderId, number>>;
}

export const EMAIL_PROVIDER_ORDER: EmailProviderId[] = ['resend', 'brevo', 'mailjet'];

export const EMAIL_PROVIDER_META: Record<
  EmailProviderId,
  { id: EmailProviderId; label: string; dailyLimit: number }
> = {
  resend: { id: 'resend', label: 'Resend', dailyLimit: 100 },
  brevo: { id: 'brevo', label: 'Brevo', dailyLimit: 300 },
  mailjet: { id: 'mailjet', label: 'Mailjet', dailyLimit: 200 },
};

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
  let mailjetApiKey = sanitizeProviderCredential(env.mailjetApiKey).replace(/^Basic\s+/i, '');
  let mailjetSecretKey = sanitizeProviderCredential(env.mailjetSecretKey);

  // If someone pasted "API_KEY:SECRET_KEY" into MAILJET_API_KEY, split it cleanly
  if (mailjetApiKey.includes(':') && !mailjetSecretKey) {
    const [pubPart, ...secParts] = mailjetApiKey.split(':');
    mailjetApiKey = pubPart.trim();
    mailjetSecretKey = secParts.join(':').trim();
  }
  const cleanMailjetHex = (val: string) => {
    const stripped = val.replace(/[\s-]+/g, '');
    return /^[0-9a-f]{32}$/i.test(stripped) ? stripped : val;
  };
  mailjetApiKey = cleanMailjetHex(mailjetApiKey);
  mailjetSecretKey = cleanMailjetHex(mailjetSecretKey);
  return {
    resendApiKey,
    brevoApiKey,
    mailjetApiKey,
    mailjetSecretKey,
  };
}

export function isEmailProviderConfigured(
  provider: EmailProviderId,
  env: EmailProviderConfigMap
): boolean {
  const creds = normalizeProviderCredentials(env);
  if (provider === 'resend') return Boolean(creds.resendApiKey);
  if (provider === 'brevo') return Boolean(creds.brevoApiKey);
  return Boolean(creds.mailjetApiKey && creds.mailjetSecretKey);
}

export function getConfiguredEmailProviders(env: EmailProviderConfigMap): EmailProviderId[] {
  return EMAIL_PROVIDER_ORDER.filter((id) => isEmailProviderConfigured(id, env));
}

export function hasAnyEmailProviderConfigured(env: EmailProviderConfigMap): boolean {
  return getConfiguredEmailProviders(env).length > 0;
}

export function parsePreferredEmailRoute(raw: unknown): EmailDispatchRoute {
  const cleaned = String(raw ?? 'auto').trim().toLowerCase();
  if (cleaned === 'resend' || cleaned === 'brevo' || cleaned === 'mailjet') {
    return cleaned;
  }
  return 'auto';
}

export function parseOptionalPrimaryProvider(raw: unknown): EmailProviderId | undefined {
  const cleaned = String(raw ?? '').trim().toLowerCase();
  if (cleaned === 'resend' || cleaned === 'brevo' || cleaned === 'mailjet') {
    return cleaned;
  }
  return undefined;
}

export const WAVE_ROTATION_ORDER: EmailProviderId[] = ['resend', 'mailjet', 'brevo'];

/**
 * Assigns a dedicated primary mailer per wave in the preferred Resend -> Mailjet -> Brevo
 * sequence (cycling across healthy configured providers with remaining 24h headroom).
 */
export function assignWaveRotationProviders(
  waveCount: number,
  configuredProviders: EmailProviderId[],
  quotaStatus?: ResendQuotaStatus | null
): Array<EmailProviderId | undefined> {
  const ordered = WAVE_ROTATION_ORDER.filter((id) => configuredProviders.includes(id));
  if (ordered.length === 0 || waveCount <= 0) {
    return Array.from({ length: Math.max(0, waveCount) }, () => undefined);
  }
  const simRemaining: Record<EmailProviderId, number> = {
    resend: quotaStatus?.providers?.resend?.remainingLast24h ?? EMAIL_PROVIDER_META.resend.dailyLimit,
    mailjet: quotaStatus?.providers?.mailjet?.remainingLast24h ?? EMAIL_PROVIDER_META.mailjet.dailyLimit,
    brevo: quotaStatus?.providers?.brevo?.remainingLast24h ?? EMAIL_PROVIDER_META.brevo.dailyLimit,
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
        simRemaining[candidate] = Math.max(0, simRemaining[candidate] - 50);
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
    route === 'brevo' || route === 'mailjet'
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
 * daily quota (e.g. Resend 100/d, Brevo 300/d, Mailjet 200/d), guaranteeing that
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
 * Verifies live API connectivity for Resend, Brevo, and Mailjet without sending any emails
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

  const checkMailjet = async (): Promise<EmailProviderDiagnosticItem> => {
    const meta = EMAIL_PROVIDER_META.mailjet;
    if (!creds.mailjetApiKey || !creds.mailjetSecretKey) {
      return {
        id: 'mailjet',
        label: meta.label,
        configured: false,
        ok: false,
        dailyLimit: meta.dailyLimit,
        summary:
          !creds.mailjetApiKey && !creds.mailjetSecretKey
            ? 'Missing MAILJET_API_KEY & SECRET'
            : !creds.mailjetApiKey
            ? 'Missing MAILJET_API_KEY'
            : 'Missing MAILJET_SECRET_KEY',
        detail: 'Both MAILJET_API_KEY and MAILJET_SECRET_KEY are required for +200/day.',
      };
    }
    const fetchSenders = async (pubKey: string, secKey: string) => {
      const basicAuth = `Basic ${btoa(`${pubKey}:${secKey}`)}`;
      const resp = await fetch('https://api.mailjet.com/v3/REST/sender', {
        method: 'GET',
        headers: {
          Authorization: basicAuth,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(7000),
      });
      const raw = await resp.text().catch(() => '');
      return { resp, raw };
    };

    try {
      let { resp, raw } = await fetchSenders(creds.mailjetApiKey, creds.mailjetSecretKey);
      let usedSwappedOrder = false;

      // Auto-recover if MAILJET_API_KEY and MAILJET_SECRET_KEY were accidentally swapped
      if (
        resp.status === 401 &&
        creds.mailjetApiKey !== creds.mailjetSecretKey &&
        creds.mailjetApiKey.length >= 24 &&
        creds.mailjetSecretKey.length >= 24
      ) {
        const swapped = await fetchSenders(creds.mailjetSecretKey, creds.mailjetApiKey);
        if (swapped.resp.ok) {
          resp = swapped.resp;
          raw = swapped.raw;
          usedSwappedOrder = true;
        }
      }

      if (resp.ok) {
        const json = (() => {
          try {
            return JSON.parse(raw) as {
              Data?: Array<{ Email?: string; Status?: string }>;
            };
          } catch {
            return {};
          }
        })();
        const senders = Array.isArray(json.Data) ? json.Data : [];
        const active = senders.filter((s) => String(s.Status ?? '').toLowerCase() === 'active');
        return {
          id: 'mailjet',
          label: meta.label,
          configured: true,
          ok: true,
          httpStatus: resp.status,
          dailyLimit: meta.dailyLimit,
          summary:
            active.length > 0
              ? `Connected · ${active.length} active sender${active.length === 1 ? '' : 's'}${usedSwappedOrder ? ' (auto-matched)' : ''}`
              : `Connected · ${senders.length} sender${senders.length === 1 ? '' : 's'} listed${usedSwappedOrder ? ' (auto-matched)' : ''}`,
          detail: usedSwappedOrder
            ? 'Connected automatically (your API Key & Secret Key were swapped and matched automatically). Ready for sending.'
            : active.map((s) => s.Email).filter(Boolean).slice(0, 3).join(', ') ||
              'Verify your sending domain/address under Mailjet Sender & Domains if needed.',
        };
      }
      const isAuthErr = resp.status === 401 || resp.status === 403;
      const sameKeyTwice = creds.mailjetApiKey === creds.mailjetSecretKey;
      const pubLen = creds.mailjetApiKey.length;
      const secLen = creds.mailjetSecretKey.length;
      let authHint =
        'Both keys are 32 chars, but Mailjet rejected this pair. Open Mailjet -> Account Settings -> API Key Management, regenerate/copy a fresh Secret Key into MAILJET_SECRET_KEY in Cloudflare Pages (Production + Preview), and click Retry deployment.';
      if (sameKeyTwice) {
        authHint =
          'The exact same value was pasted into both MAILJET_API_KEY and MAILJET_SECRET_KEY. Paste your Secret Key into MAILJET_SECRET_KEY in Cloudflare Pages and redeploy.';
      } else if (pubLen !== 32 || secLen !== 32) {
        authHint = `Key length mismatch (MAILJET_API_KEY: ${pubLen} chars, MAILJET_SECRET_KEY: ${secLen} chars — Mailjet keys are 32 chars each). Re-copy both from Mailjet -> API Key Management into Cloudflare Pages and redeploy.`;
      }
      return {
        id: 'mailjet',
        label: meta.label,
        configured: true,
        ok: false,
        httpStatus: resp.status,
        dailyLimit: meta.dailyLimit,
        summary: isAuthErr
          ? `Unauthorized (HTTP ${resp.status})`
          : `Rejected (HTTP ${resp.status})`,
        detail: isAuthErr
          ? authHint
          : extractApiErrorMessage(raw, 'Verify both MAILJET_API_KEY and MAILJET_SECRET_KEY.'),
      };
    } catch (err) {
      return {
        id: 'mailjet',
        label: meta.label,
        configured: true,
        ok: false,
        dailyLimit: meta.dailyLimit,
        summary: 'Network check failed',
        detail: err instanceof Error ? err.message : 'Unable to reach api.mailjet.com',
      };
    }
  };

  return Promise.all([checkResend(), checkBrevo(), checkMailjet()]);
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
  mailjet: 180,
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
    const prov: EmailProviderId =
      rawProv === 'brevo' || rawProv === 'mailjet' ? rawProv : 'resend';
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
    mailjetApiKey: quotaStatus.providers?.mailjet?.configured ? 'configured' : '',
    mailjetSecretKey: quotaStatus.providers?.mailjet?.configured ? 'configured' : '',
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

async function dispatchMailjetMessages(
  apiKey: string,
  secretKey: string,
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
  let activeBasicAuth = `Basic ${btoa(`${apiKey}:${secretKey}`)}`;
  let triedSwappedAuth = false;
  const canTrySwappedAuth =
    apiKey !== secretKey && apiKey.length >= 24 && secretKey.length >= 24;
  const chunkDelayMs = resolveProviderChunkDelayMs('mailjet', options.delayMs);
  const mailjetQuotaMatcher = (status: number, bodyText: string) =>
    status === 402 ||
    (status === 429 && bodyText.toLowerCase().includes('daily'));

  try {
    // Mailjet v3.1 supports up to 50 personalized messages per HTTP request
    for (let i = 0; i < messages.length; i += 50) {
      if (i > 0) {
        await sleepWithJitter(chunkDelayMs, 50);
      }
      const chunk = messages.slice(i, i + 50);
      const sendChunkPayload = JSON.stringify({
        Messages: chunk.map((m) => ({
          From: {
            Email: m.fromEmail,
            Name: m.fromName,
          },
          ReplyTo: {
            Email: m.replyTo,
          },
          To: [
            {
              Email: m.recipient.email,
              ...(m.recipient.name ? { Name: m.recipient.name } : {}),
            },
          ],
          Subject: m.resendPayload.subject,
          TextPart: m.resendPayload.text,
          HTMLPart: m.resendPayload.html,
          Headers: {
            'List-Unsubscribe': `<${m.unsubUrl}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        })),
      });

      const runMailjetFetch = (authHeader: string) =>
        fetchWithRateLimitRetry(
          () =>
            fetch('https://api.mailjet.com/v3.1/send', {
              method: 'POST',
              headers: {
                Authorization: authHeader,
                'Content-Type': 'application/json',
              },
              body: sendChunkPayload,
              signal: AbortSignal.timeout(20000),
            }),
          {
            providerLabel: 'Mailjet',
            maxRetries: 2,
            baseDelayMs: 650,
            extraQuotaMatcher: mailjetQuotaMatcher,
          }
        );

      let attemptRes = await runMailjetFetch(activeBasicAuth);
      // Auto-recover on the first chunk if MAILJET_API_KEY and MAILJET_SECRET_KEY were swapped
      if (attemptRes.resp?.status === 401 && !triedSwappedAuth && canTrySwappedAuth) {
        triedSwappedAuth = true;
        const swappedHeader = `Basic ${btoa(`${secretKey}:${apiKey}`)}`;
        const swappedAttempt = await runMailjetFetch(swappedHeader);
        if (swappedAttempt.resp?.ok) {
          activeBasicAuth = swappedHeader;
          attemptRes = swappedAttempt;
        }
      }

      if (attemptRes.resp?.ok) {
        const json = (await attemptRes.resp.json().catch(() => ({}))) as {
          Messages?: Array<{
            Status?: string;
            To?: Array<{ MessageID?: string | number; MessageUUID?: string }>;
            Errors?: Array<{ ErrorMessage?: string; ErrorCode?: string }>;
          }>;
        };
        if (Array.isArray(json.Messages)) {
          chunk.forEach((m, idx) => {
            const entry = json.Messages?.[idx];
            if (entry && String(entry.Status ?? '').toLowerCase() === 'success') {
              sentCount += 1;
              const msgId = String(
                entry.To?.[0]?.MessageUUID ?? entry.To?.[0]?.MessageID ?? ''
              );
              logs.push({
                campaignId: options.campaignId,
                subscriberId: m.recipient.id,
                recipientEmail: m.recipient.email,
                resendMessageId: msgId,
                provider: 'mailjet',
                status: 'sent',
                waveTag: m.recipient.waveTag || options.waveTag || '',
              });
            } else {
              failedCount += 1;
              const msgErr =
                entry?.Errors?.[0]?.ErrorMessage ||
                entry?.Errors?.[0]?.ErrorCode ||
                'Mailjet rejected message';
              if (isQuotaErrorText(200, msgErr)) {
                dailyQuotaExceeded = true;
              }
              if (!errors.includes(`Mailjet: ${msgErr}`)) errors.push(`Mailjet: ${msgErr}`);
              logs.push({
                campaignId: options.campaignId,
                subscriberId: m.recipient.id,
                recipientEmail: m.recipient.email,
                resendMessageId: '',
                provider: 'mailjet',
                status: 'failed',
                waveTag: m.recipient.waveTag || options.waveTag || '',
              });
            }
          });
          if (dailyQuotaExceeded) {
            const afterRemaining = messages.slice(i + 50);
            if (afterRemaining.length > 0) {
              failedCount += afterRemaining.length;
              afterRemaining.forEach((m) => {
                logs.push({
                  campaignId: options.campaignId,
                  subscriberId: m.recipient.id,
                  recipientEmail: m.recipient.email,
                  resendMessageId: '',
                  provider: 'mailjet',
                  status: 'failed',
                  waveTag: m.recipient.waveTag || options.waveTag || '',
                });
              });
            }
            break;
          }
          continue;
        }
      }

      const status = attemptRes.resp?.status ?? 0;
      const isAuth = status === 401 || status === 403;
      if (attemptRes.isDailyQuota || isAuth) {
        if (attemptRes.isDailyQuota) {
          dailyQuotaExceeded = true;
          errors.push('Mailjet daily quota (200/day) reached.');
        } else {
          authFailed = true;
          errors.push(
            `Mailjet HTTP ${status}: API key authentication failed (verify MAILJET_API_KEY & MAILJET_SECRET_KEY).`
          );
        }
        const remaining = messages.slice(i);
        failedCount += remaining.length;
        remaining.forEach((m) => {
          logs.push({
            campaignId: options.campaignId,
            subscriberId: m.recipient.id,
            recipientEmail: m.recipient.email,
            resendMessageId: '',
            provider: 'mailjet',
            status: 'failed',
            waveTag: m.recipient.waveTag || options.waveTag || '',
          });
        });
        break;
      }

      if (!attemptRes.resp || status >= 500) providerUnavailable = true;
      failedCount += chunk.length;
      const statusLabel = attemptRes.resp ? `HTTP ${attemptRes.resp.status}: ` : '';
      errors.push(`Mailjet ${statusLabel}${attemptRes.errorMessage}`);
      chunk.forEach((m) => {
        logs.push({
          campaignId: options.campaignId,
          subscriberId: m.recipient.id,
          recipientEmail: m.recipient.email,
          resendMessageId: '',
          provider: 'mailjet',
          status: 'failed',
          waveTag: m.recipient.waveTag || options.waveTag || '',
        });
      });
    }
  } catch (err) {
    providerUnavailable = true;
    failedCount = messages.length - sentCount;
    errors.push(err instanceof Error ? err.message : 'Network error contacting Mailjet.');
  }

  return {
    sentCount,
    failedCount,
    dailyQuotaExceeded,
    authFailed,
    providerUnavailable,
    errors,
    logs,
    providersUsed: sentCount > 0 ? ['mailjet'] : [],
    providerCounts: sentCount > 0 ? { mailjet: sentCount } : {},
  };
}

async function runSingleProviderDispatch(
  provider: EmailProviderId,
  env: EmailProviderConfigMap,
  messages: PreparedRecipientMessage[],
  options: { campaignId: string; waveTag?: string; delayMs: number }
): Promise<ProviderBatchDispatchResult> {
  const creds = normalizeProviderCredentials(env);
  if (provider === 'resend') {
    return dispatchResendMessages(creds.resendApiKey, messages, options);
  }
  if (provider === 'brevo') {
    return dispatchBrevoMessages(creds.brevoApiKey, messages, options);
  }
  return dispatchMailjetMessages(creds.mailjetApiKey, creds.mailjetSecretKey, messages, options);
}

/**
 * Dispatches emails across configured providers (Resend -> Brevo -> Mailjet) with
 * automatic daily-quota overflow, plus fallback whenever a provider returns HTTP 429 quota exceeded.
 */
export async function dispatchWithProviderOverflow(options: {
  env: EmailProviderConfigMap;
  quotaStatus: ResendQuotaStatus;
  preferredRoute?: EmailDispatchRoute;
  primaryProvider?: EmailProviderId;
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

  const configured = getConfiguredEmailProviders(options.env);
  if (configured.length === 0) {
    return {
      sentCount: 0,
      failedCount: options.recipients.length,
      dailyQuotaExceeded: false,
      errors: [
        'No email provider API key is configured. Set RESEND_API_KEY (and optionally BREVO_API_KEY / MAILJET_API_KEY + MAILJET_SECRET_KEY) in environment variables.',
      ],
      logs: [],
      providersUsed: [],
    };
  }

  const route = options.preferredRoute ?? 'auto';
  if (route !== 'auto' && !configured.includes(route)) {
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

  // Pre-compute remaining daily quota BEFORE generating HMAC signatures and full HTML emails
  const remainingQuotaMap = new Map<EmailProviderId, number>();
  let totalRemainingCapacity = 0;
  for (const id of configured) {
    const detail = options.quotaStatus.providers?.[id];
    const remaining = options.isTest
      ? options.recipients.length
      : detail
      ? detail.remainingLast24h
      : EMAIL_PROVIDER_META[id].dailyLimit;
    const clamped = Math.max(0, remaining);
    remainingQuotaMap.set(id, clamped);
    totalRemainingCapacity += clamped;
  }

  if (route === 'auto' && !options.isTest && totalRemainingCapacity <= 0) {
    const summaryQuotaMsg = `Combined daily quota reached across ${configured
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

  // Explicit single-provider route (no cross-provider overflow)
  if (route !== 'auto') {
    return runSingleProviderDispatch(route, options.env, allPrepared, {
      campaignId: options.campaignId,
      waveTag: options.waveTag,
      delayMs: options.delayMs,
    });
  }

  const pendingQueue = [...allPrepared];
  const finalLogsBySubscriber = new Map<string, MultiProviderSendLogItem>();
  const aggregatedErrors: string[] = [];
  const providersUsedSet = new Set<EmailProviderId>();
  const providerCounts: Partial<Record<EmailProviderId, number>> = {};
  const disabledProviders = new Set<EmailProviderId>();
  let anyProviderHitQuota = false;
  let totalSent = 0;

  const runAllocationSlice = async (
    provider: EmailProviderId,
    batchForProvider: PreparedRecipientMessage[]
  ) => {
    if (batchForProvider.length === 0) return;
    const res = await runSingleProviderDispatch(provider, options.env, batchForProvider, {
      campaignId: options.campaignId,
      waveTag: options.waveTag,
      delayMs: options.delayMs,
    });

    if (res.sentCount > 0) {
      providersUsedSet.add(provider);
      providerCounts[provider] = (providerCounts[provider] ?? 0) + res.sentCount;
      totalSent += res.sentCount;
      const prevRem = remainingQuotaMap.get(provider) ?? 0;
      remainingQuotaMap.set(provider, Math.max(0, prevRem - res.sentCount));
    }

    const shouldFailoverAllUnsent = Boolean(
      res.dailyQuotaExceeded ||
        res.authFailed ||
        res.providerUnavailable ||
        (res.sentCount === 0 && res.failedCount === batchForProvider.length)
    );

    if (res.dailyQuotaExceeded) {
      anyProviderHitQuota = true;
      remainingQuotaMap.set(provider, 0);
      disabledProviders.add(provider);
    } else if (res.authFailed || res.providerUnavailable || shouldFailoverAllUnsent) {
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

  // Phase 1: Dedicated primaryProvider (e.g. Wave 1 -> Resend, Wave 2 -> Mailjet, Wave 3 -> Brevo) OR proportional parallel split
  const dedicatedPrimary =
    options.primaryProvider && configured.includes(options.primaryProvider)
      ? options.primaryProvider
      : undefined;

  if (dedicatedPrimary) {
    const primaryCap = remainingQuotaMap.get(dedicatedPrimary) ?? 0;
    if (primaryCap > 0 && pendingQueue.length > 0) {
      const batchForPrimary = pendingQueue.splice(0, primaryCap);
      await runAllocationSlice(dedicatedPrimary, batchForPrimary);
    }
  } else {
    const remainingObj: Partial<Record<EmailProviderId, number>> = {};
    for (const id of configured) {
      remainingObj[id] = remainingQuotaMap.get(id) ?? 0;
    }
    const balancedPlan = allocateProviderBatchCounts(pendingQueue.length, remainingObj, configured);
    const phase1Tasks = balancedPlan
      .map((slice) => ({
        provider: slice.provider,
        batch: pendingQueue.splice(0, slice.count),
      }))
      .filter((task) => task.batch.length > 0);

    if (phase1Tasks.length > 0) {
      await Promise.all(phase1Tasks.map((task) => runAllocationSlice(task.provider, task.batch)));
    }
  }

  // Phase 2: Fast failover recovery across remaining healthy providers (handles Mailjet 401, mid-batch 429, or 5xx seamlessly)
  for (let round = 0; round < configured.length && pendingQueue.length > 0; round++) {
    const healthyRemaining: Partial<Record<EmailProviderId, number>> = {};
    let healthyTotal = 0;
    for (const id of configured) {
      if (disabledProviders.has(id)) continue;
      const cap = remainingQuotaMap.get(id) ?? 0;
      if (cap > 0) {
        healthyRemaining[id] = cap;
        healthyTotal += cap;
      }
    }
    if (healthyTotal <= 0) break;

    const recoveryPlan = allocateProviderBatchCounts(
      pendingQueue.length,
      healthyRemaining,
      configured.filter((id) => !disabledProviders.has(id))
    );
    const recoveryTasks = recoveryPlan
      .map((slice) => ({
        provider: slice.provider,
        batch: pendingQueue.splice(0, slice.count),
      }))
      .filter((task) => task.batch.length > 0);

    if (recoveryTasks.length === 0) break;
    await Promise.all(recoveryTasks.map((task) => runAllocationSlice(task.provider, task.batch)));
  }

  // Any remaining items in pendingQueue mean no healthy providers with remaining capacity could accept them
  let dailyQuotaExceeded = false;
  if (pendingQueue.length > 0) {
    const remainingHealthyCapacity = configured.reduce(
      (sum, id) => sum + (disabledProviders.has(id) ? 0 : remainingQuotaMap.get(id) ?? 0),
      0
    );
    dailyQuotaExceeded = anyProviderHitQuota || remainingHealthyCapacity <= 0;
    // Only mark as quota exceeded if at least one provider wasn't purely auth-rejected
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
      const summaryQuotaMsg = `Combined daily quota reached across ${configured
        .map((id) => `${EMAIL_PROVIDER_META[id].label} (${EMAIL_PROVIDER_META[id].dailyLimit}/d)`)
        .join(' + ')}. Remaining recipients paused cleanly.`;
      if (!aggregatedErrors.some((e) => e.toLowerCase().includes('combined daily quota'))) {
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
