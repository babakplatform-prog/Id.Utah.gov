import type {
  EmailDispatchRoute,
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
  errors: string[];
  logs: MultiProviderSendLogItem[];
  providersUsed: EmailProviderId[];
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

export function normalizeProviderCredentials(env: EmailProviderConfigMap) {
  const resendApiKey = (env.resendApiKey || '').trim();
  const brevoApiKey = (env.brevoApiKey || '').trim();
  const mailjetApiKey = (env.mailjetApiKey || '').trim();
  const mailjetSecretKey = (env.mailjetSecretKey || '').trim();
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

function isQuotaErrorText(status: number, bodyText: string): boolean {
  const lower = bodyText.toLowerCase();
  if (
    lower.includes('daily_quota') ||
    lower.includes('daily quota') ||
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

async function dispatchResendMessages(
  apiKey: string,
  messages: PreparedRecipientMessage[],
  options: { campaignId: string; waveTag?: string; delayMs: number }
): Promise<ProviderBatchDispatchResult> {
  let sentCount = 0;
  let failedCount = 0;
  let dailyQuotaExceeded = false;
  const errors: string[] = [];
  const logs: MultiProviderSendLogItem[] = [];

  const parseResendError = async (
    resp: Response
  ): Promise<{ message: string; isDailyQuota: boolean }> => {
    const errBody = await resp.text().catch(() => '');
    let msg = errBody.slice(0, 220);
    let name = '';
    try {
      const parsed = JSON.parse(errBody) as { message?: string; name?: string };
      if (parsed?.message) msg = parsed.message;
      if (parsed?.name) name = parsed.name;
    } catch {
      // Keep raw slice
    }
    const isDailyQuota =
      resp.status === 429 && isQuotaErrorText(resp.status, `${name} ${msg} ${errBody}`);
    return { message: msg, isDailyQuota };
  };

  try {
    if (messages.length === 1) {
      const item = messages[0];
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(item.resendPayload),
        signal: AbortSignal.timeout(15000),
      });
      if (resp.ok) {
        const json = (await resp.json().catch(() => ({}))) as { id?: string };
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
        const parsed = await parseResendError(resp);
        if (parsed.isDailyQuota) {
          dailyQuotaExceeded = true;
          errors.push('Resend daily quota (100/24h) reached.');
        } else {
          errors.push(`Resend HTTP ${resp.status}: ${parsed.message}`);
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
        if (i > 0 && options.delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, options.delayMs));
        }
        const chunk = messages.slice(i, i + 100);
        const sendBatch = () =>
          fetch('https://api.resend.com/emails/batch', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(chunk.map((c) => c.resendPayload)),
            signal: AbortSignal.timeout(15000),
          });

        let resp = await sendBatch();
        let preReadErr: { message: string; isDailyQuota: boolean } | null = null;
        if (resp.status === 429) {
          preReadErr = await parseResendError(resp);
          if (preReadErr.isDailyQuota) {
            dailyQuotaExceeded = true;
            errors.push('Resend daily quota (100/24h) reached.');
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
          await new Promise((resolve) => setTimeout(resolve, 1400));
          resp = await sendBatch();
          preReadErr = null;
        }

        if (resp.ok) {
          const json = (await resp.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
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
          failedCount += chunk.length;
          const parsed = preReadErr ?? (await parseResendError(resp));
          if (parsed.isDailyQuota) dailyQuotaExceeded = true;
          errors.push(
            dailyQuotaExceeded
              ? 'Resend daily quota (100/24h) reached.'
              : `Resend batch HTTP ${resp.status}: ${parsed.message}`
          );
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
          if (dailyQuotaExceeded) {
            const afterRemaining = messages.slice(i + 100);
            failedCount += afterRemaining.length;
            afterRemaining.forEach((m) => {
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
        }
      }
    }
  } catch (err) {
    failedCount = messages.length - sentCount;
    errors.push(err instanceof Error ? err.message : 'Network error contacting Resend.');
  }

  return {
    sentCount,
    failedCount,
    dailyQuotaExceeded,
    errors,
    logs,
    providersUsed: sentCount > 0 ? ['resend'] : [],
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
  const errors: string[] = [];
  const logs: MultiProviderSendLogItem[] = [];

  const parseBrevoError = async (
    resp: Response
  ): Promise<{ message: string; isDailyQuota: boolean }> => {
    const errBody = await resp.text().catch(() => '');
    let msg = errBody.slice(0, 220);
    let code = '';
    try {
      const parsed = JSON.parse(errBody) as { message?: string; code?: string };
      if (parsed?.message) msg = parsed.message;
      if (parsed?.code) code = parsed.code;
    } catch {
      // Keep raw slice
    }
    const combined = `${code} ${msg} ${errBody}`;
    const isDailyQuota =
      resp.status === 402 ||
      (resp.status === 429 && (isQuotaErrorText(resp.status, combined) || combined.toLowerCase().includes('credit'))) ||
      isQuotaErrorText(resp.status, combined);
    return { message: msg, isDailyQuota };
  };

  try {
    if (messages.length === 1) {
      const item = messages[0];
      const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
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
      });

      if (resp.ok) {
        const json = (await resp.json().catch(() => ({}))) as { messageId?: string };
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
        const parsed = await parseBrevoError(resp);
        if (parsed.isDailyQuota) {
          dailyQuotaExceeded = true;
          errors.push('Brevo daily quota (300/day) reached.');
        } else {
          errors.push(`Brevo HTTP ${resp.status}: ${parsed.message}`);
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
      // Chunk into 100-recipient messageVersions API calls (keeps subrequests minimal on Cloudflare Workers)
      for (let i = 0; i < messages.length; i += 100) {
        if (i > 0 && options.delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, options.delayMs));
        }
        const chunk = messages.slice(i, i + 100);
        const first = chunk[0];
        const sendBatch = () =>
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
              })),
            }),
            signal: AbortSignal.timeout(20000),
          });

        let resp = await sendBatch();
        let preReadErr: { message: string; isDailyQuota: boolean } | null = null;
        if (resp.status === 429) {
          preReadErr = await parseBrevoError(resp);
          if (preReadErr.isDailyQuota) {
            dailyQuotaExceeded = true;
            errors.push('Brevo daily quota (300/day) reached.');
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
          await new Promise((resolve) => setTimeout(resolve, 1400));
          resp = await sendBatch();
          preReadErr = null;
        }

        if (resp.ok) {
          const json = (await resp.json().catch(() => ({}))) as {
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
          failedCount += chunk.length;
          const parsed = preReadErr ?? (await parseBrevoError(resp));
          if (parsed.isDailyQuota) dailyQuotaExceeded = true;
          errors.push(
            dailyQuotaExceeded
              ? 'Brevo daily quota (300/day) reached.'
              : `Brevo batch HTTP ${resp.status}: ${parsed.message}`
          );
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
          if (dailyQuotaExceeded) {
            const afterRemaining = messages.slice(i + 100);
            failedCount += afterRemaining.length;
            afterRemaining.forEach((m) => {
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
        }
      }
    }
  } catch (err) {
    failedCount = messages.length - sentCount;
    errors.push(err instanceof Error ? err.message : 'Network error contacting Brevo.');
  }

  return {
    sentCount,
    failedCount,
    dailyQuotaExceeded,
    errors,
    logs,
    providersUsed: sentCount > 0 ? ['brevo'] : [],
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
  const errors: string[] = [];
  const logs: MultiProviderSendLogItem[] = [];
  const basicAuth = `Basic ${btoa(`${apiKey}:${secretKey}`)}`;

  try {
    // Mailjet v3.1 supports up to 50 personalized messages per HTTP request
    for (let i = 0; i < messages.length; i += 50) {
      if (i > 0 && options.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      }
      const chunk = messages.slice(i, i + 50);
      const sendChunk = () =>
        fetch('https://api.mailjet.com/v3.1/send', {
          method: 'POST',
          headers: {
            Authorization: basicAuth,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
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
          }),
          signal: AbortSignal.timeout(20000),
        });

      let resp = await sendChunk();
      if (resp.status === 429) {
        const errBody429 = await resp.text().catch(() => '');
        if (isQuotaErrorText(429, errBody429) || errBody429.toLowerCase().includes('limit')) {
          dailyQuotaExceeded = true;
          errors.push('Mailjet daily quota (200/day) reached.');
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
        await new Promise((resolve) => setTimeout(resolve, 1400));
        resp = await sendChunk();
      }

      const rawText = await resp.text().catch(() => '');
      let json: {
        ErrorMessage?: string;
        Messages?: Array<{
          Status?: string;
          To?: Array<{ MessageID?: string | number; MessageUUID?: string }>;
          Errors?: Array<{ ErrorMessage?: string; ErrorCode?: string }>;
        }>;
      } = {};
      try {
        json = JSON.parse(rawText);
      } catch {
        // Use rawText on error below
      }

      if (resp.ok && Array.isArray(json.Messages)) {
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
              `Mailjet HTTP ${resp.status}`;
            if (isQuotaErrorText(resp.status, msgErr)) {
              dailyQuotaExceeded = true;
            }
            if (!errors.includes(msgErr)) errors.push(`Mailjet: ${msgErr}`);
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
      } else {
        const errMsg = json.ErrorMessage || rawText.slice(0, 220) || `Mailjet HTTP ${resp.status}`;
        if (isQuotaErrorText(resp.status, `${rawText} ${errMsg}`) || resp.status === 429) {
          dailyQuotaExceeded = true;
        }
        errors.push(
          dailyQuotaExceeded
            ? 'Mailjet daily quota (200/day) reached.'
            : `Mailjet HTTP ${resp.status}: ${errMsg}`
        );
        failedCount += chunk.length;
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
        if (dailyQuotaExceeded) {
          const afterRemaining = messages.slice(i + 50);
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
          break;
        }
      }
    }
  } catch (err) {
    failedCount = messages.length - sentCount;
    errors.push(err instanceof Error ? err.message : 'Network error contacting Mailjet.');
  }

  return {
    sentCount,
    failedCount,
    dailyQuotaExceeded,
    errors,
    logs,
    providersUsed: sentCount > 0 ? ['mailjet'] : [],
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

  // Auto-overflow mode: track remaining daily headroom per configured provider
  const remainingQuotaMap = new Map<EmailProviderId, number>();
  for (const id of configured) {
    const detail = options.quotaStatus.providers?.[id];
    const remaining = options.isTest
      ? allPrepared.length
      : detail
      ? detail.remainingLast24h
      : EMAIL_PROVIDER_META[id].dailyLimit;
    remainingQuotaMap.set(id, Math.max(0, remaining));
  }

  const pendingQueue = [...allPrepared];
  const finalLogsBySubscriber = new Map<string, MultiProviderSendLogItem>();
  const aggregatedErrors: string[] = [];
  const providersUsedSet = new Set<EmailProviderId>();
  let totalSent = 0;

  // Iterate through configured providers with available quota
  for (const provider of configured) {
    if (pendingQueue.length === 0) break;
    const capacity = remainingQuotaMap.get(provider) ?? 0;
    if (capacity <= 0) continue;

    const batchForProvider = pendingQueue.splice(0, capacity);
    const res = await runSingleProviderDispatch(provider, options.env, batchForProvider, {
      campaignId: options.campaignId,
      waveTag: options.waveTag,
      delayMs: options.delayMs,
    });

    const msgBySubKey = new Map(
      batchForProvider.map((m, idx) => [`${idx}:${m.recipient.id}:${m.recipient.email}`, m])
    );

    if (res.sentCount > 0) {
      providersUsedSet.add(provider);
      totalSent += res.sentCount;
    }
    for (const err of res.errors) {
      if (err && !aggregatedErrors.includes(err)) {
        aggregatedErrors.push(err);
      }
    }

    const overflowed: PreparedRecipientMessage[] = [];
    batchForProvider.forEach((m, idx) => {
      const log = res.logs[idx];
      const key = `${idx}:${m.recipient.id}:${m.recipient.email}`;
      if (log && log.status === 'sent') {
        finalLogsBySubscriber.set(`${m.recipient.id}:${m.recipient.email}`, log);
      } else if (res.dailyQuotaExceeded) {
        // Re-queue quota-blocked recipients onto the next configured provider immediately
        const orig = msgBySubKey.get(key);
        if (orig) overflowed.push(orig);
      } else if (log) {
        finalLogsBySubscriber.set(`${m.recipient.id}:${m.recipient.email}`, log);
      }
    });

    if (overflowed.length > 0) {
      pendingQueue.unshift(...overflowed);
    }
  }

  // Any remaining items in pendingQueue mean all configured providers are out of quota
  let dailyQuotaExceeded = false;
  if (pendingQueue.length > 0) {
    dailyQuotaExceeded = true;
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
    const summaryQuotaMsg = `Combined daily quota reached across ${configured
      .map((id) => `${EMAIL_PROVIDER_META[id].label} (${EMAIL_PROVIDER_META[id].dailyLimit}/d)`)
      .join(' + ')}. Remaining recipients paused cleanly.`;
    if (!aggregatedErrors.some((e) => e.toLowerCase().includes('combined daily quota'))) {
      aggregatedErrors.push(summaryQuotaMsg);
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
  };
}
