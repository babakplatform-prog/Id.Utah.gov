import React, { useEffect, useMemo, useRef, useState } from 'react';
import { parseXlsxBufferToRows } from '../utils/xlsxReader';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  Link2,
  Lock,
  Mail,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
  UserPlus,
  XCircle,
} from 'lucide-react';
import { AnimatedCounter } from './AnimatedCounter';
import { ConfettiBurst } from './ConfettiBurst';
import { DailyQuotaMeter } from './DailyQuotaMeter';
import { DatabaseWriteGuardCard } from './DatabaseWriteGuardCard';
import { EmailPreviewModal } from './EmailPreviewModal';
import { EmailWavePlanner } from './EmailWavePlanner';
import { HostAfricaMigrationCard } from './HostAfricaMigrationCard';
import { MailerControlPanel } from './MailerControlPanel';
import {
  buildSafeDefaultAllocations,
  deductSentCountsFromBudget,
  PerMailerAllocationCard,
  sliceBatchProviderAllocations,
} from './PerMailerAllocationCard';
import { PreDispatchCheckPanel } from './PreDispatchCheckPanel';
import type {
  ClaimantSessionRecord,
  DeliverabilityReport,
  DripCampaignRecord,
  DripQueueItemRecord,
  EmailBlacklistEntry,
  EmailDispatchRoute,
  EmailProviderDiagnosticItem,
  EmailProviderId,
  EmailWaveRecord,
  MailerRoutingPolicy,
  MailerSendAllocationMap,
  NewsletterCampaignRecord,
  NewsletterSendLogRecord,
  NewsletterSubscriberRecord,
  PreDispatchCheckReport,
  RegisteredAccountRecord,
  RejectedImportRow,
  ResendQuotaStatus,
  SubscriberCountsSummary,
  SubscriberStatus,
  SubscriberTagCount,
} from '../types/portal';
import {
  evaluateRecipientsPreDispatch,
  filterAudienceSubscribers,
} from '../utils/preDispatchCheck';
import {
  BATCH_AUTOMATION_PRESETS,
  buildResendEmailPayload,
  buildSendLogsCsv,
  buildSubscribersCsv,
  CANONICAL_SITE_URL,
  CLAIM_NOTIFICATION_PRESET,
  computeDripScheduleSummary,
  EMAIL_COMPOSER_TEMPLATES,
  EMAIL_TEMPLATE_VARIABLES,
  formatCountdownMs,
  inspectEmailSpamRisk,
  parseTestSeedEmails,
  REQUIRED_FROM_EMAIL,
  REQUIRED_FROM_NAME,
  REQUIRED_REPLY_TO_EMAIL,
  validateSendingSubdomainEmail,
} from '../utils/portalLogic';
import {
  buildRejectedImportCsv,
  buildSubscriberImportPlan,
  cleanEmailCandidate,
  type ColumnMappingConfig,
  detectColumnMapping,
  type ImportDelimiter,
  isValidSubscriberEmail,
  normalizePastedListToMatrix,
  normalizeTagList,
  parseDelimitedMatrix,
  type ParsedImportPreviewRow,
  SUPPRESSED_SUBSCRIBER_STATUSES,
} from '../utils/subscriberImport';
import { apiUrl, readApiJson } from '../utils/apiClient';
import { EMAIL_PROVIDER_META, EMAIL_PROVIDER_ORDER } from '../utils/emailProviders';
import {
  estimateImportWrites,
  estimateResetWrites,
  recordDailyWriteGuardEvent,
} from '../utils/writeQuotaGuard';

export type AbundantWorkspaceSection =
  | 'all'
  | 'audience'
  | 'compose'
  | 'waves'
  | 'deliverability'
  | 'history';

interface EmailStudioTabProps {
  adminToken: string;
  onUnauthorized: () => void;
  onCopySenderLink?: () => void;
  activeSection?: AbundantWorkspaceSection;
  onRequestSectionChange?: (section: AbundantWorkspaceSection) => void;
  subscribers: NewsletterSubscriberRecord[];
  setSubscribers: React.Dispatch<React.SetStateAction<NewsletterSubscriberRecord[]>>;
  subscriberCounts?: SubscriberCountsSummary | null;
  setSubscriberCounts?: React.Dispatch<React.SetStateAction<SubscriberCountsSummary | null>>;
  tagCounts?: SubscriberTagCount[];
  setTagCounts?: React.Dispatch<React.SetStateAction<SubscriberTagCount[]>>;
  resendQuota?: ResendQuotaStatus | null;
  setResendQuota?: React.Dispatch<React.SetStateAction<ResendQuotaStatus | null>>;
  mailerPolicy?: MailerRoutingPolicy | null;
  setMailerPolicy?: React.Dispatch<React.SetStateAction<MailerRoutingPolicy | null>>;
  campaigns: NewsletterCampaignRecord[];
  setCampaigns: React.Dispatch<React.SetStateAction<NewsletterCampaignRecord[]>>;
  dripCampaigns: DripCampaignRecord[];
  setDripCampaigns: React.Dispatch<React.SetStateAction<DripCampaignRecord[]>>;
  emailWaves: EmailWaveRecord[];
  setEmailWaves: React.Dispatch<React.SetStateAction<EmailWaveRecord[]>>;
  sendLogs: NewsletterSendLogRecord[];
  sessions: ClaimantSessionRecord[];
  accounts: RegisteredAccountRecord[];
  resendConfigured: boolean;
  configuredProviders?: EmailProviderId[];
  webhookConfigured?: boolean;
  d1QuotaExceeded?: boolean;
  adminAlertEmail?: string;
  showStatusMessage: (text: string, tone?: 'success' | 'error' | 'info') => void;
  onRefreshDashboard: () => Promise<void>;
}

const SUBSCRIBER_STATUS_BADGE: Record<SubscriberStatus, string> = {
  subscribed: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/70',
  pending: 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-900/70',
  unsubscribed: 'bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800',
  bounced: 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-900/70',
  complained: 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-400 border-red-200 dark:border-red-900/70',
};

const PREVIEW_ROW_BADGE: Record<ParsedImportPreviewRow['status'], { label: string; cls: string }> = {
  ready: { label: 'Ready', cls: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/70' },
  duplicate_in_batch: { label: 'Duplicate', cls: 'bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800' },
  already_subscribed: { label: 'Existing', cls: 'bg-blue-50 dark:bg-sky-950/40 text-blue-700 dark:text-sky-300 border-blue-200 dark:border-sky-900/70' },
  suppressed: { label: 'Suppressed', cls: 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-400 border-red-200 dark:border-red-900/70' },
  invalid: { label: 'Invalid', cls: 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-900/70' },
};

function triggerCsvDownload(filename: string, csvText: string) {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export const EmailStudioTab: React.FC<EmailStudioTabProps> = ({
  adminToken,
  onUnauthorized,
  onCopySenderLink,
  activeSection = 'all',
  onRequestSectionChange,
  subscribers,
  setSubscribers,
  subscriberCounts,
  setSubscriberCounts,
  tagCounts = [],
  setTagCounts,
  resendQuota,
  setResendQuota,
  mailerPolicy: mailerPolicyProp,
  setMailerPolicy: setMailerPolicyProp,
  campaigns,
  setCampaigns,
  dripCampaigns,
  setDripCampaigns,
  emailWaves,
  setEmailWaves,
  sendLogs,
  sessions,
  accounts,
  resendConfigured,
  configuredProviders: configuredProvidersProp,
  webhookConfigured = false,
  d1QuotaExceeded = false,
  adminAlertEmail = '',
  showStatusMessage,
  onRefreshDashboard,
}) => {
  const authedFetch = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers);
    if (adminToken) {
      headers.set('Authorization', `Bearer ${adminToken}`);
    }
    const res = await fetch(apiUrl(path), { ...init, headers, credentials: 'include' });
    if (res.status === 401) {
      onUnauthorized();
    }
    return res;
  };
  // KPI counts (prefer full-DB server aggregates when available so counts remain exact past 500/page)
  const kpiStats = useMemo(() => {
    if (subscriberCounts) {
      return {
        total: subscriberCounts.total,
        active: subscriberCounts.subscribed,
        unsubscribed: subscriberCounts.unsubscribed,
        bounced: subscriberCounts.bounced,
        complained: subscriberCounts.complained,
      };
    }
    let active = 0;
    let unsubscribed = 0;
    let bounced = 0;
    let complained = 0;
    for (const s of subscribers) {
      if (s.status === 'subscribed') active += 1;
      else if (s.status === 'unsubscribed') unsubscribed += 1;
      else if (s.status === 'bounced') bounced += 1;
      else if (s.status === 'complained') complained += 1;
    }
    return {
      total: subscribers.length,
      active,
      unsubscribed,
      bounced,
      complained,
    };
  }, [subscriberCounts, subscribers]);

  const existingStatusByEmail = useMemo(() => {
    const map = new Map<string, SubscriberStatus>();
    for (const s of subscribers) {
      map.set(s.email.trim().toLowerCase(), s.status);
    }
    return map;
  }, [subscribers]);

  const availableTags = useMemo(() => {
    if (tagCounts.length > 0) {
      return tagCounts
        .filter((entry) => entry.subscribed > 0)
        .map((entry) => [entry.tag, entry.subscribed] as [string, number])
        .sort((a, b) => b[1] - a[1]);
    }
    const counts = new Map<string, number>();
    for (const s of subscribers) {
      if (s.status !== 'subscribed') continue;
      for (const tag of s.tags ?? []) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [tagCounts, subscribers]);

  // ---------------------------------------------------------------------------
  // 3-Path Subscriber Importer State
  // ---------------------------------------------------------------------------
  const [importPath, setImportPath] = useState<'file' | 'manual' | 'paste' | 'url'>('file');
  const [batchSource, setBatchSource] = useState('Opt-In Subscriber Import');
  const [batchTagsInput, setBatchTagsInput] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [importProgressText, setImportProgressText] = useState('');
  const [startFreshOpen, setStartFreshOpen] = useState(false);
  const [startFreshConfirmText, setStartFreshConfirmText] = useState('');
  const [isResettingAudience, setIsResettingAudience] = useState(false);

  const handleStartFreshReset = async () => {
    if (startFreshConfirmText.trim() !== 'START FRESH') {
      showStatusMessage('Type START FRESH exactly to confirm.', 'error');
      return;
    }
    setIsResettingAudience(true);
    try {
      const res = await authedFetch('/api/admin/newsletter/reset-audience', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmText: startFreshConfirmText.trim() }),
      });
      const parsed = await readApiJson<{
        ok?: boolean;
        error?: string;
        message?: string;
        emailWaves?: EmailWaveRecord[];
        campaigns?: NewsletterCampaignRecord[];
        dripCampaigns?: DripCampaignRecord[];
      }>(res);
      if (!parsed.ok) {
        showStatusMessage(parsed.data.error || `Start Fresh failed (HTTP ${res.status}).`, 'error');
        return;
      }
      const estResetRows = estimateResetWrites(
        subscriberCounts?.total ?? subscribers.length,
        sendLogs.length
      );
      if (estResetRows > 0) {
        recordDailyWriteGuardEvent('reset', 'Start Fresh audience reset', estResetRows);
      }
      setSubscribers([]);
      setEmailWaves(parsed.data.emailWaves ?? []);
      setCampaigns(parsed.data.campaigns ?? []);
      setDripCampaigns(parsed.data.dripCampaigns ?? []);
      setStartFreshConfirmText('');
      setStartFreshOpen(false);
      await onRefreshDashboard();
      showStatusMessage(
        parsed.data.message || 'Start Fresh complete. You can now import your new 10,000+ CSV list.',
        'success'
      );
    } catch (err) {
      showStatusMessage(
        err instanceof Error ? err.message : 'Network error running Start Fresh.',
        'error'
      );
    } finally {
      setIsResettingAudience(false);
    }
  };
  const [importSummary, setImportSummary] = useState<{
    added: number;
    skippedDuplicate: number;
    skippedSuppressed: number;
    rejectedInvalid: number;
    rejectedRows: RejectedImportRow[];
  } | null>(null);

  // Path A: Bulk CSV / Spreadsheet upload + column mapping
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [uploadedFileName, setUploadedFileName] = useState('');
  const [uploadedRawText, setUploadedRawText] = useState('');
  const [csvDelimiter, setCsvDelimiter] = useState<'auto' | ImportDelimiter>('auto');
  const [fileRows, setFileRows] = useState<string[][]>([]);
  const [fileMapping, setFileMapping] = useState<ColumnMappingConfig>({
    emailCol: 0,
    nameCol: null,
    lastNameCol: null,
    tagsCol: null,
    hasHeader: true,
  });

  // Path B: Manual single entry
  const singleEmailRef = useRef<HTMLInputElement>(null);
  const [singleEmail, setSingleEmail] = useState('');
  const [singleName, setSingleName] = useState('');
  const [singleTag, setSingleTag] = useState('');
  const [sessionAddedList, setSessionAddedList] = useState<
    Array<{ email: string; name: string; tags: string[] }>
  >([]);

  // Path C: Paste a list
  const [pasteText, setPasteText] = useState('');

  // Optional URL / Sync helpers
  const [importUrl, setImportUrl] = useState('');
  const [isSyncingResend, setIsSyncingResend] = useState(false);
  const [isImportingPortal, setIsImportingPortal] = useState(false);

  // Subscriber table filter + 500-per-page server pagination
  const SUBSCRIBERS_PAGE_SIZE = 500;
  const [subSearch, setSubSearch] = useState('');
  const [debouncedSubSearch, setDebouncedSubSearch] = useState('');
  const [subStatusFilter, setSubStatusFilter] = useState<'all' | SubscriberStatus>('all');
  const [subTagFilter, setSubTagFilter] = useState<string>('all');
  const [dirPage, setDirPage] = useState(0);
  const [dirSubscribers, setDirSubscribers] = useState<NewsletterSubscriberRecord[] | null>(null);
  const [dirFilteredTotal, setDirFilteredTotal] = useState<number | null>(null);
  const [dirLoading, setDirLoading] = useState(false);
  const [isExportingFiltered, setIsExportingFiltered] = useState(false);
  const [dirReloadSeq, setDirReloadSeq] = useState(0);

  // Composer & Sending state
  const [campType, setCampType] = useState<'newsletter' | 'promotion'>('newsletter');
  const [campFromName, setCampFromName] = useState(REQUIRED_FROM_NAME);
  const [campFromEmail, setCampFromEmail] = useState(REQUIRED_FROM_EMAIL);
  const [campReplyTo, setCampReplyTo] = useState(REQUIRED_REPLY_TO_EMAIL);
  const [campSubject, setCampSubject] = useState('Important Workforce Services Notice');
  const [campPreviewText, setCampPreviewText] = useState(
    'Review the latest update from the Department of Workforce Services'
  );
  const [campBodyText, setCampBodyText] = useState(
    'Dear Subscriber,\n\nWe are writing to share an important update regarding Department of Workforce Services notices and claimant portal access.\n\nPlease review your account status or contact our support desk if you need assistance.'
  );
  const [campCtaLabel, setCampCtaLabel] = useState('Open Claimant Portal');
  const [campCtaUrl, setCampCtaUrl] = useState(CANONICAL_SITE_URL);
  const [campPhysicalAddress, setCampPhysicalAddress] = useState(
    'Department of Workforce Services, Claimant Communications Office, P.O. Box 1400'
  );
  const [audienceTag, setAudienceTag] = useState('');
  const [providerRoute, setProviderRoute] = useState<EmailDispatchRoute>('auto');
  const [batchDelayMs, setBatchDelayMs] = useState(600);
  const [deliveryMode, setDeliveryMode] = useState<'instant' | 'drip'>('drip');
  const [dripWaveSize, setDripWaveSize] = useState(50);
  const [dripIntervalMinutes, setDripIntervalMinutes] = useState(45);
  const [dripStartDelayMinutes, setDripStartDelayMinutes] = useState(0);
  const [dripOrderByWaves, setDripOrderByWaves] = useState(true);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('balanced');
  const [dripActionBusyId, setDripActionBusyId] = useState<string | null>(null);
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [showSenderAdvanced, setShowSenderAdvanced] = useState(false);
  const [showPacingPanel, setShowPacingPanel] = useState(false);
  const [showInstructionsGuide, setShowInstructionsGuide] = useState(true);
  const [editingDripId, setEditingDripId] = useState<string | null>(null);
  const [editDripWaveSize, setEditDripWaveSize] = useState(50);
  const [editDripIntervalMinutes, setEditDripIntervalMinutes] = useState(45);
  const [editDripProviderRoute, setEditDripProviderRoute] = useState<EmailDispatchRoute>('auto');
  const [isSavingDripConfig, setIsSavingDripConfig] = useState(false);
  const [inspectedDripId, setInspectedDripId] = useState<string | null>(null);
  const [inspectedDripItems, setInspectedDripItems] = useState<DripQueueItemRecord[]>([]);
  const [loadingDripItems, setLoadingDripItems] = useState(false);
  const [isTickingDrips, setIsTickingDrips] = useState(false);
  const [liveNowMs, setLiveNowMs] = useState(() => Date.now());
  const composerSectionRef = useRef<HTMLElement | null>(null);
  const dripCampaignsRef = useRef(dripCampaigns);
  const autoTickInFlightRef = useRef(false);

  useEffect(() => {
    dripCampaignsRef.current = dripCampaigns;
  }, [dripCampaigns]);

  const hasActiveScheduledQueues = useMemo(
    () =>
      dripCampaigns.some((d) => d.status === 'scheduled' || d.status === 'sending'),
    [dripCampaigns]
  );

  useEffect(() => {
    if (!hasActiveScheduledQueues) return;
    setLiveNowMs(Date.now());
    const id = window.setInterval(() => setLiveNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasActiveScheduledQueues]);

  // Automatic 15s due-batch ticker (essential on Cloudflare Pages which has no background timer).
  // Checks nextRunAt in memory first so waiting periods consume 0 HTTP requests and 0 D1 reads.
  useEffect(() => {
    if (!adminToken || !hasActiveScheduledQueues || d1QuotaExceeded) return;

    let active = true;
    const checkAndRunDueBatches = async () => {
      if (!active || autoTickInFlightRef.current) return;
      const nowMs = Date.now();
      const hasDueBatch = dripCampaignsRef.current.some(
        (d) =>
          d.status === 'scheduled' &&
          d.queuedCount > 0 &&
          (!d.nextRunAt || Date.parse(d.nextRunAt) <= nowMs)
      );
      if (!hasDueBatch) return;

      autoTickInFlightRef.current = true;
      try {
        const res = await authedFetch('/api/admin/newsletter/drip/tick', { method: 'POST' });
        if (!res.ok || !active) return;
        const { ok, data } = await readApiJson<{
          executed?: number;
          dripCampaigns?: DripCampaignRecord[];
          campaigns?: NewsletterCampaignRecord[];
          resendQuota?: ResendQuotaStatus;
        }>(res);
        if (!active || !ok) return;
        if (Array.isArray(data.dripCampaigns)) {
          setDripCampaigns(data.dripCampaigns);
        }
        if (Array.isArray(data.campaigns)) {
          setCampaigns(data.campaigns);
        }
        if (data.resendQuota) {
          setResendQuota?.(data.resendQuota);
        }
        if (Number(data.executed ?? 0) > 0) {
          void onRefreshDashboard();
        }
      } catch {
        // Non-blocking background scheduler; retries next tick
      } finally {
        autoTickInFlightRef.current = false;
      }
    };

    void checkAndRunDueBatches();
    const timer = window.setInterval(() => {
      void checkAndRunDueBatches();
    }, 15_000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [adminToken, hasActiveScheduledQueues, d1QuotaExceeded]);
  const DEFAULT_TEST_SEED_INBOXES =
    'jessmith820@gmail.com, anthonybrand820@gmail.com, type33633@gmail.com, ronaldhoward820@gmail.com, babakplatform@gmail.com';
  const [testEmailInput, setTestEmailInput] = useState(DEFAULT_TEST_SEED_INBOXES);
  const parsedTestSeeds = useMemo(() => parseTestSeedEmails(testEmailInput), [testEmailInput]);
  const [largeSendConfirmText, setLargeSendConfirmText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [sendingMode, setSendingMode] = useState<'test' | 'broadcast' | 'drip' | null>(null);
  const [cmsSafeMode, setCmsSafeMode] = useState(true);
  const [composerStatus, setComposerStatus] = useState<{
    id: number;
    text: string;
    tone: 'success' | 'error' | 'info';
  } | null>(null);
  const composerStatusSeqRef = useRef(0);
  const [importActionStatus, setImportActionStatus] = useState<{
    text: string;
    tone: 'success' | 'error' | 'info';
  } | null>(null);
  const [sendProgress, setSendProgress] = useState<{
    mode?: 'broadcast' | 'queuing';
    total: number;
    processed: number;
    sent: number;
    failed: number;
    suppressedSkipped: number;
  } | null>(null);
  const [confettiKey, setConfettiKey] = useState(0);
  const prevDripStatusesRef = useRef<Map<string, string> | null>(null);

  useEffect(() => {
    const nextMap = new Map<string, string>();
    let newlyCompleted = false;
    for (const d of dripCampaigns) {
      nextMap.set(d.id, d.status);
      if (prevDripStatusesRef.current) {
        const prevStatus = prevDripStatusesRef.current.get(d.id);
        if (
          prevStatus &&
          (prevStatus === 'sending' || prevStatus === 'scheduled') &&
          d.status === 'completed' &&
          d.sentCount > 0
        ) {
          newlyCompleted = true;
        }
      }
    }
    prevDripStatusesRef.current = nextMap;
    if (newlyCompleted) {
      setConfettiKey((prev) => prev + 1);
    }
  }, [dripCampaigns]);

  const reportImportFeedback = (text: string, tone: 'success' | 'error' | 'info' = 'info') => {
    setImportActionStatus({ text, tone });
    showStatusMessage(text, tone);
  };

  const reportComposerFeedback = (text: string, tone: 'success' | 'error' | 'info' = 'info') => {
    composerStatusSeqRef.current += 1;
    setComposerStatus({ id: composerStatusSeqRef.current, text, tone });
    showStatusMessage(text, tone);
  };

  // Live Email Preview controls
  const [previewViewport, setPreviewViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [previewMode, setPreviewMode] = useState<'html' | 'text'>('html');

  // Pre-flight Deliverability Tester state
  const [deliverabilityTarget, setDeliverabilityTarget] = useState(
    'mail.departmentofworkforceservices.com.ng'
  );
  const [isCheckingDeliverability, setIsCheckingDeliverability] = useState(false);
  const [deliverabilityReport, setDeliverabilityReport] = useState<DeliverabilityReport | null>(null);
  const [providerDiagnostics, setProviderDiagnostics] = useState<{
    checkedAt: string;
    providers: EmailProviderDiagnosticItem[];
  } | null>(null);
  const [isCheckingProviderKeys, setIsCheckingProviderKeys] = useState(false);
  const [retryingCampaignId, setRetryingCampaignId] = useState<string | null>(null);
  const [retryingDripId, setRetryingDripId] = useState<string | null>(null);
  const [copiedOpsKey, setCopiedOpsKey] = useState<string | null>(null);
  const [copiedDnsId, setCopiedDnsId] = useState<string | null>(null);
  const [lastTestedSeeds, setLastTestedSeeds] = useState<string[]>([]);

  // Pre-Dispatch Spam & Bounce Check + Persistent Blacklist state
  const [emailBlacklist, setEmailBlacklist] = useState<EmailBlacklistEntry[]>([]);
  const [excludeFlaggedBeforeDispatch, setExcludeFlaggedBeforeDispatch] = useState(true);
  const [serverPreCheckReport, setServerPreCheckReport] = useState<PreDispatchCheckReport | null>(null);

  const [localMailerPolicy, setLocalMailerPolicy] = useState<MailerRoutingPolicy | null>(
    mailerPolicyProp ?? null
  );
  const activeMailerPolicy = mailerPolicyProp ?? localMailerPolicy;
  const [composeCustomAllocEnabled, setComposeCustomAllocEnabled] = useState<boolean>(false);
  const [composeAllocations, setComposeAllocations] = useState<MailerSendAllocationMap>({});
  const [composeAllocManuallyEdited, setComposeAllocManuallyEdited] = useState<boolean>(false);

  useEffect(() => {
    if (mailerPolicyProp) {
      setLocalMailerPolicy(mailerPolicyProp);
    }
  }, [mailerPolicyProp]);

  const applyMailerPolicyUpdate = (next: MailerRoutingPolicy) => {
    setLocalMailerPolicy(next);
    setMailerPolicyProp?.(next);
  };

  const handleSaveMailerPolicy = async (
    next: MailerRoutingPolicy
  ): Promise<{ ok: boolean; error?: string; message?: string }> => {
    const res = await authedFetch('/api/admin/newsletter/mailer-policy', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mailerPolicy: next }),
    });
    const parsed = await readApiJson<{
      ok?: boolean;
      mailerPolicy?: MailerRoutingPolicy;
      resendQuota?: ResendQuotaStatus;
      message?: string;
      error?: string;
    }>(res);
    if (!res.ok || !parsed.ok) {
      return {
        ok: false,
        error: parsed.data?.error || 'Could not save mailer controls.',
      };
    }
    if (parsed.data.mailerPolicy) {
      applyMailerPolicyUpdate(parsed.data.mailerPolicy);
    } else {
      applyMailerPolicyUpdate(next);
    }
    if (parsed.data.resendQuota) {
      setResendQuota?.(parsed.data.resendQuota);
    }
    recordDailyWriteGuardEvent('send', 'Saved Mailer Controls', 1);
    showStatusMessage(
      parsed.data.message || 'Mailer controls & warm-up caps saved.',
      'success'
    );
    return { ok: true, message: parsed.data.message };
  };

  // Real-time 24h quota meter state & lightweight 30s background polling
  const [quotaLastSyncedAt, setQuotaLastSyncedAt] = useState<string | null>(() =>
    resendQuota ? new Date().toISOString() : null
  );
  const [isRefreshingQuota, setIsRefreshingQuota] = useState(false);

  useEffect(() => {
    if (resendQuota) {
      setQuotaLastSyncedAt(new Date().toISOString());
    }
  }, [resendQuota]);

  const refreshLiveQuota = async () => {
    if (!adminToken || d1QuotaExceeded || isRefreshingQuota) return;
    setIsRefreshingQuota(true);
    try {
      const res = await authedFetch('/api/admin/newsletter/quota');
      if (!res.ok) return;
      const { ok, data } = await readApiJson<{
        resendQuota?: ResendQuotaStatus;
        mailerPolicy?: MailerRoutingPolicy;
        checkedAt?: string;
      }>(res);
      if (ok && data.resendQuota) {
        setResendQuota?.(data.resendQuota);
        setQuotaLastSyncedAt(data.checkedAt || new Date().toISOString());
      }
      if (ok && data.mailerPolicy) {
        applyMailerPolicyUpdate(data.mailerPolicy);
      }
    } catch {
      // Keep cached quota reading on transient network interruption
    } finally {
      setIsRefreshingQuota(false);
    }
  };

  useEffect(() => {
    const quotaViewVisible =
      activeSection === 'all' ||
      activeSection === 'compose' ||
      activeSection === 'deliverability';
    if (!adminToken || !quotaViewVisible || d1QuotaExceeded) return;

    let active = true;
    const syncQuota = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        const res = await authedFetch('/api/admin/newsletter/quota');
        if (!res.ok || !active) return;
        const { ok, data } = await readApiJson<{
          resendQuota?: ResendQuotaStatus;
          mailerPolicy?: MailerRoutingPolicy;
          checkedAt?: string;
        }>(res);
        if (active && ok && data.resendQuota) {
          setResendQuota?.(data.resendQuota);
          setQuotaLastSyncedAt(data.checkedAt || new Date().toISOString());
        }
        if (active && ok && data.mailerPolicy) {
          applyMailerPolicyUpdate(data.mailerPolicy);
        }
      } catch {
        // Non-blocking background sync
      }
    };

    void syncQuota();
    const timer = window.setInterval(() => {
      void syncQuota();
    }, 30_000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [adminToken, activeSection, d1QuotaExceeded]);

  useEffect(() => {
    let active = true;
    const loadBlacklist = async () => {
      try {
        const res = await authedFetch('/api/admin/newsletter/blacklist');
        if (!res.ok) return;
        const { ok, data } = await readApiJson<{ blacklist?: EmailBlacklistEntry[] }>(res);
        if (active && ok && Array.isArray(data.blacklist)) {
          setEmailBlacklist(data.blacklist);
        }
      } catch {
        // Non-blocking background load
      }
    };
    void loadBlacklist();
    return () => {
      active = false;
    };
  }, [adminToken]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSubSearch(subSearch.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [subSearch]);

  useEffect(() => {
    setDirPage(0);
  }, [debouncedSubSearch, subStatusFilter, subTagFilter]);

  useEffect(() => {
    const hasFilter =
      Boolean(debouncedSubSearch) || subStatusFilter !== 'all' || subTagFilter !== 'all';
    if (dirPage === 0 && !hasFilter) {
      setDirSubscribers(null);
      setDirFilteredTotal(null);
      setDirLoading(false);
      return;
    }

    let active = true;
    const loadDirectoryPage = async () => {
      setDirLoading(true);
      try {
        const params = new URLSearchParams({
          limit: String(SUBSCRIBERS_PAGE_SIZE),
          offset: String(dirPage * SUBSCRIBERS_PAGE_SIZE),
        });
        if (debouncedSubSearch) params.set('search', debouncedSubSearch);
        if (subStatusFilter !== 'all') params.set('status', subStatusFilter);
        if (subTagFilter !== 'all') params.set('tag', subTagFilter);

        const res = await authedFetch(`/api/admin/newsletter/subscribers?${params.toString()}`);
        if (!res.ok) return;
        const { ok, data } = await readApiJson<{
          subscribers?: NewsletterSubscriberRecord[];
          filteredTotal?: number;
        }>(res);
        if (active && ok) {
          setDirSubscribers(Array.isArray(data.subscribers) ? data.subscribers : []);
          setDirFilteredTotal(typeof data.filteredTotal === 'number' ? data.filteredTotal : null);
        }
      } catch {
        // Preserve current list on transient network error
      } finally {
        if (active) setDirLoading(false);
      }
    };
    void loadDirectoryPage();
    return () => {
      active = false;
    };
  }, [adminToken, dirPage, debouncedSubSearch, subStatusFilter, subTagFilter, dirReloadSeq]);

  // ---------------------------------------------------------------------------
  // Derived Import Plans & Preview Data
  // ---------------------------------------------------------------------------
  const parsedBatchTags = useMemo(() => normalizeTagList(batchTagsInput), [batchTagsInput]);

  const fileImportPlan = useMemo(() => {
    if (fileRows.length === 0) return null;
    return buildSubscriberImportPlan({
      rows: fileRows,
      mapping: fileMapping,
      batchTags: parsedBatchTags,
      existingStatusByEmail,
    });
  }, [fileRows, fileMapping, parsedBatchTags, existingStatusByEmail]);

  const pasteImportPlan = useMemo(() => {
    if (!pasteText.trim()) return null;
    const { rows, mapping } = normalizePastedListToMatrix(pasteText);
    if (rows.length === 0) return null;
    return buildSubscriberImportPlan({
      rows,
      mapping,
      batchTags: parsedBatchTags,
      existingStatusByEmail,
    });
  }, [pasteText, parsedBatchTags, existingStatusByEmail]);

  const singleNormalized = cleanEmailCandidate(singleEmail);
  const singleSyntaxValid = singleNormalized ? isValidSubscriberEmail(singleNormalized) : false;
  const singleExistingStatus = singleNormalized ? existingStatusByEmail.get(singleNormalized) : undefined;

  // Target audience count (excluding suppressed) + live pre-dispatch hygiene summary
  const targetAudienceSubscribers = useMemo(
    () => filterAudienceSubscribers(subscribers, audienceTag),
    [subscribers, audienceTag]
  );

  const targetAudienceCount = useMemo(() => {
    if (audienceTag) {
      const match = tagCounts.find((entry) => entry.tag === audienceTag);
      if (match) return match.subscribed;
      return targetAudienceSubscribers.length;
    }
    return subscriberCounts?.subscribed ?? targetAudienceSubscribers.length;
  }, [audienceTag, tagCounts, subscriberCounts, targetAudienceSubscribers.length]);

  const livePreDispatchSummary = useMemo(
    () =>
      evaluateRecipientsPreDispatch({
        recipients: targetAudienceSubscribers,
        blacklist: emailBlacklist,
        audienceTag,
      }),
    [targetAudienceSubscribers, emailBlacklist, audienceTag]
  );

  const effectiveDispatchCount = useMemo(() => {
    if (
      serverPreCheckReport &&
      serverPreCheckReport.audienceTag === audienceTag &&
      serverPreCheckReport.totalScanned === targetAudienceCount
    ) {
      return excludeFlaggedBeforeDispatch
        ? serverPreCheckReport.cleanCount
        : serverPreCheckReport.totalScanned;
    }
    if (!excludeFlaggedBeforeDispatch) return targetAudienceCount;
    if (targetAudienceCount > targetAudienceSubscribers.length) {
      return Math.max(0, targetAudienceCount - livePreDispatchSummary.blockedCount);
    }
    return livePreDispatchSummary.cleanCount;
  }, [
    serverPreCheckReport,
    audienceTag,
    targetAudienceCount,
    excludeFlaggedBeforeDispatch,
    targetAudienceSubscribers.length,
    livePreDispatchSummary.cleanCount,
    livePreDispatchSummary.blockedCount,
  ]);

  const configuredProviders = useMemo<EmailProviderId[]>(() => {
    if (configuredProvidersProp && configuredProvidersProp.length > 0) {
      return configuredProvidersProp;
    }
    if (resendQuota?.configuredProviders && resendQuota.configuredProviders.length > 0) {
      return resendQuota.configuredProviders;
    }
    return resendConfigured ? ['resend'] : [];
  }, [configuredProvidersProp, resendQuota?.configuredProviders, resendConfigured]);

  const activeProviderCount = configuredProviders.length;
  const composeBlockedProviderIds = useMemo(() => {
    const ids = new Set<EmailProviderId>();
    for (const item of providerDiagnostics?.providers ?? []) {
      if (item.configured && !item.ok) ids.add(item.id);
    }
    return ids;
  }, [providerDiagnostics]);

  useEffect(() => {
    if (!composeAllocManuallyEdited) {
      setComposeAllocations(
        buildSafeDefaultAllocations({
          configuredProviders,
          totalRecipients: effectiveDispatchCount,
          quotaStatus: resendQuota,
          mailerPolicy: activeMailerPolicy,
          blockedProviderIds: composeBlockedProviderIds,
        })
      );
      return;
    }
    if (composeBlockedProviderIds.size > 0) {
      setComposeAllocations((prev) => {
        let changed = false;
        const next: MailerSendAllocationMap = { ...prev };
        for (const id of composeBlockedProviderIds) {
          if ((next[id] ?? 0) > 0) {
            next[id] = 0;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  }, [
    composeAllocManuallyEdited,
    configuredProviders,
    effectiveDispatchCount,
    resendQuota,
    activeMailerPolicy,
    composeBlockedProviderIds,
  ]);
  const combinedDailyLimit = resendQuota?.dailyLimit ?? 100;
  const selectedProviderDetail =
    providerRoute !== 'auto' ? resendQuota?.providers?.[providerRoute] : undefined;
  const quotaDailyLimit = selectedProviderDetail
    ? selectedProviderDetail.dailyLimit
    : combinedDailyLimit;

  const dripScheduleSummary = useMemo(
    () =>
      computeDripScheduleSummary(
        effectiveDispatchCount,
        dripWaveSize,
        dripIntervalMinutes,
        dripStartDelayMinutes
      ),
    [effectiveDispatchCount, dripWaveSize, dripIntervalMinutes, dripStartDelayMinutes]
  );

  const subdomainCheck = useMemo(() => validateSendingSubdomainEmail(campFromEmail), [campFromEmail]);

  // Live Email HTML + Plain Text Preview
  const livePreviewPayload = useMemo(() => {
    return buildResendEmailPayload({
      fromName: campFromName || REQUIRED_FROM_NAME,
      fromEmail: campFromEmail || REQUIRED_FROM_EMAIL,
      replyTo: campReplyTo || REQUIRED_REPLY_TO_EMAIL,
      toEmail: 'subscriber@example.com',
      recipientName: 'Alex Morgan',
      subject: campSubject || 'Department of Workforce Services Update',
      previewText: campPreviewText,
      bodyText: campBodyText || 'Write your email body to preview the rendered template.',
      physicalAddress: campPhysicalAddress,
      unsubscribeUrl: `${CANONICAL_SITE_URL}/unsubscribe?token=preview-token`,
      preferencesUrl: `${CANONICAL_SITE_URL}/unsubscribe?token=preview-token`,
      campaignType: campType,
      ctaLabel: campCtaLabel,
      ctaUrl: campCtaUrl,
      waveTag: audienceTag || 'wave-1',
    });
  }, [
    campFromName,
    campFromEmail,
    campReplyTo,
    campSubject,
    campPreviewText,
    campBodyText,
    campPhysicalAddress,
    campType,
    campCtaLabel,
    campCtaUrl,
    audienceTag,
  ]);

  const liveSpamInspection = useMemo(
    () =>
      inspectEmailSpamRisk({
        subject: campSubject,
        previewText: campPreviewText,
        bodyText: campBodyText,
        ctaLabel: campCtaLabel,
        ctaUrl: campCtaUrl,
        physicalAddress: campPhysicalAddress,
        fromEmail: campFromEmail,
        replyTo: campReplyTo,
      }),
    [
      campSubject,
      campPreviewText,
      campBodyText,
      campCtaLabel,
      campCtaUrl,
      campPhysicalAddress,
      campFromEmail,
      campReplyTo,
    ]
  );

  const handleSelectComposerTemplate = (templateId: string) => {
    setSelectedTemplateId(templateId);
    const tpl = EMAIL_COMPOSER_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) return;
    setCampType(tpl.campaignType);
    setCampSubject(tpl.subject);
    setCampPreviewText(tpl.previewText);
    setCampBodyText(tpl.bodyText);
    setCampCtaLabel(tpl.ctaLabel);
    setCampCtaUrl(tpl.ctaUrl);
    reportComposerFeedback(
      `Loaded "${tpl.label}" template (${tpl.category === 'verification' ? 'Verification' : 'Alert'} layout). Review Live Preview and Send Test before broadcasting.`,
      'info'
    );
  };

  const handleLoadClaimTemplate = () => {
    handleSelectComposerTemplate('benefit_status_update');
  };

  const handleResetToApprovedTemplate = () => {
    const targetId = selectedTemplateId || EMAIL_COMPOSER_TEMPLATES[0]?.id || 'benefit_status_update';
    handleSelectComposerTemplate(targetId);
  };

  // All unique tags across every subscriber (for Audience directory filter + filtered CSV export)
  const allSubscriberTags = useMemo(() => {
    if (tagCounts.length > 0) {
      return tagCounts
        .map((entry) => [entry.tag, entry.total] as [string, number])
        .sort((a, b) => b[1] - a[1]);
    }
    const counts = new Map<string, number>();
    for (const s of subscribers) {
      for (const tag of s.tags ?? []) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [tagCounts, subscribers]);

  // Filtered subscriber directory (uses 500/page server query when paged or filtered; uses page 0 locally if <=500 total)
  const isServerDirectoryMode = dirSubscribers !== null;
  const filteredSubscribers = useMemo(() => {
    if (dirSubscribers !== null) return dirSubscribers;
    const q = subSearch.trim().toLowerCase();
    return subscribers.filter((s) => {
      if (subStatusFilter !== 'all' && s.status !== subStatusFilter) return false;
      if (subTagFilter !== 'all' && !(s.tags ?? []).includes(subTagFilter)) return false;
      if (!q) return true;
      return (
        s.email.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        (s.source || s.consentSource).toLowerCase().includes(q) ||
        (s.tags ?? []).some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [dirSubscribers, subscribers, subSearch, subStatusFilter, subTagFilter]);

  const totalMatchingDirectory = isServerDirectoryMode
    ? dirFilteredTotal ?? filteredSubscribers.length
    : subSearch.trim() || subStatusFilter !== 'all' || subTagFilter !== 'all'
    ? filteredSubscribers.length
    : kpiStats.total;
  const dirTotalPages = Math.max(1, Math.ceil(totalMatchingDirectory / SUBSCRIBERS_PAGE_SIZE));
  const dirRangeStart = totalMatchingDirectory === 0 ? 0 : dirPage * SUBSCRIBERS_PAGE_SIZE + 1;
  const dirRangeEnd = Math.min(totalMatchingDirectory, dirPage * SUBSCRIBERS_PAGE_SIZE + filteredSubscribers.length);

  const handleExportFilteredSubscribersCsv = async () => {
    if (totalMatchingDirectory === 0 && filteredSubscribers.length === 0) {
      showStatusMessage('No subscribers match the current filters to export.', 'info');
      return;
    }

    let exportRows = filteredSubscribers;
    if (totalMatchingDirectory > filteredSubscribers.length) {
      setIsExportingFiltered(true);
      showStatusMessage(
        `Fetching all ${totalMatchingDirectory.toLocaleString()} matching subscribers (500/page)...`,
        'info'
      );
      try {
        const collected: NewsletterSubscriberRecord[] = [];
        let offset = 0;
        let hasMore = true;
        while (hasMore && offset < 25000) {
          const params = new URLSearchParams({
            limit: String(SUBSCRIBERS_PAGE_SIZE),
            offset: String(offset),
          });
          if (debouncedSubSearch) params.set('search', debouncedSubSearch);
          if (subStatusFilter !== 'all') params.set('status', subStatusFilter);
          if (subTagFilter !== 'all') params.set('tag', subTagFilter);
          const res = await authedFetch(`/api/admin/newsletter/subscribers?${params.toString()}`);
          const parsed = await readApiJson<{
            subscribers?: NewsletterSubscriberRecord[];
            hasMore?: boolean;
          }>(res);
          if (!parsed.ok) break;
          const pageRows = parsed.data.subscribers ?? [];
          collected.push(...pageRows);
          hasMore = Boolean(parsed.data.hasMore) && pageRows.length > 0;
          offset += SUBSCRIBERS_PAGE_SIZE;
        }
        if (collected.length > 0) exportRows = collected;
      } catch {
        // Fallback to current page rows
      } finally {
        setIsExportingFiltered(false);
      }
    }

    const statusSlug = subStatusFilter === 'all' ? 'all' : subStatusFilter;
    const tagSlug =
      subTagFilter === 'all'
        ? 'all-tags'
        : subTagFilter.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 32);
    const dateStamp = new Date().toISOString().slice(0, 10);
    const filename = `abundant-subscribers-${statusSlug}-${tagSlug}-${dateStamp}.csv`;
    triggerCsvDownload(filename, buildSubscribersCsv(exportRows));
    showStatusMessage(
      `Exported ${exportRows.length.toLocaleString()} filtered subscriber${
        exportRows.length === 1 ? '' : 's'
      } to ${filename}.`,
      'success'
    );
  };

  // ---------------------------------------------------------------------------
  // Import Handlers
  // ---------------------------------------------------------------------------
  const handleClearUploadedFile = () => {
    setUploadedFileName('');
    setUploadedRawText('');
    setCsvDelimiter('auto');
    setFileRows([]);
    setImportSummary(null);
  };

  const handleDownloadSampleCsv = () => {
    const sampleCsv = [
      '"Email","Full Name","Tags"',
      '"claimant.one@example.com","Jordan Taylor","wave-1"',
      '"claimant.two@example.com","Morgan Lee","wave-1"',
    ].join('\r\n');
    triggerCsvDownload('dws-subscriber-import-template.csv', sampleCsv);
    reportImportFeedback('Downloaded sample CSV template (Email, Full Name, Tags).', 'info');
  };

  const handleCsvDelimiterChange = (nextDelim: 'auto' | ImportDelimiter) => {
    setCsvDelimiter(nextDelim);
    if (!uploadedRawText) return;
    const { rows } = parseDelimitedMatrix(
      uploadedRawText,
      nextDelim === 'auto' ? undefined : nextDelim
    );
    setFileRows(rows);
    if (rows.length > 0) {
      setFileMapping(detectColumnMapping(rows));
    }
  };

  const processUploadedFile = async (file: File) => {
    const lowerName = file.name.toLowerCase();
    setImportSummary(null);
    setImportActionStatus(null);
    try {
      if (lowerName.endsWith('.xlsx')) {
        const buffer = await file.arrayBuffer();
        const rows = parseXlsxBufferToRows(buffer);
        if (rows.length === 0) {
          showStatusMessage('No rows found inside the uploaded spreadsheet.', 'error');
          return;
        }
        setUploadedFileName(file.name);
        setUploadedRawText('');
        setCsvDelimiter('auto');
        setFileRows(rows);
        setFileMapping(detectColumnMapping(rows));
        return;
      }

      const text = await file.text();
      const { delimiter, rows } = parseDelimitedMatrix(text);
      if (rows.length === 0) {
        showStatusMessage('The uploaded CSV/text file contains no readable rows.', 'error');
        return;
      }
      setUploadedFileName(file.name);
      setUploadedRawText(text);
      setCsvDelimiter(delimiter);
      setFileRows(rows);
      setFileMapping(detectColumnMapping(rows));
    } catch {
      showStatusMessage('Could not parse the selected file. Please verify it is CSV, TSV, TXT, or XLSX.', 'error');
    }
  };

  const commitBatchEntries = async (
    entries: Array<{ email: string; name?: string; tags?: string[] }>,
    rejectedPreCheck: RejectedImportRow[],
    skippedDuplicatePreCheck: number,
    skippedSuppressedPreCheck: number,
    sourceLabel: string
  ) => {
    if (entries.length === 0) {
      setImportSummary({
        added: 0,
        skippedDuplicate: skippedDuplicatePreCheck,
        skippedSuppressed: skippedSuppressedPreCheck,
        rejectedInvalid: rejectedPreCheck.length,
        rejectedRows: rejectedPreCheck,
      });
      showStatusMessage('No new eligible subscribers to add from this batch.', 'info');
      return;
    }

    setIsImporting(true);
    setImportActionStatus(null);
    setImportProgressText('');
    const CHUNK_SIZE = 200;
    let totalAdded = 0;
    let serverDuplicates = 0;
    let serverSuppressed = 0;
    const allRejected = [...rejectedPreCheck];
    let latestSubscribers = subscribers;

    try {
      const totalChunks = Math.ceil(entries.length / CHUNK_SIZE);
      for (let i = 0; i < entries.length; i += CHUNK_SIZE) {
        const chunk = entries.slice(i, i + CHUNK_SIZE);
        const chunkIdx = Math.floor(i / CHUNK_SIZE) + 1;
        const isLastChunk = i + CHUNK_SIZE >= entries.length;
        setImportProgressText(
          `Importing chunk ${chunkIdx} of ${totalChunks} (${Math.min(i + chunk.length, entries.length).toLocaleString()} / ${entries.length.toLocaleString()})...`
        );
        const res = await authedFetch('/api/admin/newsletter/import-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            entries: chunk,
            source: sourceLabel,
            batchTags: parsedBatchTags,
            skipListReturn: !isLastChunk,
          }),
        });
        const { ok, data } = await readApiJson<{
          error?: string;
          added?: number;
          skippedDuplicate?: number;
          skippedSuppressed?: number;
          rejectedInvalid?: number;
          rejectedRows?: RejectedImportRow[];
          subscribers?: NewsletterSubscriberRecord[];
          subscriberCounts?: SubscriberCountsSummary;
          tagCounts?: SubscriberTagCount[];
        }>(res);
        if (!ok) {
          reportImportFeedback(data.error || 'Batch import failed and rolled back.', 'error');
          return;
        }
        totalAdded += Number(data.added ?? 0);
        serverDuplicates += Number(data.skippedDuplicate ?? 0);
        serverSuppressed += Number(data.skippedSuppressed ?? 0);
        if (Array.isArray(data.rejectedRows)) {
          allRejected.push(...data.rejectedRows);
        }
        if (Array.isArray(data.subscribers)) {
          latestSubscribers = data.subscribers;
        }
        if (data.subscriberCounts) setSubscriberCounts?.(data.subscriberCounts);
        if (Array.isArray(data.tagCounts)) setTagCounts?.(data.tagCounts);
      }

      setSubscribers(latestSubscribers);
      setDirReloadSeq((s) => s + 1);
      const summary = {
        added: totalAdded,
        skippedDuplicate: skippedDuplicatePreCheck + serverDuplicates,
        skippedSuppressed: skippedSuppressedPreCheck + serverSuppressed,
        rejectedInvalid: allRejected.length,
        rejectedRows: allRejected,
      };
      setImportSummary(summary);
      if (summary.added > 0) {
        recordDailyWriteGuardEvent(
          'import',
          `Imported ${summary.added.toLocaleString()} contacts`,
          estimateImportWrites(summary.added)
        );
      }
      reportImportFeedback(
        `Import complete: ${summary.added} added, ${summary.skippedDuplicate} duplicates, ${summary.skippedSuppressed} suppressed preserved, ${summary.rejectedInvalid} invalid.`,
        summary.added > 0 ? 'success' : 'info'
      );
      if (importPath === 'file') {
        setFileRows([]);
        setUploadedFileName('');
        setUploadedRawText('');
      } else if (importPath === 'paste') {
        setPasteText('');
      }
    } catch (err) {
      if (totalAdded > 0) {
        try {
          const refreshRes = await authedFetch('/api/admin/newsletter?limit=500&offset=0');
          const refreshed = await readApiJson<{
            subscribers?: NewsletterSubscriberRecord[];
            subscriberCounts?: SubscriberCountsSummary;
            tagCounts?: SubscriberTagCount[];
          }>(refreshRes);
          if (refreshed.ok && Array.isArray(refreshed.data.subscribers)) {
            setSubscribers(refreshed.data.subscribers);
            if (refreshed.data.subscriberCounts) setSubscriberCounts?.(refreshed.data.subscriberCounts);
            if (Array.isArray(refreshed.data.tagCounts)) setTagCounts?.(refreshed.data.tagCounts);
          }
        } catch {
          // Keep primary error visible
        }
      }
      reportImportFeedback(
        err instanceof Error ? err.message : 'Network error during transactional subscriber import.',
        'error'
      );
    } finally {
      setIsImporting(false);
      setImportProgressText('');
    }
  };

  const handleManualSingleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setImportActionStatus(null);
    if (!singleSyntaxValid) {
      reportImportFeedback('Enter a valid email address before adding.', 'error');
      singleEmailRef.current?.focus();
      return;
    }

    if (singleExistingStatus) {
      if (SUPPRESSED_SUBSCRIBER_STATUSES.has(singleExistingStatus)) {
        reportImportFeedback(
          `${singleNormalized} is marked "${singleExistingStatus}" and cannot be silently re-subscribed.`,
          'error'
        );
      } else {
        reportImportFeedback(`${singleNormalized} is already in your subscriber database.`, 'info');
      }
      singleEmailRef.current?.focus();
      return;
    }

    const rowTags = normalizeTagList([...parsedBatchTags, ...normalizeTagList(singleTag)]);
    setIsImporting(true);
    try {
      const res = await authedFetch('/api/admin/newsletter/subscribers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: singleNormalized,
          name: singleName.trim(),
          tags: rowTags,
          source: batchSource.trim() || 'Manual Single Entry',
        }),
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        added?: number;
        skippedSuppressed?: number;
        subscribers?: NewsletterSubscriberRecord[];
        subscriberCounts?: SubscriberCountsSummary;
        tagCounts?: SubscriberTagCount[];
      }>(res);
      if (!ok) {
        reportImportFeedback(data.error || 'Could not save subscriber.', 'error');
        return;
      }
      if (Array.isArray(data.subscribers)) {
        setSubscribers(data.subscribers);
      }
      if (data.subscriberCounts) setSubscriberCounts?.(data.subscriberCounts);
      if (Array.isArray(data.tagCounts)) setTagCounts?.(data.tagCounts);
      setDirReloadSeq((s) => s + 1);
      if (Number(data.added ?? 0) > 0) {
        setSessionAddedList((prev) => [
          { email: singleNormalized, name: singleName.trim(), tags: rowTags },
          ...prev,
        ]);
        reportImportFeedback(`Added ${singleNormalized}`, 'success');
      } else if (Number(data.skippedSuppressed ?? 0) > 0) {
        reportImportFeedback(`${singleNormalized} is suppressed and was preserved.`, 'error');
      } else {
        reportImportFeedback(`${singleNormalized} already exists.`, 'info');
      }
      setSingleEmail('');
      setSingleName('');
    } catch (err) {
      reportImportFeedback(err instanceof Error ? err.message : 'Network error saving subscriber.', 'error');
    } finally {
      setIsImporting(false);
      requestAnimationFrame(() => singleEmailRef.current?.focus());
    }
  };

  const handleUrlImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importUrl.trim()) return;
    setIsImporting(true);
    setImportActionStatus(null);
    try {
      const res = await authedFetch('/api/admin/newsletter/import-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: importUrl.trim(),
          consentSource: batchSource.trim() || 'Google Drive / Sheets Import',
        }),
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        message?: string;
        added?: number;
        subscribers?: NewsletterSubscriberRecord[];
        subscriberCounts?: SubscriberCountsSummary;
        tagCounts?: SubscriberTagCount[];
      }>(res);
      if (!ok) {
        reportImportFeedback(data.error || 'Could not import from URL.', 'error');
        return;
      }
      setSubscribers(data.subscribers || []);
      if (data.subscriberCounts) setSubscriberCounts?.(data.subscriberCounts);
      if (Array.isArray(data.tagCounts)) setTagCounts?.(data.tagCounts);
      setDirReloadSeq((s) => s + 1);
      setImportUrl('');
      const urlAdded = Number(data.added ?? 0);
      if (urlAdded > 0) {
        recordDailyWriteGuardEvent(
          'import',
          `Imported ${urlAdded.toLocaleString()} contacts (URL)`,
          estimateImportWrites(urlAdded)
        );
      }
      reportImportFeedback(data.message || `Imported ${urlAdded} subscribers.`, 'success');
    } catch (err) {
      reportImportFeedback(err instanceof Error ? err.message : 'Network error fetching subscriber URL.', 'error');
    } finally {
      setIsImporting(false);
    }
  };

  const handleSyncResendContacts = async () => {
    setIsSyncingResend(true);
    setImportActionStatus(null);
    try {
      const res = await authedFetch('/api/admin/newsletter/import-resend', { method: 'POST' });
      const { ok, data } = await readApiJson<{
        error?: string;
        message?: string;
        subscribers?: NewsletterSubscriberRecord[];
        subscriberCounts?: SubscriberCountsSummary;
        tagCounts?: SubscriberTagCount[];
      }>(res);
      if (!ok) {
        reportImportFeedback(data.error || 'Could not sync contacts from Resend.', 'error');
        return;
      }
      setSubscribers(data.subscribers || []);
      if (data.subscriberCounts) setSubscriberCounts?.(data.subscriberCounts);
      if (Array.isArray(data.tagCounts)) setTagCounts?.(data.tagCounts);
      setDirReloadSeq((s) => s + 1);
      const syncedCount = Array.isArray(data.subscribers) ? data.subscribers.length : 0;
      if (syncedCount > 0) {
        recordDailyWriteGuardEvent(
          'import',
          'Synced contacts from Resend',
          estimateImportWrites(Math.min(syncedCount, 200))
        );
      }
      reportImportFeedback(data.message || 'Synced subscribers from Resend.', 'success');
    } catch (err) {
      reportImportFeedback(
        err instanceof Error ? err.message : 'Network error contacting Resend Contacts API.',
        'error'
      );
    } finally {
      setIsSyncingResend(false);
    }
  };

  const handleImportPortalEmails = async () => {
    const emailMap = new Map<string, string>();
    for (const s of sessions) {
      const bioEmail = s.bioData?.email?.trim().toLowerCase() ?? '';
      const bioName = [s.bioData?.firstName, s.bioData?.lastName].filter(Boolean).join(' ').trim();
      if (bioEmail.includes('@') && !emailMap.has(bioEmail)) emailMap.set(bioEmail, bioName);
      const contactEmail = s.contact.trim().toLowerCase();
      if (contactEmail.includes('@') && !emailMap.has(contactEmail)) {
        emailMap.set(contactEmail, bioName || s.username || '');
      }
    }
    for (const acc of accounts) {
      const accEmail = acc.email.trim().toLowerCase();
      if (accEmail.includes('@') && !emailMap.has(accEmail)) {
        emailMap.set(accEmail, acc.fullName || '');
      }
    }
    if (emailMap.size === 0) {
      reportImportFeedback('No portal or registered account emails available yet.', 'info');
      return;
    }
    setIsImportingPortal(true);
    setImportActionStatus(null);
    try {
      const entries = Array.from(emailMap.entries()).map(([email, name]) => ({ email, name }));
      const res = await authedFetch('/api/admin/newsletter/import-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entries,
          source: 'Portal Records Opt-In',
          batchTags: parsedBatchTags,
        }),
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        message?: string;
        subscribers?: NewsletterSubscriberRecord[];
        subscriberCounts?: SubscriberCountsSummary;
        tagCounts?: SubscriberTagCount[];
      }>(res);
      if (!ok) {
        reportImportFeedback(data.error || 'Failed to import portal emails.', 'error');
        return;
      }
      setSubscribers(data.subscribers || []);
      if (data.subscriberCounts) setSubscriberCounts?.(data.subscriberCounts);
      if (Array.isArray(data.tagCounts)) setTagCounts?.(data.tagCounts);
      setDirReloadSeq((s) => s + 1);
      reportImportFeedback(data.message || 'Imported portal emails.', 'success');
    } catch (err) {
      reportImportFeedback(
        err instanceof Error ? err.message : 'Network error importing portal emails.',
        'error'
      );
    } finally {
      setIsImportingPortal(false);
    }
  };

  const handleToggleSubscriberStatus = async (sub: NewsletterSubscriberRecord) => {
    const nextStatus: SubscriberStatus = sub.status === 'subscribed' ? 'unsubscribed' : 'subscribed';
    try {
      const res = await authedFetch(`/api/admin/newsletter/subscribers/${encodeURIComponent(sub.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: nextStatus,
          reason: nextStatus === 'unsubscribed' ? 'Manual admin suppression' : '',
        }),
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        subscribers?: NewsletterSubscriberRecord[];
        subscriberCounts?: SubscriberCountsSummary;
        tagCounts?: SubscriberTagCount[];
      }>(res);
      if (ok) {
        setSubscribers(data.subscribers || []);
        if (data.subscriberCounts) setSubscriberCounts?.(data.subscriberCounts);
        if (Array.isArray(data.tagCounts)) setTagCounts?.(data.tagCounts);
        setDirReloadSeq((s) => s + 1);
        reportImportFeedback(`${sub.email} updated to ${nextStatus}.`, 'info');
      } else {
        reportImportFeedback(data.error || 'Failed to update subscriber status.', 'error');
      }
    } catch (err) {
      reportImportFeedback(
        err instanceof Error ? err.message : 'Failed to update subscriber status.',
        'error'
      );
    }
  };

  const handleDeleteSubscriber = async (id: string) => {
    try {
      const res = await authedFetch(`/api/admin/newsletter/subscribers/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        subscribers?: NewsletterSubscriberRecord[];
        subscriberCounts?: SubscriberCountsSummary;
        tagCounts?: SubscriberTagCount[];
      }>(res);
      if (ok) {
        setSubscribers(data.subscribers || []);
        if (data.subscriberCounts) setSubscriberCounts?.(data.subscriberCounts);
        if (Array.isArray(data.tagCounts)) setTagCounts?.(data.tagCounts);
        setDirReloadSeq((s) => s + 1);
        reportImportFeedback('Subscriber deleted.', 'info');
      } else {
        reportImportFeedback(data.error || 'Failed to delete subscriber.', 'error');
      }
    } catch (err) {
      reportImportFeedback(err instanceof Error ? err.message : 'Failed to delete subscriber.', 'error');
    }
  };

  // ---------------------------------------------------------------------------
  // Campaign Send & Progress Loop
  // ---------------------------------------------------------------------------
  const handleSendTest = async () => {
    setComposerStatus(null);
    if (!subdomainCheck.ok) {
      reportComposerFeedback(subdomainCheck.error || 'Invalid sending subdomain.', 'error');
      return;
    }
    if (!testEmailInput.trim()) {
      reportComposerFeedback('Enter at least one destination email in Test Inbox Address(es).', 'error');
      return;
    }
    if (!campSubject.trim() || !campBodyText.trim()) {
      reportComposerFeedback('Subject line and email body are required before sending a test.', 'error');
      return;
    }
    setIsSending(true);
    setSendingMode('test');
    try {
      const res = await authedFetch('/api/admin/newsletter/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'test',
          campaignType: campType,
          fromName: campFromName,
          fromEmail: campFromEmail,
          replyTo: campReplyTo,
          subject: campSubject,
          previewText: campPreviewText,
          bodyText: campBodyText,
          ctaLabel: campCtaLabel,
          ctaUrl: campCtaUrl,
          physicalAddress: campPhysicalAddress,
          testEmails: testEmailInput,
          providerRoute,
        }),
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        message?: string;
        testedAddresses?: string[];
        resendQuota?: ResendQuotaStatus;
      }>(res);
      if (data.resendQuota) {
        setResendQuota?.(data.resendQuota);
      }
      if (!ok) {
        reportComposerFeedback(data.error || 'Test send failed.', 'error');
        return;
      }
      if (Array.isArray(data.testedAddresses)) {
        setLastTestedSeeds(data.testedAddresses);
      }
      reportComposerFeedback(data.message || 'Test email sent.', 'success');
    } catch (err) {
      reportComposerFeedback(err instanceof Error ? err.message : 'Network error sending test email.', 'error');
    } finally {
      setIsSending(false);
      setSendingMode(null);
    }
  };

  const handleBulkBroadcast = async () => {
    setComposerStatus(null);
    if (!subdomainCheck.ok) {
      reportComposerFeedback(subdomainCheck.error || 'Invalid sending subdomain.', 'error');
      return;
    }
    if (!campSubject.trim() || !campBodyText.trim()) {
      reportComposerFeedback('Subject line and email body are required before sending.', 'error');
      return;
    }
    if (effectiveDispatchCount === 0) {
      reportComposerFeedback(
        targetAudienceCount > 0 && excludeFlaggedBeforeDispatch
          ? `All ${targetAudienceCount} active recipients in this audience were flagged by the pre-dispatch spam & bounce check. Review or clean the flagged list before sending.`
          : 'No active subscribed recipients match the selected audience. Add or import subscribers first, or use Send Test (up to 5).',
        'error'
      );
      return;
    }
    if (
      effectiveDispatchCount > 500 &&
      largeSendConfirmText.trim().toUpperCase() !== `SEND ${effectiveDispatchCount}`
    ) {
      reportComposerFeedback(
        `Safety confirmation required: type "SEND ${effectiveDispatchCount}" before broadcasting to more than 500 subscribers.`,
        'error'
      );
      return;
    }

    const useComposeCustomAlloc = composeCustomAllocEnabled && providerRoute === 'auto';
    const initialExcludedComposeProviders = new Set<EmailProviderId>();
    if (useComposeCustomAlloc) {
      let positiveTotal = 0;
      for (const pid of configuredProviders) {
        const val = Math.max(0, Math.floor(Number(composeAllocations[pid] ?? 0)));
        if (val === 0) {
          initialExcludedComposeProviders.add(pid);
        } else {
          positiveTotal += val;
        }
      }
      if (positiveTotal <= 0) {
        reportComposerFeedback(
          'All mailers are set to 0. Set at least one mailer above 0 or click Auto-Fill Safe Split.',
          'error'
        );
        return;
      }
    }

    setIsSending(true);
    setSendingMode('broadcast');
    setSendProgress({
      total: effectiveDispatchCount,
      processed: 0,
      sent: 0,
      failed: 0,
      suppressedSkipped: 0,
    });
    try {
      const prepRes = await authedFetch('/api/admin/newsletter/campaigns/prepare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          campaignType: campType,
          fromName: campFromName,
          fromEmail: campFromEmail,
          replyTo: campReplyTo,
          subject: campSubject,
          previewText: campPreviewText,
          bodyText: campBodyText,
          ctaLabel: campCtaLabel,
          ctaUrl: campCtaUrl,
          physicalAddress: campPhysicalAddress,
          audienceTag,
          batchDelayMs,
          providerRoute,
          excludeFlagged: excludeFlaggedBeforeDispatch,
        }),
      });
      const { ok: prepOk, data: prepData } = await readApiJson<{
        error?: string;
        campaignId?: string;
        recipientIds?: string[];
        preDispatchExcludedCount?: number;
      }>(prepRes);
      if (!prepOk) {
        reportComposerFeedback(prepData.error || 'Could not initialize campaign.', 'error');
        setSendProgress(null);
        return;
      }

      const campaignId = String(prepData.campaignId);
      const recipientIds = (prepData.recipientIds || []) as string[];
      const preDispatchExcluded = Number(prepData.preDispatchExcludedCount ?? 0);
      const total = recipientIds.length;
      let processed = 0;
      let sent = 0;
      let failed = 0;
      let suppressedSkipped = preDispatchExcluded;
      let firstBatchError = '';
      let remainingComposeBudget: MailerSendAllocationMap = useComposeCustomAlloc
        ? { ...composeAllocations }
        : {};

      for (let i = 0; i < recipientIds.length; i += 100) {
        if (i > 0) {
          await new Promise((r) => setTimeout(r, batchDelayMs));
        }
        const chunkIds = recipientIds.slice(i, i + 100);
        const chunkAllocations = useComposeCustomAlloc
          ? sliceBatchProviderAllocations(
              remainingComposeBudget,
              chunkIds.length,
              configuredProviders,
              initialExcludedComposeProviders
            )
          : undefined;
        const batchRes = await authedFetch('/api/admin/newsletter/campaigns/send-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            campaignId,
            recipientIds: chunkIds,
            campaignType: campType,
            fromName: campFromName,
            fromEmail: campFromEmail,
            replyTo: campReplyTo,
            subject: campSubject,
            previewText: campPreviewText,
            bodyText: campBodyText,
            ctaLabel: campCtaLabel,
            ctaUrl: campCtaUrl,
            physicalAddress: campPhysicalAddress,
            audienceTag,
            batchDelayMs,
            providerRoute,
            providerAllocations: chunkAllocations,
            excludeFlagged: excludeFlaggedBeforeDispatch,
          }),
        });
        const { ok: batchOk, data: batchData } = await readApiJson<{
          error?: string;
          errors?: string[];
          sentCount?: number;
          failedCount?: number;
          suppressedSkipped?: number;
          dailyQuotaExceeded?: boolean;
          providerCounts?: Partial<Record<EmailProviderId, number>>;
          resendQuota?: ResendQuotaStatus;
        }>(batchRes);
        let remainingQuotaAfterBatch: number | null = null;
        if (batchData.resendQuota) {
          setResendQuota?.(batchData.resendQuota);
          const q = batchData.resendQuota;
          remainingQuotaAfterBatch =
            providerRoute === 'auto'
              ? (q.configuredProviders ?? []).reduce(
                  (sum, id) => sum + Math.max(0, q.providers?.[id]?.remainingLast24h ?? 0),
                  0
                )
              : Math.max(0, q.providers?.[providerRoute]?.remainingLast24h ?? 0);
        }
        processed += chunkIds.length;
        if (batchOk) {
          if (useComposeCustomAlloc && batchData.providerCounts) {
            remainingComposeBudget = deductSentCountsFromBudget(
              remainingComposeBudget,
              batchData.providerCounts
            );
          }
          sent += Number(batchData.sentCount ?? 0);
          failed += Number(batchData.failedCount ?? 0);
          suppressedSkipped += Number(batchData.suppressedSkipped ?? 0);
          if (!firstBatchError && Array.isArray(batchData.errors) && batchData.errors[0]) {
            firstBatchError = batchData.errors[0];
          }
        } else {
          failed += chunkIds.length;
          if (!firstBatchError && batchData.error) {
            firstBatchError = batchData.error;
          }
        }
        setSendProgress({ total, processed, sent, failed, suppressedSkipped });
        const hasMoreChunks = i + 100 < recipientIds.length;
        const quotaDepletedForRemaining =
          hasMoreChunks && remainingQuotaAfterBatch !== null && remainingQuotaAfterBatch <= 0;
        if (batchData.dailyQuotaExceeded || batchRes.status === 429 || quotaDepletedForRemaining) {
          if (!firstBatchError) {
            firstBatchError = `Daily sending quota (${quotaDailyLimit}/24h) reached. Remaining chunks paused cleanly so you can resume after rollover.`;
          }
          break;
        }
      }

      const doneRes = await authedFetch('/api/admin/newsletter/campaigns/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ campaignId }),
      });
      const { ok: doneOk, data: doneData } = await readApiJson<{
        campaign?: NewsletterCampaignRecord;
      }>(doneRes);
      if (doneOk && doneData.campaign) {
        const completedCampaign = doneData.campaign;
        setCampaigns((prev) => [completedCampaign, ...prev.filter((c) => c.id !== completedCampaign.id)]);
      }
      setLargeSendConfirmText('');
      await onRefreshDashboard();
      const summaryMsg =
        sent === 0 && firstBatchError
          ? `Broadcast failed: ${firstBatchError}`
          : `Broadcast complete: ${sent} sent${failed > 0 ? `, ${failed} failed` : ''}${
              suppressedSkipped > 0 ? `, ${suppressedSkipped} skipped via suppression check` : ''
            }.${firstBatchError ? ` (${firstBatchError})` : ''}`;
      if (sent > 0) {
        setConfettiKey((prev) => prev + 1);
      }
      reportComposerFeedback(summaryMsg, sent > 0 ? 'success' : 'error');
    } catch (err) {
      reportComposerFeedback(
        err instanceof Error ? err.message : 'Network error during batch broadcast.',
        'error'
      );
    } finally {
      setIsSending(false);
      setSendingMode(null);
    }
  };

  const handleScheduleDrip = async () => {
    setComposerStatus(null);
    if (!subdomainCheck.ok) {
      reportComposerFeedback(subdomainCheck.error || 'Invalid sending subdomain.', 'error');
      return;
    }
    if (!campSubject.trim() || !campBodyText.trim()) {
      reportComposerFeedback('Subject line and email body are required before scheduling a drip queue.', 'error');
      return;
    }
    if (effectiveDispatchCount === 0) {
      reportComposerFeedback(
        targetAudienceCount > 0 && excludeFlaggedBeforeDispatch
          ? `All ${targetAudienceCount} active recipients were flagged by the pre-dispatch spam & bounce check. Review or clean flagged addresses before queuing.`
          : 'No active subscribed recipients match the selected audience. Add or import subscribers first.',
        'error'
      );
      return;
    }
    if (
      effectiveDispatchCount > 500 &&
      largeSendConfirmText.trim().toUpperCase() !== `SEND ${effectiveDispatchCount}`
    ) {
      reportComposerFeedback(
        `Safety confirmation required: type "SEND ${effectiveDispatchCount}" before queuing more than 500 subscribers.`,
        'error'
      );
      return;
    }

    setIsSending(true);
    setSendingMode('drip');
    setSendProgress({
      mode: 'queuing',
      total: effectiveDispatchCount,
      processed: 0,
      sent: 0,
      failed: 0,
      suppressedSkipped: 0,
    });
    try {
      const prepRes = await authedFetch('/api/admin/newsletter/drip/prepare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          campaignType: campType,
          fromName: campFromName,
          fromEmail: campFromEmail,
          replyTo: campReplyTo,
          subject: campSubject,
          previewText: campPreviewText,
          bodyText: campBodyText,
          ctaLabel: campCtaLabel,
          ctaUrl: campCtaUrl,
          physicalAddress: campPhysicalAddress,
          audienceTag,
          providerRoute,
          waveSize: dripWaveSize,
          intervalMinutes: dripIntervalMinutes,
          startDelayMinutes: dripStartDelayMinutes,
          orderByWaves: dripOrderByWaves,
        }),
      });
      const { ok: prepOk, data: prepData } = await readApiJson<{
        error?: string;
        dripId?: string;
        recipientIds?: string[];
      }>(prepRes);
      if (!prepOk || !prepData.dripId) {
        reportComposerFeedback(prepData.error || 'Could not initialize batch automation.', 'error');
        setSendProgress(null);
        return;
      }

      const dripId = String(prepData.dripId);
      const recipientIds = Array.isArray(prepData.recipientIds) ? prepData.recipientIds.map(String) : [];
      const total = recipientIds.length;
      let processed = 0;
      let queuedTotal = 0;
      let excludedTotal = 0;
      let chunkError = '';

      setSendProgress({
        mode: 'queuing',
        total,
        processed: 0,
        sent: 0,
        failed: 0,
        suppressedSkipped: 0,
      });

      const ENQUEUE_CHUNK_SIZE = 200;
      for (let i = 0; i < recipientIds.length; i += ENQUEUE_CHUNK_SIZE) {
        const slice = recipientIds.slice(i, i + ENQUEUE_CHUNK_SIZE);
        const enqRes = await authedFetch(
          `/api/admin/newsletter/drip/${encodeURIComponent(dripId)}/enqueue`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              subscriberIds: slice,
              excludeFlagged: excludeFlaggedBeforeDispatch,
            }),
          }
        );
        const { ok: enqOk, data: enqData } = await readApiJson<{
          error?: string;
          queuedAdded?: number;
          excludedCount?: number;
        }>(enqRes);
        processed += slice.length;
        if (!enqOk) {
          chunkError = enqData.error || 'Failed while queuing a recipient chunk.';
          setSendProgress({
            mode: 'queuing',
            total,
            processed,
            sent: queuedTotal,
            failed: slice.length,
            suppressedSkipped: excludedTotal,
          });
          break;
        }
        queuedTotal += Number(enqData.queuedAdded ?? 0);
        excludedTotal += Number(enqData.excludedCount ?? 0);
        setSendProgress({
          mode: 'queuing',
          total,
          processed,
          sent: queuedTotal,
          failed: 0,
          suppressedSkipped: excludedTotal,
        });
      }

      if (chunkError && queuedTotal === 0) {
        reportComposerFeedback(chunkError, 'error');
        return;
      }

      if (queuedTotal === 0) {
        reportComposerFeedback(
          `All ${total} active recipients were excluded by the pre-dispatch check or already unsubscribed.`,
          'error'
        );
        return;
      }

      let batch1Note = '';
      let batch1Failed = false;
      if (dripStartDelayMinutes === 0) {
        reportComposerFeedback(
          `Queued ${queuedTotal} recipients — launching Batch 1 now...`,
          'info'
        );
        const runRes = await authedFetch(
          `/api/admin/newsletter/drip/${encodeURIComponent(dripId)}/run-now`,
          { method: 'POST' }
        );
        const { ok: runOk, data: runData } = await readApiJson<{
          error?: string;
          sentCount?: number;
          failedCount?: number;
          dailyQuotaExceeded?: boolean;
          dripCampaigns?: DripCampaignRecord[];
          resendQuota?: ResendQuotaStatus;
        }>(runRes);
        if (runData.resendQuota) {
          setResendQuota?.(runData.resendQuota);
        }
        if (Array.isArray(runData.dripCampaigns)) {
          setDripCampaigns(runData.dripCampaigns);
        }
        if (!runOk) {
          batch1Failed = true;
          batch1Note = ` Queue saved, but Batch 1 returned: ${runData.error || 'Click Run Next Batch to retry.'}`;
        } else {
          batch1Note = ` Batch 1 dispatched (${Number(runData.sentCount ?? 0)} sent${
            Number(runData.failedCount ?? 0) > 0 ? `, ${Number(runData.failedCount ?? 0)} failed` : ''
          }).`;
        }
      }

      setLargeSendConfirmText('');
      await onRefreshDashboard();
      const excludedNote =
        excludedTotal > 0
          ? ` (${excludedTotal} flagged email${excludedTotal === 1 ? '' : 's'} auto-excluded)`
          : '';
      const partialWarn = chunkError ? ` Partial queue warning: ${chunkError}` : '';
      reportComposerFeedback(
        `Scheduled batch automation for ${queuedTotal} recipients (${dripWaveSize}/batch every ${dripIntervalMinutes}m)${excludedNote}.${batch1Note}${partialWarn}`,
        batch1Failed || Boolean(chunkError) ? 'error' : 'success'
      );
    } catch (err) {
      reportComposerFeedback(
        err instanceof Error ? err.message : 'Network error scheduling batch automation.',
        'error'
      );
    } finally {
      setIsSending(false);
      setSendingMode(null);
      setSendProgress(null);
    }
  };

  const handleDripControlAction = async (
    dripId: string,
    action: 'run-now' | 'pause' | 'resume' | 'cancel'
  ) => {
    setDripActionBusyId(dripId);
    try {
      const res = await authedFetch(
        `/api/admin/newsletter/drip/${encodeURIComponent(dripId)}/${action}`,
        { method: 'POST' }
      );
      const { ok, data } = await readApiJson<{
        error?: string;
        message?: string;
        dripCampaigns?: DripCampaignRecord[];
        resendQuota?: ResendQuotaStatus;
        dailyQuotaExceeded?: boolean;
      }>(res);
      if (data.resendQuota) {
        setResendQuota?.(data.resendQuota);
      }
      if (!ok) {
        if (Array.isArray(data.dripCampaigns)) {
          setDripCampaigns(data.dripCampaigns);
        }
        reportComposerFeedback(data.error || `Failed to ${action} drip queue.`, 'error');
        return;
      }
      if (Array.isArray(data.dripCampaigns)) {
        setDripCampaigns(data.dripCampaigns);
      }
      await onRefreshDashboard();
      if (inspectedDripId === dripId) {
        void handleInspectDripItems(dripId, true);
      }
      reportComposerFeedback(
        data.message || 'Drip queue updated.',
        data.dailyQuotaExceeded ? 'error' : 'info'
      );
    } catch (err) {
      reportComposerFeedback(
        err instanceof Error ? err.message : 'Network error updating drip queue.',
        'error'
      );
    } finally {
      setDripActionBusyId(null);
    }
  };

  const handleInspectDripItems = async (dripId: string, forceOpen = false) => {
    if (!forceOpen && inspectedDripId === dripId) {
      setInspectedDripId(null);
      setInspectedDripItems([]);
      return;
    }
    setInspectedDripId(dripId);
    setLoadingDripItems(true);
    try {
      const res = await authedFetch(`/api/admin/newsletter/drip/${encodeURIComponent(dripId)}/items`);
      const { ok, data } = await readApiJson<{ items?: DripQueueItemRecord[]; error?: string }>(res);
      if (!ok) {
        showStatusMessage(data.error || 'Could not load queue items.', 'error');
        setInspectedDripItems([]);
        return;
      }
      setInspectedDripItems(Array.isArray(data.items) ? data.items : []);
    } catch (err) {
      showStatusMessage(err instanceof Error ? err.message : 'Network error loading queue items.', 'error');
    } finally {
      setLoadingDripItems(false);
    }
  };

  const handleSaveDripConfig = async (dripId: string) => {
    setIsSavingDripConfig(true);
    try {
      const res = await authedFetch(`/api/admin/newsletter/drip/${encodeURIComponent(dripId)}/config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          waveSize: editDripWaveSize,
          intervalMinutes: editDripIntervalMinutes,
          providerRoute: editDripProviderRoute,
        }),
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        message?: string;
        dripCampaigns?: DripCampaignRecord[];
      }>(res);
      if (!ok) {
        showStatusMessage(data.error || 'Could not update batch cadence.', 'error');
        return;
      }
      if (Array.isArray(data.dripCampaigns)) {
        setDripCampaigns(data.dripCampaigns);
      }
      setEditingDripId(null);
      showStatusMessage(data.message || 'Automation cadence updated.', 'success');
    } catch (err) {
      showStatusMessage(err instanceof Error ? err.message : 'Network error updating cadence.', 'error');
    } finally {
      setIsSavingDripConfig(false);
    }
  };

  const handleTickDueDrips = async () => {
    setIsTickingDrips(true);
    try {
      const res = await authedFetch('/api/admin/newsletter/drip/tick', { method: 'POST' });
      const { ok, data } = await readApiJson<{
        error?: string;
        message?: string;
        dripCampaigns?: DripCampaignRecord[];
        campaigns?: NewsletterCampaignRecord[];
        resendQuota?: ResendQuotaStatus;
      }>(res);
      if (!ok) {
        showStatusMessage(data.error || 'Could not check due batches.', 'error');
        return;
      }
      if (Array.isArray(data.dripCampaigns)) {
        setDripCampaigns(data.dripCampaigns);
      }
      if (Array.isArray(data.campaigns)) {
        setCampaigns(data.campaigns);
      }
      if (data.resendQuota) {
        setResendQuota?.(data.resendQuota);
      }
      await onRefreshDashboard();
      showStatusMessage(data.message || 'Checked due batch queues.', 'info');
    } catch (err) {
      showStatusMessage(err instanceof Error ? err.message : 'Network error ticking scheduler.', 'error');
    } finally {
      setIsTickingDrips(false);
    }
  };

  const handleApplyAutomationPreset = (presetId: string) => {
    const preset = BATCH_AUTOMATION_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setSelectedPresetId(preset.id);
    setDeliveryMode('drip');
    setDripWaveSize(preset.waveSize);
    setDripIntervalMinutes(preset.intervalMinutes);
  };

  const handleTargetWaveInComposer = (wave: EmailWaveRecord, automate: boolean) => {
    setAudienceTag(wave.waveKey);
    if (automate) {
      setDeliveryMode('drip');
      setDripWaveSize(wave.targetSize);
      setDripIntervalMinutes(wave.recommendedIntervalMinutes);
      setSelectedPresetId('custom');
    }
    showStatusMessage(
      automate
        ? `Loaded wave #${wave.waveKey} into Batch Automation (${wave.targetSize}/batch every ${wave.recommendedIntervalMinutes}m).`
        : `Composer audience targeted to #${wave.waveKey} (${wave.activeCount} active).`,
      'info'
    );
    composerSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleInsertVariableToken = (tokenStr: string, target: 'subject' | 'body') => {
    const snippet = tokenStr.startsWith('{{') ? tokenStr : `{{${tokenStr}}}`;
    if (target === 'subject') {
      setCampSubject((prev) => (prev.endsWith(' ') || !prev ? `${prev}${snippet}` : `${prev} ${snippet}`));
    } else {
      setCampBodyText((prev) => (prev.endsWith(' ') || prev.endsWith('\n') || !prev ? `${prev}${snippet}` : `${prev} ${snippet}`));
    }
  };

  // ---------------------------------------------------------------------------
  // Pre-Flight DNS Check
  // ---------------------------------------------------------------------------
  const handleCheckDeliverability = async () => {
    const target = deliverabilityTarget.trim() || campFromEmail.trim();
    if (!target) return;
    setIsCheckingDeliverability(true);
    try {
      const res = await authedFetch('/api/admin/newsletter/deliverability-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: target,
          fromEmail: campFromEmail,
          replyTo: campReplyTo,
          subject: campSubject,
          bodyText: campBodyText,
          physicalAddress: campPhysicalAddress,
        }),
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        report?: DeliverabilityReport;
      }>(res);
      if (!ok || !data.report) {
        reportComposerFeedback(data.error || 'Could not run DNS check.', 'error');
        return;
      }
      setDeliverabilityReport(data.report);
      reportComposerFeedback(`Deliverability audit complete: ${data.report.score}/100.`, 'success');
    } catch (err) {
      reportComposerFeedback(err instanceof Error ? err.message : 'Network error auditing DNS records.', 'error');
    } finally {
      setIsCheckingDeliverability(false);
    }
  };

  const handleCopyDnsValue = async (keyId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedDnsId(keyId);
      setTimeout(() => setCopiedDnsId(null), 2000);
    } catch {
      showStatusMessage(`Value: ${text}`, 'info');
    }
  };

  const handleCopyOpsValue = async (keyId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedOpsKey(keyId);
      setTimeout(() => setCopiedOpsKey(null), 2000);
    } catch {
      showStatusMessage(`Copied reference: ${text}`, 'info');
    }
  };

  const handleVerifyProviderKeys = async () => {
    setIsCheckingProviderKeys(true);
    try {
      const res = await authedFetch('/api/admin/newsletter/providers/check', {
        method: 'POST',
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        checkedAt?: string;
        providers?: EmailProviderDiagnosticItem[];
      }>(res);
      if (!ok || !Array.isArray(data.providers)) {
        showStatusMessage(data.error || 'Could not verify mailer API keys.', 'error');
        return;
      }
      const checkedAt = data.checkedAt || new Date().toISOString();
      setProviderDiagnostics({ checkedAt, providers: data.providers });
      const verifiedCount = data.providers.filter((p) => p.ok).length;
      const errorCount = data.providers.filter((p) => p.configured && !p.ok).length;
      showStatusMessage(
        errorCount > 0
          ? `Mailer key check finished: ${verifiedCount} verified, ${errorCount} flagged — see details in Deliverability.`
          : `Mailer key check finished: ${verifiedCount} of ${data.providers.length} mailers verified (0 send credits used).`,
        errorCount > 0 ? 'error' : 'success'
      );
      void refreshLiveQuota();
    } catch (err) {
      showStatusMessage(
        err instanceof Error ? err.message : 'Network error verifying mailer keys.',
        'error'
      );
    } finally {
      setIsCheckingProviderKeys(false);
    }
  };

  const handleRetryDripFailed = async (dripId: string) => {
    setRetryingDripId(dripId);
    try {
      const res = await authedFetch(`/api/admin/newsletter/drip/${encodeURIComponent(dripId)}/retry-failed`, {
        method: 'POST',
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        message?: string;
        dripCampaigns?: DripCampaignRecord[];
        campaigns?: NewsletterCampaignRecord[];
        resendQuota?: ResendQuotaStatus;
      }>(res);
      if (!ok) {
        showStatusMessage(data.error || 'Could not retry failed wave recipients.', 'error');
        return;
      }
      if (Array.isArray(data.dripCampaigns)) setDripCampaigns(data.dripCampaigns);
      if (Array.isArray(data.campaigns)) setCampaigns(data.campaigns);
      if (data.resendQuota) setResendQuota?.(data.resendQuota);
      await onRefreshDashboard();
      showStatusMessage(data.message || 'Retried failed queue recipients.', 'success');
    } catch (err) {
      showStatusMessage(
        err instanceof Error ? err.message : 'Network error retrying failed queue recipients.',
        'error'
      );
    } finally {
      setRetryingDripId(null);
    }
  };

  const handleRetryCampaignFailed = async (campaignId: string) => {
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
      const { ok, data } = await readApiJson<{
        error?: string;
        message?: string;
        campaigns?: NewsletterCampaignRecord[];
        resendQuota?: ResendQuotaStatus;
      }>(res);
      if (!ok) {
        showStatusMessage(data.error || 'Could not retry failed campaign recipients.', 'error');
        return;
      }
      if (Array.isArray(data.campaigns)) setCampaigns(data.campaigns);
      if (data.resendQuota) setResendQuota?.(data.resendQuota);
      await onRefreshDashboard();
      showStatusMessage(data.message || 'Failed recipients retried across available mailers.', 'success');
    } catch (err) {
      showStatusMessage(
        err instanceof Error ? err.message : 'Network error retrying failed campaign.',
        'error'
      );
    } finally {
      setRetryingCampaignId(null);
    }
  };

  const maxColumns = Math.max(...fileRows.slice(0, 10).map((r) => r.length), 1);

  const showKpis = activeSection === 'all' || activeSection === 'audience';
  const showAudience = activeSection === 'all' || activeSection === 'audience';
  const showComposer = activeSection === 'all' || activeSection === 'compose';
  const showDeliverability = activeSection === 'all' || activeSection === 'deliverability';
  const showWaves = activeSection === 'all' || activeSection === 'waves';
  const showHistory = activeSection === 'all' || activeSection === 'history';
  const showPrimaryGrid = showAudience || showComposer || showDeliverability;
  const isFocusedCompose = activeSection === 'compose';

  return (
    <div className="space-y-5">
      {/* 5 COMPLIANCE & LIST HEALTH KPI CARDS */}
      {showKpis && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          {[
            {
              label: 'Total Subscribers',
              val: kpiStats.total,
              cls: 'text-slate-900 dark:text-white border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623]',
            },
            {
              label: 'Active (Sendable)',
              val: kpiStats.active,
              cls: 'text-emerald-700 dark:text-emerald-400 border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/30',
            },
            {
              label: 'Unsubscribed',
              val: kpiStats.unsubscribed,
              cls: 'text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623]',
            },
            {
              label: 'Hard Bounces',
              val: kpiStats.bounced,
              cls: 'text-amber-800 dark:text-amber-300 border-amber-200/80 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/25',
            },
            {
              label: 'Spam Complaints',
              val: kpiStats.complained,
              cls: 'text-red-700 dark:text-red-400 border-red-200/80 dark:border-red-900/60 bg-red-50/40 dark:bg-red-950/25',
            },
          ].map((card) => (
            <div key={card.label} className={`rounded-xl border px-3.5 py-3 ${card.cls}`}>
              <div className="text-[11px] font-medium opacity-80">{card.label}</div>
              <div className="text-xl font-bold tabular-nums mt-0.5">{card.val.toLocaleString()}</div>
            </div>
          ))}
        </div>
      )}

      {showPrimaryGrid && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* LEFT COLUMN: 4-PATH SUBSCRIBER IMPORTER + SUBSCRIBER DIRECTORY */}
          {showAudience && (
            <div className={activeSection === 'audience' ? 'lg:col-span-12 space-y-5' : 'lg:col-span-5 space-y-5'}>
              <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <UserPlus className="w-4 h-4 text-[#0F2A44] dark:text-teal-400" />
                  <span>Bulk CSV &amp; Subscriber Import</span>
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Only an <strong>Email</strong> column is required (Name, Last Name &amp; Tags are optional — claimants enter full Bio Data after sign-in).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={isImportingPortal}
                  onClick={handleImportPortalEmails}
                  className="px-2 py-1 text-[11px] font-semibold rounded border border-blue-200 dark:border-sky-900/70 bg-blue-50 dark:bg-sky-950/40 text-[#0F2A44] dark:text-teal-400 hover:bg-blue-100 dark:hover:bg-sky-900/60 disabled:opacity-60"
                >
                  {isImportingPortal ? 'Importing...' : 'Import Portal Emails'}
                </button>
                <button
                  type="button"
                  disabled={isSyncingResend}
                  onClick={handleSyncResendContacts}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 disabled:opacity-60"
                >
                  <RefreshCw className={`w-3 h-3 ${isSyncingResend ? 'animate-spin' : ''}`} />
                  <span>{isSyncingResend ? 'Syncing...' : 'Sync Resend'}</span>
                </button>
              </div>
            </div>

            <div className="p-4 space-y-3.5 bg-slate-50/50 border-b border-slate-200 dark:border-slate-800">
              {importActionStatus && (
                <div
                  role="status"
                  className={`px-3 py-2 rounded-md border text-[11.5px] font-medium ${
                    importActionStatus.tone === 'success'
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/70 text-emerald-800 dark:text-emerald-300'
                      : importActionStatus.tone === 'error'
                      ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/70 text-red-700 dark:text-red-400'
                      : 'bg-blue-50 dark:bg-sky-950/40 border-blue-200 dark:border-sky-900/70 text-[#0F2A44] dark:text-teal-400'
                  }`}
                >
                  {importActionStatus.text}
                </div>
              )}
              {/* Entry Method Switcher */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 p-1 bg-slate-200/70 dark:bg-slate-800 rounded-md text-[11px] font-semibold">
                {[
                  { id: 'file', label: 'Bulk CSV' },
                  { id: 'manual', label: 'Single Entry' },
                  { id: 'paste', label: 'Paste List' },
                  { id: 'url', label: 'Drive / URL' },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setImportPath(tab.id as typeof importPath);
                      setImportSummary(null);
                    }}
                    className={`min-h-[36px] sm:min-h-0 py-1.5 px-2 rounded transition-colors cursor-pointer ${
                      importPath === tab.id ? 'bg-white dark:bg-[#0F1623] text-[#0F2A44] dark:text-teal-400 shadow-xs' : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Shared Batch Source & Tags */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="imp-source" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Batch Source Label
                  </label>
                  <input
                    id="imp-source"
                    type="text"
                    value={batchSource}
                    onChange={(e) => setBatchSource(e.target.value)}
                    placeholder="e.g. Excel Export / Signup Form"
                    className="w-full h-8 px-2.5 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                  />
                  <p className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-1">
                    Internal note recording where this contact list came from (for compliance and tracking).
                  </p>
                </div>
                <div>
                  <label htmlFor="imp-tags" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Batch Tags (comma-separated)
                  </label>
                  <input
                    id="imp-tags"
                    type="text"
                    value={batchTagsInput}
                    onChange={(e) => setBatchTagsInput(e.target.value)}
                    placeholder="wave-1, december-2026"
                    className="w-full h-8 px-2.5 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                  />
                  <p className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-1">
                    Labels attached to every imported contact so you can filter, export, or email one group at a time.
                  </p>
                </div>
              </div>

              {/* PATH 4a: BULK CSV / SPREADSHEET UPLOAD (.csv, .tsv, .txt, .xlsx) */}
              {importPath === 'file' && (
                <div className="space-y-3">
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDraggingFile(true);
                    }}
                    onDragLeave={() => setIsDraggingFile(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDraggingFile(false);
                      const file = e.dataTransfer.files?.[0];
                      if (file) void processUploadedFile(file);
                    }}
                    className={`border-2 border-dashed rounded-lg p-4 text-center transition-colors ${
                      isDraggingFile
                        ? 'border-[#0F2A44] bg-blue-50/70'
                        : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] hover:border-slate-400'
                    }`}
                  >
                    <FileSpreadsheet className="w-6 h-6 text-[#0F2A44] dark:text-teal-400 mx-auto mb-1.5" />
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Drag &amp; drop a CSV or spreadsheet to validate &amp; deduplicate
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Supports <code>.csv</code>, <code>.tsv</code>, <code>.txt</code>, and <code>.xlsx</code> (10,000+ rows processed in 200-row batches)
                    </p>
                    <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2">
                      <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11.5px] font-semibold rounded bg-[#0F2A44] text-white hover:bg-[#163b5f] cursor-pointer">
                        <Upload className="w-3.5 h-3.5" />
                        <span>{uploadedFileName ? `Replace (${uploadedFileName})` : 'Select CSV File'}</span>
                        <input
                          type="file"
                          accept=".csv,.tsv,.txt,.xlsx,.xls,text/csv,text/tab-separated-values,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.target.value = '';
                            if (f) void processUploadedFile(f);
                          }}
                          className="sr-only"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={handleDownloadSampleCsv}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-semibold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Sample CSV</span>
                      </button>
                    </div>
                  </div>

                  {fileRows.length > 0 && (
                    <div className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-md p-3 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="font-bold text-slate-800 dark:text-slate-200 truncate max-w-[200px]" title={uploadedFileName}>
                          Column Mapping ({uploadedFileName})
                        </span>
                        <div className="flex flex-wrap items-center gap-2.5">
                          {uploadedRawText && (
                            <label className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400">
                              <span>Delimiter</span>
                              <select
                                value={csvDelimiter}
                                onChange={(e) =>
                                  handleCsvDelimiterChange(e.target.value as 'auto' | ImportDelimiter)
                                }
                                aria-label="CSV delimiter"
                                className="h-6 px-1 text-[10.5px] border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-[#0F1623]"
                              >
                                <option value="auto">Auto</option>
                                <option value=",">Comma (,)</option>
                                <option value=";">Semicolon (;)</option>
                                <option value="&#9;">Tab</option>
                                <option value="|">Pipe (|)</option>
                              </select>
                            </label>
                          )}
                          <label className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={fileMapping.hasHeader}
                              onChange={(e) =>
                                setFileMapping((m) => ({ ...m, hasHeader: e.target.checked }))
                              }
                            />
                            <span>Header row</span>
                          </label>
                          <button
                            type="button"
                            onClick={handleClearUploadedFile}
                            className="text-red-600 dark:text-red-400 hover:underline font-medium"
                          >
                            Clear
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <div>
                          <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                            Email Col <span className="text-red-600 dark:text-red-400">*</span>
                          </label>
                          <select
                            value={fileMapping.emailCol}
                            onChange={(e) =>
                              setFileMapping((m) => ({ ...m, emailCol: Number(e.target.value) }))
                            }
                            className="w-full h-7 px-1.5 text-[11px] border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-[#0F1623]"
                          >
                            {Array.from({ length: maxColumns }).map((_, idx) => (
                              <option key={idx} value={idx}>
                                Col {idx + 1}
                                {fileMapping.hasHeader && fileRows[0]?.[idx] ? ` (${fileRows[0][idx]})` : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                            First / Full Name
                          </label>
                          <select
                            value={fileMapping.nameCol ?? -1}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              setFileMapping((m) => ({ ...m, nameCol: val >= 0 ? val : null }));
                            }}
                            className="w-full h-7 px-1.5 text-[11px] border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-[#0F1623]"
                          >
                            <option value={-1}>None</option>
                            {Array.from({ length: maxColumns }).map((_, idx) => (
                              <option key={idx} value={idx}>
                                Col {idx + 1}
                                {fileMapping.hasHeader && fileRows[0]?.[idx] ? ` (${fileRows[0][idx]})` : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                            Last Name Col
                          </label>
                          <select
                            value={fileMapping.lastNameCol ?? -1}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              setFileMapping((m) => ({ ...m, lastNameCol: val >= 0 ? val : null }));
                            }}
                            className="w-full h-7 px-1.5 text-[11px] border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-[#0F1623]"
                          >
                            <option value={-1}>None</option>
                            {Array.from({ length: maxColumns }).map((_, idx) => (
                              <option key={idx} value={idx}>
                                Col {idx + 1}
                                {fileMapping.hasHeader && fileRows[0]?.[idx] ? ` (${fileRows[0][idx]})` : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                            Tags Col
                          </label>
                          <select
                            value={fileMapping.tagsCol ?? -1}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              setFileMapping((m) => ({ ...m, tagsCol: val >= 0 ? val : null }));
                            }}
                            className="w-full h-7 px-1.5 text-[11px] border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-[#0F1623]"
                          >
                            <option value={-1}>None</option>
                            {Array.from({ length: maxColumns }).map((_, idx) => (
                              <option key={idx} value={idx}>
                                Col {idx + 1}
                                {fileMapping.hasHeader && fileRows[0]?.[idx] ? ` (${fileRows[0][idx]})` : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {fileImportPlan && (
                        <ImportPreviewTable
                          plan={fileImportPlan}
                          isImporting={isImporting}
                          progressText={importProgressText}
                          onCommit={() =>
                            void commitBatchEntries(
                              fileImportPlan.validEntries,
                              fileImportPlan.rejectedRows,
                              fileImportPlan.counts.duplicateInBatch + fileImportPlan.counts.alreadySubscribed,
                              fileImportPlan.counts.suppressed,
                              `${batchSource} (${uploadedFileName.slice(0, 40)})`
                            )
                          }
                        />
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* PATH 4b: MANUAL SINGLE ENTRY (inline validation, duplicate warning, persistent focus, session list) */}
              {importPath === 'manual' && (
                <form onSubmit={handleManualSingleSubmit} className="space-y-2.5 bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-md p-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div className="sm:col-span-1">
                      <label htmlFor="manual-email" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Email <span className="text-red-600 dark:text-red-400">*</span>
                      </label>
                      <input
                        ref={singleEmailRef}
                        id="manual-email"
                        type="email"
                        value={singleEmail}
                        onChange={(e) => setSingleEmail(e.target.value)}
                        placeholder="claimant@example.com"
                        className={`w-full h-8 px-2.5 text-xs border rounded focus:outline-none ${
                          singleEmail.trim() && !singleSyntaxValid
                            ? 'border-red-400 bg-red-50/40 dark:bg-red-950/30'
                            : singleExistingStatus
                            ? 'border-amber-400 bg-amber-50/40 dark:bg-amber-950/30'
                            : 'border-slate-300 dark:border-slate-700 focus:border-[#0F2A44]'
                        }`}
                        required
                      />
                    </div>
                    <div>
                      <label htmlFor="manual-name" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Name (Optional)
                      </label>
                      <input
                        id="manual-name"
                        type="text"
                        value={singleName}
                        onChange={(e) => setSingleName(e.target.value)}
                        placeholder="Full name"
                        className="w-full h-8 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                      />
                    </div>
                    <div>
                      <label htmlFor="manual-tag" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Tag (Optional)
                      </label>
                      <input
                        id="manual-tag"
                        type="text"
                        value={singleTag}
                        onChange={(e) => setSingleTag(e.target.value)}
                        placeholder="priority"
                        className="w-full h-8 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                      />
                    </div>
                  </div>

                  {/* Inline Live Feedback */}
                  {singleEmail.trim() && !singleSyntaxValid && (
                    <p className="text-[11px] text-red-600 dark:text-red-400 font-medium">
                      Invalid email syntax — please verify before submitting.
                    </p>
                  )}
                  {singleExistingStatus && (
                    <div
                      className={`text-[11px] px-2.5 py-1.5 rounded border font-medium ${
                        SUPPRESSED_SUBSCRIBER_STATUSES.has(singleExistingStatus)
                          ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/70 text-red-700 dark:text-red-400'
                          : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900/70 text-amber-800 dark:text-amber-300'
                      }`}
                    >
                      {SUPPRESSED_SUBSCRIBER_STATUSES.has(singleExistingStatus)
                        ? `Suppressed address (${singleExistingStatus}) — cannot be re-added via import.`
                        : `Duplicate detected: ${singleNormalized} is already in your database (${singleExistingStatus}).`}
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
                      Added this session: <strong className="text-[#0F2A44] dark:text-teal-400">{sessionAddedList.length}</strong>
                    </span>
                    <button
                      type="submit"
                      disabled={isImporting || !singleSyntaxValid || Boolean(singleExistingStatus)}
                      className="h-8 px-3 text-[11.5px] font-semibold rounded bg-[#0F2A44] text-white hover:bg-[#163b5f] disabled:opacity-50"
                    >
                      {isImporting ? 'Saving...' : 'Add & Next'}
                    </button>
                  </div>

                  {sessionAddedList.length > 0 && (
                    <div className="pt-2 border-t border-slate-100 dark:border-slate-800/70 space-y-1">
                      <div className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 uppercase">
                        Recent Session Entries
                      </div>
                      {sessionAddedList.slice(0, 5).map((item, idx) => (
                        <div key={`${item.email}-${idx}`} className="text-[11px] text-slate-700 dark:text-slate-300 flex justify-between">
                          <span className="truncate font-mono">{item.email}</span>
                          <span className="text-slate-400 truncate ml-2">{item.name || '—'}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </form>
              )}

              {/* PATH 4c: PASTE A LIST */}
              {importPath === 'paste' && (
                <div className="space-y-2.5 bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-md p-3">
                  <label htmlFor="paste-list-area" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                    Paste addresses separated by commas, semicolons, spaces, or newlines
                  </label>
                  <textarea
                    id="paste-list-area"
                    rows={4}
                    value={pasteText}
                    onChange={(e) => setPasteText(e.target.value)}
                    placeholder={'alice@example.com, bob@example.com\n"Carol Reed" <carol@example.com>; dave@example.org'}
                    className="w-full p-2.5 text-xs font-mono border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                  />
                  {pasteImportPlan && (
                    <ImportPreviewTable
                      plan={pasteImportPlan}
                      isImporting={isImporting}
                      progressText={importProgressText}
                      onCommit={() =>
                        void commitBatchEntries(
                          pasteImportPlan.validEntries,
                          pasteImportPlan.rejectedRows,
                          pasteImportPlan.counts.duplicateInBatch + pasteImportPlan.counts.alreadySubscribed,
                          pasteImportPlan.counts.suppressed,
                          `${batchSource} (Pasted List)`
                        )
                      }
                    />
                  )}
                </div>
              )}

              {/* PATH D: GOOGLE DRIVE / SHEETS PUBLIC URL */}
              {importPath === 'url' && (
                <form onSubmit={handleUrlImport} className="space-y-2 bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-md p-3">
                  <label htmlFor="drive-url-input" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                    Public Google Sheets / Drive CSV URL
                  </label>
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <Link2 className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        id="drive-url-input"
                        type="url"
                        value={importUrl}
                        onChange={(e) => setImportUrl(e.target.value)}
                        placeholder="https://docs.google.com/spreadsheets/d/..."
                        className="w-full h-8 pl-8 pr-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                        required
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={isImporting}
                      className="h-8 px-3 text-[11.5px] font-semibold rounded bg-[#0F2A44] text-white hover:bg-[#163b5f] disabled:opacity-60 whitespace-nowrap"
                    >
                      {isImporting ? 'Fetching...' : 'Fetch & Import'}
                    </button>
                  </div>
                </form>
              )}

              {/* POST-IMPORT SUMMARY & REJECTED ROWS DOWNLOAD */}
              {importSummary && (
                <div className="bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded-md p-3 space-y-2 text-xs">
                  <div className="font-bold text-slate-900 dark:text-slate-100">Import Summary</div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    <div className="p-2 rounded bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/70">
                      <div className="text-emerald-700 dark:text-emerald-400 font-semibold">Added</div>
                      <div className="text-sm font-bold text-emerald-900 dark:text-emerald-200 tabular-nums">{importSummary.added}</div>
                    </div>
                    <div className="p-2 rounded bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
                      <div className="text-slate-600 dark:text-slate-400 font-semibold">Duplicates</div>
                      <div className="text-sm font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                        {importSummary.skippedDuplicate}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/70">
                      <div className="text-red-700 dark:text-red-400 font-semibold">Suppressed</div>
                      <div className="text-sm font-bold text-red-900 dark:text-red-200 tabular-nums">
                        {importSummary.skippedSuppressed}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/70">
                      <div className="text-amber-800 dark:text-amber-300 font-semibold">Invalid</div>
                      <div className="text-sm font-bold text-amber-950 dark:text-amber-200 tabular-nums">
                        {importSummary.rejectedInvalid}
                      </div>
                    </div>
                  </div>
                  {importSummary.rejectedRows.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        triggerCsvDownload(
                          `rejected-import-rows-${new Date().toISOString().slice(0, 10)}.csv`,
                          buildRejectedImportCsv(importSummary.rejectedRows)
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold rounded border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/60"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Rejected Rows CSV ({importSummary.rejectedRows.length})</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* SUBSCRIBER DIRECTORY WITH STATUS + TAG FILTER & FILTERED CSV EXPORT */}
            <div className="p-3 border-b border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[160px]">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={subSearch}
                    onChange={(e) => setSubSearch(e.target.value)}
                    placeholder="Search email, name, tag, source..."
                    className="w-full h-8 pl-8 pr-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                  />
                </div>
                <select
                  value={subStatusFilter}
                  onChange={(e) => setSubStatusFilter(e.target.value as 'all' | SubscriberStatus)}
                  className="h-8 px-2 text-xs border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-[#0F1623]"
                  aria-label="Filter subscribers by status"
                >
                  <option value="all">All Statuses ({kpiStats.total.toLocaleString()})</option>
                  <option value="subscribed">Subscribed ({kpiStats.active.toLocaleString()})</option>
                  <option value="pending">Pending</option>
                  <option value="unsubscribed">Unsubscribed ({kpiStats.unsubscribed.toLocaleString()})</option>
                  <option value="bounced">Bounced ({kpiStats.bounced.toLocaleString()})</option>
                  <option value="complained">Complained ({kpiStats.complained.toLocaleString()})</option>
                </select>
                {allSubscriberTags.length > 0 && (
                  <select
                    value={subTagFilter}
                    onChange={(e) => setSubTagFilter(e.target.value)}
                    className="h-8 px-2 text-xs border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-[#0F1623]"
                    aria-label="Filter subscribers by tag or wave"
                  >
                    <option value="all">All Tags / Waves</option>
                    {allSubscriberTags.map(([tag, count]) => (
                      <option key={tag} value={tag}>
                        #{tag} ({count.toLocaleString()})
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => void handleExportFilteredSubscribersCsv()}
                  disabled={totalMatchingDirectory === 0 || isExportingFiltered}
                  className="inline-flex items-center gap-1.5 h-8 px-3 text-[11.5px] font-semibold rounded bg-teal-600 dark:bg-teal-500 text-white dark:text-slate-950 hover:bg-teal-700 dark:hover:bg-teal-400 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    {isExportingFiltered
                      ? 'Exporting...'
                      : `Export Filtered CSV (${totalMatchingDirectory.toLocaleString()})`}
                  </span>
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span>
                  Showing{' '}
                  <strong className="text-slate-700 dark:text-slate-200 tabular-nums">
                    {dirRangeStart.toLocaleString()}–{dirRangeEnd.toLocaleString()}
                  </strong>{' '}
                  of <span className="tabular-nums">{totalMatchingDirectory.toLocaleString()}</span> matching contacts (500/page)
                  {dirLoading ? ' · Loading...' : ''}
                </span>
                {(subSearch.trim() || subStatusFilter !== 'all' || subTagFilter !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setSubSearch('');
                      setSubStatusFilter('all');
                      setSubTagFilter('all');
                    }}
                    className="text-teal-700 dark:text-teal-400 hover:underline font-medium cursor-pointer"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            </div>

            <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-[420px] overflow-y-auto">
              {dirLoading ? (
                <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  Loading 500-contact page...
                </div>
              ) : filteredSubscribers.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  No subscribers match your current filter.
                </div>
              ) : (
                filteredSubscribers.map((sub) => (
                  <div key={sub.id} className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-medium text-slate-900 dark:text-slate-100 truncate">{sub.email}</span>
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border ${
                            SUBSCRIBER_STATUS_BADGE[sub.status]
                          }`}
                        >
                          {sub.status}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {sub.name ? `${sub.name} · ` : ''}
                        {sub.source || sub.consentSource}
                        {sub.sendCount > 0 ? ` · ${sub.sendCount} sent` : ''}
                      </div>
                      {sub.tags && sub.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {sub.tags.map((t) => (
                            <span
                              key={t}
                              className="px-1.5 py-0.5 text-[10px] rounded bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800"
                            >
                              #{t}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleToggleSubscriberStatus(sub)}
                        className="px-2 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60"
                      >
                        {sub.status === 'subscribed' ? 'Unsubscribe' : 'Resubscribe'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteSubscriber(sub.id)}
                        aria-label={`Delete ${sub.email}`}
                        className="p-1 text-red-600 dark:text-red-400 hover:text-red-800 border border-slate-200 dark:border-slate-800 rounded bg-white dark:bg-[#0F1623]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {dirTotalPages > 1 && (
              <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                  Page <strong>{dirPage + 1}</strong> of <strong>{dirTotalPages}</strong> · 500 per page
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={dirPage === 0 || dirLoading}
                    onClick={() => setDirPage((p) => Math.max(0, p - 1))}
                    className="h-7 px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-200 text-[11px] font-semibold disabled:opacity-45 cursor-pointer"
                  >
                    Prev 500
                  </button>
                  <button
                    type="button"
                    disabled={dirPage + 1 >= dirTotalPages || dirLoading}
                    onClick={() => setDirPage((p) => Math.min(dirTotalPages - 1, p + 1))}
                    className="h-7 px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-200 text-[11px] font-semibold disabled:opacity-45 cursor-pointer"
                  >
                    Next 500
                  </button>
                </div>
              </div>
            )}
          </section>

              <DatabaseWriteGuardCard d1QuotaExceeded={d1QuotaExceeded} />

              <section className="bg-white dark:bg-[#0F1623] border border-red-200 dark:border-red-900/60 rounded-xl p-4 space-y-3 text-xs">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="space-y-0.5 min-w-0">
                    <h3 className="font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                      <Trash2 className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
                      <span>Start Fresh (Reset Audience &amp; Waves)</span>
                    </h3>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug">
                      Clears your old contact list, groups, and send history so you can upload a fresh list and split it into groups once. Keeps your accounts, logins, and portal history untouched.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setStartFreshOpen((v) => !v);
                      setStartFreshConfirmText('');
                    }}
                    className="w-full sm:w-auto min-h-[38px] sm:min-h-0 px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-900/60 text-red-700 dark:text-red-300 text-[11.5px] font-semibold whitespace-nowrap cursor-pointer shrink-0"
                  >
                    {startFreshOpen ? 'Cancel Reset' : 'Start Fresh…'}
                  </button>
                </div>

                {startFreshOpen && (
                  <div className="pt-2.5 border-t border-red-200/80 dark:border-red-900/50 space-y-2.5">
                    <p className="text-[11px] text-red-800 dark:text-red-300 font-medium">
                      Only Admin or Owner logins can run this. Type <code>START FRESH</code> below to permanently delete the old audience, waves, and send logs:
                    </p>
                    <p className="text-[11px] text-amber-900 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/70 rounded-lg px-2.5 py-1.5 leading-snug">
                      <strong>Heavy daily-limit action:</strong> Clearing this list uses roughly{' '}
                      <strong>
                        {estimateResetWrites(
                          subscriberCounts?.total ?? subscribers.length,
                          sendLogs.length
                        ).toLocaleString()}
                      </strong>{' '}
                      database writes. If you already imported or split today, wait until after 00:00 UTC reset before running this.
                    </p>
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                      <input
                        type="text"
                        value={startFreshConfirmText}
                        onChange={(e) => setStartFreshConfirmText(e.target.value)}
                        placeholder="Type START FRESH"
                        autoComplete="off"
                        className="flex-1 h-9 px-3 text-xs rounded-lg border border-red-300 dark:border-red-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 font-mono"
                      />
                      <button
                        type="button"
                        disabled={isResettingAudience || startFreshConfirmText.trim() !== 'START FRESH'}
                        onClick={() => void handleStartFreshReset()}
                        className="h-9 px-4 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{isResettingAudience ? 'Resetting…' : 'Confirm Start Fresh'}</span>
                      </button>
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}

        {/* RIGHT COLUMN: COMPLIANT CAMPAIGN COMPOSER, DESKTOP/MOBILE LIVE PREVIEW & PRE-FLIGHT */}
        {(showComposer || showDeliverability) && (
        <div className={activeSection === 'all' ? 'lg:col-span-7 space-y-5' : 'lg:col-span-12 space-y-5'}>
          {showComposer && (
          <div className="space-y-4">
            {/* STRICT INSTRUCTIONS AND GUIDE TO FOLLOW */}
            <section
              aria-labelledby="strict-sender-guide-heading"
              className="bg-white dark:bg-[#0F1623] border-2 border-[#0F2A44]/25 dark:border-teal-700/60 rounded-xl overflow-hidden shadow-2xs"
            >
              <div className="px-4 py-3 bg-[#0F2A44] text-white flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <ShieldCheck className="w-4 h-4 text-amber-300 shrink-0" />
                  <h2
                    id="strict-sender-guide-heading"
                    className="text-xs sm:text-[13px] font-bold tracking-wide uppercase"
                  >
                    STRICT INSTRUCTIONS AND GUIDE TO FOLLOW
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setShowInstructionsGuide((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded border border-white/25 bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                >
                  <span>{showInstructionsGuide ? 'Collapse Guide' : 'Read Instructions'}</span>
                  {showInstructionsGuide ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>

              {showInstructionsGuide && (
                <div className="p-4 space-y-3.5 text-xs text-slate-700 dark:text-slate-300">
                  <p className="text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                    Follow these steps in exact order every time you prepare a campaign so emails reach primary inboxes and your sending domain stays protected:
                  </p>

                  <ol className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-[11.5px] leading-relaxed">
                    <li className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60 p-2.5">
                      <div className="font-bold text-slate-900 dark:text-slate-100 mb-0.5">
                        1. Always Run a Seed Test First
                      </div>
                      <p>
                        Before messaging subscribers, enter 1&ndash;5 test addresses and click <strong>Send Test</strong>. Open the email in your inbox to verify the subject, layout, and links look clean.
                      </p>
                    </li>
                    <li className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60 p-2.5">
                      <div className="font-bold text-slate-900 dark:text-slate-100 mb-0.5">
                        2. Keep &ldquo;Automated Batches&rdquo; &amp; &ldquo;Auto Overflow&rdquo; On
                      </div>
                      <p>
                        Leave <strong>Sending Route</strong> on <strong>Auto Overflow</strong> and <strong>Delivery Mode</strong> on <strong>Automated Batches</strong> (recommended: <strong>Multi-Engine 500/Day</strong> or <strong>Optimal Balanced Pace</strong>).
                      </p>
                    </li>
                    <li className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60 p-2.5">
                      <div className="font-bold text-slate-900 dark:text-slate-100 mb-0.5">
                        3. Respect the 24-Hour Daily Capacity
                      </div>
                      <p>
                        Check the <strong>Combined Daily Quota (24h)</strong> bar below before starting a queue. Never stack multiple large campaigns on the same day when remaining capacity is low.
                      </p>
                    </li>
                    <li className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60 p-2.5">
                      <div className="font-bold text-slate-900 dark:text-slate-100 mb-0.5">
                        4. Keep Hygiene Enabled &amp; Email Alerts Off
                      </div>
                      <p>
                        Keep <strong>Exclude Flagged Emails</strong> checked so invalid addresses are skipped automatically, and leave Admin email alerts unchecked so 100% of daily capacity goes to recipients.
                      </p>
                    </li>
                  </ol>

                  <div className="rounded-lg border border-amber-300 dark:border-amber-800/80 bg-amber-50/90 dark:bg-amber-950/35 px-3.5 py-2.5 text-amber-950 dark:text-amber-200 flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-1 text-[11.5px] leading-relaxed">
                      <div className="font-bold uppercase tracking-wide text-[11px]">
                        IMPORTANT WARNING: DO NOT BE IMPATIENT OR RUSH SENDS
                      </div>
                      <p>
                        Automated batches are paced deliberately on timed intervals so Gmail, Outlook, and Yahoo trust your domain and deliver messages to the inbox instead of Spam.{' '}
                        <strong>
                          Do NOT click Send multiple times, do NOT switch large lists to &ldquo;Send All Now&rdquo;, and do NOT force a new campaign immediately if a queue pauses at its 24-hour capacity.
                        </strong>{' '}
                        Let the scheduler complete each wave naturally&mdash;rushing triggers spam filters, causes delivery failures, and can temporarily block your sending domain.
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </section>

          <div className={isFocusedCompose ? 'grid grid-cols-1 xl:grid-cols-12 gap-5 items-start' : 'space-y-5'}>
          <section
            ref={composerSectionRef}
            className={`${isFocusedCompose ? 'xl:col-span-7' : ''} bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5 space-y-4`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200/80 dark:border-slate-800/80">
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <Send className="w-4 h-4 text-[#0F2A44] dark:text-teal-400" />
                  <span>Email Composer</span>
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                  Sending via <code>{campFromEmail}</code>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <label htmlFor="cmp-template-picker" className="sr-only">
                  Choose pre-built email template
                </label>
                <select
                  id="cmp-template-picker"
                  value={selectedTemplateId}
                  onChange={(e) => handleSelectComposerTemplate(e.target.value)}
                  className="h-7.5 max-w-[220px] px-2 text-[11px] font-semibold rounded-lg border border-blue-200 dark:border-sky-900/70 bg-blue-50/80 dark:bg-sky-950/40 text-[#0F2A44] dark:text-teal-300 focus:outline-none focus:border-[#0F2A44] dark:focus:border-teal-400 cursor-pointer"
                >
                  <option value="">Choose Email Template…</option>
                  <optgroup label="Verification Layouts">
                    {EMAIL_COMPOSER_TEMPLATES.filter((t) => t.category === 'verification').map(
                      (tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {tpl.label}
                        </option>
                      )
                    )}
                  </optgroup>
                  <optgroup label="Alert &amp; Notice Layouts">
                    {EMAIL_COMPOSER_TEMPLATES.filter((t) => t.category === 'alert').map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.label}
                      </option>
                    ))}
                  </optgroup>
                </select>
                <button
                  type="button"
                  onClick={() => setCmsSafeMode((v) => !v)}
                  title={
                    cmsSafeMode
                      ? 'Technical headers, links & footer are locked so you can safely fix typos only. Click to unlock all fields.'
                      : 'All advanced sender fields are unlocked. Click to return to Safe CMS Mode.'
                  }
                  className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                    cmsSafeMode
                      ? 'border-teal-300 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-300 hover:bg-teal-100 dark:hover:bg-teal-950/70'
                      : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                  }`}
                >
                  {cmsSafeMode ? (
                    <>
                      <Lock className="w-3 h-3 shrink-0" />
                      <span>Safe CMS Mode</span>
                    </>
                  ) : (
                    <>
                      <Unlock className="w-3 h-3 shrink-0" />
                      <span>Advanced Unlocked</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewModalOpen(true)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>Full Preview</span>
                </button>
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${
                    resendConfigured
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/70'
                      : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-900/70'
                  }`}
                >
                  {resendConfigured
                    ? activeProviderCount > 1
                      ? `${activeProviderCount} Providers Ready (${combinedDailyLimit}/d)`
                      : 'Resend Ready'
                    : 'Missing Email API Key'}
                </span>
              </div>
            </div>

            {/* Safe CMS Guard & Live Balanced Content Status */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60 px-3 py-2 text-[11.5px]">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
                {liveSpamInspection.warnings.length === 0 ? (
                  <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Balanced &amp; Spam-Free Copy</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 font-semibold text-amber-700 dark:text-amber-400">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {liveSpamInspection.warnings.length} spam-check{' '}
                      {liveSpamInspection.warnings.length === 1 ? 'item' : 'items'} to review below
                    </span>
                  </span>
                )}
                <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                  ·
                </span>
                <span className="text-slate-600 dark:text-slate-400">
                  {cmsSafeMode
                    ? 'Technical sender settings, links & footer are safely locked for quick typo edits.'
                    : 'All technical headers, destination links & compliance fields are unlocked.'}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleResetToApprovedTemplate}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 dark:text-slate-300 hover:text-teal-700 dark:hover:text-teal-400 cursor-pointer whitespace-nowrap"
                >
                  <RotateCcw className="w-3 h-3 shrink-0" />
                  <span>Reset Copy</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCmsSafeMode((v) => !v)}
                  className="text-[11px] font-semibold text-[#0066CC] dark:text-sky-400 hover:underline cursor-pointer whitespace-nowrap"
                >
                  {cmsSafeMode ? 'Unlock Advanced' : 'Lock Safe Mode'}
                </button>
              </div>
            </div>

            {/* Compact Audience, Routing & Delivery Bar */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-lg p-3">
              <div>
                <label htmlFor="cmp-audience" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Target Audience ({targetAudienceCount.toLocaleString()} eligible)
                </label>
                <select
                  id="cmp-audience"
                  value={audienceTag}
                  onChange={(e) => setAudienceTag(e.target.value)}
                  className="w-full h-8.5 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                >
                  <option value="">All Active Subscribers ({kpiStats.active.toLocaleString()})</option>
                  {availableTags.map(([tag, count]) => (
                    <option key={tag} value={tag}>
                      Tag: #{tag} ({count.toLocaleString()})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="cmp-provider-route" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Sending Route ({combinedDailyLimit}/day)
                </label>
                <select
                  id="cmp-provider-route"
                  value={providerRoute}
                  onChange={(e) => setProviderRoute(e.target.value as EmailDispatchRoute)}
                  className="w-full h-8.5 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                >
                  <option value="auto">
                    {activeMailerPolicy && activeMailerPolicy.defaultRoute !== 'auto'
                      ? `Policy Default: ${EMAIL_PROVIDER_META[activeMailerPolicy.defaultRoute]?.label ?? activeMailerPolicy.defaultRoute} Only`
                      : `Smart Auto (${configuredProviders.length > 0 ? configuredProviders.filter((id) => activeMailerPolicy?.providers?.[id]?.mode !== 'paused').map((id) => EMAIL_PROVIDER_META[id]?.label ?? id).join(' + ') || 'No active mailers' : 'All Active Mailers'})`}
                  </option>
                  {EMAIL_PROVIDER_ORDER.map((pid) => {
                    const meta = EMAIL_PROVIDER_META[pid];
                    const isConfigured = resendQuota?.providers?.[pid]?.configured;
                    const pPolicy = activeMailerPolicy?.providers?.[pid];
                    const policyTag =
                      pPolicy?.mode === 'paused'
                        ? ' — PAUSED'
                        : pPolicy?.mode === 'warmup'
                        ? ` — Warm-Up ${pPolicy.dailyCap}/d`
                        : pPolicy
                        ? ` (${pPolicy.dailyCap}/${meta.dailyLimit}/d)`
                        : ` (${meta.dailyLimit}/day)`;
                    return (
                      <option key={pid} value={pid} disabled={pPolicy?.mode === 'paused'}>
                        {meta.label} Only{policyTag}{resendQuota?.providers?.[pid] && !isConfigured ? ' — key not set' : ''}
                      </option>
                    );
                  })}
                </select>
                {onRequestSectionChange && activeSection === 'compose' && (
                  <button
                    type="button"
                    onClick={() => onRequestSectionChange('deliverability')}
                    className="mt-1 text-[10.5px] font-semibold text-[#0F2A44] dark:text-teal-400 hover:underline cursor-pointer"
                  >
                    Adjust Warm-Up Caps &amp; Pause Mailers →
                  </button>
                )}
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Delivery Mode
                </label>
                <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-200/80 dark:bg-slate-800 rounded h-8.5 text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={() => setDeliveryMode('drip')}
                    className={`rounded cursor-pointer ${
                      deliveryMode === 'drip' ? 'bg-white dark:bg-[#0F1623] text-[#0F2A44] dark:text-teal-400' : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Automated Batches
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeliveryMode('instant')}
                    className={`rounded cursor-pointer ${
                      deliveryMode === 'instant' ? 'bg-white dark:bg-[#0F1623] text-[#0F2A44] dark:text-teal-400' : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Send All Now
                  </button>
                </div>
              </div>
            </div>

            {/* Real-Time Multi-Provider 24h Quota Progress & Threshold Banner */}
            <DailyQuotaMeter
              variant="dispatch"
              quotaStatus={resendQuota}
              providerRoute={providerRoute}
              plannedDispatchCount={
                deliveryMode === 'instant' ? effectiveDispatchCount : dripWaveSize
              }
              deliveryMode={deliveryMode}
              combinedDailyLimit={combinedDailyLimit}
              lastUpdatedAt={quotaLastSyncedAt}
              isRefreshing={isRefreshingQuota}
              d1QuotaExceeded={d1QuotaExceeded}
              onRefreshQuota={() => void refreshLiveQuota()}
              onApplySafePreset={() => {
                handleApplyAutomationPreset(
                  combinedDailyLimit >= 500 ? 'multi_daily' : 'free_daily'
                );
                setShowPacingPanel(true);
              }}
            />

            {/* Collapsible Sender Identity & Pacing Summary Bar (shown when Advanced unlocked or subdomain needs attention) */}
            {(!cmsSafeMode || !subdomainCheck.ok) && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B101B] px-3 py-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600 dark:text-slate-300 min-w-0">
                <span className="truncate">
                  <strong className="text-slate-900 dark:text-slate-100">From:</strong> {campFromName} ({campFromEmail})
                </span>
                {deliveryMode === 'drip' && (
                  <span className="text-slate-500 dark:text-slate-400">
                    · <strong className="text-slate-800 dark:text-slate-200">{dripWaveSize}</strong> / {dripIntervalMinutes}m
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowSenderAdvanced((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:text-teal-700 dark:hover:text-teal-400 cursor-pointer"
                >
                  <Settings2 className="w-3 h-3" />
                  <span>Sender Details</span>
                  {showSenderAdvanced || !subdomainCheck.ok ? (
                    <ChevronUp className="w-3 h-3" />
                  ) : (
                    <ChevronDown className="w-3 h-3" />
                  )}
                </button>
                {deliveryMode === 'drip' && (
                  <button
                    type="button"
                    onClick={() => setShowPacingPanel((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:text-teal-700 dark:hover:text-teal-400 cursor-pointer"
                  >
                    <Clock className="w-3 h-3" />
                    <span>Pacing</span>
                    {showPacingPanel ? (
                      <ChevronUp className="w-3 h-3" />
                    ) : (
                      <ChevronDown className="w-3 h-3" />
                    )}
                  </button>
                )}
              </div>
            </div>
            )}

            {/* Expandable Sender Identity, Template Style & Rate Limit */}
            {((!cmsSafeMode && showSenderAdvanced) || !subdomainCheck.ok) && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="cmp-from-name" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      From Name
                    </label>
                    <input
                      id="cmp-from-name"
                      type="text"
                      value={campFromName}
                      onChange={(e) => setCampFromName(e.target.value)}
                      className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                    />
                    <p className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-1">
                      Display name recipients see in their inbox.
                    </p>
                  </div>
                  <div>
                    <label htmlFor="cmp-from-email" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Sending Address (<code>mail.</code> subdomain)
                    </label>
                    <input
                      id="cmp-from-email"
                      type="email"
                      value={campFromEmail}
                      onChange={(e) => setCampFromEmail(e.target.value)}
                      className={`w-full h-8.5 px-2.5 text-xs border rounded focus:outline-none ${
                        subdomainCheck.ok ? 'border-slate-300 dark:border-slate-700 focus:border-[#0F2A44]' : 'border-red-400 bg-red-50/40 dark:bg-red-950/30'
                      }`}
                    />
                    {!subdomainCheck.ok ? (
                      <p className="text-[10.5px] text-red-600 dark:text-red-400 mt-1">{subdomainCheck.error}</p>
                    ) : (
                      <p className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-1">
                        Verified Resend sender address.
                      </p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="cmp-reply-to" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Reply-To Mailbox
                    </label>
                    <input
                      id="cmp-reply-to"
                      type="email"
                      value={campReplyTo}
                      onChange={(e) => setCampReplyTo(e.target.value)}
                      className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                    />
                    <p className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-1">
                      Receives recipient replies.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Template Style
                    </label>
                    <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-200/70 dark:bg-slate-800 rounded h-8">
                      <button
                        type="button"
                        onClick={() => setCampType('newsletter')}
                        className={`text-[11px] font-semibold rounded cursor-pointer ${
                          campType === 'newsletter' ? 'bg-white dark:bg-[#0F1623] text-[#0F2A44] dark:text-teal-400' : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        Newsletter
                      </button>
                      <button
                        type="button"
                        onClick={() => setCampType('promotion')}
                        className={`text-[11px] font-semibold rounded cursor-pointer ${
                          campType === 'promotion' ? 'bg-white dark:bg-[#0F1623] text-[#0F2A44] dark:text-teal-400' : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        Announcement
                      </button>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="cmp-throttle" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Batch Rate Limit
                    </label>
                    <select
                      id="cmp-throttle"
                      value={batchDelayMs}
                      onChange={(e) => setBatchDelayMs(Number(e.target.value))}
                      className="w-full h-8 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                    >
                      <option value={600}>Standard (100 / 0.6s)</option>
                      <option value={1000}>Safe Warmup (100 / 1.0s)</option>
                      <option value={1500}>Conservative (100 / 1.5s)</option>
                    </select>
                  </div>
                </div>
                {onCopySenderLink && (
                  <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
                    <span>{webhookConfigured ? 'Resend webhook verified' : 'Webhook secret optional'}</span>
                    <button
                      type="button"
                      onClick={onCopySenderLink}
                      className="inline-flex items-center gap-1 font-semibold text-[#0F2A44] dark:text-teal-400 hover:underline cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      <span>Copy Sender Link</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Expandable Batch Automation & Interval Setup */}
            {deliveryMode === 'drip' && showPacingPanel && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 p-3 space-y-3">
                <div className="space-y-1.5">
                  <div className="text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 flex items-center justify-between">
                    <span>Deliverability Cadence Presets</span>
                    <span className="text-emerald-700 dark:text-emerald-400 font-bold">Default: 50 emails / 45m</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {BATCH_AUTOMATION_PRESETS.map((preset) => {
                      const active =
                        selectedPresetId === preset.id ||
                        (dripWaveSize === preset.waveSize &&
                          dripIntervalMinutes === preset.intervalMinutes);
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => handleApplyAutomationPreset(preset.id)}
                          className={`text-left p-2.5 rounded-lg border transition-colors cursor-pointer ${
                            active
                              ? 'bg-white dark:bg-[#0F1623] border-[#0F2A44] dark:border-teal-500 ring-1 ring-[#0F2A44]/20 dark:ring-teal-500/20 shadow-2xs'
                              : 'bg-white/70 dark:bg-[#0F1623]/70 border-slate-200 dark:border-slate-800 hover:bg-white dark:hover:bg-[#0F1623]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[11.5px] font-bold text-slate-900 dark:text-slate-100">
                              {preset.label}
                            </span>
                            <span
                              className={`text-[9.5px] font-bold uppercase px-1.5 py-0.5 rounded border ${
                                preset.id === 'multi_daily' || preset.id === 'balanced' || preset.id === 'free_daily'
                                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/70'
                                  : 'bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800'
                              }`}
                            >
                              {preset.badge}
                            </span>
                          </div>
                          <div className="text-[11px] font-semibold text-[#0066CC] dark:text-sky-400 mt-0.5">
                            {preset.waveSize} emails every{' '}
                            {preset.intervalMinutes >= 1440
                              ? `${preset.intervalMinutes / 1440}d`
                              : preset.intervalMinutes >= 60 && preset.intervalMinutes % 60 === 0
                              ? `${preset.intervalMinutes / 60}h`
                              : `${preset.intervalMinutes}m`}
                          </div>
                          <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                            {preset.rationale}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label htmlFor="drip-wave-size" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Emails per Batch
                    </label>
                    <select
                      id="drip-wave-size"
                      value={dripWaveSize}
                      onChange={(e) => {
                        setSelectedPresetId('custom');
                        setDripWaveSize(Number(e.target.value));
                      }}
                      className="w-full h-8 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                    >
                      <option value={25}>25 / batch (Warm-Up)</option>
                      <option value={45}>45 / batch (Daily Safe)</option>
                      <option value={50}>50 / batch (Recommended)</option>
                      <option value={100}>100 / batch (Established)</option>
                      <option value={250}>250 / batch</option>
                      <option value={500}>500 / batch</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="drip-interval" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Wait Interval
                    </label>
                    <select
                      id="drip-interval"
                      value={dripIntervalMinutes}
                      onChange={(e) => {
                        setSelectedPresetId('custom');
                        setDripIntervalMinutes(Number(e.target.value));
                      }}
                      className="w-full h-8 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                    >
                      <option value={15}>Every 15 minutes</option>
                      <option value={30}>Every 30 minutes</option>
                      <option value={45}>Every 45 minutes (Default)</option>
                      <option value={60}>Every 60 minutes</option>
                      <option value={180}>Every 3 hours</option>
                      <option value={360}>Every 6 hours</option>
                      <option value={1440}>Every 24 hours</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="drip-start-delay" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      First Batch Starts
                    </label>
                    <select
                      id="drip-start-delay"
                      value={dripStartDelayMinutes}
                      onChange={(e) => setDripStartDelayMinutes(Number(e.target.value))}
                      className="w-full h-8 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                    >
                      <option value={0}>Immediately</option>
                      <option value={15}>In 15 minutes</option>
                      <option value={45}>In 45 minutes</option>
                      <option value={60}>In 1 hour</option>
                    </select>
                  </div>
                </div>

                {!audienceTag && emailWaves.length > 0 && (
                  <label className="flex items-center gap-2 text-[11.5px] text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={dripOrderByWaves}
                      onChange={(e) => setDripOrderByWaves(e.target.checked)}
                      className="rounded border-slate-300 dark:border-slate-700"
                    />
                    <span>
                      Dispatch structured waves in order (<strong>Wave 1 &rarr; Wave {emailWaves.length}</strong>)
                    </span>
                  </label>
                )}

                <div className="text-[11px] text-slate-700 dark:text-slate-300 bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded px-2.5 py-2 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Plan: <strong>{dripScheduleSummary.waveCount}</strong> batch
                    {dripScheduleSummary.waveCount === 1 ? '' : 'es'} of{' '}
                    <strong>{dripScheduleSummary.effectiveWaveSize}</strong> every{' '}
                    <strong>{dripIntervalMinutes}m</strong> (~
                    {dripScheduleSummary.dailyRateEstimate.toLocaleString()}/day)
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">
                    {dripScheduleSummary.waveCount > 0
                      ? `Est. finish: ${new Date(dripScheduleSummary.estimatedCompletionIso).toLocaleString()}`
                      : 'Add subscribers to preview completion time'}
                  </span>
                </div>
              </div>
            )}

            {/* Subject & Preheader */}
            <div className={`grid grid-cols-1 ${cmsSafeMode ? '' : 'sm:grid-cols-2'} gap-3`}>
              <div>
                <label htmlFor="cmp-subject" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Subject Line / Hero Heading <span className="text-red-600 dark:text-red-400">*</span>
                </label>
                <input
                  id="cmp-subject"
                  type="text"
                  value={campSubject}
                  onChange={(e) => setCampSubject(e.target.value)}
                  className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                />
                <p className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-1">
                  The main title displayed in the inbox list and at the top of the email.
                </p>
              </div>
              {!cmsSafeMode && (
                <div>
                  <label htmlFor="cmp-preheader" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Hidden Preheader Text (Inbox Snippet)
                  </label>
                  <input
                    id="cmp-preheader"
                    type="text"
                    value={campPreviewText}
                    onChange={(e) => setCampPreviewText(e.target.value)}
                    className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                  />
                  <p className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-1">
                    Short gray preview sentence shown next to the subject line in Gmail and Apple Mail.
                  </p>
                </div>
              )}
            </div>

            {/* Body & CTA + Merge Variable Chips */}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="cmp-body" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                  Email Body Copy (blank line creates new paragraph) <span className="text-red-600 dark:text-red-400">*</span>
                </label>
                {!cmsSafeMode && (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mr-0.5 inline-flex items-center gap-1">
                      <Sparkles className="w-3 h-3 text-[#C8A24A]" />
                      Insert variable:
                    </span>
                    {EMAIL_TEMPLATE_VARIABLES.filter((v) => v.key !== 'unsubscribe_url' && v.key !== 'portal_url').map((v) => (
                      <button
                        key={v.key}
                        type="button"
                        title={`${v.description} (fallback: ${v.fallback})`}
                        onClick={() => handleInsertVariableToken(v.token, 'body')}
                        className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-slate-100 dark:bg-slate-800/80 hover:bg-blue-50 text-slate-700 dark:text-slate-300 hover:text-[#0066CC] border border-slate-200 dark:border-slate-800 cursor-pointer"
                      >
                        {v.token}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <textarea
                id="cmp-body"
                rows={cmsSafeMode ? 6 : 5}
                value={campBodyText}
                onChange={(e) => setCampBodyText(e.target.value)}
                className="w-full p-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
              />
              <p className="text-[10.5px] text-slate-500 dark:text-slate-400">
                {cmsSafeMode
                  ? 'Fix any typos or wording directly here. Keep existing {{first_name}} placeholders intact for automatic personalization.'
                  : "Main written message of the email. Click any variable chip above (such as {{first_name}}) to auto-personalize per recipient."}
              </p>
            </div>

            <div className={`grid grid-cols-1 ${cmsSafeMode ? '' : 'sm:grid-cols-2'} gap-3`}>
              <div>
                <label htmlFor="cmp-cta-label" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Primary CTA Button Label
                </label>
                <input
                  id="cmp-cta-label"
                  type="text"
                  value={campCtaLabel}
                  onChange={(e) => setCampCtaLabel(e.target.value)}
                  className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                />
                <p className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-1">
                  {cmsSafeMode
                    ? `Button wording shown inside the email (destination safely locked to ${campCtaUrl || CANONICAL_SITE_URL}).`
                    : 'Text printed on the main action button inside the email (leave blank to hide the button).'}
                </p>
              </div>
              {!cmsSafeMode && (
                <div>
                  <label htmlFor="cmp-cta-url" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Primary CTA Destination URL
                  </label>
                  <input
                    id="cmp-cta-url"
                    type="url"
                    value={campCtaUrl}
                    onChange={(e) => setCampCtaUrl(e.target.value)}
                    className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                  />
                  <p className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-1">
                    Web page link opened when a recipient clicks the main button.
                  </p>
                </div>
              )}
            </div>

            {!cmsSafeMode && (
              <div>
                <label htmlFor="cmp-address" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Physical Mailing Address Footer
                </label>
                <input
                  id="cmp-address"
                  type="text"
                  value={campPhysicalAddress}
                  onChange={(e) => setCampPhysicalAddress(e.target.value)}
                  className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                />
                <p className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-1">
                  Required by CAN-SPAM and bulk-sender laws — printed at the bottom of every email next to the one-click unsubscribe link.
                </p>
              </div>
            )}

            {/* Pre-Dispatch Spam, Syntax, Disposable Domain & Blacklist Check */}
            <PreDispatchCheckPanel
              subscribers={subscribers}
              setSubscribers={setSubscribers}
              blacklist={emailBlacklist}
              setBlacklist={setEmailBlacklist}
              audienceTag={audienceTag}
              audienceTotalCount={targetAudienceCount}
              draft={{
                fromEmail: campFromEmail,
                replyTo: campReplyTo,
                subject: campSubject,
                previewText: campPreviewText,
                bodyText: campBodyText,
                ctaLabel: campCtaLabel,
                ctaUrl: campCtaUrl,
                physicalAddress: campPhysicalAddress,
              }}
              excludeFlagged={excludeFlaggedBeforeDispatch}
              setExcludeFlagged={setExcludeFlaggedBeforeDispatch}
              authedFetch={authedFetch}
              showStatusMessage={showStatusMessage}
              onServerReportChange={setServerPreCheckReport}
              onCountsUpdated={(nextCounts, nextTags) => {
                if (nextCounts) setSubscriberCounts?.(nextCounts);
                if (Array.isArray(nextTags)) setTagCounts?.(nextTags);
                setDirReloadSeq((s) => s + 1);
              }}
            />

            {/* Large Send Safety Confirmation (>500 recipients) */}
            {effectiveDispatchCount > 500 && (
              <div className="p-3 rounded-md bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800/70 space-y-2 text-xs">
                <div className="font-bold text-amber-950 dark:text-amber-200 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
                  <span>Large Broadcast Confirmation ({effectiveDispatchCount} clean subscribers)</span>
                </div>
                <p className="text-[11px] text-amber-900 dark:text-amber-200">
                  Type <code>SEND {effectiveDispatchCount}</code> below to unlock the bulk dispatch button.
                </p>
                <input
                  type="text"
                  value={largeSendConfirmText}
                  onChange={(e) => setLargeSendConfirmText(e.target.value)}
                  placeholder={`Type SEND ${effectiveDispatchCount}`}
                  className="w-full sm:w-64 h-8 px-2.5 text-xs bg-white dark:bg-[#0F1623] border border-amber-300 dark:border-amber-800/70 rounded font-mono"
                />
              </div>
            )}

            {/* Smooth Animated Progress Bar for Active Batch Send */}
            {sendProgress && (() => {
              const sentPct = Math.min(
                100,
                (sendProgress.sent / Math.max(1, sendProgress.total)) * 100
              );
              const failedPct = Math.min(
                100 - sentPct,
                (sendProgress.failed / Math.max(1, sendProgress.total)) * 100
              );
              const totalPct = Math.min(
                100,
                Math.round((sendProgress.processed / Math.max(1, sendProgress.total)) * 100)
              );
              return (
                <div className="p-3.5 rounded-lg bg-gradient-to-r from-blue-50/95 via-white to-slate-50 dark:from-sky-950/50 dark:via-[#0F1623] dark:to-slate-900/90 border border-blue-200/90 dark:border-sky-800/70 space-y-2.5 text-xs wave-card-active-sky transition-colors duration-300">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-[#0F2A44] dark:text-teal-300">
                    <span className="inline-flex items-center gap-2.5">
                      <span className="relative flex h-2.5 w-2.5 shrink-0 items-center justify-center" aria-hidden="true">
                        <span className="wave-beacon-ring absolute inset-0 rounded-full bg-[#0066CC] dark:bg-teal-400" />
                        <span className="wave-beacon-ring-delayed absolute inset-0 rounded-full bg-[#0066CC] dark:bg-teal-400" />
                        <span className="wave-beacon-core relative inline-flex h-2 w-2 rounded-full bg-[#0066CC] dark:bg-teal-400" />
                      </span>
                      <span>
                        {sendProgress.mode === 'queuing'
                          ? 'Queuing Wave Automation:'
                          : 'Dispatching Batch Campaign:'}{' '}
                        <AnimatedCounter value={sendProgress.processed} className="font-bold" /> /{' '}
                        <AnimatedCounter value={sendProgress.total} highlightOnChange={false} /> (
                        <AnimatedCounter value={totalPct} suffix="%" className="font-bold" />)
                      </span>
                    </span>
                    <span className="tabular-nums text-[11px] flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                      <strong className="text-emerald-700 dark:text-emerald-400">
                        <AnimatedCounter value={sendProgress.sent} />{' '}
                        {sendProgress.mode === 'queuing' ? 'queued' : 'sent'}
                      </strong>
                      {sendProgress.failed > 0 ? (
                        <span className="text-red-700 dark:text-red-400 font-semibold">
                          <AnimatedCounter value={sendProgress.failed} /> failed
                        </span>
                      ) : null}
                      {sendProgress.suppressedSkipped > 0 ? (
                        <span className="text-amber-700 dark:text-amber-300 font-semibold">
                          <AnimatedCounter value={sendProgress.suppressedSkipped} /> suppressed skipped
                        </span>
                      ) : null}
                    </span>
                  </div>
                  <div
                    className="relative w-full h-2.5 bg-blue-100/90 dark:bg-slate-800/90 border border-blue-200/70 dark:border-slate-700/80 rounded-full wave-progress-pulse-glow"
                    role="progressbar"
                    aria-valuenow={totalPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div className="w-full h-full rounded-full overflow-hidden flex">
                      <div
                        className="h-full bg-gradient-to-r from-[#0F2A44] via-[#0066CC] to-[#2B6CB0] wave-progress-fill wave-progress-stripes wave-progress-shimmer"
                        style={{ width: `${Math.max(sentPct, totalPct > 0 ? 4 : 3)}%` }}
                      />
                      {failedPct > 0 && (
                        <div
                          className="h-full bg-rose-500 wave-progress-fill"
                          style={{ width: `${failedPct}%` }}
                        />
                      )}
                    </div>
                    <span
                      aria-hidden="true"
                      className="wave-progress-head-pulse"
                      style={{ left: `${Math.min(98, Math.max(4, totalPct))}%` }}
                    />
                  </div>
                </div>
              );
            })()}

            {composerStatus && (
              <div
                key={composerStatus.id}
                role="status"
                aria-live="polite"
                className={`px-3.5 py-2.5 rounded-lg border text-xs font-medium flex items-center gap-2.5 ${
                  composerStatus.tone === 'success'
                    ? 'dispatch-success-banner bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300/90 dark:border-emerald-800/80 text-emerald-900 dark:text-emerald-200'
                    : composerStatus.tone === 'error'
                    ? 'dispatch-banner-enter bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/70 text-red-700 dark:text-red-400'
                    : 'dispatch-banner-enter bg-blue-50 dark:bg-sky-950/40 border-blue-200 dark:border-sky-900/70 text-[#0F2A44] dark:text-teal-400'
                }`}
              >
                {composerStatus.tone === 'success' ? (
                  <span
                    className="relative inline-flex items-center justify-center w-6 h-6 shrink-0"
                    aria-hidden="true"
                  >
                    <span className="dispatch-pulse-ring absolute inset-0 rounded-full bg-emerald-400/50 dark:bg-emerald-500/40 pointer-events-none" />
                    <span className="dispatch-check-badge relative inline-flex items-center justify-center w-6 h-6 rounded-full bg-emerald-600 dark:bg-emerald-500 text-white shadow-xs">
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        className="w-3.5 h-3.5"
                        stroke="currentColor"
                        strokeWidth={2.75}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path className="dispatch-check-path" d="M5 13l4.5 4.5L19 7.5" />
                      </svg>
                    </span>
                  </span>
                ) : composerStatus.tone === 'error' ? (
                  <XCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-[#0F2A44] dark:text-teal-400 shrink-0" aria-hidden="true" />
                )}
                <span>{composerStatus.text}</span>
              </div>
            )}

            {/* Admin-Only Per-Mailer Send Count Controls right above Send (Instant Broadcast + Smart Auto) */}
            {deliveryMode === 'instant' && providerRoute === 'auto' && configuredProviders.length > 0 && (
              <PerMailerAllocationCard
                configuredProviders={configuredProviders}
                quotaStatus={resendQuota}
                mailerPolicy={activeMailerPolicy}
                providerChecks={providerDiagnostics?.providers ?? null}
                blockedProviderIds={composeBlockedProviderIds}
                totalRecipients={effectiveDispatchCount}
                enabled={composeCustomAllocEnabled}
                onToggleEnabled={(next) => setComposeCustomAllocEnabled(next)}
                allocations={composeAllocations}
                onChangeAllocations={(next) => {
                  setComposeAllocManuallyEdited(true);
                  setComposeAllocations(next);
                }}
                onOpenMailerControls={
                  onRequestSectionChange
                    ? () => onRequestSectionChange('deliverability')
                    : undefined
                }
                disabled={isSending}
              />
            )}

            {/* Action Buttons: Send Test to Myself & Launch Broadcast */}
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-end justify-between gap-3">
              <div className="flex flex-col sm:flex-row sm:items-end gap-2 flex-1 min-w-0">
                <div className="flex-1 min-w-0">
                  <label htmlFor="cmp-test-email" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Test Inbox Address(es) — up to 5 real emails ({parsedTestSeeds.valid.length}/5 ready)
                  </label>
                  <input
                    id="cmp-test-email"
                    type="text"
                    value={testEmailInput}
                    onChange={(e) => setTestEmailInput(e.target.value)}
                    onPaste={(e) => {
                      const pasted = e.clipboardData.getData('text');
                      if (/[\r\n;]/.test(pasted)) {
                        e.preventDefault();
                        const normalized = pasted
                          .split(/[\s,;]+/)
                          .map((s) => s.trim())
                          .filter(Boolean)
                          .join(', ');
                        const target = e.currentTarget;
                        const start = target.selectionStart ?? testEmailInput.length;
                        const end = target.selectionEnd ?? testEmailInput.length;
                        const nextVal = `${testEmailInput.slice(0, start)}${normalized}${testEmailInput.slice(end)}`;
                        setTestEmailInput(nextVal);
                      }
                    }}
                    placeholder="email1@gmail.com, email2@outlook.com, email3@yahoo.com..."
                    className="w-full h-10 sm:h-8.5 px-2.5 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                  />
                </div>
                <button
                  type="button"
                  disabled={isSending || !subdomainCheck.ok}
                  onClick={handleSendTest}
                  className="w-full sm:w-auto min-h-[42px] sm:min-h-0 h-auto sm:h-8.5 px-3 text-[11.5px] font-semibold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60 disabled:opacity-50 whitespace-nowrap cursor-pointer inline-flex items-center justify-center gap-1.5"
                >
                  <Mail className="w-3.5 h-3.5 shrink-0" />
                  <span>{isSending && sendingMode === 'test' ? 'Sending test...' : 'Send Test (up to 5)'}</span>
                </button>
              </div>

              <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPreviewModalOpen(true)}
                  className="w-full sm:w-auto min-h-[42px] sm:min-h-0 h-auto sm:h-9 px-3.5 text-xs font-semibold rounded border border-[#0F2A44] bg-white dark:bg-[#0F1623] text-[#0F2A44] dark:text-teal-400 hover:bg-slate-50 dark:hover:bg-slate-800/60 inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>Preview Modal</span>
                </button>
                {deliveryMode === 'drip' ? (
                  <button
                    type="button"
                    disabled={
                      isSending ||
                      effectiveDispatchCount === 0 ||
                      !subdomainCheck.ok ||
                      (effectiveDispatchCount > 500 &&
                        largeSendConfirmText.trim().toUpperCase() !== `SEND ${effectiveDispatchCount}`)
                    }
                    onClick={handleScheduleDrip}
                    className="w-full sm:w-auto min-h-[42px] sm:min-h-0 h-auto sm:h-9 px-4 text-xs font-semibold rounded bg-[#0F2A44] text-white hover:bg-[#163b5f] disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    {isSending && sendingMode === 'drip'
                      ? 'Scheduling Batches...'
                      : excludeFlaggedBeforeDispatch && livePreDispatchSummary.blockedCount > 0
                      ? `Start Batch Automation (${effectiveDispatchCount} Clean)`
                      : `Start Batch Automation (${effectiveDispatchCount} Active)`}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={
                      isSending ||
                      effectiveDispatchCount === 0 ||
                      !subdomainCheck.ok ||
                      (effectiveDispatchCount > 500 &&
                        largeSendConfirmText.trim().toUpperCase() !== `SEND ${effectiveDispatchCount}`)
                    }
                    onClick={handleBulkBroadcast}
                    className="w-full sm:w-auto min-h-[42px] sm:min-h-0 h-auto sm:h-9 px-4 text-xs font-semibold rounded bg-[#0F2A44] text-white hover:bg-[#163b5f] disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    {isSending && sendingMode === 'broadcast'
                      ? 'Sending Batches...'
                      : excludeFlaggedBeforeDispatch && livePreDispatchSummary.blockedCount > 0
                      ? `Send Campaign (${effectiveDispatchCount} Clean)`
                      : `Send Campaign (${effectiveDispatchCount} Active)`}
                  </button>
                )}
              </div>
            </div>

            {(!resendConfigured || targetAudienceCount === 0) && (
              <div className="text-[11px] text-slate-600 dark:text-slate-400 space-y-1.5">
                {!resendConfigured && (
                  <div className="rounded-lg border border-amber-200 dark:border-amber-900/70 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 text-amber-900 dark:text-amber-200 space-y-1">
                    <p className="font-semibold">
                      This live deployment does not see any Email Provider API key yet.
                    </p>
                    <p className="text-[10.5px] leading-snug">
                      Add <code>RESEND_API_KEY</code>, <code>BREVO_API_KEY</code>, <code>ELASTICEMAIL_API_KEY</code>, <code>MAILERSEND_API_KEY</code>, <code>MAILTRAP_API_KEY</code>, or <code>MAILGUN_API_KEY</code> in Cloudflare Pages &rarr; <strong>Settings &rarr; Environment variables</strong> for <strong>both Production and Preview</strong>, then click <strong>Deployments &rarr; ••• &rarr; Retry deployment</strong>.
                    </p>
                  </div>
                )}
                {targetAudienceCount === 0 && (
                  <p>
                    Bulk <strong>Send Campaign</strong> activates after adding or importing at least 1 active subscriber in the <strong>Audience</strong> tab. You can still use <strong>Send Test (up to 5)</strong> anytime.
                  </p>
                )}
              </div>
            )}
          </section>

          {/* RESPONSIVE EMAIL TEMPLATE LIVE PREVIEW (DESKTOP 600px / MOBILE 320px / PLAIN TEXT) */}
          <section
            className={`${
              isFocusedCompose ? 'xl:col-span-5 xl:sticky xl:top-20' : ''
            } bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden`}
          >
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-slate-100">
                <Eye className="w-4 h-4 text-[#0F2A44] dark:text-teal-400" />
                <span>Live Email Preview</span>
                <button
                  type="button"
                  onClick={() => setPreviewModalOpen(true)}
                  className="ml-1.5 text-[11px] font-semibold text-[#0066CC] dark:text-sky-400 hover:underline cursor-pointer"
                >
                  Inspect &rarr;
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                <button
                  type="button"
                  onClick={() => {
                    setPreviewMode('html');
                    setPreviewViewport('desktop');
                  }}
                  className={`inline-flex items-center gap-1 min-h-[34px] sm:min-h-0 px-2.5 py-1 rounded border cursor-pointer ${
                    previewMode === 'html' && previewViewport === 'desktop'
                      ? 'bg-[#0F2A44] text-white border-[#0F2A44]'
                      : 'bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                  }`}
                >
                  <Monitor className="w-3.5 h-3.5" />
                  <span>Desktop (600px)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPreviewMode('html');
                    setPreviewViewport('mobile');
                  }}
                  className={`inline-flex items-center gap-1 min-h-[34px] sm:min-h-0 px-2.5 py-1 rounded border cursor-pointer ${
                    previewMode === 'html' && previewViewport === 'mobile'
                      ? 'bg-[#0F2A44] text-white border-[#0F2A44]'
                      : 'bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>Mobile (320px)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewMode((m) => (m === 'html' ? 'text' : 'html'))}
                  className={`min-h-[34px] sm:min-h-0 px-2.5 py-1 rounded border cursor-pointer ${
                    previewMode === 'text'
                      ? 'bg-[#0F2A44] text-white border-[#0F2A44]'
                      : 'bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                  }`}
                >
                  Plain Text
                </button>
              </div>
            </div>

            <div className="p-4 bg-slate-100 dark:bg-slate-800/80 flex justify-center overflow-x-auto">
              {previewMode === 'text' ? (
                <pre className="w-full max-w-[600px] bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded p-4 text-[11.5px] font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                  {livePreviewPayload.text}
                </pre>
              ) : (
                <iframe
                  title="Email template preview"
                  sandbox=""
                  srcDoc={livePreviewPayload.html}
                  style={{ width: previewViewport === 'mobile' ? '320px' : '600px', height: '500px' }}
                  className="bg-white border border-slate-300 rounded shadow-xs transition-all"
                />
              )}
            </div>
          </section>
          </div>
          </div>
          )}

          {/* DELIVERABILITY & DNS PRE-FLIGHT CHECKER */}
          {showDeliverability && (
          <>
          <DailyQuotaMeter
            variant="deliverability"
            quotaStatus={resendQuota}
            providerRoute={providerRoute}
            plannedDispatchCount={
              deliveryMode === 'instant' ? effectiveDispatchCount : dripWaveSize
            }
            deliveryMode={deliveryMode}
            combinedDailyLimit={combinedDailyLimit}
            lastUpdatedAt={quotaLastSyncedAt}
            isRefreshing={isRefreshingQuota}
            d1QuotaExceeded={d1QuotaExceeded}
            onRefreshQuota={() => void refreshLiveQuota()}
          />
          <DatabaseWriteGuardCard d1QuotaExceeded={d1QuotaExceeded} compact />
          <HostAfricaMigrationCard
            onExportSubscribersCsv={handleExportFilteredSubscribersCsv}
            isExporting={isExportingFiltered}
            totalSubscribers={kpiStats.total}
          />
          <MailerControlPanel
            policy={activeMailerPolicy}
            quotaStatus={resendQuota ?? null}
            d1QuotaExceeded={d1QuotaExceeded}
            onSavePolicy={handleSaveMailerPolicy}
          />
          {/* ONE-CLICK PROVIDER KEY DIAGNOSTICS */}
          <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="min-w-0">
                <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <Lock className="w-4 h-4 text-[#0F2A44] dark:text-teal-400 shrink-0" />
                  <span>Check Connected Email Accounts</span>
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Checks that all your connected email accounts are active without sending any emails.
                </p>
              </div>
              <button
                type="button"
                disabled={isCheckingProviderKeys}
                onClick={() => void handleVerifyProviderKeys()}
                className="w-full sm:w-auto min-h-[42px] sm:min-h-0 h-auto sm:h-8.5 px-3.5 rounded-lg bg-[#0F2A44] hover:bg-[#173B5E] text-white text-[11.5px] font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-60 cursor-pointer shrink-0 whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isCheckingProviderKeys ? 'animate-spin' : ''}`} />
                <span>{isCheckingProviderKeys ? 'Checking Keys...' : `Verify Mailer Keys (${EMAIL_PROVIDER_ORDER.length})`}</span>
              </button>
            </div>

            {providerDiagnostics ? (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-px bg-slate-200 dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden text-xs">
                {providerDiagnostics.providers.map((item) => {
                  const statusColor = item.ok
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : item.configured
                    ? 'text-red-700 dark:text-red-400'
                    : 'text-amber-700 dark:text-amber-300';
                  return (
                    <div key={item.id} className="p-3 space-y-1.5 min-w-0 bg-slate-50 dark:bg-slate-900/75">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-900 dark:text-slate-100">
                          {item.label}{' '}
                          <span className="font-mono text-[10.5px] font-normal text-slate-500 dark:text-slate-400 tabular-nums">
                            ({item.dailyLimit}/d)
                          </span>
                        </span>
                        <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${statusColor}`}>
                          {item.ok ? (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          ) : item.configured ? (
                            <XCircle className="w-3.5 h-3.5" />
                          ) : (
                            <AlertTriangle className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {item.ok
                              ? 'Verified'
                              : item.configured
                              ? 'Auth Error'
                              : 'Not Set'}
                          </span>
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-700 dark:text-slate-300 leading-snug">
                        {item.summary}
                      </p>
                      {item.detail && (
                        <p className="text-[10.5px] text-slate-500 dark:text-slate-400 leading-snug">
                          {item.detail}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 px-3 py-2.5 text-[11px] text-slate-600 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Click <strong>Verify Accounts ({EMAIL_PROVIDER_ORDER.length})</strong> to confirm your connected email accounts are working.
                </span>
                <span className="font-mono text-[10.5px] tabular-nums text-slate-500 dark:text-slate-400">
                  {configuredProviders.length}/{EMAIL_PROVIDER_ORDER.length} connected
                </span>
              </div>
            )}
          </section>

          <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div>
                <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#0F2A44] dark:text-teal-400" />
                  <span>Pre-Flight DNS &amp; Auth Verifier (SPF / DKIM / DMARC)</span>
                </h3>
              </div>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
                <input
                  type="text"
                  value={deliverabilityTarget}
                  onChange={(e) => setDeliverabilityTarget(e.target.value)}
                  className="h-10 sm:h-8 px-2.5 text-xs font-mono bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded w-full sm:w-60"
                />
                <button
                  type="button"
                  disabled={isCheckingDeliverability}
                  onClick={handleCheckDeliverability}
                  className="min-h-[42px] sm:min-h-0 h-auto sm:h-8 px-3 text-[11.5px] font-semibold rounded bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap cursor-pointer"
                >
                  {isCheckingDeliverability ? 'Checking...' : 'Run Audit'}
                </button>
              </div>
            </div>

            {deliverabilityReport && (
              <div className="border border-slate-200 dark:border-slate-800 rounded overflow-hidden text-xs">
                <div className="px-3 py-2 bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 flex justify-between items-center">
                  <span className="font-mono font-bold">{deliverabilityReport.domain}</span>
                  <span className="font-bold tabular-nums">Score {deliverabilityReport.score}/100</span>
                </div>
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {deliverabilityReport.checks.map((chk) => (
                    <div key={chk.id} className="p-2.5 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold flex items-center gap-1.5">
                          {chk.status === 'pass' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                          ) : chk.status === 'warn' ? (
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
                          )}
                          {chk.label}
                        </span>
                        <span className="uppercase text-[10px] font-bold">{chk.status}</span>
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400">{chk.summary}</p>
                      {chk.recommendedDnsRecord && (
                        <div className="flex items-center justify-between gap-2 bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded px-2 py-1 text-[10.5px] font-mono">
                          <span className="truncate">{chk.recommendedDnsRecord.value}</span>
                          <button
                            type="button"
                            onClick={() =>
                              handleCopyDnsValue(chk.id, chk.recommendedDnsRecord!.value)
                            }
                            className="shrink-0 text-[#0F2A44] dark:text-teal-400 font-semibold inline-flex items-center gap-1"
                          >
                            {copiedDnsId === chk.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                            <span>Copy</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {lastTestedSeeds.length > 0 && (
              <div className="p-2.5 rounded bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/70 text-[11px] text-emerald-900 dark:text-emerald-200">
                Test sent to <strong>{lastTestedSeeds.join(', ')}</strong>. Verify Primary Inbox placement before sending to full list.
              </div>
            )}
          </section>

          {/* ANTI-SPAM COMPLIANCE & DELIVERABILITY CHECKLIST + LIVE DRAFT INSPECTOR */}
          <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#0F2A44] dark:text-teal-400" />
                  <span>Anti-Spam Compliance &amp; Deliverability Checklist</span>
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Live pre-send spam inspection for your current draft plus DMARC, SPF, DKIM, and warm-up rules.
                </p>
              </div>
              <span
                className={`text-[11px] font-bold px-2.5 py-0.5 rounded border tabular-nums ${
                  liveSpamInspection.status === 'pass'
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900/70'
                    : liveSpamInspection.status === 'warn'
                    ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-900/70'
                    : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-400 border-red-200 dark:border-red-900/70'
                }`}
              >
                Draft Health: {liveSpamInspection.score}/100 (
                {liveSpamInspection.status === 'pass'
                  ? 'Spam-Safe'
                  : liveSpamInspection.status === 'warn'
                  ? 'Review Notices'
                  : 'Fix Before Sending'}
                )
              </span>
            </div>

            {/* Live Pre-Send Draft Content Inspector */}
            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3 space-y-2 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-800 dark:text-slate-200">Live Pre-Send Content &amp; Link Inspector</span>
                <button
                  type="button"
                  onClick={handleLoadClaimTemplate}
                  className="text-[11px] font-semibold text-[#0F2A44] dark:text-teal-400 hover:underline"
                >
                  Apply Spam-Safe Benefit Notice Template
                </button>
              </div>

              {liveSpamInspection.warnings.length === 0 ? (
                <div className="flex items-start gap-2 rounded bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/70 px-2.5 py-2 text-emerald-900 dark:text-emerald-200">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                  <span>
                    No spam-filter triggers found in your subject, preheader, body copy, links, or footer. Safe to send.
                  </span>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {liveSpamInspection.warnings.map((w) => (
                    <div
                      key={w.code}
                      className={`rounded border px-2.5 py-1.5 space-y-0.5 ${
                        w.level === 'fail'
                          ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/70 text-red-900 dark:text-red-200'
                          : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900/70 text-amber-950 dark:text-amber-200'
                      }`}
                    >
                      <div className="font-semibold flex items-center gap-1.5">
                        {w.level === 'fail' ? (
                          <XCircle className="w-3.5 h-3.5 text-red-600 dark:text-red-400 shrink-0" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                        )}
                        <span>{w.message}</span>
                      </div>
                      <div className="text-[10.5px] opacity-90 pl-5">Fix: {w.fix}</div>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap gap-1.5 pt-1">
                {liveSpamInspection.checksPassed.map((item) => (
                  <span
                    key={item}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 text-[10.5px] text-slate-700 dark:text-slate-300"
                  >
                    <Check className="w-3 h-3 text-emerald-600" />
                    <span>{item}</span>
                  </span>
                ))}
              </div>
            </div>

            {/* DNS Authentication + Organic Engagement Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
              <div className="border border-slate-200 dark:border-slate-800 rounded-md p-3 space-y-2">
                <div className="font-bold text-slate-900 dark:text-slate-100">Authentication Rules (SPF, DKIM, DMARC)</div>
                <ul className="space-y-1.5 text-slate-600 dark:text-slate-400 leading-relaxed">
                  <li>
                    <strong className="text-slate-800 dark:text-slate-200">SPF Isolation:</strong> Keep one{' '}
                    <code>v=spf1</code> record on <code>send.mail.departmentofworkforceservices.com.ng</code>{' '}
                    and one separate SPF on your root domain. Duplicate SPF records on the same host fail checks.
                  </li>
                  <li>
                    <strong className="text-slate-800 dark:text-slate-200">DKIM Active:</strong> Maintain{' '}
                    <code>resend._domainkey.mail.departmentofworkforceservices.com.ng</code> with Cloudflare Proxy{' '}
                    <strong>OFF (DNS Only)</strong>.
                  </li>
                  <li>
                    <strong className="text-slate-800 dark:text-slate-200">DMARC Progression:</strong> Keep{' '}
                    <code>_dmarc.departmentofworkforceservices.com.ng</code> at <code>p=none</code> during initial
                    warm-up, then upgrade to <code>p=quarantine</code> / <code>p=reject</code> once tests pass cleanly.
                  </li>
                </ul>
              </div>

              <div className="border border-slate-200 dark:border-slate-800 rounded-md p-3 space-y-2">
                <div className="font-bold text-slate-900 dark:text-slate-100">Organic Engagement &amp; 10k+ Wave Scaling</div>
                <ul className="space-y-1.5 text-slate-600 dark:text-slate-400 leading-relaxed">
                  <li>
                    <strong className="text-slate-800 dark:text-slate-200">Load &amp; Send by Waves:</strong> You can import 10,000+
                    opt-in emails here (processed in 200-row batches), tag cohorts like{' '}
                    <code>wave-1</code>, <code>wave-2</code>, and filter by tag in <strong>Target Audience</strong> to
                    pace manual waves cleanly.
                  </li>
                  <li>
                    <strong className="text-slate-800 dark:text-slate-200">Warm-Up Pacing:</strong> Ramp new domains gradually (50–100/day
                    first, then 250–500/day, then 1,000+/day) using <em>Safe Warmup</em> throttling while keeping bounces
                    under 2%.
                  </li>
                  <li>
                    <strong className="text-slate-800 dark:text-slate-200">Two-Way Replies &amp; Hygiene:</strong> Keep{' '}
                    <strong>Reply-To</strong> on <code>hello@departmentofworkforceservices.com.ng</code>, never remove
                    RFC-8058 unsubscribe footers, and wire <code>/api/webhooks/resend</code> to auto-suppress bounces.
                  </li>
                </ul>
              </div>
            </div>
          </section>
          </>
          )}
        </div>
        )}
      </div>
      )}

      {/* STRUCTURED EMAIL WAVES & PERMANENT DATABASE LOGGER */}
      {showWaves && (
        <>
          <EmailWavePlanner
            emailWaves={emailWaves}
            subscribers={subscribers}
            totalActiveSubscribers={kpiStats.active}
            authedFetch={authedFetch}
            onWavesUpdated={(nextWaves, nextSubs, nextCounts, nextTags) => {
              setEmailWaves(nextWaves);
              if (Array.isArray(nextSubs)) {
                setSubscribers(nextSubs);
              }
              if (nextCounts) setSubscriberCounts?.(nextCounts);
              if (Array.isArray(nextTags)) setTagCounts?.(nextTags);
              setDirReloadSeq((s) => s + 1);
            }}
            onTargetWaveInComposer={(waveTag, waveLabel) => {
              handleTargetWaveInComposer(waveTag, waveLabel);
              if (activeSection === 'waves' && onRequestSectionChange) {
                onRequestSectionChange('compose');
              }
            }}
            showStatusMessage={showStatusMessage}
          />

          {/* SCHEDULED BATCH AUTOMATION / DRIP QUEUES */}
          <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-slate-100">
            <Clock className="w-4 h-4 text-[#0F2A44] dark:text-teal-400" />
            <span>Automated Batch Queues ({dripCampaigns.length})</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Auto-ticks every 15s while Abundant is open (or click Run Next Batch anytime)
            </span>
            <button
              type="button"
              disabled={isTickingDrips}
              onClick={handleTickDueDrips}
              className="w-full sm:w-auto min-h-[38px] sm:min-h-0 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 sm:py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] hover:bg-slate-50 dark:hover:bg-slate-800/60 text-[11px] font-semibold text-slate-700 dark:text-slate-300 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${isTickingDrips ? 'animate-spin' : ''}`} />
              <span>Check Due Batches Now</span>
            </button>
          </div>
        </div>
        {dripCampaigns.length === 0 ? (
          <div className="p-5 text-center text-xs text-slate-500 dark:text-slate-400">
            No batch automations scheduled yet. Use <strong>Automated Batches</strong> in the composer above (recommended: <strong>50 emails every 45 minutes</strong>) or click <strong>Automate Wave</strong> on any structured wave above.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {dripCampaigns.map((drip) => {
              const processed = drip.sentCount + drip.failedCount + drip.skippedCount;
              const pct = Math.min(
                100,
                Math.round((processed / Math.max(1, drip.totalRecipients)) * 100)
              );
              const isTerminal = drip.status === 'completed' || drip.status === 'cancelled';
              const busy = dripActionBusyId === drip.id;
              const isEditing = editingDripId === drip.id;
              const isInspecting = inspectedDripId === drip.id;
              const isSendingCard = drip.status === 'sending' || busy;
              const isScheduledCard = drip.status === 'scheduled' && drip.queuedCount > 0;
              return (
                <div
                  key={drip.id}
                  className={`p-4 space-y-2.5 text-xs transition-colors duration-300 ${
                    isSendingCard
                      ? 'bg-emerald-50/35 dark:bg-emerald-950/20 wave-card-active-emerald'
                      : isScheduledCard
                      ? 'bg-blue-50/25 dark:bg-sky-950/15 wave-card-active-sky'
                      : ''
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        {(isSendingCard || isScheduledCard) && (
                          <span className="relative flex h-2.5 w-2.5 shrink-0 items-center justify-center" aria-hidden="true">
                            <span
                              className={`wave-beacon-ring absolute inset-0 rounded-full ${
                                isSendingCard ? 'bg-emerald-500' : 'bg-[#0066CC] dark:bg-teal-400'
                              }`}
                            />
                            <span
                              className={`wave-beacon-ring-delayed absolute inset-0 rounded-full ${
                                isSendingCard ? 'bg-emerald-500' : 'bg-[#0066CC] dark:bg-teal-400'
                              }`}
                            />
                            <span
                              className={`wave-beacon-core relative inline-flex h-2 w-2 rounded-full ${
                                isSendingCard ? 'bg-emerald-600 dark:bg-emerald-400' : 'bg-[#0066CC] dark:bg-teal-400'
                              }`}
                            />
                          </span>
                        )}
                        <span className="font-bold text-slate-900 dark:text-slate-100">{drip.subject}</span>
                        <span
                          className={`px-2 py-0.5 text-[10.5px] font-semibold uppercase rounded border ${
                            drip.status === 'completed'
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/70'
                              : drip.status === 'sending' || drip.status === 'scheduled'
                              ? isSendingCard
                                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/80'
                                : 'bg-blue-50 dark:bg-sky-950/40 text-[#0F2A44] dark:text-teal-400 border-blue-200 dark:border-sky-900/70'
                              : drip.status === 'paused'
                              ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-900/70'
                              : 'bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800'
                          }`}
                        >
                          {drip.status}
                        </span>
                        {drip.audienceTag && (
                          <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800">
                            #{drip.audienceTag}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-600 dark:text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                        <span>
                          Cadence: <strong>{drip.waveSize}</strong> emails /{' '}
                          <strong>{drip.intervalMinutes}m</strong>
                        </span>
                        <span>
                          Route:{' '}
                          <strong className="text-slate-700 dark:text-slate-300">
                            {drip.providerRoute && drip.providerRoute !== 'auto'
                              ? `${EMAIL_PROVIDER_META[drip.providerRoute]?.label ?? drip.providerRoute} Only`
                              : 'Balanced Auto'}
                          </strong>
                        </span>
                        <span>
                          Batches completed: <AnimatedCounter value={drip.wavesCompleted} className="font-semibold text-slate-700 dark:text-slate-300" />
                        </span>
                        {drip.nextRunAt && drip.status === 'scheduled' && (
                          <span>Next batch: {new Date(drip.nextRunAt).toLocaleString()}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
                      <button
                        type="button"
                        onClick={() => handleInspectDripItems(drip.id)}
                        className="inline-flex items-center gap-1 min-h-[36px] sm:min-h-0 px-2.5 py-1 text-[11px] font-semibold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
                      >
                        <Eye className="w-3 h-3" />
                        <span>{isInspecting ? 'Hide Emails' : 'Inspect Emails'}</span>
                      </button>
                      {drip.failedCount > 0 && (
                        <button
                          type="button"
                          disabled={retryingDripId === drip.id}
                          onClick={() => void handleRetryDripFailed(drip.id)}
                          className="inline-flex items-center gap-1 min-h-[36px] sm:min-h-0 px-2.5 py-1 text-[11px] font-semibold rounded border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/60 disabled:opacity-50 cursor-pointer"
                        >
                          <RotateCcw className={`w-3 h-3 ${retryingDripId === drip.id ? 'animate-spin' : ''}`} />
                          <span>
                            {retryingDripId === drip.id
                              ? 'Retrying...'
                              : `Retry Failed (${drip.failedCount})`}
                          </span>
                        </button>
                      )}
                      {!isTerminal && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              if (isEditing) {
                                setEditingDripId(null);
                              } else {
                                setEditingDripId(drip.id);
                                setEditDripWaveSize(drip.waveSize);
                                setEditDripIntervalMinutes(drip.intervalMinutes);
                                setEditDripProviderRoute(drip.providerRoute ?? 'auto');
                              }
                            }}
                            className="inline-flex items-center gap-1 min-h-[36px] sm:min-h-0 px-2.5 py-1 text-[11px] font-semibold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
                          >
                            <Settings2 className="w-3 h-3" />
                            <span>Edit Cadence</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy || drip.queuedCount === 0}
                            onClick={() => handleDripControlAction(drip.id, 'run-now')}
                            className="inline-flex items-center gap-1 min-h-[36px] sm:min-h-0 px-2.5 py-1 text-[11px] font-semibold rounded border border-blue-200 dark:border-sky-900/70 bg-blue-50 dark:bg-sky-950/40 text-[#0F2A44] dark:text-teal-400 hover:bg-blue-100 dark:hover:bg-sky-900/60 disabled:opacity-50 cursor-pointer"
                          >
                            <Send className="w-3 h-3" />
                            <span>Run Next Batch</span>
                          </button>
                          {drip.status === 'paused' ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleDripControlAction(drip.id, 'resume')}
                              className="inline-flex items-center gap-1 min-h-[36px] sm:min-h-0 px-2.5 py-1 text-[11px] font-semibold rounded border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 disabled:opacity-50 cursor-pointer"
                            >
                              <Play className="w-3 h-3" />
                              <span>Resume</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleDripControlAction(drip.id, 'pause')}
                              className="inline-flex items-center gap-1 min-h-[36px] sm:min-h-0 px-2.5 py-1 text-[11px] font-semibold rounded border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/60 disabled:opacity-50 cursor-pointer"
                            >
                              <Pause className="w-3 h-3" />
                              <span>Pause</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleDripControlAction(drip.id, 'cancel')}
                            className="inline-flex items-center gap-1 min-h-[36px] sm:min-h-0 px-2.5 py-1 text-[11px] font-semibold rounded border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/60 disabled:opacity-50 cursor-pointer"
                          >
                            <XCircle className="w-3 h-3" />
                            <span>Cancel</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Inline Cadence Editor */}
                  {isEditing && !isTerminal && (
                    <div className="p-2.5 rounded-md bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 flex flex-wrap items-end gap-2.5">
                      <div>
                        <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                          Emails / Batch
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={1000}
                          value={editDripWaveSize}
                          onChange={(e) => setEditDripWaveSize(Number(e.target.value) || 50)}
                          className="w-24 h-8.5 sm:h-7.5 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                        />
                      </div>
                      <div>
                        <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                          Interval (minutes)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={10080}
                          value={editDripIntervalMinutes}
                          onChange={(e) => setEditDripIntervalMinutes(Number(e.target.value) || 45)}
                          className="w-28 h-8.5 sm:h-7.5 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                        />
                      </div>
                      <div>
                        <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                          Sending Route
                        </label>
                        <select
                          value={editDripProviderRoute}
                          onChange={(e) =>
                            setEditDripProviderRoute(e.target.value as EmailDispatchRoute)
                          }
                          className="h-8.5 sm:h-7.5 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                        >
                          <option value="auto">Balanced Auto (All Active Mailers)</option>
                          {EMAIL_PROVIDER_ORDER.map((pid) => (
                            <option key={pid} value={pid}>
                              {EMAIL_PROVIDER_META[pid].label} Only ({EMAIL_PROVIDER_META[pid].dailyLimit}/day)
                            </option>
                          ))}
                        </select>
                      </div>
                      <button
                        type="button"
                        disabled={isSavingDripConfig}
                        onClick={() => handleSaveDripConfig(drip.id)}
                        className="h-7.5 px-3 rounded bg-[#0F2A44] text-white text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
                      >
                        {isSavingDripConfig ? 'Saving...' : 'Save Cadence'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingDripId(null)}
                        className="h-7.5 px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-600 dark:text-slate-400 text-[11px] font-semibold cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  )}

                  {(() => {
                    const total = Math.max(1, drip.totalRecipients);
                    const sentPct = Math.min(100, (drip.sentCount / total) * 100);
                    const skippedPct = Math.min(100 - sentPct, (drip.skippedCount / total) * 100);
                    const failedPct = Math.min(
                      100 - sentPct - skippedPct,
                      (drip.failedCount / total) * 100
                    );
                    const isSendingNow = drip.status === 'sending' || busy;
                    const isActiveScheduled = drip.status === 'scheduled' && drip.queuedCount > 0;
                    const inFlightPct =
                      isSendingNow && drip.queuedCount > 0
                        ? Math.min(
                            100 - sentPct - skippedPct - failedPct,
                            Math.max(4, (Math.min(drip.waveSize, drip.queuedCount) / total) * 100)
                          )
                        : 0;
                    const countdownText =
                      isActiveScheduled && drip.nextRunAt
                        ? formatCountdownMs(drip.nextRunAt, liveNowMs)
                        : '';
                    const totalBatchesEst = Math.max(
                      1,
                      Math.ceil(drip.totalRecipients / Math.max(1, drip.waveSize))
                    );

                    return (
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] tabular-nums text-slate-600 dark:text-slate-400">
                          <span className="inline-flex flex-wrap items-center gap-x-2.5 gap-y-1">
                            {(isSendingNow || isActiveScheduled) && (
                              <span className="relative flex h-2.5 w-2.5 shrink-0 items-center justify-center" aria-hidden="true">
                                <span
                                  className={`wave-beacon-ring absolute inset-0 rounded-full ${
                                    isSendingNow ? 'bg-emerald-500' : 'bg-[#0066CC] dark:bg-teal-400'
                                  }`}
                                />
                                <span
                                  className={`wave-beacon-ring-delayed absolute inset-0 rounded-full ${
                                    isSendingNow ? 'bg-emerald-500' : 'bg-[#0066CC] dark:bg-teal-400'
                                  }`}
                                />
                                <span
                                  className={`wave-beacon-core relative inline-flex rounded-full h-1.5 w-1.5 ${
                                    isSendingNow ? 'bg-emerald-600 dark:bg-emerald-400' : 'bg-[#0066CC] dark:bg-teal-400'
                                  }`}
                                />
                              </span>
                            )}
                            <span>
                              <strong className="text-emerald-700 dark:text-emerald-400">
                                <AnimatedCounter value={drip.sentCount} />
                              </strong>{' '}
                              sent ·{' '}
                              <strong className="text-slate-800 dark:text-slate-200">
                                <AnimatedCounter value={drip.queuedCount} />
                              </strong>{' '}
                              queued
                              {drip.failedCount > 0 && (
                                <>
                                  {' · '}
                                  <span className="text-red-700 dark:text-red-400 font-semibold">
                                    <AnimatedCounter value={drip.failedCount} /> failed
                                  </span>
                                </>
                              )}
                              {drip.skippedCount > 0 && (
                                <>
                                  {' · '}
                                  <span className="text-amber-700 dark:text-amber-300 font-semibold">
                                    <AnimatedCounter value={drip.skippedCount} /> skipped
                                  </span>
                                </>
                              )}
                            </span>
                            {isSendingNow && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/80 font-semibold text-[10px]">
                                Dispatching batch <AnimatedCounter value={Math.min(totalBatchesEst, drip.wavesCompleted + 1)} /> of {totalBatchesEst}...
                              </span>
                            )}
                            {!isSendingNow && countdownText && (
                              <span className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-sky-950/40 text-[#0F2A44] dark:text-teal-300 border border-blue-200 dark:border-sky-800/80 font-semibold text-[10px]">
                                Next batch in {countdownText}
                              </span>
                            )}
                          </span>
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            <AnimatedCounter value={processed} /> /{' '}
                            <AnimatedCounter value={drip.totalRecipients} highlightOnChange={false} /> (
                            <AnimatedCounter value={pct} suffix="%" />)
                          </span>
                        </div>

                        {/* Smooth Multi-Segment Animated Progress Bar */}
                        <div
                          className={`relative w-full h-2.5 bg-slate-100 dark:bg-slate-800/90 rounded-full border border-slate-200/80 dark:border-slate-700/70 ${
                            isSendingNow
                              ? 'wave-progress-pulse-glow'
                              : drip.status === 'completed'
                              ? 'wave-progress-complete-glow'
                              : ''
                          }`}
                          role="progressbar"
                          aria-valuenow={pct}
                          aria-valuemin={0}
                          aria-valuemax={100}
                        >
                          <div className="w-full h-full rounded-full overflow-hidden flex">
                            {sentPct > 0 && (
                              <div
                                className={`h-full wave-progress-fill ${
                                  drip.status === 'completed'
                                    ? 'bg-emerald-500'
                                    : isSendingNow
                                    ? 'bg-gradient-to-r from-emerald-600 via-emerald-500 to-teal-500 wave-progress-stripes wave-progress-shimmer'
                                    : isActiveScheduled
                                    ? 'bg-gradient-to-r from-[#0F2A44] via-[#0066CC] to-[#2B6CB0] wave-progress-shimmer'
                                    : 'bg-[#0F2A44]'
                                }`}
                                style={{ width: `${sentPct}%` }}
                              />
                            )}
                            {inFlightPct > 0 && (
                              <div
                                className="h-full bg-sky-400/90 wave-progress-fill wave-progress-stripes"
                                style={{ width: `${inFlightPct}%` }}
                              />
                            )}
                            {skippedPct > 0 && (
                              <div
                                className="h-full bg-amber-400 wave-progress-fill"
                                style={{ width: `${skippedPct}%` }}
                              />
                            )}
                            {failedPct > 0 && (
                              <div
                                className="h-full bg-rose-500 wave-progress-fill"
                                style={{ width: `${failedPct}%` }}
                              />
                            )}
                            {isActiveScheduled && sentPct === 0 && inFlightPct === 0 && (
                              <div
                                className="h-full bg-[#0066CC]/35 wave-progress-fill wave-progress-shimmer"
                                style={{ width: '6%' }}
                              />
                            )}
                          </div>
                          {isSendingNow && (
                            <span
                              aria-hidden="true"
                              className="wave-progress-head-pulse"
                              style={{ left: `${Math.min(98, Math.max(4, pct))}%` }}
                            />
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  {drip.lastError && (
                    <div className="text-[11px] text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/70 rounded px-2.5 py-1">
                      Last batch notice: {drip.lastError}
                    </div>
                  )}

                  {/* Per-Email Queue Inspector Drawer */}
                  {isInspecting && (
                    <div className="border border-slate-200 dark:border-slate-800 rounded-md bg-slate-50/70 dark:bg-slate-900/60 p-2.5 space-y-2">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-bold text-slate-800 dark:text-slate-200">
                          Permanent DB Queue Items ({inspectedDripItems.length})
                        </span>
                        {loadingDripItems && <span className="text-slate-500 dark:text-slate-400">Loading...</span>}
                      </div>
                      {!loadingDripItems && inspectedDripItems.length === 0 ? (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">No queue items found.</div>
                      ) : (
                        <div className="overflow-x-auto max-h-52 overflow-y-auto bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded">
                          <table className="w-full text-left border-collapse text-[11px]">
                            <thead>
                              <tr className="bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
                                <th className="py-1.5 px-2.5">Recipient</th>
                                <th className="py-1.5 px-2.5">Wave</th>
                                <th className="py-1.5 px-2.5">Status</th>
                                <th className="py-1.5 px-2.5">Sent / Updated</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                              {inspectedDripItems.map((item) => (
                                <tr key={item.id}>
                                  <td className="py-1.5 px-2.5 font-mono text-slate-800 dark:text-slate-200">
                                    {item.email}
                                    {item.name ? (
                                      <span className="font-sans text-slate-500 dark:text-slate-400 ml-1.5">
                                        ({item.name})
                                      </span>
                                    ) : null}
                                  </td>
                                  <td className="py-1.5 px-2.5">
                                    {item.waveKey ? (
                                      <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-900/70 font-mono text-[10px]">
                                        #{item.waveKey}
                                      </span>
                                    ) : (
                                      <span className="text-slate-400">—</span>
                                    )}
                                  </td>
                                  <td className="py-1.5 px-2.5 capitalize font-semibold">
                                    <span
                                      className={
                                        item.status === 'sent'
                                          ? 'text-emerald-700 dark:text-emerald-400'
                                          : item.status === 'failed'
                                          ? 'text-red-700 dark:text-red-400'
                                          : item.status === 'skipped'
                                          ? 'text-amber-700 dark:text-amber-300'
                                          : 'text-slate-700 dark:text-slate-300'
                                      }
                                    >
                                      {item.status}
                                    </span>
                                  </td>
                                  <td className="py-1.5 px-2.5 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                                    {item.sentAt
                                      ? new Date(item.sentAt).toLocaleString()
                                      : item.errorMessage || 'Queued'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* UNATTENDED CRON & WEBHOOK STATUS CARD */}
      <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3 text-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Link2 className="w-4 h-4 text-[#0F2A44] dark:text-teal-400 shrink-0" />
              <span>Unattended Cron &amp; Webhook Status</span>
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              While this tab stays open, scheduled groups send automatically across your active accounts. Connect the link below to keep sending even when this tab is closed.
            </p>
          </div>
          <button
            type="button"
            disabled={isTickingDrips}
            onClick={handleTickDueDrips}
            className="w-full sm:w-auto min-h-[38px] sm:min-h-0 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] hover:bg-slate-50 dark:hover:bg-slate-800/60 text-[11px] font-semibold text-slate-700 dark:text-slate-300 disabled:opacity-50 cursor-pointer shrink-0"
          >
            <RefreshCw className={`w-3 h-3 ${isTickingDrips ? 'animate-spin' : ''}`} />
            <span>Trigger Cron Tick Now</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {/* Closed-Tab Cron Trigger */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                External / Worker Cron Endpoint
              </span>
              <span className="font-mono text-[10.5px] tabular-nums text-slate-500 dark:text-slate-400">
                {dripCampaigns.filter((d) => d.status === 'scheduled' || d.status === 'sending').length} active queue(s)
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623] px-2.5 py-1.5 font-mono text-[10.5px] text-slate-700 dark:text-slate-300">
              <span className="truncate">
                {typeof window !== 'undefined' ? `${window.location.origin}/api/cron/drip` : '/api/cron/drip'}
              </span>
              <button
                type="button"
                onClick={() =>
                  void handleCopyOpsValue(
                    'cron-url',
                    typeof window !== 'undefined' ? `${window.location.origin}/api/cron/drip` : '/api/cron/drip'
                  )
                }
                className="shrink-0 inline-flex items-center gap-1 font-sans font-semibold text-[#0F2A44] dark:text-teal-400 cursor-pointer"
              >
                {copiedOpsKey === 'cron-url' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                <span>Copy</span>
              </button>
            </div>
            <p className="text-[10.5px] text-slate-500 dark:text-slate-400 leading-snug">
              Call via <code>POST</code> every 5–15 min with header <code>Authorization: Bearer &lt;CRON_SECRET&gt;</code> (falls back to <code>UNSUBSCRIBE_SECRET</code> if unset).
            </p>
          </div>

          {/* 3-Provider Webhook Endpoints */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                Delivery, Bounce &amp; Complaint Webhooks
              </span>
              <span className="font-mono text-[10.5px] text-emerald-700 dark:text-emerald-400 font-semibold">
                {webhookConfigured ? 'Secret Verified' : 'Listeners Ready'}
              </span>
            </div>
            <div className="space-y-1">
              {[
                { id: 'wh-resend', label: 'Resend', path: '/api/webhooks/resend' },
                { id: 'wh-brevo', label: 'Brevo', path: '/api/webhooks/brevo' },
              ].map((wh) => {
                const fullUrl =
                  typeof window !== 'undefined' ? `${window.location.origin}${wh.path}` : wh.path;
                return (
                  <div
                    key={wh.id}
                    className="flex items-center justify-between gap-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623] px-2.5 py-1 text-[10.5px]"
                  >
                    <span className="truncate font-mono text-slate-700 dark:text-slate-300">
                      <strong className="font-sans text-slate-900 dark:text-slate-100 mr-1.5">{wh.label}:</strong>
                      {wh.path}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyOpsValue(wh.id, fullUrl)}
                      className="shrink-0 inline-flex items-center gap-1 font-semibold text-[#0F2A44] dark:text-teal-400 cursor-pointer"
                    >
                      {copiedOpsKey === wh.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>Copy URL</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>
        </>
      )}

      {/* SENT CAMPAIGNS & DELIVERY LOGS */}
      {showHistory && (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center justify-between gap-2">
            <span>Sent Campaigns ({campaigns.length})</span>
            <span className="text-[10.5px] font-normal text-slate-500 dark:text-slate-400">
              Partial or failed runs can retry via Balanced Auto
            </span>
          </div>
          {campaigns.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">No campaigns sent yet.</div>
          ) : (
            <>
              {/* Mobile card layout for easy reading and 1-tap retry */}
              <div className="sm:hidden divide-y divide-slate-200 dark:divide-slate-800 max-h-96 overflow-y-auto">
                {campaigns.map((c) => {
                  const canRetry =
                    c.failedCount > 0 || c.status === 'partial' || c.status === 'failed';
                  return (
                    <div key={c.id} className="p-3.5 space-y-2 text-xs">
                      <div className="font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                        {c.subject}
                        {c.audienceTag ? (
                          <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-400 font-mono">
                            #{c.audienceTag}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] tabular-nums text-slate-600 dark:text-slate-400">
                        <span>
                          <strong className="text-emerald-700 dark:text-emerald-400">{c.sentCount}</strong> / {c.recipientCount} sent
                          {c.failedCount > 0 ? (
                            <span className="ml-1.5 text-rose-600 dark:text-rose-400 font-semibold">
                              ({c.failedCount} failed)
                            </span>
                          ) : null}
                        </span>
                        <span className="capitalize font-semibold">{c.status}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[10.5px] text-slate-500 dark:text-slate-400">
                        <span>{new Date(c.createdAt).toLocaleString()}</span>
                        {canRetry && (
                          <button
                            type="button"
                            disabled={retryingCampaignId === c.id}
                            onClick={() => void handleRetryCampaignFailed(c.id)}
                            className="inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1 rounded border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
                          >
                            <RotateCcw className={`w-3 h-3 ${retryingCampaignId === c.id ? 'animate-spin' : ''}`} />
                            <span>
                              {retryingCampaignId === c.id
                                ? 'Retrying...'
                                : `Retry Failed (${Math.max(1, c.failedCount)})`}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop & tablet table */}
              <div className="hidden sm:block overflow-x-auto max-h-72 overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400">
                      <th className="py-2 px-3">Subject</th>
                      <th className="py-2 px-3">Sent / Total</th>
                      <th className="py-2 px-3">Status</th>
                      <th className="py-2 px-3">Date</th>
                      <th className="py-2 px-3 text-right">Recovery</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {campaigns.map((c) => {
                      const canRetry =
                        c.failedCount > 0 || c.status === 'partial' || c.status === 'failed';
                      return (
                        <tr key={c.id}>
                          <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">
                            {c.subject}
                            {c.audienceTag ? (
                              <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-400 font-mono">
                                #{c.audienceTag}
                              </span>
                            ) : null}
                          </td>
                          <td className="py-2 px-3 tabular-nums whitespace-nowrap">
                            <span className="text-emerald-700 dark:text-emerald-400 font-semibold">{c.sentCount}</span> / {c.recipientCount}
                            {c.failedCount > 0 ? (
                              <span className="ml-1.5 text-[10.5px] text-rose-600 dark:text-rose-400 font-semibold">
                                ({c.failedCount} err)
                              </span>
                            ) : null}
                          </td>
                          <td className="py-2 px-3 capitalize">{c.status}</td>
                          <td className="py-2 px-3 text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {new Date(c.createdAt).toLocaleString()}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            {canRetry ? (
                              <button
                                type="button"
                                disabled={retryingCampaignId === c.id}
                                onClick={() => void handleRetryCampaignFailed(c.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/60 text-[10.5px] font-semibold disabled:opacity-50 cursor-pointer"
                              >
                                <RotateCcw className={`w-3 h-3 ${retryingCampaignId === c.id ? 'animate-spin' : ''}`} />
                                <span>{retryingCampaignId === c.id ? 'Retrying...' : 'Retry Failed'}</span>
                              </button>
                            ) : (
                              <span className="text-[10.5px] text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>

        <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-slate-900 dark:text-slate-100">Recent Delivery &amp; Webhook Logs ({sendLogs.length})</span>
            <div className="flex flex-wrap items-center gap-2">
              {sendLogs.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    triggerCsvDownload(
                      `email-delivery-logs-${new Date().toISOString().slice(0, 10)}.csv`,
                      buildSendLogsCsv(sendLogs)
                    )
                  }
                  className="inline-flex items-center gap-1 min-h-[34px] sm:min-h-0 px-2.5 sm:px-2 py-1 sm:py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] hover:bg-slate-50 dark:hover:bg-slate-800/60 text-[11px] font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span>Export CSV</span>
                </button>
              )}
              <span className="text-[10.5px] text-slate-500 dark:text-slate-400 font-mono">
                /api/webhooks/resend · brevo
              </span>
            </div>
          </div>
          {sendLogs.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
              No send logs recorded yet. Metadata only (recipient email, wave, status, Resend ID) is logged.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-72 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400">
                    <th className="py-2 px-3">Recipient</th>
                    <th className="py-2 px-3">Wave</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3">Message ID</th>
                    <th className="py-2 px-3">Sent At</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {sendLogs.map((l) => (
                    <tr key={l.id}>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-800 dark:text-slate-200">{l.recipientEmail}</td>
                      <td className="py-2 px-3">
                        {l.waveTag ? (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-900/70 font-mono text-[10px]">
                            #{l.waveTag}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-2 px-3 capitalize font-medium">
                        <span>{l.status}</span>
                        {l.provider ? (
                          <span className="ml-1.5 text-[10px] uppercase px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 font-mono">
                            {l.provider}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2 px-3 font-mono text-[10.5px] text-slate-500 dark:text-slate-400 truncate max-w-[120px]">
                        {l.resendMessageId || '—'}
                      </td>
                      <td className="py-2 px-3 text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {new Date(l.sentAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
      )}

      {/* PRE-DISPATCH EMAIL PREVIEW & VARIABLE SUBSTITUTION MODAL */}
      <EmailPreviewModal
        open={previewModalOpen}
        onClose={() => setPreviewModalOpen(false)}
        fromName={campFromName}
        fromEmail={campFromEmail}
        replyTo={campReplyTo}
        subject={campSubject}
        previewText={campPreviewText}
        bodyText={campBodyText}
        physicalAddress={campPhysicalAddress}
        campaignType={campType}
        ctaLabel={campCtaLabel}
        ctaUrl={campCtaUrl}
        audienceTag={audienceTag}
        subscribers={subscribers}
        resendConfigured={resendConfigured}
        canDispatch={
          !isSending &&
          targetAudienceCount > 0 &&
          subdomainCheck.ok &&
          (targetAudienceCount <= 500 ||
            largeSendConfirmText.trim().toUpperCase() === `SEND ${targetAudienceCount}`)
        }
        dispatchLabel={
          deliveryMode === 'drip'
            ? `Start Batch Automation (${targetAudienceCount} Active)`
            : `Send Campaign (${targetAudienceCount} Active)`
        }
        onSendTest={handleSendTest}
        onConfirmDispatch={deliveryMode === 'drip' ? handleScheduleDrip : handleBulkBroadcast}
      />
      <ConfettiBurst triggerKey={confettiKey} />
    </div>
  );
};

interface ImportPreviewTableProps {
  plan: ReturnType<typeof buildSubscriberImportPlan>;
  isImporting: boolean;
  progressText: string;
  onCommit: () => void;
}

const ImportPreviewTable: React.FC<ImportPreviewTableProps> = ({
  plan,
  isImporting,
  progressText,
  onCommit,
}) => {
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'ready' | 'duplicates' | 'suppressed' | 'invalid'
  >('all');

  const duplicateCount = plan.counts.duplicateInBatch + plan.counts.alreadySubscribed;
  const filteredRows = useMemo(() => {
    if (statusFilter === 'all') return plan.previewRows;
    if (statusFilter === 'duplicates') {
      return plan.previewRows.filter(
        (r) => r.status === 'duplicate_in_batch' || r.status === 'already_subscribed'
      );
    }
    return plan.previewRows.filter((r) => r.status === statusFilter);
  }, [plan.previewRows, statusFilter]);

  const visibleRows = filteredRows.slice(0, 50);

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded px-2.5 py-2">
        <div className="flex flex-wrap items-center gap-1">
          {[
            { id: 'all', label: `All (${plan.counts.totalRows})`, cls: 'text-slate-700 dark:text-slate-300' },
            { id: 'ready', label: `Ready (${plan.counts.ready})`, cls: 'text-emerald-700 dark:text-emerald-400' },
            { id: 'duplicates', label: `Duplicates (${duplicateCount})`, cls: 'text-slate-600 dark:text-slate-400' },
            { id: 'suppressed', label: `Suppressed (${plan.counts.suppressed})`, cls: 'text-red-700 dark:text-red-400' },
            { id: 'invalid', label: `Invalid (${plan.counts.invalid})`, cls: 'text-amber-800 dark:text-amber-300' },
          ].map((pill) => (
            <button
              key={pill.id}
              type="button"
              onClick={() => setStatusFilter(pill.id as typeof statusFilter)}
              className={`px-2 py-0.5 rounded font-semibold border transition-colors ${
                statusFilter === pill.id
                  ? 'bg-white dark:bg-[#0F1623] border-slate-400 shadow-2xs ' + pill.cls
                  : 'bg-transparent border-transparent hover:bg-white/70 dark:hover:bg-slate-800/60 ' + pill.cls
              }`}
            >
              {pill.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {plan.rejectedRows.length > 0 && (
            <button
              type="button"
              onClick={() =>
                triggerCsvDownload(
                  `rejected-import-rows-${new Date().toISOString().slice(0, 10)}.csv`,
                  buildRejectedImportCsv(plan.rejectedRows)
                )
              }
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 font-semibold hover:bg-amber-100 dark:hover:bg-amber-900/60"
            >
              <Download className="w-3 h-3" />
              <span>Rejected CSV ({plan.rejectedRows.length})</span>
            </button>
          )}
          <button
            type="button"
            disabled={isImporting || plan.counts.ready === 0}
            onClick={onCommit}
            className="px-2.5 py-1 rounded bg-[#0F2A44] text-white font-semibold hover:bg-[#163b5f] disabled:opacity-50"
          >
            {isImporting
              ? progressText || 'Importing...'
              : `Import ${plan.counts.ready} Valid Contact${plan.counts.ready === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>

      <div className="border border-slate-200 dark:border-slate-800 rounded overflow-x-auto max-h-56 overflow-y-auto">
        <table className="w-full text-left border-collapse text-[11px]">
          <thead>
            <tr className="bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
              <th className="py-1.5 px-2">#</th>
              <th className="py-1.5 px-2">Email</th>
              <th className="py-1.5 px-2">Name</th>
              <th className="py-1.5 px-2">Status &amp; Check</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
            {visibleRows.length === 0 ? (
              <tr>
                <td colSpan={4} className="py-4 text-center text-slate-500 dark:text-slate-400">
                  No rows match the selected filter.
                </td>
              </tr>
            ) : (
              visibleRows.map((row) => {
                const badge = PREVIEW_ROW_BADGE[row.status];
                return (
                  <tr key={`${row.rowNumber}-${row.rawEmail}`}>
                    <td className="py-1.5 px-2 text-slate-400 tabular-nums">{row.rowNumber}</td>
                    <td className="py-1.5 px-2 font-mono text-slate-900 dark:text-slate-100 truncate max-w-[160px]">
                      {row.email || row.rawEmail || '—'}
                    </td>
                    <td className="py-1.5 px-2 text-slate-600 dark:text-slate-400 truncate max-w-[100px]">{row.name || '—'}</td>
                    <td className="py-1.5 px-2">
                      <div className="flex items-center gap-1.5">
                        <span className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border ${badge.cls}`}>
                          {badge.label}
                        </span>
                        {row.status !== 'ready' && (
                          <span className="text-[10px] text-slate-500 dark:text-slate-400 truncate max-w-[140px]" title={row.reason}>
                            {row.reason}
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      {filteredRows.length > 50 && (
        <p className="text-[10.5px] text-slate-500 dark:text-slate-400">
          Showing first 50 of {filteredRows.length} matching rows.
        </p>
      )}
    </div>
  );
};

