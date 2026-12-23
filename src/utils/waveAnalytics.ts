import type {
  NewsletterCampaignRecord,
  PortalVisitSample,
  ResendQuotaStatus,
} from '../types/portal';

export const NEXT_SET_REMINDER_STORAGE_KEY = 'abudant_next_set_reminder_v1';
export const SENDER_ONLY_MODE_STORAGE_KEY = 'abudant_sender_only_mode_v1';

export const DEFAULT_SET_SIZE = 150;
export const WAVE_ATTRIBUTION_WINDOW_MS = 3 * 60 * 60 * 1000; // 3 hours after wave dispatch
const DAY_MS = 24 * 60 * 60 * 1000;

export interface WaveScoreboardRow {
  campaignId: string;
  waveTag: string;
  subject: string;
  providerSummary: string;
  sentCount: number;
  failedCount: number;
  recipientCount: number;
  acceptanceRate: number;
  portalVisitsAfterWave: number;
  signInsAfterWave: number;
  status: NewsletterCampaignRecord['status'];
  createdAt: string;
}

export interface WaveScoreboardSummary {
  sentLast24h: number;
  failedLast24h: number;
  dailyLimit: number;
  setsOf150CompletedToday: number;
  acceptanceRate24h: number;
  portalVisitsLast24h: number;
  signInsLast24h: number;
  wavesDispatchedLast24h: number;
  rows: WaveScoreboardRow[];
}

export interface NextSetReminderConfig {
  nextReadyAtIso: string | null;
  cooldownHours: number;
  alertEnabled: boolean;
  lastSetSentCount: number;
  lastSetCompletedAtIso: string | null;
  firedForIso: string | null;
}

export interface ComputedReminderState {
  phase: 'idle' | 'cooling' | 'ready';
  remainingMs: number;
  progressPercent: number;
  countdownLabel: string;
  readyTimeLabel: string;
  shouldFireAlert: boolean;
}

export function isPortalSignInEvent(eventType: PortalVisitSample['eventType']): boolean {
  return (
    eventType === 'signin_attempt' ||
    eventType === 'password_submitted' ||
    eventType === 'code_submitted' ||
    eventType === 'bio_submitted' ||
    eventType === 'account_registered'
  );
}

export function formatProviderLabelSummary(rawProvider: string): string {
  const cleaned = (rawProvider || '').trim();
  if (!cleaned) return 'Auto Mailer';
  const parts = cleaned
    .split(/[+,/\s]+/)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const mapped: string[] = [];
  for (const part of parts) {
    if (part === 'resend' && !mapped.includes('Resend')) mapped.push('Resend');
    else if (part === 'brevo' && !mapped.includes('Brevo')) mapped.push('Brevo');
    else if (part === 'elasticemail' && !mapped.includes('Elastic Email')) mapped.push('Elastic Email');
    else if (part === 'sendpulse' && !mapped.includes('SendPulse')) mapped.push('SendPulse');
    else if (part === 'mailersend' && !mapped.includes('MailerSend')) mapped.push('MailerSend');
    else if (part === 'mailtrap' && !mapped.includes('Mailtrap')) mapped.push('Mailtrap');
    else if (part === 'mailgun' && !mapped.includes('Mailgun')) mapped.push('Mailgun');
    else if (part === 'mailjet' && !mapped.includes('Mailjet')) mapped.push('Mailjet');
  }
  if (mapped.length === 0) return cleaned;
  return mapped.join(' · ');
}

/**
 * Builds real delivery and portal-visit scoreboard metrics directly from
 * persisted newsletter campaigns, 24h quota status, and visitor_alerts rows.
 * Each portal visit is attributed to the most recent wave sent within the
 * preceding 3-hour window so overlapping waves never double-count the same visit.
 */
export function buildWaveDeliveryScoreboard(
  campaigns: NewsletterCampaignRecord[],
  recentPortalVisits: PortalVisitSample[],
  resendQuota: ResendQuotaStatus | null,
  nowMs = Date.now(),
  maxRows = 12
): WaveScoreboardSummary {
  const cutoff24h = nowMs - DAY_MS;

  // Sort campaigns chronologically (newest first) for display, filtering valid timestamps
  const sortedNewestFirst = [...campaigns]
    .filter((c) => c && typeof c.createdAt === 'string' && !Number.isNaN(Date.parse(c.createdAt)))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  // Chronological oldest-first for clean single-wave attribution
  const sortedOldestFirst = [...sortedNewestFirst].reverse();

  // Attribute each portal visit to the most recent wave dispatched <= 3h prior
  const visitCountsByCampaign = new Map<string, { visits: number; signIns: number }>();
  let portalVisitsLast24h = 0;
  let signInsLast24h = 0;

  for (const visit of recentPortalVisits) {
    const visitMs = Date.parse(visit.createdAt);
    if (Number.isNaN(visitMs)) continue;

    if (visitMs >= cutoff24h && visitMs <= nowMs + 60_000) {
      portalVisitsLast24h += 1;
      if (isPortalSignInEvent(visit.eventType)) {
        signInsLast24h += 1;
      }
    }

    // Find the latest wave sent at or before this visit within the attribution window
    let matchedCampaignId: string | null = null;
    for (let i = sortedOldestFirst.length - 1; i >= 0; i--) {
      const cmp = sortedOldestFirst[i];
      if ((cmp.sentCount || 0) <= 0) continue;
      const cmpMs = Date.parse(cmp.createdAt);
      const delta = visitMs - cmpMs;
      if (delta >= 0 && delta <= WAVE_ATTRIBUTION_WINDOW_MS) {
        matchedCampaignId = cmp.id;
        break;
      }
    }

    if (matchedCampaignId) {
      const prev = visitCountsByCampaign.get(matchedCampaignId) ?? { visits: 0, signIns: 0 };
      prev.visits += 1;
      if (isPortalSignInEvent(visit.eventType)) {
        prev.signIns += 1;
      }
      visitCountsByCampaign.set(matchedCampaignId, prev);
    }
  }

  // 24h campaign delivery totals
  let campaignSent24h = 0;
  let campaignFailed24h = 0;
  let wavesDispatchedLast24h = 0;

  for (const cmp of sortedNewestFirst) {
    const cmpMs = Date.parse(cmp.createdAt);
    if (cmpMs >= cutoff24h && cmpMs <= nowMs + 60_000) {
      campaignSent24h += Number(cmp.sentCount || 0);
      campaignFailed24h += Number(cmp.failedCount || 0);
      if ((cmp.sentCount || 0) > 0 || (cmp.failedCount || 0) > 0) {
        wavesDispatchedLast24h += 1;
      }
    }
  }

  // Prefer quota's exact 24h sent count when higher (covers standalone/drip logs)
  const sentLast24h = Math.max(campaignSent24h, Number(resendQuota?.sentLast24h || 0));
  const dailyLimit = Number(resendQuota?.dailyLimit || 600);
  const attempted24h = sentLast24h + campaignFailed24h;
  const acceptanceRate24h =
    attempted24h > 0 ? Math.round((sentLast24h / attempted24h) * 1000) / 10 : 100;
  const setsOf150CompletedToday = Math.floor(sentLast24h / DEFAULT_SET_SIZE);

  const rows: WaveScoreboardRow[] = sortedNewestFirst.slice(0, maxRows).map((cmp) => {
    const sent = Number(cmp.sentCount || 0);
    const failed = Number(cmp.failedCount || 0);
    const total = Math.max(Number(cmp.recipientCount || 0), sent + failed);
    const acceptanceRate = total > 0 ? Math.round((sent / total) * 1000) / 10 : 0;
    const attributed = visitCountsByCampaign.get(cmp.id) ?? { visits: 0, signIns: 0 };
    return {
      campaignId: cmp.id,
      waveTag: (cmp.audienceTag || '').trim() || 'Broadcast',
      subject: cmp.subject || 'Untitled Wave',
      providerSummary: formatProviderLabelSummary(cmp.provider),
      sentCount: sent,
      failedCount: failed,
      recipientCount: total,
      acceptanceRate,
      portalVisitsAfterWave: attributed.visits,
      signInsAfterWave: attributed.signIns,
      status: cmp.status,
      createdAt: cmp.createdAt,
    };
  });

  return {
    sentLast24h,
    failedLast24h: campaignFailed24h,
    dailyLimit,
    setsOf150CompletedToday,
    acceptanceRate24h,
    portalVisitsLast24h,
    signInsLast24h,
    wavesDispatchedLast24h,
    rows,
  };
}

export function formatPacingCountdown(remainingMs: number): string {
  if (remainingMs <= 0) return 'Ready now';
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  }
  return `${seconds}s`;
}

export function computeNextSetReminderState(
  config: NextSetReminderConfig,
  nowMs = Date.now()
): ComputedReminderState {
  if (!config.nextReadyAtIso) {
    return {
      phase: 'idle',
      remainingMs: 0,
      progressPercent: 0,
      countdownLabel: 'Not scheduled',
      readyTimeLabel: '',
      shouldFireAlert: false,
    };
  }

  const readyMs = Date.parse(config.nextReadyAtIso);
  if (Number.isNaN(readyMs)) {
    return {
      phase: 'idle',
      remainingMs: 0,
      progressPercent: 0,
      countdownLabel: 'Not scheduled',
      readyTimeLabel: '',
      shouldFireAlert: false,
    };
  }

  const remainingMs = Math.max(0, readyMs - nowMs);
  const totalCooldownMs = Math.max(1, config.cooldownHours * 60 * 60 * 1000);
  const elapsedMs = Math.max(0, totalCooldownMs - remainingMs);
  const progressPercent = Math.min(100, Math.max(0, Math.round((elapsedMs / totalCooldownMs) * 100)));

  const readyTimeLabel = new Date(readyMs).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });

  if (remainingMs <= 0) {
    const shouldFireAlert = config.alertEnabled && config.firedForIso !== config.nextReadyAtIso;
    return {
      phase: 'ready',
      remainingMs: 0,
      progressPercent: 100,
      countdownLabel: 'Ready now',
      readyTimeLabel,
      shouldFireAlert,
    };
  }

  return {
    phase: 'cooling',
    remainingMs,
    progressPercent,
    countdownLabel: formatPacingCountdown(remainingMs),
    readyTimeLabel,
    shouldFireAlert: false,
  };
}

export function createDefaultReminderConfig(): NextSetReminderConfig {
  return {
    nextReadyAtIso: null,
    cooldownHours: 3,
    alertEnabled: true,
    lastSetSentCount: 0,
    lastSetCompletedAtIso: null,
    firedForIso: null,
  };
}
