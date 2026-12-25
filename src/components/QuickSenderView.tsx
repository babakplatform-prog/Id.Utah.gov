import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  FileText,
  KeyRound,
  Layers,
  Loader2,
  Mail,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Users,
  Wand2,
  X,
  XCircle,
} from 'lucide-react';
import type {
  EmailProviderDiagnosticItem,
  EmailProviderId,
  EmailWaveRecord,
  MailerRoutingPolicy,
  MailerSendAllocationMap,
  NewsletterCampaignRecord,
  NewsletterSubscriberRecord,
  PortalVisitSample,
  ResendQuotaStatus,
  SubscriberCountsSummary,
  SubscriberTagCount,
} from '../types/portal';
import {
  EMAIL_COMPOSER_TEMPLATES,
  parseTestSeedEmails,
  REQUIRED_FROM_EMAIL,
  REQUIRED_FROM_NAME,
  REQUIRED_REPLY_TO_EMAIL,
} from '../utils/portalLogic';
import {
  assignWaveRotationProviders,
  evaluateDailyQuotaThreshold,
} from '../utils/emailProviders';
import { readApiJson } from '../utils/apiClient';
import {
  estimateSendWrites,
  recordDailyWriteGuardEvent,
} from '../utils/writeQuotaGuard';
import { AnimatedCounter } from './AnimatedCounter';
import { ConfettiBurst } from './ConfettiBurst';
import {
  buildSafeDefaultAllocations,
  deductSentCountsFromBudget,
  PerMailerAllocationCard,
  sliceBatchProviderAllocations,
} from './PerMailerAllocationCard';
import { SetPacingReminderCard } from './SetPacingReminderCard';
import { WaveScoreboardPanel } from './WaveScoreboardPanel';

interface QuickSenderViewProps {
  authedFetch: (path: string, init?: RequestInit) => Promise<Response>;
  emailWaves: EmailWaveRecord[];
  setEmailWaves: React.Dispatch<React.SetStateAction<EmailWaveRecord[]>>;
  campaigns: NewsletterCampaignRecord[];
  setCampaigns: React.Dispatch<React.SetStateAction<NewsletterCampaignRecord[]>>;
  recentPortalVisits: PortalVisitSample[];
  resendQuota: ResendQuotaStatus | null;
  setResendQuota: React.Dispatch<React.SetStateAction<ResendQuotaStatus | null>>;
  mailerPolicy?: MailerRoutingPolicy | null;
  activeSubscriberCount: number;
  resendConfigured: boolean;
  configuredProviders: EmailProviderId[];
  soundEnabled?: boolean;
  senderOnlyMode?: boolean;
  onAudienceRefreshed: (payload: {
    waves?: EmailWaveRecord[];
    subscribers?: NewsletterSubscriberRecord[];
    subscriberCounts?: SubscriberCountsSummary;
    tagCounts?: SubscriberTagCount[];
  }) => void;
  onRefreshWorkspace: () => Promise<void>;
  onOpenSection: (section: 'audience' | 'waves' | 'history' | 'deliverability' | 'compose') => void;
  onD1QuotaExceeded?: () => void;
  showStatusMessage: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

type QuickStep = 1 | 2 | 3;
type MailerRoutingMode = 'rotate_per_wave' | 'balanced_all';

interface MonitorDeliveryItem {
  email: string;
  provider: EmailProviderId;
  messageId: string;
  status: string;
}

interface WaveDeliveryReceipt {
  waveKey: string;
  waveLabel: string;
  assignedMailer?: EmailProviderId;
  expectedCount: number;
  status: 'queued' | 'sending' | 'delivered' | 'skipped_duplicate' | 'partial' | 'failed';
  sentCount: number;
  failedCount: number;
  alreadySentSkipped: number;
  durationMs: number;
  providersUsed: EmailProviderId[];
  providerCounts: Partial<Record<EmailProviderId, number>>;
  errors: string[];
  monitorDeliveries: MonitorDeliveryItem[];
  sampleDeliveries: Array<{ email: string; provider: EmailProviderId; messageId: string }>;
  campaignId?: string;
  dailyQuotaExceeded?: boolean;
  d1QuotaExceeded?: boolean;
  message?: string;
}

interface DeliveryPopupSummary {
  totalSent: number;
  totalFailed: number;
  totalDuplicatesSkipped: number;
  wavesCompleted: number;
  elapsedMs: number;
  providerCounts: Partial<Record<EmailProviderId, number>>;
  monitorDeliveries: MonitorDeliveryItem[];
  hadFailover: boolean;
}

const MAX_CONSECUTIVE_WAVES = 4;
const PERSONAL_MONITOR_STORAGE_KEY = 'abudant_personal_monitors_v1';

const TEMPLATE_VISUALS: Record<
  string,
  {
    icon: React.ComponentType<{ className?: string }>;
    tileBg: string;
    iconColor: string;
  }
> = {
  benefit_status_update: {
    icon: Mail,
    tileBg: 'bg-[#EBF4FF] dark:bg-blue-950/60',
    iconColor: 'text-[#2563EB] dark:text-blue-400',
  },
  identity_verification_request: {
    icon: ShieldCheck,
    tileBg: 'bg-[#EAFBF2] dark:bg-emerald-950/60',
    iconColor: 'text-[#16A34A] dark:text-emerald-400',
  },
  verification_code_reminder: {
    icon: KeyRound,
    tileBg: 'bg-[#FFF5E8] dark:bg-amber-950/60',
    iconColor: 'text-[#D97706] dark:text-amber-400',
  },
  account_security_alert: {
    icon: ShieldAlert,
    tileBg: 'bg-[#FDEEEF] dark:bg-rose-950/60',
    iconColor: 'text-[#DC2626] dark:text-rose-400',
  },
  portal_service_alert: {
    icon: Bell,
    tileBg: 'bg-[#E9F9FA] dark:bg-cyan-950/60',
    iconColor: 'text-[#0891B2] dark:text-cyan-400',
  },
};

const PROVIDER_LABELS: Record<EmailProviderId, string> = {
  resend: 'Resend',
  brevo: 'Brevo',
  elasticemail: 'Elastic Email',
  mailersend: 'MailerSend',
  mailtrap: 'Mailtrap',
  mailgun: 'Mailgun',
};

function readSavedMonitors(): string {
  try {
    return window.localStorage.getItem(PERSONAL_MONITOR_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export const QuickSenderView: React.FC<QuickSenderViewProps> = ({
  authedFetch,
  emailWaves,
  setEmailWaves,
  campaigns,
  setCampaigns,
  recentPortalVisits,
  resendQuota,
  setResendQuota,
  mailerPolicy,
  activeSubscriberCount,
  resendConfigured,
  configuredProviders,
  soundEnabled = true,
  senderOnlyMode = false,
  onAudienceRefreshed,
  onRefreshWorkspace,
  onOpenSection,
  onD1QuotaExceeded,
  showStatusMessage,
}) => {
  const defaultTemplate = EMAIL_COMPOSER_TEMPLATES[0];
  const [step, setStep] = useState<QuickStep>(1);

  // Step 1: Template, message & personal inbox monitor emails (saved in localStorage)
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(defaultTemplate.id);
  const [subject, setSubject] = useState<string>(defaultTemplate.subject);
  const [previewText, setPreviewText] = useState<string>(defaultTemplate.previewText);
  const [bodyText, setBodyText] = useState<string>(defaultTemplate.bodyText);
  const [ctaLabel, setCtaLabel] = useState<string>(defaultTemplate.ctaLabel);
  const [ctaUrl, setCtaUrl] = useState<string>(defaultTemplate.ctaUrl);
  const [campaignType, setCampaignType] = useState<'newsletter' | 'promotion'>(
    defaultTemplate.campaignType
  );
  const [showMessageEditor, setShowMessageEditor] = useState(false);

  // 1-3 personal inbox monitor emails included live inside every real wave
  const [personalMonitorInput, setPersonalMonitorInput] = useState<string>(readSavedMonitors);
  const [sendingStandaloneTest, setSendingStandaloneTest] = useState(false);

  // Step 2: Wave selection, mailer rotation mode & duplicate-send isolation
  const [selectedWaveKeys, setSelectedWaveKeys] = useState<string[]>([]);
  const [routingMode, setRoutingMode] = useState<MailerRoutingMode>('rotate_per_wave');
  const [skipAlreadySent, setSkipAlreadySent] = useState<boolean>(true);
  const [splittingWaves, setSplittingWaves] = useState(false);
  const [confirmResplit, setConfirmResplit] = useState(false);

  // Step 3: Dispatch, Live Delivery Confirmation Receipts & Success Pop-Up Modal
  const [isDispatching, setIsDispatching] = useState(false);
  const [receipts, setReceipts] = useState<WaveDeliveryReceipt[]>([]);
  const [retryingCampaignId, setRetryingCampaignId] = useState<string | null>(null);
  const [lastRunElapsedMs, setLastRunElapsedMs] = useState<number | null>(null);
  const [deliveryPopup, setDeliveryPopup] = useState<DeliveryPopupSummary | null>(null);
  const [confettiKey, setConfettiKey] = useState(0);
  const [lastCompletedDispatchToken, setLastCompletedDispatchToken] = useState<{
    count: number;
    completedAtIso: string;
  } | null>(null);

  // Inline mailer health diagnostics & direct per-provider live delivery tests
  const [checkingKeys, setCheckingKeys] = useState(false);
  const [providerChecks, setProviderChecks] = useState<EmailProviderDiagnosticItem[] | null>(null);
  const [showKeyDetails, setShowKeyDetails] = useState(false);
  const [testingProviderId, setTestingProviderId] = useState<EmailProviderId | null>(null);
  const [providerLiveTests, setProviderLiveTests] = useState<
    Partial<Record<EmailProviderId, { ok: boolean; text: string }>>
  >({});
  const [runtimeAuthFailedProviders, setRuntimeAuthFailedProviders] = useState<EmailProviderId[]>([]);
  // Admin-only per-mailer send count controls (hidden from client when senderOnlyMode is true)
  const [customAllocEnabled, setCustomAllocEnabled] = useState<boolean>(() => !senderOnlyMode);
  const [providerAllocations, setProviderAllocations] = useState<MailerSendAllocationMap>({});
  const [allocManuallyEdited, setAllocManuallyEdited] = useState<boolean>(false);

  useEffect(() => {
    try {
      window.localStorage.setItem(PERSONAL_MONITOR_STORAGE_KEY, personalMonitorInput);
    } catch {
      // Ignore storage quota errors
    }
  }, [personalMonitorInput]);

  const parsedPersonalMonitors = useMemo(() => {
    if (!personalMonitorInput.trim()) return { valid: [] as string[], invalid: [] as string[] };
    const parsed = parseTestSeedEmails(personalMonitorInput);
    return {
      valid: parsed.valid.slice(0, 3),
      invalid: parsed.invalid,
    };
  }, [personalMonitorInput]);

  const selectedTemplate = useMemo(
    () => EMAIL_COMPOSER_TEMPLATES.find((t) => t.id === selectedTemplateId) ?? defaultTemplate,
    [selectedTemplateId, defaultTemplate]
  );

  // Keep selectedWaveKeys pruned if waves list changes
  useEffect(() => {
    const validSet = new Set(emailWaves.map((w) => w.waveKey));
    setSelectedWaveKeys((prev) => prev.filter((k) => validSet.has(k)));
  }, [emailWaves]);

  const selectedWaves = useMemo(() => {
    const byKey = new Map(emailWaves.map((w) => [w.waveKey, w]));
    return selectedWaveKeys
      .map((k) => byKey.get(k))
      .filter((w): w is EmailWaveRecord => Boolean(w));
  }, [emailWaves, selectedWaveKeys]);

  // Compute exact per-wave mailer assignment across healthy configured mailers
  const waveAssignedProviders = useMemo(() => {
    if (routingMode !== 'rotate_per_wave') {
      return selectedWaves.map(() => undefined as EmailProviderId | undefined);
    }
    const unhealthyIds = new Set(
      (providerChecks ?? []).filter((p) => p.configured && !p.ok).map((p) => p.id)
    );
    const healthyConfigured = configuredProviders.filter((id) => !unhealthyIds.has(id));
    const pool = healthyConfigured.length > 0 ? healthyConfigured : configuredProviders;
    return assignWaveRotationProviders(selectedWaves.length, pool, resendQuota, mailerPolicy);
  }, [routingMode, selectedWaves.length, configuredProviders, providerChecks, resendQuota, mailerPolicy]);

  const getWaveRawPendingCount = (wave: EmailWaveRecord) => {
    const active = wave.activeCount || 0;
    if (!skipAlreadySent) return active;
    const sent = wave.sentCount || 0;
    return Math.max(0, active - sent);
  };

  // Hard 50-recipient safety cap per Quick Send wave so 3 waves NEVER exceed 150 recipients
  const getWavePendingCount = (wave: EmailWaveRecord) =>
    Math.min(50, getWaveRawPendingCount(wave));

  const hasOversizedLegacyWaves = useMemo(
    () => emailWaves.some((w) => (w.activeCount || 0) > 50),
    [emailWaves]
  );

  const totalSelectedContacts = useMemo(
    () =>
      selectedWaves.reduce((sum, w) => sum + getWavePendingCount(w), 0) +
      (selectedWaves.length > 0 ? parsedPersonalMonitors.valid.length * selectedWaves.length : 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedWaves, skipAlreadySent, parsedPersonalMonitors.valid.length]
  );

  const totalSelectedSubscribersOnly = useMemo(
    () => selectedWaves.reduce((sum, w) => sum + getWavePendingCount(w), 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedWaves, skipAlreadySent]
  );

  const quotaSummary = useMemo(
    () => evaluateDailyQuotaThreshold(resendQuota, 'auto', totalSelectedContacts),
    [resendQuota, totalSelectedContacts]
  );

  const failedProviderChecks = useMemo(
    () => (providerChecks ?? []).filter((p) => p.configured && !p.ok),
    [providerChecks]
  );

  const blockedProviderIds = useMemo(() => {
    const ids = new Set<EmailProviderId>(runtimeAuthFailedProviders);
    for (const item of failedProviderChecks) {
      ids.add(item.id);
    }
    return ids;
  }, [runtimeAuthFailedProviders, failedProviderChecks]);

  const usableQuotaBreakdown = useMemo(() => {
    let usableRemaining = 0;
    let usableLimit = 0;
    let blockedRemaining = 0;
    const blockedLabels: string[] = [];

    for (const id of configuredProviders) {
      const detail = resendQuota?.providers?.[id];
      const rem = Number(detail?.remainingLast24h ?? 0);
      const lim = Number(detail?.dailyLimit ?? 0);
      if (blockedProviderIds.has(id)) {
        blockedRemaining += rem;
        blockedLabels.push(PROVIDER_LABELS[id]);
      } else {
        usableRemaining += rem;
        usableLimit += lim;
      }
    }

    return {
      hasBlocked: blockedLabels.length > 0,
      blockedLabels,
      blockedRemaining,
      usableRemaining,
      usableLimit,
      allUsableExhausted:
        configuredProviders.length > 0 && blockedLabels.length > 0 && usableRemaining === 0,
    };
  }, [configuredProviders, resendQuota, blockedProviderIds]);

  // Keep Admin-only per-mailer allocations auto-populated with a safe split (paused/401 mailers at 0)
  useEffect(() => {
    if (senderOnlyMode) return;
    if (!allocManuallyEdited) {
      setProviderAllocations(
        buildSafeDefaultAllocations({
          configuredProviders,
          totalRecipients: totalSelectedContacts,
          quotaStatus: resendQuota,
          mailerPolicy,
          blockedProviderIds,
        })
      );
      return;
    }
    // Even if manually edited, automatically zero out any provider that just failed auth (401)
    if (blockedProviderIds.size > 0) {
      setProviderAllocations((prev) => {
        let changed = false;
        const next: MailerSendAllocationMap = { ...prev };
        for (const id of blockedProviderIds) {
          if ((next[id] ?? 0) > 0) {
            next[id] = 0;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  }, [
    senderOnlyMode,
    allocManuallyEdited,
    configuredProviders,
    totalSelectedContacts,
    resendQuota,
    mailerPolicy,
    blockedProviderIds,
  ]);

  const handleSelectTemplate = (templateId: string) => {
    const tpl = EMAIL_COMPOSER_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) return;
    setSelectedTemplateId(tpl.id);
    setSubject(tpl.subject);
    setPreviewText(tpl.previewText);
    setBodyText(tpl.bodyText);
    setCtaLabel(tpl.ctaLabel);
    setCtaUrl(tpl.ctaUrl);
    setCampaignType(tpl.campaignType);
  };

  const toggleWaveKey = (waveKey: string) => {
    if (isDispatching) return;
    setSelectedWaveKeys((prev) => {
      if (prev.includes(waveKey)) {
        return prev.filter((k) => k !== waveKey);
      }
      if (prev.length >= MAX_CONSECUTIVE_WAVES) {
        showStatusMessage(
          `You can launch up to ${MAX_CONSECUTIVE_WAVES} waves in a row (${MAX_CONSECUTIVE_WAVES * 50} emails). Uncheck one to swap.`,
          'info'
        );
        return prev;
      }
      return [...prev, waveKey];
    });
  };

  const handleSelectNextWaves = (count = 3) => {
    if (isDispatching) return;
    const unsentWaves = emailWaves.filter((w) => {
      const active = w.activeCount || 0;
      const sent = w.sentCount || 0;
      return active > 0 && Math.max(0, active - sent) > 0;
    });
    const pool =
      unsentWaves.length > 0
        ? unsentWaves
        : skipAlreadySent
        ? []
        : emailWaves.filter((w) => (w.activeCount || 0) > 0);
    const nextKeys = pool.slice(0, Math.min(count, MAX_CONSECUTIVE_WAVES)).map((w) => w.waveKey);
    setSelectedWaveKeys(nextKeys);
      if (nextKeys.length === 0) {
        showStatusMessage(
          emailWaves.length === 0
            ? 'No groups yet. Tap "Split List into Groups" first.'
            : 'All groups have already been sent.',
          'info'
        );
      }
    };

  const handleSplitInto50PerWave = async () => {
    if (splittingWaves) return;
    if (emailWaves.length > 0 && !confirmResplit) {
      setConfirmResplit(true);
      return;
    }
    setConfirmResplit(false);
    setSplittingWaves(true);
    try {
      const res = await authedFetch('/api/admin/newsletter/waves/auto-structure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          strategy: 'fixed_size',
          fixedSize: 50,
          recommendedIntervalMinutes: 15,
          onlyUnassigned: false,
          replaceExistingWaveTags: true,
        }),
      });
      const parsed = await readApiJson<{
        emailWaves?: EmailWaveRecord[];
        waves?: EmailWaveRecord[];
        subscribers?: NewsletterSubscriberRecord[];
        subscriberCounts?: SubscriberCountsSummary;
        tagCounts?: SubscriberTagCount[];
        message?: string;
        error?: string;
      }>(res);
      if (!parsed.ok) {
        showStatusMessage(parsed.data.error || 'Could not organize your contact list right now.', 'error');
        return;
      }
      const nextWaves = Array.isArray(parsed.data.emailWaves)
        ? parsed.data.emailWaves
        : Array.isArray(parsed.data.waves)
        ? parsed.data.waves
        : undefined;
      if (nextWaves) {
        setEmailWaves(nextWaves);
        const firstThreeUnsent = nextWaves
          .filter((w) => Math.max(0, (w.activeCount || 0) - (w.sentCount || 0)) > 0)
          .slice(0, 3)
          .map((w) => w.waveKey);
        setSelectedWaveKeys(firstThreeUnsent);
      }
      onAudienceRefreshed({
        waves: nextWaves,
        subscribers: parsed.data.subscribers,
        subscriberCounts: parsed.data.subscriberCounts,
        tagCounts: parsed.data.tagCounts,
      });
      showStatusMessage(
        'Your contact list is now organized into ready-to-send groups.',
        'success'
      );
    } catch {
      showStatusMessage('Could not organize your contact list right now. Please try again.', 'error');
    } finally {
      setSplittingWaves(false);
    }
  };

  const handleCheckProviderKeys = async () => {
    setCheckingKeys(true);
    setShowKeyDetails(true);
    try {
      const res = await authedFetch('/api/admin/newsletter/providers/check', {
        method: 'POST',
      });
      const parsed = await readApiJson<{
        providers?: EmailProviderDiagnosticItem[];
        error?: string;
      }>(res);
      if (!parsed.ok) {
        showStatusMessage(parsed.data.error || 'Could not check mailer keys.', 'error');
        return;
      }
      const list = Array.isArray(parsed.data.providers) ? parsed.data.providers : [];
      setProviderChecks(list);
      setRuntimeAuthFailedProviders(
        list.filter((p) => p.configured && !p.ok).map((p) => p.id)
      );
      const okCount = list.filter((p) => p.configured && p.ok).length;
      const failList = list.filter((p) => p.configured && !p.ok);
      if (failList.length === 0 && okCount > 0) {
        showStatusMessage('Your email accounts are connected and ready.', 'success');
      } else if (okCount > 0) {
        showStatusMessage(
          `${failList.map((f) => f.label).join(', ')} needs attention. Your other accounts will still send normally.`,
          'info'
        );
      } else {
        showStatusMessage('No email accounts responded right now. Please check your setup.', 'error');
      }
    } catch {
      showStatusMessage('Could not check your email accounts right now.', 'error');
    } finally {
      setCheckingKeys(false);
    }
  };

  const handleSendOptionalStandaloneTest = async () => {
    if (parsedPersonalMonitors.valid.length === 0) {
      showStatusMessage('Enter 1 to 3 of your personal emails first.', 'error');
      return;
    }
    setSendingStandaloneTest(true);
    try {
      const res = await authedFetch('/api/admin/newsletter/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'test',
          testEmail: parsedPersonalMonitors.valid.join(', '),
          fromName: REQUIRED_FROM_NAME,
          fromEmail: REQUIRED_FROM_EMAIL,
          replyTo: REQUIRED_REPLY_TO_EMAIL,
          subject: subject.trim(),
          previewText: previewText.trim(),
          bodyText: bodyText.trim(),
          campaignType,
          ctaLabel: ctaLabel.trim(),
          ctaUrl: ctaUrl.trim(),
          providerRoute: 'auto',
          delayMs: 200,
        }),
      });
      const parsed = await readApiJson<{ message?: string; error?: string }>(res);
      if (!parsed.ok) {
        showStatusMessage(parsed.data.error || 'Standalone test failed.', 'error');
        return;
      }
      showStatusMessage(
        parsed.data.message || `Test sent to ${parsedPersonalMonitors.valid.join(', ')}.`,
        'success'
      );
    } catch {
      showStatusMessage('Network error sending standalone test.', 'error');
    } finally {
      setSendingStandaloneTest(false);
    }
  };

  const handleSendDirectProviderTest = async (providerId: EmailProviderId) => {
    const targetEmail = parsedPersonalMonitors.valid[0];
    if (!targetEmail) {
      setStep(1);
      showStatusMessage(
        `Enter your email in Personal Inbox Monitor below first to run a live ${PROVIDER_LABELS[providerId]} delivery test.`,
        'info'
      );
      return;
    }
    setTestingProviderId(providerId);
    try {
      const res = await authedFetch('/api/admin/newsletter/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'test',
          testEmail: targetEmail,
          fromName: REQUIRED_FROM_NAME,
          fromEmail: REQUIRED_FROM_EMAIL,
          replyTo: REQUIRED_REPLY_TO_EMAIL,
          subject: subject.trim(),
          previewText: previewText.trim(),
          bodyText: bodyText.trim(),
          campaignType,
          ctaLabel: ctaLabel.trim(),
          ctaUrl: ctaUrl.trim(),
          providerRoute: providerId,
          delayMs: 200,
        }),
      });
      const parsed = await readApiJson<{
        sentCount?: number;
        errors?: string[];
        sampleDeliveries?: Array<{ email: string; provider: EmailProviderId; messageId: string }>;
        resendQuota?: ResendQuotaStatus;
        message?: string;
        error?: string;
      }>(res);
      if (parsed.data.resendQuota) {
        setResendQuota(parsed.data.resendQuota);
      }
      if (!parsed.ok || Number(parsed.data.sentCount ?? 0) === 0) {
        const errText =
          parsed.data.errors?.[0] ||
          parsed.data.error ||
          `${PROVIDER_LABELS[providerId]} rejected the live test send.`;
        setProviderLiveTests((prev) => ({
          ...prev,
          [providerId]: { ok: false, text: errText },
        }));
        showStatusMessage(errText, 'error');
        return;
      }
      const msgId = parsed.data.sampleDeliveries?.[0]?.messageId || '';
      const okText = `Live API accepted → ${targetEmail}${msgId ? ` (ID: ${msgId.slice(0, 18)})` : ''}`;
      setProviderLiveTests((prev) => ({
        ...prev,
        [providerId]: { ok: true, text: okText },
      }));
      showStatusMessage(`${PROVIDER_LABELS[providerId]}: ${okText}`, 'success');
    } catch {
      const netErr = `Network error running live ${PROVIDER_LABELS[providerId]} test.`;
      setProviderLiveTests((prev) => ({
        ...prev,
        [providerId]: { ok: false, text: netErr },
      }));
      showStatusMessage(netErr, 'error');
    } finally {
      setTestingProviderId(null);
    }
  };

  const handleLaunchConsecutiveWaves = async () => {
    if (isDispatching || selectedWaves.length === 0) return;
    if (!subject.trim() || !bodyText.trim()) {
      showStatusMessage('Subject line and email message are required before sending.', 'error');
      setStep(1);
      return;
    }
    if (parsedPersonalMonitors.invalid.length > 0) {
      showStatusMessage(
        `Fix invalid personal inbox monitor email: ${parsedPersonalMonitors.invalid[0]}`,
        'error'
      );
      setStep(1);
      return;
    }

    const useCustomAllocations = !senderOnlyMode && customAllocEnabled;
    const initialExcludedProviders = new Set<EmailProviderId>();
    if (useCustomAllocations) {
      let positiveTotal = 0;
      for (const pid of configuredProviders) {
        const val = Math.max(0, Math.floor(Number(providerAllocations[pid] ?? 0)));
        if (val === 0) {
          initialExcludedProviders.add(pid);
        } else {
          positiveTotal += val;
        }
      }
      if (positiveTotal <= 0) {
        showStatusMessage(
          'All mailers are set to 0. Set at least one mailer above 0 or click Auto-Fill Safe Split.',
          'error'
        );
        return;
      }
    }

    setIsDispatching(true);
    setLastRunElapsedMs(null);
    setDeliveryPopup(null);
    const runStart = performance.now();

    const initialReceipts: WaveDeliveryReceipt[] = selectedWaves.map((w, idx) => ({
      waveKey: w.waveKey,
      waveLabel: w.label || w.waveKey,
      assignedMailer: useCustomAllocations ? undefined : waveAssignedProviders[idx],
      expectedCount: getWavePendingCount(w) + parsedPersonalMonitors.valid.length,
      status: 'queued',
      sentCount: 0,
      failedCount: 0,
      alreadySentSkipped: 0,
      durationMs: 0,
      providersUsed: [],
      providerCounts: {},
      errors: [],
      monitorDeliveries: [],
      sampleDeliveries: [],
    }));
    setReceipts(initialReceipts);

    let totalSentAll = 0;
    let totalFailedAll = 0;
    let totalDuplicatesSkippedAll = 0;
    let wavesCompleted = 0;
    let hadFailover = false;
    let stoppedForQuota = false;
    let stoppedForD1Quota = false;
    let remainingAllocBudget: MailerSendAllocationMap = useCustomAllocations
      ? { ...providerAllocations }
      : {};
    const aggregateProviderCounts: Partial<Record<EmailProviderId, number>> = {};
    const aggregateMonitorDeliveries: MonitorDeliveryItem[] = [];

    for (let idx = 0; idx < selectedWaves.length; idx++) {
      const wave = selectedWaves[idx];
      const assignedPrimary = useCustomAllocations ? undefined : waveAssignedProviders[idx];
      const waveExpectedSize = getWavePendingCount(wave) + parsedPersonalMonitors.valid.length;
      const waveAllocations = useCustomAllocations
        ? sliceBatchProviderAllocations(
            remainingAllocBudget,
            waveExpectedSize,
            configuredProviders,
            initialExcludedProviders
          )
        : undefined;

      if (stoppedForQuota || stoppedForD1Quota) {
        setReceipts((prev) =>
          prev.map((r, i) =>
            i === idx
              ? {
                  ...r,
                  status: 'failed',
                  message: stoppedForD1Quota
                    ? 'Paused automatically until the daily reset (00:00 UTC).'
                    : 'Paused cleanly because combined 24h daily quota was reached.',
                  dailyQuotaExceeded: stoppedForQuota,
                  d1QuotaExceeded: stoppedForD1Quota,
                }
              : r
          )
        );
        continue;
      }

      setReceipts((prev) =>
        prev.map((r, i) => (i === idx ? { ...r, status: 'sending' } : r))
      );

      const waveStart = performance.now();
      try {
        const res = await authedFetch('/api/admin/newsletter/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: 'broadcast',
            audienceTag: wave.waveKey,
            fromName: REQUIRED_FROM_NAME,
            fromEmail: REQUIRED_FROM_EMAIL,
            replyTo: REQUIRED_REPLY_TO_EMAIL,
            subject: subject.trim(),
            previewText: previewText.trim(),
            bodyText: bodyText.trim(),
            campaignType,
            ctaLabel: ctaLabel.trim(),
            ctaUrl: ctaUrl.trim(),
            providerRoute: 'auto',
            primaryProvider: assignedPrimary,
            providerAllocations: waveAllocations,
            skipAlreadySent,
            maxRecipients: 50,
            monitorEmails: parsedPersonalMonitors.valid,
            excludeFlagged: true,
            delayMs: 200,
          }),
        });
        const elapsed = Math.round(performance.now() - waveStart);
        const parsed = await readApiJson<{
          sentCount?: number;
          failedCount?: number;
          recipientCount?: number;
          alreadySentSkipped?: number;
          skippedAllAlreadySent?: boolean;
          dailyQuotaExceeded?: boolean;
          d1QuotaExceeded?: boolean;
          providersUsed?: EmailProviderId[];
          providerCounts?: Partial<Record<EmailProviderId, number>>;
          errors?: string[];
          monitorDeliveries?: MonitorDeliveryItem[];
          sampleDeliveries?: Array<{ email: string; provider: EmailProviderId; messageId: string }>;
          resendQuota?: ResendQuotaStatus;
          campaign?: NewsletterCampaignRecord | null;
          message?: string;
          error?: string;
        }>(res);

        if (parsed.data.resendQuota) {
          setResendQuota(parsed.data.resendQuota);
        }
        if (parsed.data.campaign) {
          const savedCmp = parsed.data.campaign;
          setCampaigns((prev) => [savedCmp, ...prev.filter((c) => c.id !== savedCmp.id)]);
        }

        if (!parsed.ok) {
          const isD1Quota = Boolean(parsed.data.d1QuotaExceeded) || res.status === 503;
          const isQuota = !isD1Quota && (Boolean(parsed.data.dailyQuotaExceeded) || res.status === 429);
          const errText = parsed.data.error || `HTTP ${res.status} dispatch failure`;
          const lowerErr = errText.toLowerCase();
          if (lowerErr.includes('401')) {
            const matchedProvider = (Object.keys(PROVIDER_LABELS) as EmailProviderId[]).find((pid) =>
              lowerErr.includes(PROVIDER_LABELS[pid].toLowerCase()) || lowerErr.includes(pid)
            );
            if (matchedProvider) {
              setRuntimeAuthFailedProviders((prev) =>
                prev.includes(matchedProvider) ? prev : [...prev, matchedProvider]
              );
            }
          }
          if (isD1Quota) {
            stoppedForD1Quota = true;
            onD1QuotaExceeded?.();
          }
          if (isQuota) stoppedForQuota = true;
          const waveExpected = getWavePendingCount(wave) + parsedPersonalMonitors.valid.length;
          totalFailedAll += waveExpected;
          setReceipts((prev) =>
            prev.map((r, i) =>
              i === idx
                ? {
                    ...r,
                    status: 'failed',
                    failedCount: waveExpected,
                    durationMs: elapsed,
                    dailyQuotaExceeded: isQuota,
                    d1QuotaExceeded: isD1Quota,
                    errors: [errText],
                    message: errText,
                    campaignId: parsed.data.campaign?.id,
                  }
                : r
            )
          );
          continue;
        }

        const dupSkipped = Number(parsed.data.alreadySentSkipped ?? 0);
        totalDuplicatesSkippedAll += dupSkipped;

        if (parsed.data.skippedAllAlreadySent) {
          wavesCompleted += 1;
          setReceipts((prev) =>
            prev.map((r, i) =>
              i === idx
                ? {
                    ...r,
                    status: 'skipped_duplicate',
                    expectedCount: 0,
                    sentCount: 0,
                    failedCount: 0,
                    alreadySentSkipped: dupSkipped,
                    durationMs: elapsed,
                    message: parsed.data.message || `All ${dupSkipped} contacts already sent (0 duplicates).`,
                  }
                : r
            )
          );
          continue;
        }

        const sent = Number(parsed.data.sentCount ?? 0);
        const failed = Number(parsed.data.failedCount ?? 0);
        const expected = Number(parsed.data.recipientCount ?? sent + failed);
        const isQuota = Boolean(parsed.data.dailyQuotaExceeded);
        if (isQuota) stoppedForQuota = true;

        totalSentAll += sent;
        totalFailedAll += failed;
        if (sent > 0) {
          wavesCompleted += 1;
          recordDailyWriteGuardEvent(
            'send',
            `Sent ${wave.label || wave.waveKey} (${sent} emails)`,
            estimateSendWrites(sent)
          );
        }

        const countsObj = parsed.data.providerCounts ?? {};
        if (useCustomAllocations) {
          remainingAllocBudget = deductSentCountsFromBudget(remainingAllocBudget, countsObj);
        }
        for (const [provKey, countVal] of Object.entries(countsObj)) {
          const id = provKey as EmailProviderId;
          aggregateProviderCounts[id] =
            (aggregateProviderCounts[id] ?? 0) + Number(countVal || 0);
        }

        const waveMonitors = Array.isArray(parsed.data.monitorDeliveries)
          ? parsed.data.monitorDeliveries
          : [];
        waveMonitors.forEach((m) => {
          if (m.status === 'sent' && !aggregateMonitorDeliveries.some((x) => x.email === m.email && x.provider === m.provider)) {
            aggregateMonitorDeliveries.push(m);
          }
        });

        const waveErrors = Array.isArray(parsed.data.errors) ? parsed.data.errors : [];
        for (const errLine of waveErrors) {
          const lower = errLine.toLowerCase();
          if (lower.includes('401')) {
            const matchedProvider = (Object.keys(PROVIDER_LABELS) as EmailProviderId[]).find((pid) =>
              lower.includes(PROVIDER_LABELS[pid].toLowerCase()) || lower.includes(pid)
            );
            if (matchedProvider) {
              setRuntimeAuthFailedProviders((prev) =>
                prev.includes(matchedProvider) ? prev : [...prev, matchedProvider]
              );
            }
          }
        }
        if (sent > 0 && failed === 0 && waveErrors.length > 0) {
          hadFailover = true;
        }

        const nextStatus: WaveDeliveryReceipt['status'] =
          sent > 0 && failed === 0 ? 'delivered' : sent > 0 ? 'partial' : 'failed';

        setReceipts((prev) =>
          prev.map((r, i) =>
            i === idx
              ? {
                  ...r,
                  expectedCount: expected,
                  status: nextStatus,
                  sentCount: sent,
                  failedCount: failed,
                  alreadySentSkipped: dupSkipped,
                  durationMs: elapsed,
                  providersUsed: Array.isArray(parsed.data.providersUsed)
                    ? parsed.data.providersUsed
                    : [],
                  providerCounts: countsObj,
                  errors: waveErrors,
                  monitorDeliveries: waveMonitors,
                  sampleDeliveries: Array.isArray(parsed.data.sampleDeliveries)
                    ? parsed.data.sampleDeliveries
                    : [],
                  campaignId: parsed.data.campaign?.id,
                  dailyQuotaExceeded: isQuota,
                  message: parsed.data.message,
                }
              : r
          )
        );
      } catch {
        const elapsed = Math.round(performance.now() - waveStart);
        const waveExpected = getWavePendingCount(wave) + parsedPersonalMonitors.valid.length;
        totalFailedAll += waveExpected;
        setReceipts((prev) =>
          prev.map((r, i) =>
            i === idx
              ? {
                  ...r,
                  status: 'failed',
                  failedCount: waveExpected,
                  durationMs: elapsed,
                  errors: ['Network error while contacting server.'],
                  message: 'Network error while dispatching wave.',
                }
              : r
          )
        );
      }
    }

    const totalElapsed = Math.round(performance.now() - runStart);
    setLastRunElapsedMs(totalElapsed);
    setIsDispatching(false);

    if (totalSentAll > 0) {
      setLastCompletedDispatchToken({
        count: totalSentAll,
        completedAtIso: new Date().toISOString(),
      });
      setConfettiKey((prev) => prev + 1);
      setDeliveryPopup({
        totalSent: totalSentAll,
        totalFailed: totalFailedAll,
        totalDuplicatesSkipped: totalDuplicatesSkippedAll,
        wavesCompleted,
        elapsedMs: totalElapsed,
        providerCounts: aggregateProviderCounts,
        monitorDeliveries: aggregateMonitorDeliveries,
        hadFailover,
      });
    }

    if (totalSentAll > 0 && totalFailedAll === 0) {
      showStatusMessage(
        `Sent! ${totalSentAll.toLocaleString()} emails delivered across ${wavesCompleted} group${
          wavesCompleted === 1 ? '' : 's'
        }${totalDuplicatesSkippedAll > 0 ? ` (${totalDuplicatesSkippedAll} duplicates skipped)` : ''}.`,
        'success'
      );
    } else if (totalSentAll === 0 && totalDuplicatesSkippedAll > 0) {
      showStatusMessage(
        `Everyone in this selection already received this email (${totalDuplicatesSkippedAll} skipped).`,
        'info'
      );
    } else if (totalSentAll > 0) {
      showStatusMessage(
        `${totalSentAll.toLocaleString()} sent, ${totalFailedAll.toLocaleString()} could not be sent${
          stoppedForQuota ? ' (daily allowance reached)' : ''
        }.`,
        'info'
      );
    } else {
      showStatusMessage(
        stoppedForQuota
          ? 'Daily sending allowance reached for now. Remaining emails can be sent after it refreshes.'
          : 'Could not send right now. Please try again in a moment.',
        'error'
      );
    }

    void onRefreshWorkspace();
  };

  const handleRetryReceiptCampaign = async (campaignId: string, waveKey: string) => {
    setRetryingCampaignId(campaignId);
    try {
      const res = await authedFetch(
        `/api/admin/newsletter/campaigns/${encodeURIComponent(campaignId)}/retry-failed`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ providerRoute: 'auto' }),
        }
      );
      const parsed = await readApiJson<{
        sentCount?: number;
        failedCount?: number;
        providerCounts?: Partial<Record<EmailProviderId, number>>;
        providersUsed?: EmailProviderId[];
        resendQuota?: ResendQuotaStatus;
        campaigns?: NewsletterCampaignRecord[];
        message?: string;
        error?: string;
      }>(res);
      if (!parsed.ok) {
        showStatusMessage(parsed.data.error || 'Retry failed.', 'error');
        return;
      }
      if (parsed.data.resendQuota) setResendQuota(parsed.data.resendQuota);
      if (Array.isArray(parsed.data.campaigns)) setCampaigns(parsed.data.campaigns);
      const recovered = Number(parsed.data.sentCount ?? 0);
      const stillFailed = Number(parsed.data.failedCount ?? 0);
      setReceipts((prev) =>
        prev.map((r) => {
          if (r.waveKey !== waveKey) return r;
          const mergedCounts: Partial<Record<EmailProviderId, number>> = { ...r.providerCounts };
          for (const [k, v] of Object.entries(parsed.data.providerCounts ?? {})) {
            const id = k as EmailProviderId;
            mergedCounts[id] = (mergedCounts[id] ?? 0) + Number(v || 0);
          }
          return {
            ...r,
            sentCount: r.sentCount + recovered,
            failedCount: stillFailed,
            status: stillFailed === 0 ? 'delivered' : 'partial',
            providerCounts: mergedCounts,
            message: parsed.data.message || r.message,
          };
        })
      );
      showStatusMessage(parsed.data.message || `Recovered ${recovered} failed emails.`, 'success');
    } catch {
      showStatusMessage('Network error retrying failed recipients.', 'error');
    } finally {
      setRetryingCampaignId(null);
    }
  };

  const formatProviderBreakdown = (counts: Partial<Record<EmailProviderId, number>>) => {
    const entries = (Object.entries(counts) as Array<[EmailProviderId, number]>).filter(
      ([, count]) => Number(count) > 0
    );
    if (entries.length === 0) return 'No mailer accepted';
    return entries.map(([id, count]) => `${PROVIDER_LABELS[id]}: ${count}`).join(' · ');
  };

  const totalReceiptsSent = receipts.reduce((sum, r) => sum + r.sentCount, 0);
  const totalReceiptsFailed = receipts.reduce((sum, r) => sum + r.failedCount, 0);
  const totalReceiptsDuplicatesSkipped = receipts.reduce(
    (sum, r) => sum + r.alreadySentSkipped,
    0
  );

  return (
    <div className="space-y-5">
      {/* Top Friendly Header (No mailer limits or developer jargon) */}
      <section className="rounded-2xl bg-white dark:bg-[#0F1623] border border-[#E5E7EB] dark:border-slate-800 p-4 sm:p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-xl bg-[#EBF4FF] dark:bg-blue-950/60 flex items-center justify-center shrink-0">
              <Send className="w-5 h-5 text-[#2563EB] dark:text-blue-400" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-bold text-[#111827] dark:text-white tracking-tight">
                Email Sender
              </h2>
              <p className="text-xs sm:text-[13px] text-[#6B7280] dark:text-slate-400">
                Pick a message, choose your groups, and send. Everyone only receives it once.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <div className="text-xs text-[#6B7280] dark:text-slate-400 tabular-nums">
              <strong className="text-[#111827] dark:text-white">
                {activeSubscriberCount.toLocaleString()}
              </strong>{' '}
              contacts
              {emailWaves.length > 0 && (
                <>
                  <span className="mx-1.5" aria-hidden="true">
                    ·
                  </span>
                  <strong className="text-[#111827] dark:text-white">
                    {emailWaves.length.toLocaleString()}
                  </strong>{' '}
                  groups
                </>
              )}
            </div>

            {!senderOnlyMode && (
              <button
                type="button"
                onClick={handleCheckProviderKeys}
                disabled={checkingKeys}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-xl border border-[#E5E7EB] dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-[#F8FAFC] dark:hover:bg-slate-800 text-xs font-semibold text-[#111827] dark:text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
              >
                {checkingKeys ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2563EB]" />
                ) : (
                  <KeyRound className="w-3.5 h-3.5 text-[#2563EB] dark:text-blue-400" />
                )}
                <span>{checkingKeys ? 'Checking…' : 'Check Email Accounts'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Inline Account Check Result (Admin Tools only) */}
        {!senderOnlyMode && showKeyDetails && providerChecks && (
          <div className="mt-4 pt-4 border-t border-[#E5E7EB] dark:border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#111827] dark:text-white">
                Connected Email Accounts
              </span>
              <button
                type="button"
                onClick={() => setShowKeyDetails(false)}
                className="text-xs font-medium text-[#6B7280] hover:text-[#111827] dark:text-slate-400 dark:hover:text-white cursor-pointer"
              >
                Hide
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
              {providerChecks.map((item) => (
                <div
                  key={item.id}
                  className={`rounded-xl border p-3 text-xs space-y-1 ${
                    !item.configured
                      ? 'border-[#E5E7EB] dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-900/50'
                      : item.ok
                      ? 'border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/60 dark:bg-emerald-950/30'
                      : 'border-amber-200 dark:border-amber-900/70 bg-amber-50/70 dark:bg-amber-950/30'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[#111827] dark:text-white">{item.label}</span>
                    <span
                      className={`font-semibold ${
                        !item.configured
                          ? 'text-[#6B7280] dark:text-slate-400'
                          : item.ok
                          ? 'text-[#16A34A] dark:text-emerald-400'
                          : 'text-[#D97706] dark:text-amber-400'
                      }`}
                    >
                      {item.summary}
                    </span>
                  </div>
                  <p className="text-[11.5px] text-[#4B5563] dark:text-slate-300 leading-relaxed">
                    {item.detail}
                  </p>
                  {item.configured && (
                    <div className="pt-1.5 space-y-1.5">
                      <button
                        type="button"
                        onClick={() => void handleSendDirectProviderTest(item.id)}
                        disabled={testingProviderId !== null}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[34px] px-2.5 rounded-lg border border-[#D1D5DB] dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-[#F8FAFC] dark:hover:bg-slate-800 disabled:opacity-50 text-[11px] font-semibold text-[#111827] dark:text-slate-200 cursor-pointer w-full"
                      >
                        {testingProviderId === item.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Send className="w-3 h-3 text-[#2563EB]" />
                        )}
                        <span>
                          {testingProviderId === item.id
                            ? `Testing ${item.label}…`
                            : `Send Live ${item.label} Test`}
                        </span>
                      </button>
                      {providerLiveTests[item.id] && (
                        <div
                          className={`text-[11px] font-medium leading-snug ${
                            providerLiveTests[item.id]?.ok
                              ? 'text-[#15803D] dark:text-emerald-400'
                              : 'text-[#DC2626] dark:text-red-400'
                          }`}
                        >
                          {providerLiveTests[item.id]?.text}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 150-Email Set Pacing Timer & Ready Alert */}
      <SetPacingReminderCard
        lastCompletedDispatchToken={lastCompletedDispatchToken}
        soundEnabled={soundEnabled}
        onStartNextSet={() => {
          handleSelectNextWaves(3);
          setReceipts([]);
          setStep(2);
        }}
        showStatusMessage={showStatusMessage}
      />

      {/* Clean 3-Step Navigation Bar */}
      <nav aria-label="Quick send steps" className="grid grid-cols-3 gap-2 sm:gap-3">
        {[
          {
            num: 1 as QuickStep,
            title: '1. Message',
            sub:
              parsedPersonalMonitors.valid.length > 0
                ? `${selectedTemplate.label} · +${parsedPersonalMonitors.valid.length} copy`
                : selectedTemplate.label,
          },
          {
            num: 2 as QuickStep,
            title: '2. Groups',
            sub:
              selectedWaves.length > 0
                ? `${selectedWaves.length} selected · ${totalSelectedSubscribersOnly} emails`
                : 'Pick your groups',
          },
          {
            num: 3 as QuickStep,
            title: '3. Send',
            sub:
              receipts.length > 0
                ? `${totalReceiptsSent} sent`
                : 'Review & send',
          },
        ].map((item) => {
          const active = step === item.num;
          const completed =
            (item.num === 1 && step > 1) ||
            (item.num === 2 && step > 2 && selectedWaves.length > 0);
          return (
            <button
              key={item.num}
              type="button"
              onClick={() => !isDispatching && setStep(item.num)}
              className={`min-h-[56px] rounded-2xl border px-3 sm:px-4 py-2.5 text-left transition-colors cursor-pointer ${
                active
                  ? 'border-[#2563EB] bg-white dark:bg-[#0F1623] ring-1 ring-[#2563EB]/20'
                  : 'border-[#E5E7EB] dark:border-slate-800 bg-white/80 dark:bg-[#0F1623]/70 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center gap-1.5">
                {completed && (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A] dark:text-emerald-400 shrink-0" />
                )}
                <span
                  className={`text-xs sm:text-[13px] font-bold truncate ${
                    active
                      ? 'text-[#2563EB] dark:text-blue-400'
                      : 'text-[#111827] dark:text-slate-100'
                  }`}
                >
                  {item.title}
                </span>
              </div>
              <div className="text-[11px] text-[#6B7280] dark:text-slate-400 truncate mt-0.5 tabular-nums">
                {item.sub}
              </div>
            </button>
          );
        })}
      </nav>

      {/* ==================================================================== */}
      {/* STEP 1: CHOOSE TEMPLATE + PERSONAL INBOX MONITORS                    */}
      {/* ==================================================================== */}
      {step === 1 && (
        <section className="rounded-2xl bg-white dark:bg-[#0F1623] border border-[#E5E7EB] dark:border-slate-800 p-4 sm:p-6 space-y-5">
          <div>
            <h3 className="text-base font-bold text-[#111827] dark:text-white">
              1. Choose Your Message
            </h3>
            <p className="text-xs sm:text-[13px] text-[#6B7280] dark:text-slate-400 mt-0.5">
              Tap a ready-made email below. You can change the text or button link anytime.
            </p>
          </div>

          {/* 2-Column Clean Pastel Icon Square Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {EMAIL_COMPOSER_TEMPLATES.map((tpl) => {
              const visual = TEMPLATE_VISUALS[tpl.id] ?? {
                icon: FileText,
                tileBg: 'bg-slate-100 dark:bg-slate-800',
                iconColor: 'text-slate-700 dark:text-slate-300',
              };
              const Icon = visual.icon;
              const isSelected = selectedTemplateId === tpl.id;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => handleSelectTemplate(tpl.id)}
                  className={`flex items-start gap-3.5 p-3.5 sm:p-4 rounded-2xl border text-left transition-all cursor-pointer min-h-[76px] ${
                    isSelected
                      ? 'border-[#2563EB] bg-[#F8FBFF] dark:bg-blue-950/25 ring-1 ring-[#2563EB]/20'
                      : 'border-[#E5E7EB] dark:border-slate-800 bg-white dark:bg-[#0F1623] hover:bg-[#F8FAFC] dark:hover:bg-slate-900/60'
                  }`}
                >
                  <div
                    className={`w-11 h-11 rounded-xl ${visual.tileBg} flex items-center justify-center shrink-0`}
                  >
                    <Icon className={`w-5 h-5 ${visual.iconColor}`} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-[#111827] dark:text-white leading-snug">
                        {tpl.label}
                      </span>
                      {isSelected && (
                        <CheckCircle2 className="w-4 h-4 text-[#2563EB] dark:text-blue-400 shrink-0" />
                      )}
                    </div>
                    <p className="text-xs text-[#6B7280] dark:text-slate-400 mt-0.5 line-clamp-2 leading-relaxed">
                      {tpl.description}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Personal Inbox Monitor (1-3 Personal Emails Included Automatically in Every Live Wave) */}
          <div className="rounded-2xl border border-emerald-200/80 dark:border-emerald-900/60 bg-[#F4FBF7] dark:bg-emerald-950/20 p-4 space-y-2.5">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#EAFBF2] dark:bg-emerald-950/70 flex items-center justify-center shrink-0">
                <Eye className="w-5 h-5 text-[#16A34A] dark:text-emerald-400" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-bold text-[#111827] dark:text-white">
                  Send a Copy to Your Own Inbox
                </div>
                <p className="text-xs text-[#4B5563] dark:text-slate-300 leading-relaxed mt-0.5">
                  Add up to 3 of your own email addresses (like Gmail, Yahoo, or Outlook). A copy is
                  sent to you with each group so you can check how it looks and test the link.
                </p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                type="text"
                value={personalMonitorInput}
                onChange={(e) => setPersonalMonitorInput(e.target.value)}
                placeholder="e.g. you@gmail.com, second@yahoo.com, third@outlook.com"
                className="flex-1 min-h-[44px] px-3.5 rounded-xl border border-[#D1D5DB] dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-[#111827] dark:text-white placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#16A34A]"
              />
              <button
                type="button"
                onClick={handleSendOptionalStandaloneTest}
                disabled={sendingStandaloneTest || parsedPersonalMonitors.valid.length === 0}
                title="Send a quick test copy to your inbox"
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl border border-[#D1D5DB] dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-[#F8FAFC] dark:hover:bg-slate-800 disabled:opacity-45 text-xs font-semibold text-[#374151] dark:text-slate-200 cursor-pointer whitespace-nowrap"
              >
                {sendingStandaloneTest ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Mail className="w-3.5 h-3.5 text-[#16A34A]" />
                )}
                <span>{sendingStandaloneTest ? 'Sending…' : 'Send Test Copy'}</span>
              </button>
            </div>

            {parsedPersonalMonitors.invalid.length > 0 ? (
              <p className="text-xs font-medium text-[#DC2626] dark:text-red-400">
                Check email format: {parsedPersonalMonitors.invalid[0]}
              </p>
            ) : parsedPersonalMonitors.valid.length > 0 ? (
              <p className="text-xs font-medium text-[#15803D] dark:text-emerald-400">
                Saved ({parsedPersonalMonitors.valid.length}/3):{' '}
                {parsedPersonalMonitors.valid.join(', ')} — a copy goes to you with every group.
              </p>
            ) : (
              <p className="text-[11.5px] text-[#6B7280] dark:text-slate-400">
                Optional — leave blank if you don’t need a copy sent to yourself.
              </p>
            )}
          </div>

          {/* Clean Subject Preview + Optional Edit Toggle */}
          <div className="border-t border-[#E5E7EB] dark:border-slate-800 pt-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold text-[#6B7280] dark:text-slate-400">
                  Selected Subject Line
                </div>
                <div className="text-sm font-semibold text-[#111827] dark:text-white truncate">
                  {subject}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowMessageEditor((v) => !v)}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-xl border border-[#E5E7EB] dark:border-slate-700 text-xs font-semibold text-[#374151] dark:text-slate-200 hover:bg-[#F8FAFC] dark:hover:bg-slate-800 cursor-pointer self-start sm:self-auto whitespace-nowrap"
              >
                {showMessageEditor ? (
                  <>
                    <ChevronUp className="w-4 h-4" />
                    <span>Hide Editor</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="w-4 h-4" />
                    <span>Edit Message or Button Link</span>
                  </>
                )}
              </button>
            </div>

            {showMessageEditor && (
              <div className="space-y-3 pt-2">
                <div>
                  <label className="block text-xs font-semibold text-[#374151] dark:text-slate-300 mb-1">
                    Subject Line
                  </label>
                  <input
                    type="text"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#D1D5DB] dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-[#111827] dark:text-white focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#374151] dark:text-slate-300 mb-1">
                    Message
                  </label>
                  <textarea
                    rows={6}
                    value={bodyText}
                    onChange={(e) => setBodyText(e.target.value)}
                    className="w-full p-3.5 rounded-xl border border-[#D1D5DB] dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-[#111827] dark:text-white focus:outline-none focus:border-[#2563EB] leading-relaxed"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[#374151] dark:text-slate-300 mb-1">
                      Button Text
                    </label>
                    <input
                      type="text"
                      value={ctaLabel}
                      onChange={(e) => setCtaLabel(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#D1D5DB] dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-[#111827] dark:text-white focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#374151] dark:text-slate-300 mb-1">
                      Button Link (swap anytime)
                    </label>
                    <input
                      type="url"
                      value={ctaUrl}
                      onChange={(e) => setCtaUrl(e.target.value)}
                      placeholder="https://..."
                      className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#D1D5DB] dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-[#111827] dark:text-white focus:outline-none focus:border-[#2563EB]"
                    />
                    <p className="text-[11px] text-[#6B7280] dark:text-slate-400 mt-1">
                      Keep your portal link to track visits here, or paste any other link.
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="pt-2 flex items-center justify-end">
            <button
              type="button"
              onClick={() => {
                if (parsedPersonalMonitors.invalid.length > 0) {
                  showStatusMessage(
                    `Please fix invalid email: ${parsedPersonalMonitors.invalid[0]}`,
                    'error'
                  );
                  return;
                }
                if (selectedWaveKeys.length === 0 && emailWaves.length > 0) {
                  handleSelectNextWaves(3);
                }
                setStep(2);
              }}
              className="inline-flex items-center justify-center gap-2 min-h-[48px] px-6 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-bold transition-colors cursor-pointer w-full sm:w-auto"
            >
              <span>Next: Choose Groups</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </section>
      )}

      {/* ==================================================================== */}
      {/* STEP 2: CHOOSE WAVES (50/WAVE · ROTATE MAILERS · ZERO DUPLICATES)    */}
      {/* ==================================================================== */}
      {step === 2 && (
        <section className="rounded-2xl bg-white dark:bg-[#0F1623] border border-[#E5E7EB] dark:border-slate-800 p-4 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-[#111827] dark:text-white">
                2. Choose Groups to Send
              </h3>
              <p className="text-xs sm:text-[13px] text-[#6B7280] dark:text-slate-400 mt-0.5">
                Pick 1 to {MAX_CONSECUTIVE_WAVES} groups. Anyone already emailed is skipped
                automatically.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {emailWaves.length === 0 && activeSubscriberCount > 0 && (
                <button
                  type="button"
                  onClick={handleSplitInto50PerWave}
                  disabled={splittingWaves}
                  className="inline-flex items-center gap-1.5 min-h-[42px] px-3.5 rounded-xl bg-[#EAFBF2] dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-[#15803D] dark:text-emerald-300 hover:bg-emerald-100/70 dark:hover:bg-emerald-900/50 disabled:opacity-50 text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  {splittingWaves ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Wand2 className="w-3.5 h-3.5" />
                  )}
                  <span>{splittingWaves ? 'Splitting…' : 'Split List into Groups'}</span>
                </button>
              )}

              {emailWaves.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleSelectNextWaves(3)}
                  className="inline-flex items-center gap-1.5 min-h-[42px] px-3.5 rounded-xl border border-[#E5E7EB] dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-[#F8FAFC] dark:hover:bg-slate-800 text-xs font-semibold text-[#111827] dark:text-slate-200 cursor-pointer whitespace-nowrap"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[#2563EB]" />
                  <span>Pick Next 3</span>
                </button>
              )}

              {selectedWaveKeys.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedWaveKeys([])}
                  className="inline-flex items-center min-h-[42px] px-3 rounded-xl text-xs font-semibold text-[#6B7280] hover:text-[#111827] dark:text-slate-400 dark:hover:text-white cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {!senderOnlyMode && hasOversizedLegacyWaves && !confirmResplit && (
            <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
              <span>
                Some older groups contain more than 50 contacts. Sends are still safely capped at{' '}
                <strong>50 emails per group</strong>.
              </span>
              <button
                type="button"
                onClick={handleSplitInto50PerWave}
                className="px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 font-semibold cursor-pointer hover:bg-amber-100/70 dark:hover:bg-amber-900/40 whitespace-nowrap"
              >
                Re-group evenly
              </button>
            </div>
          )}

          {confirmResplit && (
            <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div>
                  Re-organize all {activeSubscriberCount.toLocaleString()} contacts into clean groups
                  while keeping everyone’s sent status?
                </div>
                <div className="text-[11px] opacity-90">
                  Tip: Only re-group once after adding new contacts—repeating this often uses extra daily capacity.
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSplitInto50PerWave}
                  className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold cursor-pointer"
                >
                  Yes, Re-group
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmResplit(false)}
                  className="px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 font-semibold cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Mailer Rotation & Duplicate Isolation Controls (hidden in Simple Sender Mode — defaults stay locked to safe auto-rotation & zero duplicates) */}
          {!senderOnlyMode && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 rounded-2xl border border-[#E5E7EB] dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-900/50 p-3.5">
              <div className="space-y-2">
                <div className="text-xs font-bold text-[#111827] dark:text-white">
                  Mailer Assignment per Wave
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setRoutingMode('rotate_per_wave')}
                    className={`min-h-[42px] px-3 py-2 rounded-xl border text-left text-xs font-semibold transition-colors cursor-pointer ${
                      routingMode === 'rotate_per_wave'
                        ? 'border-[#2563EB] bg-white dark:bg-slate-900 text-[#2563EB] dark:text-blue-400'
                        : 'border-[#E5E7EB] dark:border-slate-800 bg-transparent text-[#4B5563] dark:text-slate-300'
                    }`}
                  >
                    <div>Rotate Mailers</div>
                    <div className="text-[10.5px] font-normal opacity-80">
                      1 active mailer per wave
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRoutingMode('balanced_all')}
                    className={`min-h-[42px] px-3 py-2 rounded-xl border text-left text-xs font-semibold transition-colors cursor-pointer ${
                      routingMode === 'balanced_all'
                        ? 'border-[#2563EB] bg-white dark:bg-slate-900 text-[#2563EB] dark:text-blue-400'
                        : 'border-[#E5E7EB] dark:border-slate-800 bg-transparent text-[#4B5563] dark:text-slate-300'
                    }`}
                  >
                    <div>Balanced Mix</div>
                    <div className="text-[10.5px] font-normal opacity-80">
                      Split across {configuredProviders.length || 7} mailers
                    </div>
                  </button>
                </div>
              </div>

              <div className="flex items-center">
                <label className="flex items-start gap-3 cursor-pointer p-2 rounded-xl hover:bg-white/80 dark:hover:bg-slate-900/80 w-full">
                  <input
                    type="checkbox"
                    checked={skipAlreadySent}
                    onChange={(e) => setSkipAlreadySent(e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded accent-[#16A34A] cursor-pointer shrink-0"
                  />
                  <div className="space-y-0.5">
                    <div className="text-xs font-bold text-[#111827] dark:text-white">
                      Isolate already-sent contacts (Zero Duplicates)
                    </div>
                    <p className="text-[11.5px] text-[#6B7280] dark:text-slate-400 leading-snug">
                      Automatically skips anyone already emailed in previous waves so no person gets
                      the email twice.
                    </p>
                  </div>
                </label>
              </div>
            </div>
          )}

          {/* Waves Selection Grid */}
          {emailWaves.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#D1D5DB] dark:border-slate-700 p-8 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-[#EBF4FF] dark:bg-blue-950/60 flex items-center justify-center mx-auto">
                <Layers className="w-6 h-6 text-[#2563EB] dark:text-blue-400" />
              </div>
              <div className="space-y-1">
                <div className="text-sm font-bold text-[#111827] dark:text-white">
                  {activeSubscriberCount > 0
                    ? 'Ready to organize your contacts'
                    : 'No contacts added yet'}
                </div>
                <p className="text-xs text-[#6B7280] dark:text-slate-400 max-w-md mx-auto">
                  {activeSubscriberCount > 0
                    ? `You have ${activeSubscriberCount.toLocaleString()} contacts loaded. Tap the button below once and your groups will be created automatically.`
                    : senderOnlyMode
                    ? 'Once your contact list is uploaded in Admin Tools, your groups will appear here.'
                    : 'Upload your contact list first, then split it into ready-to-send groups.'}
                </p>
              </div>
              {activeSubscriberCount > 0 ? (
                <button
                  type="button"
                  onClick={handleSplitInto50PerWave}
                  disabled={splittingWaves}
                  className="inline-flex items-center gap-1.5 min-h-[44px] px-5 rounded-xl bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                >
                  {splittingWaves ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Wand2 className="w-4 h-4" />
                  )}
                  <span>{splittingWaves ? 'Organizing…' : 'Split List into Groups'}</span>
                </button>
              ) : (
                !senderOnlyMode && (
                  <button
                    type="button"
                    onClick={() => onOpenSection('audience')}
                    className="inline-flex items-center gap-1.5 min-h-[44px] px-5 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-bold cursor-pointer"
                  >
                    <Users className="w-4 h-4" />
                    <span>Upload Contact List</span>
                  </button>
                )
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-[420px] overflow-y-auto pr-1">
              {emailWaves.map((wave) => {
                const isSelected = selectedWaveKeys.includes(wave.waveKey);
                const selectIndex = selectedWaveKeys.indexOf(wave.waveKey);
                const assignedMailer =
                  isSelected && routingMode === 'rotate_per_wave'
                    ? waveAssignedProviders[selectIndex]
                    : undefined;
                const activeCount = wave.activeCount || 0;
                const sentCount = wave.sentCount || 0;
                const unsentCount = Math.max(0, activeCount - sentCount);
                const fullySentIsolated = skipAlreadySent && activeCount > 0 && unsentCount === 0;
                const displayCount = Math.min(50, skipAlreadySent ? unsentCount : activeCount);

                return (
                  <button
                    key={wave.waveKey}
                    type="button"
                    disabled={activeCount === 0 || fullySentIsolated}
                    onClick={() => toggleWaveKey(wave.waveKey)}
                    className={`flex items-center gap-3 p-3.5 rounded-2xl border text-left transition-all cursor-pointer min-h-[72px] disabled:opacity-55 disabled:cursor-not-allowed ${
                      isSelected
                        ? 'border-[#2563EB] bg-[#F8FBFF] dark:bg-blue-950/30 ring-1 ring-[#2563EB]/20'
                        : 'border-[#E5E7EB] dark:border-slate-800 bg-white dark:bg-[#0F1623] hover:bg-[#F8FAFC] dark:hover:bg-slate-900/60'
                    }`}
                  >
                    <div
                      className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 border ${
                        isSelected
                          ? 'bg-[#2563EB] border-[#2563EB] text-white'
                          : fullySentIsolated
                          ? 'bg-[#EAFBF2] dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-800 text-[#16A34A]'
                          : 'bg-[#F8FAFC] dark:bg-slate-900 border-[#D1D5DB] dark:border-slate-700 text-transparent'
                      }`}
                    >
                      {isSelected ? selectIndex + 1 : <Check className="w-3.5 h-3.5" />}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-bold text-[#111827] dark:text-white truncate">
                          {wave.label || wave.waveKey}
                        </span>
                        <span className="text-xs font-mono font-bold text-[#111827] dark:text-slate-200 tabular-nums shrink-0">
                          {displayCount.toLocaleString()}
                        </span>
                      </div>
                      <div className="text-[11.5px] text-[#6B7280] dark:text-slate-400 truncate mt-0.5 tabular-nums">
                        {!senderOnlyMode && assignedMailer ? (
                          <span className="text-[#2563EB] dark:text-blue-400 font-semibold">
                            {PROVIDER_LABELS[assignedMailer]}
                          </span>
                        ) : fullySentIsolated ? (
                          <span className="text-[#16A34A] dark:text-emerald-400 font-medium">
                            Already sent
                          </span>
                        ) : sentCount > 0 ? (
                          <span>{unsentCount} left to send</span>
                        ) : (
                          'Ready to send'
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Selection Footer */}
          <div className="pt-3 border-t border-[#E5E7EB] dark:border-slate-800 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl border border-[#E5E7EB] dark:border-slate-700 text-xs font-semibold text-[#374151] dark:text-slate-200 hover:bg-[#F8FAFC] dark:hover:bg-slate-800 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back to Message</span>
            </button>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <div className="text-xs text-[#4B5563] dark:text-slate-300 text-center sm:text-right tabular-nums">
                Selected:{' '}
                <strong className="text-[#111827] dark:text-white">
                  {selectedWaves.length} group{selectedWaves.length === 1 ? '' : 's'} (
                  {totalSelectedSubscribersOnly.toLocaleString()} emails
                  {parsedPersonalMonitors.valid.length > 0
                    ? ` + ${parsedPersonalMonitors.valid.length} copy`
                    : ''}
                  )
                </strong>
              </div>
              <button
                type="button"
                disabled={selectedWaves.length === 0}
                onClick={() => {
                  setReceipts([]);
                  setStep(3);
                }}
                className="inline-flex items-center justify-center gap-2 min-h-[48px] px-6 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-white text-sm font-bold transition-colors cursor-pointer"
              >
                <span>Next: Review &amp; Send</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </section>
      )}

      {/* ==================================================================== */}
      {/* STEP 3: REVIEW, FAST SEND & LIVE DELIVERY CONFIRMATION RECEIPTS      */}
      {/* ==================================================================== */}
      {step === 3 && (
        <div className="space-y-4">
          <section className="rounded-2xl bg-white dark:bg-[#0F1623] border border-[#E5E7EB] dark:border-slate-800 p-4 sm:p-6 space-y-5">
            <div>
              <h3 className="text-base font-bold text-[#111827] dark:text-white">
                3. Review &amp; Send
              </h3>
              <p className="text-xs sm:text-[13px] text-[#6B7280] dark:text-slate-400 mt-0.5">
                Check your message and groups below, then press Send.
              </p>
            </div>

            {/* Clean Hairline Summary Rows */}
            <div className="divide-y divide-[#E5E7EB] dark:divide-slate-800 border-y border-[#E5E7EB] dark:border-slate-800 text-sm">
              <div className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                <span className="text-xs font-medium text-[#6B7280] dark:text-slate-400">
                  Message
                </span>
                <span className="font-semibold text-[#111827] dark:text-white sm:text-right truncate max-w-xl">
                  {selectedTemplate.label} — “{subject}”
                </span>
              </div>

              <div className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                <span className="text-xs font-medium text-[#6B7280] dark:text-slate-400">
                  Groups ({selectedWaves.length})
                </span>
                <span className="font-semibold text-[#111827] dark:text-white sm:text-right tabular-nums">
                  {selectedWaves
                    .map((w, i) => {
                      const prov = waveAssignedProviders[i];
                      const cnt = getWavePendingCount(w);
                      return `${w.label || w.waveKey} (${cnt})${
                        !senderOnlyMode && prov ? ` → ${PROVIDER_LABELS[prov]}` : ''
                      }`;
                    })
                    .join(' · ')}
                </span>
              </div>

              <div className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                <span className="text-xs font-medium text-[#6B7280] dark:text-slate-400">
                  Duplicate Safety
                </span>
                <span className="text-xs sm:text-sm font-semibold text-[#16A34A] dark:text-emerald-400 sm:text-right">
                  {skipAlreadySent
                    ? 'On — no one gets the same email twice'
                    : 'Off — sends to everyone in these groups'}
                </span>
              </div>

              <div className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                <span className="text-xs font-medium text-[#6B7280] dark:text-slate-400">
                  Your Inbox Copy
                </span>
                <span className="text-xs sm:text-sm font-medium text-[#111827] dark:text-slate-200 sm:text-right">
                  {parsedPersonalMonitors.valid.length > 0
                    ? parsedPersonalMonitors.valid.join(', ')
                    : 'None added (optional)'}
                </span>
              </div>
            </div>

            {/* Friendly Pause Notice only when actually exhausted */}
            {(usableQuotaBreakdown.allUsableExhausted || quotaSummary.severity === 'exhausted') && (
              <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/35 p-3.5 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-bold">Sending paused until tomorrow</div>
                  <p className="leading-relaxed">
                    Today’s sending allowance has been reached. You can continue sending the rest of
                    your groups once it refreshes.
                  </p>
                </div>
              </div>
            )}

            {/* Admin-Only Per-Mailer Send Count Controls (completely hidden from client) */}
            {!senderOnlyMode && configuredProviders.length > 0 && (
              <PerMailerAllocationCard
                configuredProviders={configuredProviders}
                quotaStatus={resendQuota}
                mailerPolicy={mailerPolicy}
                providerChecks={providerChecks}
                blockedProviderIds={blockedProviderIds}
                totalRecipients={totalSelectedContacts}
                enabled={customAllocEnabled}
                onToggleEnabled={(next) => setCustomAllocEnabled(next)}
                allocations={providerAllocations}
                onChangeAllocations={(next) => {
                  setAllocManuallyEdited(true);
                  setProviderAllocations(next);
                }}
                onOpenMailerControls={() => onOpenSection('deliverability')}
                disabled={isDispatching}
              />
            )}

            {/* Action Buttons */}
            <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-1">
              <button
                type="button"
                disabled={isDispatching}
                onClick={() => setStep(2)}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl border border-[#E5E7EB] dark:border-slate-700 text-xs font-semibold text-[#374151] dark:text-slate-200 hover:bg-[#F8FAFC] dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Change Groups</span>
              </button>

              <button
                type="button"
                disabled={isDispatching || selectedWaves.length === 0 || !resendConfigured}
                onClick={handleLaunchConsecutiveWaves}
                className="inline-flex items-center justify-center gap-2 min-h-[48px] px-7 rounded-xl bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-50 text-white text-sm font-bold shadow-xs transition-colors cursor-pointer"
              >
                {isDispatching ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Sending…</span>
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    <span>
                      Send {selectedWaves.length} Group{selectedWaves.length === 1 ? '' : 's'} Now (
                      {totalSelectedSubscribersOnly.toLocaleString()}
                      {parsedPersonalMonitors.valid.length > 0
                        ? ` + ${parsedPersonalMonitors.valid.length} copy`
                        : ''}
                      )
                    </span>
                  </>
                )}
              </button>
            </div>
          </section>

          {/* ================================================================ */}
          {/* LIVE DELIVERY CONFIRMATION RECEIPTS                              */}
          {/* ================================================================ */}
          {receipts.length > 0 && (
            <section className="rounded-2xl bg-white dark:bg-[#0F1623] border border-[#E5E7EB] dark:border-slate-800 p-4 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#E5E7EB] dark:border-slate-800">
                <div>
                  <h4 className="text-sm sm:text-base font-bold text-[#111827] dark:text-white">
                    Sending Summary
                  </h4>
                  <p className="text-xs text-[#6B7280] dark:text-slate-400 tabular-nums">
                    {isDispatching
                      ? 'Sending your groups now…'
                      : (() => {
                          const failedWaves = receipts.filter((r) => r.status === 'failed').length;
                          return `Done: ${totalReceiptsSent.toLocaleString()} sent${
                            totalReceiptsDuplicatesSkipped > 0
                              ? ` · ${totalReceiptsDuplicatesSkipped} skipped`
                              : ''
                          }${
                            totalReceiptsFailed > 0
                              ? ` · ${totalReceiptsFailed.toLocaleString()} not sent`
                              : failedWaves > 0
                              ? ` · ${failedWaves} group${failedWaves === 1 ? '' : 's'} not sent`
                              : ''
                          }`;
                        })()}
                  </p>
                </div>

                {!isDispatching && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        handleSelectNextWaves(3);
                        setReceipts([]);
                        setStep(2);
                      }}
                      className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Pick Next 3</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenSection('history')}
                      className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-xl border border-[#E5E7EB] dark:border-slate-700 text-xs font-semibold text-[#111827] dark:text-slate-200 hover:bg-[#F8FAFC] dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                    >
                      <span>View History</span>
                    </button>
                  </div>
                )}
              </div>

              {(() => {
                const totalExpectedAll = receipts.reduce(
                  (sum, r) => sum + Math.max(0, r.expectedCount),
                  0
                );
                const settledWaveCount = receipts.filter(
                  (r) => r.status !== 'queued' && r.status !== 'sending'
                ).length;
                const activeWaveIndex = receipts.findIndex((r) => r.status === 'sending');
                const progressUnits = receipts.reduce((sum, r) => {
                  const expected = Math.max(0, r.expectedCount);
                  if (r.status === 'queued') return sum;
                  if (r.status === 'sending') return sum + Math.max(1, Math.round(expected * 0.45));
                  return sum + expected;
                }, 0);
                const overallPct =
                  !isDispatching && settledWaveCount === receipts.length
                    ? 100
                    : totalExpectedAll > 0
                    ? Math.min(98, Math.round((progressUnits / totalExpectedAll) * 100))
                    : 0;
                const failedUnits = receipts.reduce((sum, r) => {
                  if (r.status === 'failed') return sum + Math.max(0, r.expectedCount);
                  return sum + Math.max(0, r.failedCount);
                }, 0);
                const failedPct =
                  totalExpectedAll > 0
                    ? Math.min(100, Math.round((failedUnits / totalExpectedAll) * 100))
                    : 0;
                const successFillPct = Math.max(0, overallPct - (isDispatching ? 0 : failedPct));
                const allFailed = !isDispatching && totalReceiptsSent === 0 && failedUnits > 0;
                const showActivePulse = isDispatching;
                const showCompleteGlow = !isDispatching && totalReceiptsSent > 0;
                const activeGroupNumber =
                  activeWaveIndex >= 0
                    ? activeWaveIndex + 1
                    : Math.min(receipts.length, settledWaveCount + 1);

                return (
                  <div
                    className={`rounded-xl border p-3 sm:p-3.5 space-y-2.5 transition-colors duration-300 ${
                      showActivePulse
                        ? 'bg-gradient-to-r from-[#EFF6FF] via-white to-[#F0F9FF] dark:from-blue-950/45 dark:via-[#0F1623] dark:to-sky-950/35 border-[#BFDBFE] dark:border-blue-800/70 wave-card-active-sky'
                        : allFailed
                        ? 'bg-red-50/75 dark:bg-red-950/30 border-red-200 dark:border-red-900/70'
                        : 'bg-[#F0FDF4] dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800/70 wave-card-active-emerald'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span
                        className={`inline-flex items-center gap-2.5 font-bold ${
                          showActivePulse
                            ? 'text-[#1D4ED8] dark:text-sky-300'
                            : allFailed
                            ? 'text-[#DC2626] dark:text-red-300'
                            : 'text-[#15803D] dark:text-emerald-300'
                        }`}
                      >
                        {showActivePulse ? (
                          <span
                            className="relative flex h-2.5 w-2.5 shrink-0 items-center justify-center"
                            aria-hidden="true"
                          >
                            <span className="wave-beacon-ring absolute inset-0 rounded-full bg-[#2563EB] dark:bg-sky-400" />
                            <span className="wave-beacon-ring-delayed absolute inset-0 rounded-full bg-[#0EA5E9] dark:bg-sky-300" />
                            <span className="wave-beacon-core relative inline-flex h-2 w-2 rounded-full bg-[#2563EB] dark:bg-sky-400" />
                          </span>
                        ) : allFailed ? (
                          <XCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                        ) : (
                          <span
                            className="relative inline-flex items-center justify-center w-5 h-5 shrink-0"
                            aria-hidden="true"
                          >
                            <span className="dispatch-pulse-ring absolute inset-0 rounded-full bg-emerald-400/50 pointer-events-none" />
                            <span className="dispatch-check-badge relative inline-flex items-center justify-center w-5 h-5 rounded-full bg-[#16A34A] text-white">
                              <svg
                                viewBox="0 0 24 24"
                                fill="none"
                                className="w-3 h-3"
                                stroke="currentColor"
                                strokeWidth={3}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              >
                                <path className="dispatch-check-path" d="M5 13l4.5 4.5L19 7.5" />
                              </svg>
                            </span>
                          </span>
                        )}
                        <span>
                          {showActivePulse
                            ? `Sending group ${activeGroupNumber} of ${receipts.length}…`
                            : allFailed
                            ? 'Finished — no emails could be sent'
                            : 'All groups finished sending!'}
                        </span>
                      </span>

                      <span className="tabular-nums font-bold text-[#111827] dark:text-slate-100 flex items-center gap-2">
                        <span className="text-[#16A34A] dark:text-emerald-400">
                          <AnimatedCounter value={totalReceiptsSent} /> sent
                        </span>
                        <span className="text-[#6B7280] dark:text-slate-400 font-semibold">
                          <AnimatedCounter value={overallPct} suffix="%" />
                        </span>
                      </span>
                    </div>

                    <div
                      className={`relative w-full h-3 rounded-full bg-[#DBEAFE]/80 dark:bg-slate-800/90 border border-[#BFDBFE]/80 dark:border-slate-700/80 ${
                        showActivePulse
                          ? 'wave-progress-pulse-glow'
                          : showCompleteGlow
                          ? 'wave-progress-complete-glow'
                          : ''
                      }`}
                      role="progressbar"
                      aria-label="Overall sending progress"
                      aria-valuenow={overallPct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div className="w-full h-full rounded-full overflow-hidden flex">
                        <div
                          className={`h-full wave-progress-fill ${
                            showActivePulse
                              ? 'bg-gradient-to-r from-[#2563EB] via-[#0EA5E9] to-[#16A34A] wave-progress-stripes wave-progress-shimmer'
                              : allFailed
                              ? 'bg-rose-500'
                              : 'bg-gradient-to-r from-[#16A34A] via-emerald-500 to-teal-400'
                          }`}
                          style={{
                            width: `${
                              showActivePulse
                                ? Math.max(8, overallPct)
                                : allFailed
                                ? 100
                                : Math.max(successFillPct, totalReceiptsSent > 0 ? 4 : 0)
                            }%`,
                          }}
                        />
                        {!isDispatching && !allFailed && failedPct > 0 && (
                          <div
                            className="h-full bg-rose-500 wave-progress-fill"
                            style={{ width: `${failedPct}%` }}
                          />
                        )}
                      </div>
                      {showActivePulse && (
                        <span
                          aria-hidden="true"
                          className="wave-progress-head-pulse"
                          style={{ left: `${Math.min(98, Math.max(8, overallPct))}%` }}
                        />
                      )}
                    </div>
                  </div>
                );
              })()}

              <div className="divide-y divide-[#E5E7EB] dark:divide-slate-800">
                {receipts.map((rc) => {
                  const hadFailoverWarning = rc.status === 'delivered' && rc.errors.length > 0;
                  return (
                    <div
                      key={rc.waveKey}
                      className={`py-3.5 first:pt-0 last:pb-0 space-y-2 transition-colors duration-300 ${
                        rc.status === 'sending' ? 'wave-row-sending-pulse rounded-xl px-2.5 -mx-2.5' : ''
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {rc.status === 'delivered' || rc.status === 'skipped_duplicate' ? (
                            <CheckCircle2 className="w-5 h-5 text-[#16A34A] dark:text-emerald-400 shrink-0" />
                          ) : rc.status === 'sending' ? (
                            <span
                              className="relative flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-100/90 dark:bg-blue-950/80"
                              aria-hidden="true"
                            >
                              <span className="wave-beacon-ring absolute inset-0.5 rounded-full bg-[#2563EB] dark:bg-sky-400" />
                              <span className="wave-beacon-ring-delayed absolute inset-0.5 rounded-full bg-[#0EA5E9] dark:bg-sky-300" />
                              <span className="wave-beacon-core relative inline-flex h-2 w-2 rounded-full bg-[#2563EB] dark:bg-sky-400" />
                            </span>
                          ) : rc.status === 'partial' ? (
                            <AlertTriangle className="w-5 h-5 text-[#D97706] shrink-0" />
                          ) : rc.status === 'failed' ? (
                            <XCircle className="w-5 h-5 text-[#DC2626] shrink-0" />
                          ) : (
                            <span className="w-5 h-5 rounded-full border-2 border-slate-300 dark:border-slate-700 shrink-0" />
                          )}

                          <div className="min-w-0">
                            <div className="text-sm font-bold text-[#111827] dark:text-white flex flex-wrap items-center gap-2">
                              <span>{rc.waveLabel}</span>
                            </div>
                            <div className="text-xs text-[#6B7280] dark:text-slate-400 tabular-nums">
                              {rc.status === 'queued'
                                ? `Waiting (${rc.expectedCount} emails)…`
                                : rc.status === 'sending'
                                ? 'Sending…'
                                : rc.status === 'skipped_duplicate'
                                ? `Already sent (${rc.alreadySentSkipped} skipped)`
                                : !senderOnlyMode
                                ? `${formatProviderBreakdown(rc.providerCounts)}${
                                    rc.alreadySentSkipped > 0
                                      ? ` · ${rc.alreadySentSkipped} skipped`
                                      : ''
                                  }`
                                : rc.alreadySentSkipped > 0
                                ? `${rc.alreadySentSkipped} already sent skipped`
                                : 'Finished'}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-3 shrink-0">
                          <div className="text-right tabular-nums">
                            <div
                              className={`text-sm font-bold font-mono ${
                                rc.status === 'delivered' || rc.status === 'skipped_duplicate'
                                  ? 'text-[#16A34A] dark:text-emerald-400'
                                  : rc.status === 'partial'
                                  ? 'text-[#D97706] dark:text-amber-400'
                                  : rc.status === 'failed'
                                  ? 'text-[#DC2626] dark:text-red-400'
                                  : 'text-[#6B7280] dark:text-slate-400'
                              }`}
                            >
                              {rc.status === 'queued' || rc.status === 'sending'
                                ? `0 / ${rc.expectedCount}`
                                : rc.status === 'skipped_duplicate'
                                ? 'Already sent'
                                : `${rc.sentCount} / ${rc.expectedCount} sent`}
                            </div>
                            {rc.failedCount > 0 && (
                              <div className="text-[11px] text-[#DC2626] dark:text-red-400">
                                {rc.failedCount} not sent
                              </div>
                            )}
                          </div>

                          {rc.campaignId && rc.failedCount > 0 && (
                            <button
                              type="button"
                              disabled={retryingCampaignId === rc.campaignId}
                              onClick={() =>
                                handleRetryReceiptCampaign(rc.campaignId!, rc.waveKey)
                              }
                              className="inline-flex items-center gap-1 min-h-[38px] px-3 rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-xs font-bold text-[#DC2626] dark:text-red-300 hover:bg-red-100 cursor-pointer whitespace-nowrap"
                            >
                              <RotateCcw
                                className={`w-3.5 h-3.5 ${
                                  retryingCampaignId === rc.campaignId ? 'animate-spin' : ''
                                }`}
                              />
                              <span>Try Again</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Personal Inbox Copy Confirmation */}
                      {rc.monitorDeliveries.length > 0 && (
                        <div className="ml-7 rounded-xl bg-[#EAFBF2] dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-900/70 px-3 py-2 text-xs text-[#14532D] dark:text-emerald-200">
                          <span className="font-bold">Copy sent to your inbox: </span>
                          {rc.monitorDeliveries
                            .map((m) => `${m.email} ${m.status === 'sent' ? '✓' : '✗'}`)
                            .join(', ')}
                        </div>
                      )}

                      {!senderOnlyMode && hadFailoverWarning && (
                        <div className="ml-7 rounded-lg bg-[#F8FAFC] dark:bg-slate-900 border border-[#E5E7EB] dark:border-slate-800 px-3 py-2 text-[11.5px] text-[#4B5563] dark:text-slate-300">
                          Backup account completed this group cleanly. ({rc.errors[0]})
                        </div>
                      )}

                      {rc.status !== 'delivered' &&
                        rc.status !== 'skipped_duplicate' &&
                        (rc.errors.length > 0 || rc.message) && (
                          <div
                            className={`ml-7 rounded-lg border px-3 py-2 text-[11.5px] ${
                              rc.d1QuotaExceeded || (rc.dailyQuotaExceeded && rc.errors.length === 0)
                                ? 'bg-amber-50/80 dark:bg-amber-950/35 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                                : 'bg-red-50/70 dark:bg-red-950/30 border-red-200/80 dark:border-red-900/70 text-[#991B1B] dark:text-red-300'
                            }`}
                          >
                            {senderOnlyMode
                              ? rc.d1QuotaExceeded
                                ? 'Paused for today — daily sending opens again automatically after midnight UTC (00:00 UTC).'
                                : rc.dailyQuotaExceeded
                                ? 'Today’s sending allowance is full for now. Please try again later.'
                                : 'Some emails could not be sent right now. Tap Try Again to resend them.'
                              : rc.errors[0] || rc.message}
                          </div>
                        )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}

      {/* ==================================================================== */}
      {/* WAVE DELIVERY & PORTAL-VISIT SCOREBOARD                              */}
      {/* ==================================================================== */}
      <WaveScoreboardPanel
        campaigns={campaigns}
        recentPortalVisits={recentPortalVisits}
        resendQuota={resendQuota}
        senderOnlyMode={senderOnlyMode}
        onRefresh={onRefreshWorkspace}
        onOpenHistory={() => onOpenSection('history')}
      />

      {/* ==================================================================== */}
      {/* SUCCESSFUL DELIVERY CONFIRMATION POP-UP MODAL                        */}
      {/* ==================================================================== */}
      {deliveryPopup && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/55 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label="Delivery confirmation"
        >
          <div className="celebration-modal-pop w-full max-w-md rounded-3xl bg-white dark:bg-[#0F1623] border border-[#E5E7EB] dark:border-slate-800 p-6 shadow-2xl space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="relative w-12 h-12 rounded-2xl bg-[#EAFBF2] dark:bg-emerald-950/70 flex items-center justify-center shrink-0">
                  <span className="dispatch-pulse-ring absolute inset-0 rounded-2xl bg-emerald-400/45 pointer-events-none" aria-hidden="true" />
                  <CheckCircle2 className="relative w-7 h-7 text-[#16A34A] dark:text-emerald-400" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-[#111827] dark:text-white leading-tight">
                    Sent Successfully!
                  </h3>
                  <p className="text-xs text-[#6B7280] dark:text-slate-400 tabular-nums mt-0.5">
                    {deliveryPopup.wavesCompleted} group
                    {deliveryPopup.wavesCompleted === 1 ? '' : 's'} sent
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDeliveryPopup(null)}
                aria-label="Close summary popup"
                className="w-9 h-9 rounded-full bg-[#F3F4F6] dark:bg-slate-800 hover:bg-[#E5E7EB] flex items-center justify-center text-[#374151] dark:text-slate-200 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="divide-y divide-[#E5E7EB] dark:divide-slate-800 border-y border-[#E5E7EB] dark:border-slate-800 text-xs sm:text-[13px]">
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-[#6B7280] dark:text-slate-400">Emails Sent</span>
                <span className="font-bold font-mono text-[#16A34A] dark:text-emerald-400 tabular-nums">
                  {deliveryPopup.totalSent.toLocaleString()}
                </span>
              </div>
              {!senderOnlyMode && (
                <div className="py-2.5 flex items-center justify-between gap-2">
                  <span className="text-[#6B7280] dark:text-slate-400">Sent By</span>
                  <span className="font-semibold text-[#111827] dark:text-white tabular-nums text-right">
                    {formatProviderBreakdown(deliveryPopup.providerCounts)}
                  </span>
                </div>
              )}
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-[#6B7280] dark:text-slate-400">Duplicates Skipped</span>
                <span className="font-semibold text-[#111827] dark:text-white tabular-nums">
                  {deliveryPopup.totalDuplicatesSkipped > 0
                    ? `${deliveryPopup.totalDuplicatesSkipped.toLocaleString()}`
                    : '0'}
                </span>
              </div>
              {deliveryPopup.totalFailed > 0 && (
                <div className="py-2.5 flex items-center justify-between gap-2">
                  <span className="text-[#6B7280] dark:text-slate-400">Not Sent</span>
                  <span className="font-bold text-[#DC2626] dark:text-red-400 tabular-nums">
                    {deliveryPopup.totalFailed}
                  </span>
                </div>
              )}
            </div>

            {deliveryPopup.monitorDeliveries.length > 0 && (
              <div className="rounded-2xl bg-[#EAFBF2] dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/70 p-3.5 text-xs text-[#14532D] dark:text-emerald-200 space-y-1">
                <div className="font-bold">Check Your Inbox</div>
                <p className="leading-relaxed">
                  A copy was sent to{' '}
                  <strong>
                    {Array.from(new Set(deliveryPopup.monitorDeliveries.map((m) => m.email))).join(
                      ', '
                    )}
                  </strong>
                  . Open it to make sure it looks good and test your button link.
                </p>
              </div>
            )}

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setDeliveryPopup(null)}
                className="flex-1 min-h-[44px] px-4 rounded-xl border border-[#E5E7EB] dark:border-slate-700 text-xs font-bold text-[#111827] dark:text-slate-100 hover:bg-[#F8FAFC] dark:hover:bg-slate-800 cursor-pointer"
              >
                Done
              </button>
              <button
                type="button"
                onClick={() => {
                  setDeliveryPopup(null);
                  handleSelectNextWaves(3);
                  setReceipts([]);
                  setStep(2);
                }}
                className="flex-1 min-h-[44px] px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-bold cursor-pointer"
              >
                Pick Next 3
              </button>
            </div>
          </div>
        </div>
      )}
      <ConfettiBurst triggerKey={confettiKey} />
    </div>
  );
};
