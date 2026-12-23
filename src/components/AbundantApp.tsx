import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  BellOff,
  BellRing,
  Copy,
  Download,
  History,
  Info,
  Layers,
  LayoutGrid,
  Lock,
  Menu,
  RefreshCw,
  Send,
  ShieldCheck,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { AbundantBrandMark, ThemeToggleButton } from './AbundantBrandMark';
import { EmailStudioTab, type AbundantWorkspaceSection } from './EmailStudioTab';
import { QuickSenderView } from './QuickSenderView';
import { OfflineIndicator, PWAInstallButton } from './PWAInstallButton';
import { buildSubscribersCsv, REQUIRED_FROM_EMAIL } from '../utils/portalLogic';
import {
  WorkspaceAuthGate,
  type WorkspaceAuthStatus,
  type WorkspaceEmailAuthPayload,
} from './WorkspaceAuthGate';
import type {
  ClaimantSessionRecord,
  DripCampaignRecord,
  EmailProviderId,
  EmailWaveRecord,
  MailerRoutingPolicy,
  NewsletterCampaignRecord,
  NewsletterSendLogRecord,
  NewsletterSubscriberRecord,
  PortalVisitSample,
  RegisteredAccountRecord,
  ResendQuotaStatus,
  SubscriberCountsSummary,
  SubscriberTagCount,
} from '../types/portal';
import {
  MIN_ADMIN_CODE_LENGTH,
  MIN_ADMIN_PASSWORD_LENGTH,
  type AdminTokenUserClaim,
} from '../utils/adminAuth';
import { apiUrl, readApiJson } from '../utils/apiClient';
import { SENDER_ONLY_MODE_STORAGE_KEY } from '../utils/waveAnalytics';
import type { WorkspaceTheme } from '../utils/workspaceTheme';

interface AbundantAppProps {
  theme: WorkspaceTheme;
  onToggleTheme: () => void;
  onOpenAdmin: () => void;
  adminToken: string | null;
  currentUser: AdminTokenUserClaim | null;
  onSessionChange: (token: string | null, user?: AdminTokenUserClaim | null) => void;
  pushEnabled: boolean;
  soundEnabled: boolean;
  activeVisitorsCount: number;
  onToggleSound: () => void;
  onTogglePushAlerts: () => Promise<{
    enabled: boolean;
    message: string;
    tone: 'success' | 'error' | 'info';
  }>;
  onTestPushPopup: () => void;
}

type AbundantViewSection = 'quick' | AbundantWorkspaceSection;

const SECTION_META: Record<
  AbundantViewSection,
  { label: string; shortLabel: string; description: string }
> = {
  quick: {
    label: 'Email Sender',
    shortLabel: 'Send',
    description: 'Pick a message, choose your groups, and send.',
  },
  all: {
    label: 'All-in-One View',
    shortLabel: 'All-in-One',
    description: 'View contacts, messages, groups, email accounts, and history together.',
  },
  audience: {
    label: 'Contacts',
    shortLabel: 'Contacts',
    description: 'Upload your contact list, remove duplicates, and manage active emails.',
  },
  compose: {
    label: 'Full Editor',
    shortLabel: 'Editor',
    description: 'Custom message editor with inbox check and scheduled sending.',
  },
  waves: {
    label: 'Sending Groups',
    shortLabel: 'Groups',
    description: 'Organize your contacts into ready-to-send groups.',
  },
  deliverability: {
    label: 'Email Accounts',
    shortLabel: 'Accounts',
    description: 'Check your connected email accounts and sending setup.',
  },
  history: {
    label: 'Sent History',
    shortLabel: 'History',
    description: 'Review sent groups and retry any unsent emails.',
  },
};

export const AbundantApp: React.FC<AbundantAppProps> = ({
  theme,
  onToggleTheme,
  onOpenAdmin,
  adminToken,
  currentUser,
  onSessionChange,
  pushEnabled,
  soundEnabled,
  activeVisitorsCount,
  onToggleSound,
  onTogglePushAlerts,
  onTestPushPopup,
}) => {
  const [authStatus, setAuthStatus] = useState<WorkspaceAuthStatus>({
    checked: false,
    configured: false,
    source: 'unset',
    hasUserAccounts: false,
    userCount: 0,
    minCodeLength: MIN_ADMIN_CODE_LENGTH,
    minPasswordLength: MIN_ADMIN_PASSWORD_LENGTH,
  });
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [activeSection, setActiveSection] = useState<AbundantViewSection>('quick');
  const [senderOnlyMode, setSenderOnlyMode] = useState<boolean>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const modeParam = (params.get('mode') || '').trim().toLowerCase();
      if (modeParam === 'simple' || modeParam === 'sender' || params.get('simple') === '1') {
        return true;
      }
      if (modeParam === 'full' || modeParam === 'admin') {
        return false;
      }
      return window.localStorage.getItem(SENDER_ONLY_MODE_STORAGE_KEY) !== '0';
    } catch {
      return true;
    }
  });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedSimpleLink, setCopiedSimpleLink] = useState(false);
  const [feedback, setFeedback] = useState<{
    id: number;
    text: string;
    tone: 'success' | 'error' | 'info';
  } | null>(null);
  const feedbackSeqRef = useRef(0);

  const [subscribers, setSubscribers] = useState<NewsletterSubscriberRecord[]>([]);
  const [subscriberCounts, setSubscriberCounts] = useState<SubscriberCountsSummary | null>(null);
  const [tagCounts, setTagCounts] = useState<SubscriberTagCount[]>([]);
  const [resendQuota, setResendQuota] = useState<ResendQuotaStatus | null>(null);
  const [mailerPolicy, setMailerPolicy] = useState<MailerRoutingPolicy | null>(null);
  const [campaigns, setCampaigns] = useState<NewsletterCampaignRecord[]>([]);
  const [sendLogs, setSendLogs] = useState<NewsletterSendLogRecord[]>([]);
  const [dripCampaigns, setDripCampaigns] = useState<DripCampaignRecord[]>([]);
  const [emailWaves, setEmailWaves] = useState<EmailWaveRecord[]>([]);
  const [recentPortalVisits, setRecentPortalVisits] = useState<PortalVisitSample[]>([]);
  const [sessions, setSessions] = useState<ClaimantSessionRecord[]>([]);
  const [accounts, setAccounts] = useState<RegisteredAccountRecord[]>([]);
  const [resendConfigured, setResendConfigured] = useState(false);
  const [configuredProviders, setConfiguredProviders] = useState<EmailProviderId[]>([]);
  const [webhookConfigured, setWebhookConfigured] = useState(false);
  const [d1QuotaExceeded, setD1QuotaExceeded] = useState(false);
  const [alertEmail, setAlertEmail] = useState('');

  // Persist workspace mode & automatically keep Simple Mode active for 'sender' role accounts
  useEffect(() => {
    if (currentUser?.role === 'sender') {
      setSenderOnlyMode(true);
    }
  }, [currentUser?.role]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SENDER_ONLY_MODE_STORAGE_KEY, senderOnlyMode ? '1' : '0');
    } catch {
      // Ignore storage quota errors
    }
  }, [senderOnlyMode]);

  useEffect(() => {
    if (
      senderOnlyMode &&
      activeSection !== 'quick' &&
      activeSection !== 'waves' &&
      activeSection !== 'history'
    ) {
      setActiveSection('quick');
    }
  }, [senderOnlyMode, activeSection]);

  const showStatusMessage = useCallback(
    (text: string, tone: 'success' | 'error' | 'info' = 'info') => {
      feedbackSeqRef.current += 1;
      setFeedback({ id: feedbackSeqRef.current, text, tone });
    },
    []
  );

  const lockSession = useCallback(
    (reason?: string) => {
      onSessionChange(null, null);
      if (reason) setAuthError(reason);
    },
    [onSessionChange]
  );

  const refreshAuthStatus = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/admin/auth/status'), { credentials: 'include' });
      const parsed = await readApiJson<{
        configured?: boolean;
        source?: 'env' | 'claimed' | 'unset';
        hasUserAccounts?: boolean;
        userCount?: number;
        d1QuotaExceeded?: boolean;
        minCodeLength?: number;
        minPasswordLength?: number;
      }>(res);
      if (parsed.ok) {
        if (typeof parsed.data.d1QuotaExceeded === 'boolean') {
          setD1QuotaExceeded(parsed.data.d1QuotaExceeded);
        }
        setAuthStatus({
          checked: true,
          configured: Boolean(parsed.data.configured),
          source: parsed.data.source || 'unset',
          hasUserAccounts: Boolean(parsed.data.hasUserAccounts),
          userCount: parsed.data.userCount ?? 0,
          d1QuotaExceeded: Boolean(parsed.data.d1QuotaExceeded),
          minCodeLength: parsed.data.minCodeLength || MIN_ADMIN_CODE_LENGTH,
          minPasswordLength: parsed.data.minPasswordLength || MIN_ADMIN_PASSWORD_LENGTH,
        });
        return;
      }
    } catch {
      // Fall through
    }
    setAuthStatus((prev) => ({ ...prev, checked: true }));
  }, []);

  useEffect(() => {
    void refreshAuthStatus();
  }, [refreshAuthStatus]);

  const authedFetch = useCallback(
    async (path: string, init: RequestInit = {}): Promise<Response> => {
      const headers = new Headers(init.headers || undefined);
      if (adminToken) {
        headers.set('Authorization', `Bearer ${adminToken}`);
      }
      headers.set('X-Requested-With', 'XMLHttpRequest');
      const res = await fetch(apiUrl(path), { ...init, headers, credentials: 'include' });
      if (res.status === 401) {
        lockSession('Session locked or expired. Sign in again to continue.');
        void refreshAuthStatus();
      }
      return res;
    },
    [adminToken, lockSession, refreshAuthStatus]
  );

  const fetchAbundantWorkspace = useCallback(async (includeDashboard = true) => {
    if (!adminToken) return;
    setRefreshing(true);
    try {
      const newsPromise = authedFetch('/api/admin/newsletter?limit=500&offset=0');
      const dashPromise = includeDashboard ? authedFetch('/api/admin/dashboard') : Promise.resolve(null);
      const [newsRes, dashRes] = await Promise.all([newsPromise, dashPromise]);

      if (newsRes.status === 401 || dashRes?.status === 401) return;

      if (newsRes.ok) {
        const parsed = await readApiJson<{
          subscribers?: NewsletterSubscriberRecord[];
          subscriberCounts?: SubscriberCountsSummary;
          tagCounts?: SubscriberTagCount[];
          resendQuota?: ResendQuotaStatus;
          mailerPolicy?: MailerRoutingPolicy;
          campaigns?: NewsletterCampaignRecord[];
          sendLogs?: NewsletterSendLogRecord[];
          dripCampaigns?: DripCampaignRecord[];
          emailWaves?: EmailWaveRecord[];
          recentPortalVisits?: PortalVisitSample[];
          resendConfigured?: boolean;
          configuredProviders?: EmailProviderId[];
          webhookConfigured?: boolean;
          d1QuotaExceeded?: boolean;
        }>(newsRes);
        if (parsed.ok) {
          setSubscribers(parsed.data.subscribers ?? []);
          if (parsed.data.subscriberCounts) setSubscriberCounts(parsed.data.subscriberCounts);
          if (Array.isArray(parsed.data.tagCounts)) setTagCounts(parsed.data.tagCounts);
          if (parsed.data.resendQuota) setResendQuota(parsed.data.resendQuota);
          if (parsed.data.mailerPolicy) setMailerPolicy(parsed.data.mailerPolicy);
          setCampaigns(parsed.data.campaigns ?? []);
          setSendLogs(parsed.data.sendLogs ?? []);
          setDripCampaigns(parsed.data.dripCampaigns ?? []);
          setEmailWaves(parsed.data.emailWaves ?? []);
          if (Array.isArray(parsed.data.recentPortalVisits)) {
            setRecentPortalVisits(parsed.data.recentPortalVisits);
          }
          setResendConfigured(Boolean(parsed.data.resendConfigured));
          if (Array.isArray(parsed.data.configuredProviders)) {
            setConfiguredProviders(parsed.data.configuredProviders);
          } else if (parsed.data.resendQuota?.configuredProviders) {
            setConfiguredProviders(parsed.data.resendQuota.configuredProviders);
          }
          setWebhookConfigured(Boolean(parsed.data.webhookConfigured));
          setD1QuotaExceeded(Boolean(parsed.data.d1QuotaExceeded));
        }
      }

      if (dashRes && dashRes.ok) {
        const dashParsed = await readApiJson<{
          sessions?: ClaimantSessionRecord[];
          accounts?: RegisteredAccountRecord[];
          settings?: { alertEmail?: string };
        }>(dashRes);
        if (dashParsed.ok) {
          setSessions(dashParsed.data.sessions ?? []);
          setAccounts(dashParsed.data.accounts ?? []);
          if (dashParsed.data.settings?.alertEmail) {
            setAlertEmail(dashParsed.data.settings.alertEmail);
          }
        }
      }
    } catch (err) {
      showStatusMessage(
        err instanceof Error ? err.message : 'Could not connect right now. Please try again.',
        'error'
      );
    } finally {
      setRefreshing(false);
    }
  }, [adminToken, authedFetch, showStatusMessage]);

  useEffect(() => {
    if (!adminToken) return;
    void fetchAbundantWorkspace();

    const controller = new AbortController();
    let reconnectTimer: number | undefined;
    let active = true;

    const connectStream = async () => {
      let isCloudflareMode = false;
      try {
        const res = await fetch(apiUrl('/api/admin/stream'), {
          headers: { Authorization: `Bearer ${adminToken}` },
          credentials: 'include',
          signal: controller.signal,
        });
        if (res.status === 401) {
          lockSession('Session expired. Enter your workspace access code.');
          return;
        }
        if (!res.ok || !res.body) {
          throw new Error('Stream unavailable');
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let currentEvent = 'message';
        let currentData: string[] = [];

        while (active) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (line.startsWith('event:')) {
              currentEvent = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              currentData.push(line.slice(5).trim());
            } else if (line === '') {
              if (currentEvent === 'connected' && currentData.length > 0) {
                try {
                  const meta = JSON.parse(currentData.join('\n')) as { mode?: string };
                  if (meta.mode === 'cloudflare') {
                    isCloudflareMode = true;
                  }
                } catch {
                  // Ignore malformed event payload
                }
              } else if (currentEvent === 'newsletter_updated' && currentData.length > 0) {
                try {
                  const data = JSON.parse(currentData.join('\n')) as {
                    subscribers?: NewsletterSubscriberRecord[];
                    subscriberCounts?: SubscriberCountsSummary;
                    tagCounts?: SubscriberTagCount[];
                    resendQuota?: ResendQuotaStatus;
                    campaigns?: NewsletterCampaignRecord[];
                    dripCampaigns?: DripCampaignRecord[];
                    emailWaves?: EmailWaveRecord[];
                  };
                  if (Array.isArray(data.subscribers)) setSubscribers(data.subscribers);
                  if (data.subscriberCounts) setSubscriberCounts(data.subscriberCounts);
                  if (Array.isArray(data.tagCounts)) setTagCounts(data.tagCounts);
                  if (data.resendQuota) setResendQuota(data.resendQuota);
                  if (Array.isArray(data.campaigns)) setCampaigns(data.campaigns);
                  if (Array.isArray(data.dripCampaigns)) setDripCampaigns(data.dripCampaigns);
                  if (Array.isArray(data.emailWaves)) setEmailWaves(data.emailWaves);
                } catch {
                  // Ignore malformed event payload
                }
              }
              currentEvent = 'message';
              currentData = [];
            }
          }
        }
      } catch {
        // Polling fallback remains active
      }
      // On Cloudflare Pages, /api/admin/stream sends one connected event and closes intentionally; do not reconnect in a loop.
      if (active && !controller.signal.aborted && !isCloudflareMode) {
        reconnectTimer = window.setTimeout(() => {
          if (active) void connectStream();
        }, 15000);
      }
    };

    void connectStream();

    const interval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (d1QuotaExceeded) return;
      void fetchAbundantWorkspace(false);
    }, 600000);

    return () => {
      active = false;
      controller.abort();
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      window.clearInterval(interval);
    };
  }, [adminToken, d1QuotaExceeded, fetchAbundantWorkspace, lockSession]);

  const handleSubmitEmailAuth = async (payload: WorkspaceEmailAuthPayload) => {
    setAuthError(null);
    const trimmedEmail = payload.email.trim();
    if (!trimmedEmail || !payload.password) {
      setAuthError('Enter your email address and password.');
      return;
    }
    if (payload.mode === 'setup') {
      if (payload.password.length < authStatus.minPasswordLength) {
        setAuthError(`Password must be at least ${authStatus.minPasswordLength} characters.`);
        return;
      }
      if (payload.password !== (payload.confirmPassword ?? '')) {
        setAuthError('Passwords do not match.');
        return;
      }
    }

    setAuthSubmitting(true);
    try {
      const endpoint = payload.mode === 'setup' ? '/api/admin/auth/setup' : '/api/admin/auth/login';
      const res = await fetch(apiUrl(endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        credentials: 'include',
        body: JSON.stringify({
          email: trimmedEmail,
          password: payload.password,
          fullName: payload.fullName?.trim() || undefined,
          accessCode: payload.accessCode?.trim() || undefined,
        }),
      });
      const parsed = await readApiJson<{
        token?: string;
        user?: AdminTokenUserClaim | null;
        source?: 'env' | 'claimed' | 'unset';
        error?: string;
      }>(res);
      if (!parsed.ok || !parsed.data.token) {
        setAuthError(parsed.data.error || 'Invalid email or password.');
        await refreshAuthStatus();
        return;
      }
      onSessionChange(parsed.data.token, parsed.data.user ?? null);
      setAuthStatus((prev) => ({
        ...prev,
        checked: true,
        configured: true,
        hasUserAccounts: true,
        userCount: Math.max(prev.userCount, 1),
        source: parsed.data.source || prev.source,
      }));
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to verify credentials.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleSubmitAuth = async (code: string, confirmCode: string) => {
    setAuthError(null);
    const trimmed = code.trim();
    if (!trimmed) {
      setAuthError('Enter your workspace access code.');
      return;
    }
    const isInitialSetup = authStatus.source === 'unset';
    if (isInitialSetup && trimmed !== confirmCode.trim()) {
      setAuthError('Access codes do not match.');
      return;
    }

    setAuthSubmitting(true);
    try {
      const endpoint = isInitialSetup ? '/api/admin/auth/setup' : '/api/admin/auth/login';
      const res = await fetch(apiUrl(endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        credentials: 'include',
        body: JSON.stringify({ code: trimmed }),
      });
      const parsed = await readApiJson<{
        token?: string;
        source?: 'env' | 'claimed';
        error?: string;
      }>(res);
      if (!parsed.ok || !parsed.data.token) {
        setAuthError(parsed.data.error || 'Invalid access code.');
        return;
      }
      onSessionChange(parsed.data.token, null);
      setAuthStatus((prev) => ({
        ...prev,
        checked: true,
        configured: true,
        source: parsed.data.source || prev.source,
      }));
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to verify access code.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLock = async () => {
    try {
      await authedFetch('/api/admin/auth/logout', { method: 'POST' });
    } catch {
      // Lock locally regardless
    }
    lockSession();
  };

  const handleCopySenderLink = async () => {
    const shareUrl = `${window.location.origin}/sender`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2200);
      showStatusMessage(`Copied Abudant URL: ${shareUrl}`, 'success');
    } catch {
      showStatusMessage(`Abudant URL: ${shareUrl}`, 'info');
    }
  };

  const handleCopySimpleTeamLink = async () => {
    const simpleUrl = `${window.location.origin}/sender?mode=simple`;
    try {
      await navigator.clipboard.writeText(simpleUrl);
      setCopiedSimpleLink(true);
      window.setTimeout(() => setCopiedSimpleLink(false), 2200);
      showStatusMessage(
        `Copied team sender link: ${simpleUrl} (opens directly in Simple Sender)`,
        'success'
      );
    } catch {
      showStatusMessage(`Simple Sender team link: ${simpleUrl}`, 'info');
    }
  };

  const handleToggleWorkspaceMode = (nextSimple: boolean) => {
    if (currentUser?.role === 'sender' && !nextSimple) {
      showStatusMessage('Your account uses Simple Sender.', 'info');
      return;
    }
    setSenderOnlyMode(nextSimple);
    if (nextSimple) {
      setActiveSection('quick');
      showStatusMessage('Simple Sender is on — setup options are hidden.', 'info');
    } else {
      showStatusMessage('Admin Settings are now visible.', 'info');
    }
  };

  const handleQuickExportCsv = useCallback(async () => {
    const totalKnown = subscriberCounts?.total ?? subscribers.length;
    if (totalKnown === 0 && subscribers.length === 0) {
      showStatusMessage('No contacts to export yet. Upload a contact list first.', 'info');
      setActiveSection('audience');
      return;
    }

    let exportList = subscribers;
    if (totalKnown > subscribers.length) {
      showStatusMessage(`Preparing backup for ${totalKnown.toLocaleString()} contacts...`, 'info');
      try {
        const collected: NewsletterSubscriberRecord[] = [];
        let offset = 0;
        let hasMore = true;
        while (hasMore && offset < 25000) {
          const res = await authedFetch(`/api/admin/newsletter/subscribers?limit=500&offset=${offset}`);
          const parsed = await readApiJson<{
            subscribers?: NewsletterSubscriberRecord[];
            hasMore?: boolean;
          }>(res);
          if (!parsed.ok) break;
          const pageRows = parsed.data.subscribers ?? [];
          collected.push(...pageRows);
          hasMore = Boolean(parsed.data.hasMore) && pageRows.length > 0;
          offset += 500;
        }
        if (collected.length > 0) {
          exportList = collected;
        }
      } catch {
        // Fallback to currently loaded slice if network fails
      }
    }

    const csvText = buildSubscribersCsv(exportList);
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `abundant-subscribers-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showStatusMessage(
      `Exported ${exportList.length.toLocaleString()} subscriber${exportList.length === 1 ? '' : 's'} to CSV.`,
      'success'
    );
  }, [authedFetch, subscriberCounts?.total, subscribers, showStatusMessage]);

  const activeSubscriberCount = useMemo(
    () => subscriberCounts?.subscribed ?? subscribers.filter((s) => s.status === 'subscribed').length,
    [subscriberCounts, subscribers]
  );

  if (!adminToken) {
    return (
      <WorkspaceAuthGate
        variant="abundant"
        theme={theme}
        onToggleTheme={onToggleTheme}
        authStatus={authStatus}
        authError={authError}
        authSubmitting={authSubmitting}
        onSubmitEmailAuth={handleSubmitEmailAuth}
        onSubmitCode={handleSubmitAuth}
        onPasswordResetSuccess={(token, user) => {
          onSessionChange(token, user);
          showStatusMessage('Admin password updated and signed in.', 'success');
        }}
        onNavigateOtherApp={onOpenAdmin}
      />
    );
  }

  const allNavItems: Array<{
    key: AbundantViewSection;
    label: string;
    shortLabel: string;
    icon: React.FC<{ className?: string }>;
    tileBg: string;
    iconColor: string;
    count?: number;
    senderVisible?: boolean;
  }> = [
    {
      key: 'quick',
      label: 'Email Sender',
      shortLabel: 'Send',
      icon: Send,
      tileBg: 'bg-[#EBF4FF] dark:bg-blue-950/60',
      iconColor: 'text-[#2563EB] dark:text-blue-400',
      senderVisible: true,
    },
    {
      key: 'audience',
      label: 'Contacts',
      shortLabel: 'Contacts',
      icon: Users,
      tileBg: 'bg-[#FFF5E8] dark:bg-amber-950/60',
      iconColor: 'text-[#D97706] dark:text-amber-400',
      count: activeSubscriberCount,
      senderVisible: false,
    },
    {
      key: 'waves',
      label: 'Sending Groups',
      shortLabel: 'Groups',
      icon: Layers,
      tileBg: 'bg-[#EAFBF2] dark:bg-emerald-950/60',
      iconColor: 'text-[#16A34A] dark:text-emerald-400',
      count: emailWaves.length,
      senderVisible: true,
    },
    {
      key: 'history',
      label: 'Sent History',
      shortLabel: 'History',
      icon: History,
      tileBg: 'bg-[#FDEEEF] dark:bg-rose-950/60',
      iconColor: 'text-[#DC2626] dark:text-rose-400',
      count: campaigns.length,
      senderVisible: true,
    },
    {
      key: 'deliverability',
      label: 'Email Accounts',
      shortLabel: 'Accounts',
      icon: ShieldCheck,
      tileBg: 'bg-[#E9F9FA] dark:bg-cyan-950/60',
      iconColor: 'text-[#0891B2] dark:text-cyan-400',
      senderVisible: false,
    },
    {
      key: 'compose',
      label: 'Full Editor',
      shortLabel: 'Editor',
      icon: LayoutGrid,
      tileBg: 'bg-[#F1F5F9] dark:bg-slate-800/80',
      iconColor: 'text-[#334155] dark:text-slate-300',
      senderVisible: false,
    },
  ];

  const navItems = senderOnlyMode
    ? allNavItems.filter((item) => item.senderVisible)
    : allNavItems;

  const selectSection = (key: AbundantViewSection) => {
    setActiveSection(key);
    setMobileNavOpen(false);
  };

  const currentMeta = SECTION_META[activeSection];
  const displayName = currentUser?.fullName?.trim() || 'Abudant Sender';
  const displayEmail = currentUser?.email?.trim() || REQUIRED_FROM_EMAIL;
  const userInitials = displayName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('') || 'AB';

  // Webmail-inspired crisp white Apps launcher panel (desktop sidebar + mobile drawer)
  const sidebarContent = (
    <div className="flex flex-col h-full bg-white dark:bg-[#0D1320]">
      {/* Profile Header (inspired by IMG_3741) */}
      <div className="px-5 pt-5 pb-4 border-b border-[#E5E7EB] dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-full bg-[#F3F4F6] dark:bg-slate-800 border border-[#D1D5DB] dark:border-slate-700 flex items-center justify-center text-sm font-bold text-[#374151] dark:text-slate-100 shrink-0">
            {userInitials}
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold text-[#111827] dark:text-white truncate">
              {displayName}
            </div>
            <div className="text-xs text-[#6B7280] dark:text-slate-400 truncate">
              {displayEmail}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          aria-label="Close apps menu"
          className="lg:hidden w-9 h-9 rounded-full bg-[#F3F4F6] dark:bg-slate-800 hover:bg-[#E5E7EB] dark:hover:bg-slate-700 flex items-center justify-center text-[#374151] dark:text-slate-200 cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Apps 2-Column Grid with Soft Pastel Rounded-XL Icon Squares */}
      <nav className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[15px] font-bold text-[#111827] dark:text-white tracking-tight">
              Menu
            </h2>
            {!senderOnlyMode && (
              <span className="text-[11px] font-medium text-[#6B7280] dark:text-slate-400 tabular-nums">
                {configuredProviders.length > 0
                  ? `${configuredProviders.length} connected`
                  : 'Not connected'}
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-x-2 gap-y-2.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeSection === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => selectSection(item.key)}
                  className={`flex items-center gap-2.5 p-2 rounded-xl text-left transition-colors cursor-pointer min-h-[52px] ${
                    active
                      ? 'bg-[#F3F7FF] dark:bg-blue-950/40 ring-1 ring-[#2563EB]/25'
                      : 'hover:bg-[#F8FAFC] dark:hover:bg-slate-900/70'
                  }`}
                >
                  <div
                    className={`w-10 h-10 rounded-xl ${item.tileBg} flex items-center justify-center shrink-0`}
                  >
                    <Icon className={`w-5 h-5 ${item.iconColor}`} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div
                      className={`text-xs font-semibold truncate ${
                        active
                          ? 'text-[#1D4ED8] dark:text-blue-300'
                          : 'text-[#111827] dark:text-slate-100'
                      }`}
                    >
                      {item.shortLabel}
                    </div>
                    {item.count !== undefined && (
                      <div className="text-[10.5px] font-mono text-[#6B7280] dark:text-slate-400 tabular-nums">
                        {item.count.toLocaleString()}
                      </div>
                    )}
                  </div>
                </button>
              );
            })}

            {/* Export CSV & Admin Portal Tiles (hidden in Simple Sender Mode) */}
            {!senderOnlyMode && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false);
                    void handleQuickExportCsv();
                  }}
                  className="flex items-center gap-2.5 p-2 rounded-xl text-left hover:bg-[#F8FAFC] dark:hover:bg-slate-900/70 transition-colors cursor-pointer min-h-[52px]"
                >
                  <div className="w-10 h-10 rounded-xl bg-[#ECFDF5] dark:bg-teal-950/60 flex items-center justify-center shrink-0">
                    <Download className="w-5 h-5 text-[#0D9488] dark:text-teal-400" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-[#111827] dark:text-slate-100 truncate">
                      Export CSV
                    </div>
                    <div className="text-[10.5px] text-[#6B7280] dark:text-slate-400 truncate">
                      Backup list
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false);
                    onOpenAdmin();
                  }}
                  className="flex items-center gap-2.5 p-2 rounded-xl text-left hover:bg-[#F8FAFC] dark:hover:bg-slate-900/70 transition-colors cursor-pointer min-h-[52px]"
                >
                  <div className="w-10 h-10 rounded-xl bg-[#F3E8FF] dark:bg-purple-950/60 flex items-center justify-center shrink-0">
                    <ArrowUpRight className="w-5 h-5 text-[#7C3AED] dark:text-purple-400" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-[#111827] dark:text-slate-100 truncate">
                      Portal
                    </div>
                    <div className="text-[10.5px] text-[#6B7280] dark:text-slate-400 truncate tabular-nums">
                      {activeVisitorsCount > 0 ? `${activeVisitorsCount} live` : 'Admin logs'}
                    </div>
                  </div>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Workspace Mode Switcher (Simple Sender vs Full Admin) */}
        {currentUser?.role !== 'sender' && (
          <div className="pt-4 border-t border-[#E5E7EB] dark:border-slate-800 space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] dark:text-slate-400">
              Workspace Mode
            </div>
            <div
              role="group"
              aria-label="Workspace mode"
              className="grid grid-cols-2 rounded-xl border border-[#E5E7EB] dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-900 p-0.5 text-xs"
            >
              <button
                type="button"
                onClick={() => handleToggleWorkspaceMode(true)}
                className={`py-2 px-2 rounded-lg font-semibold transition-colors cursor-pointer ${
                  senderOnlyMode
                    ? 'bg-white dark:bg-slate-800 text-[#2563EB] dark:text-blue-400 shadow-2xs'
                    : 'text-[#6B7280] dark:text-slate-400 hover:text-[#111827] dark:hover:text-white'
                }`}
              >
                Simple Sender
              </button>
              <button
                type="button"
                onClick={() => handleToggleWorkspaceMode(false)}
                className={`py-2 px-2 rounded-lg font-semibold transition-colors cursor-pointer ${
                  !senderOnlyMode
                    ? 'bg-white dark:bg-slate-800 text-[#111827] dark:text-white shadow-2xs'
                    : 'text-[#6B7280] dark:text-slate-400 hover:text-[#111827] dark:hover:text-white'
                }`}
              >
                Admin Tools
              </button>
            </div>
            <p className="text-[11px] text-[#6B7280] dark:text-slate-400 leading-snug">
              {senderOnlyMode
                ? 'Simple everyday view — setup options are hidden.'
                : 'Showing contacts, email accounts, and full editor.'}
            </p>
          </div>
        )}

        {/* Clean Bottom Utility Links (inspired by IMG_3741 bottom section) */}
        <div className="pt-4 border-t border-[#E5E7EB] dark:border-slate-800 space-y-1">
          <button
            type="button"
            onClick={handleCopySimpleTeamLink}
            className="w-full flex items-center gap-3 px-2 py-2.5 rounded-xl text-[13px] font-medium text-[#2563EB] dark:text-blue-400 hover:bg-[#F8FAFC] dark:hover:bg-slate-900/70 transition-colors cursor-pointer"
          >
            <Copy className="w-4 h-4 shrink-0" />
            <span>
              {copiedSimpleLink ? 'Simple team link copied' : 'Copy team link (Simple)'}
            </span>
          </button>

          {!senderOnlyMode && (
            <button
              type="button"
              onClick={handleCopySenderLink}
              className="w-full flex items-center gap-3 px-2 py-2.5 rounded-xl text-[13px] font-medium text-[#6D28D9] dark:text-violet-300 hover:bg-[#F8FAFC] dark:hover:bg-slate-900/70 transition-colors cursor-pointer"
            >
              <Copy className="w-4 h-4 shrink-0" />
              <span>{copiedLink ? 'Full admin link copied' : 'Copy full admin link'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={async () => {
              const res = await onTogglePushAlerts();
              showStatusMessage(res.message, res.tone);
            }}
            className="w-full flex items-center gap-3 px-2 py-2.5 rounded-xl text-[13px] font-medium text-[#6D28D9] dark:text-violet-300 hover:bg-[#F8FAFC] dark:hover:bg-slate-900/70 transition-colors cursor-pointer"
          >
            {pushEnabled ? (
              <BellRing className="w-4 h-4 shrink-0" />
            ) : (
              <BellOff className="w-4 h-4 shrink-0" />
            )}
            <span>{pushEnabled ? 'Push alerts active' : 'Enable push alerts'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleSound}
            className="w-full flex items-center gap-3 px-2 py-2.5 rounded-xl text-[13px] font-medium text-[#6D28D9] dark:text-violet-300 hover:bg-[#F8FAFC] dark:hover:bg-slate-900/70 transition-colors cursor-pointer"
          >
            {soundEnabled ? (
              <Volume2 className="w-4 h-4 shrink-0" />
            ) : (
              <VolumeX className="w-4 h-4 shrink-0" />
            )}
            <span>{soundEnabled ? 'Sound alerts on' : 'Sound alerts muted'}</span>
          </button>

          <button
            type="button"
            onClick={onTestPushPopup}
            className="w-full flex items-center gap-3 px-2 py-2.5 rounded-xl text-[13px] font-medium text-[#6D28D9] dark:text-violet-300 hover:bg-[#F8FAFC] dark:hover:bg-slate-900/70 transition-colors cursor-pointer"
          >
            <BellRing className="w-4 h-4 shrink-0" />
            <span>Test notification popup</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setMobileNavOpen(false);
              handleLock();
            }}
            className="w-full flex items-center gap-3 px-2 py-2.5 rounded-xl text-[13px] font-medium text-[#6D28D9] dark:text-violet-300 hover:bg-[#F8FAFC] dark:hover:bg-slate-900/70 transition-colors cursor-pointer"
          >
            <Lock className="w-4 h-4 shrink-0" />
            <span>Lock workspace</span>
          </button>
        </div>

        <div className="pt-2">
          <PWAInstallButton variant="sidebar" />
        </div>
      </nav>
    </div>
  );

  return (
    <div className="min-h-screen overflow-x-hidden bg-[#F8FAFC] dark:bg-[#090D16] text-[#111827] dark:text-slate-100 font-admin-display flex transition-colors duration-200">
      {/* Desktop Persistent Clean Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-72 lg:fixed lg:inset-y-0 lg:left-0 bg-white dark:bg-[#0D1320] border-r border-[#E5E7EB] dark:border-slate-800 z-30 no-print">
        {sidebarContent}
      </aside>

      {/* Mobile Clean Webmail-Style Apps Drawer */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex no-print"
          role="dialog"
          aria-modal="true"
          aria-label="Abudant Apps menu"
        >
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-[2px]"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-[340px] max-w-[92vw] bg-white dark:bg-[#0D1320] border-r border-[#E5E7EB] dark:border-slate-800 h-full shadow-2xl">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-72 flex flex-col min-w-0">
        <OfflineIndicator />

        {/* Clean Crisp White Top App Bar */}
        <header className="sticky top-0 z-20 h-14 bg-white/95 dark:bg-[#0D1320]/95 backdrop-blur-md border-b border-[#E5E7EB] dark:border-slate-800 no-print">
          <div className="h-full px-3.5 sm:px-6 flex items-center justify-between gap-2 sm:gap-4">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                aria-label="Open apps menu"
                className="lg:hidden inline-flex items-center justify-center w-10 h-10 rounded-xl border border-[#E5E7EB] dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-900 hover:bg-[#F1F5F9] text-[#111827] dark:text-slate-100 cursor-pointer shrink-0"
              >
                <Menu className="w-4 h-4" />
              </button>
              <div className="flex items-center gap-2 min-w-0">
                <AbundantBrandMark size={26} className="rounded-lg shrink-0" />
                <span className="font-bold text-sm text-[#111827] dark:text-white whitespace-nowrap shrink-0">
                  Abudant
                </span>
                <span className="text-[#D1D5DB] dark:text-slate-700 hidden sm:inline" aria-hidden="true">
                  /
                </span>
                <h1 className="text-sm font-medium text-[#6B7280] dark:text-slate-400 truncate hidden sm:block">
                  {senderOnlyMode ? `Simple Sender · ${currentMeta.label}` : currentMeta.label}
                </h1>
              </div>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <PWAInstallButton variant="header" />

              <button
                type="button"
                onClick={() => void fetchAbundantWorkspace()}
                disabled={refreshing}
                aria-label="Refresh"
                className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl border border-[#E5E7EB] dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-[#F8FAFC] dark:hover:bg-slate-800 text-xs font-semibold text-[#374151] dark:text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Refresh</span>
              </button>

              <ThemeToggleButton theme={theme} onToggle={onToggleTheme} compact />

              <button
                type="button"
                onClick={handleLock}
                className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl border border-[#E5E7EB] dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-900 hover:bg-[#F1F5F9] dark:hover:bg-slate-800 text-xs font-semibold text-[#111827] dark:text-slate-100 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Lock className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Lock</span>
              </button>
            </div>
          </div>
        </header>

        {/* Workspace Viewport */}
        <main className="flex-1 w-full max-w-[1280px] mx-auto px-3.5 sm:px-6 pt-4 pb-24 lg:py-6 space-y-4">
          {d1QuotaExceeded && (
            <div className="rounded-2xl border border-amber-300/80 dark:border-amber-700/70 bg-amber-50/90 dark:bg-amber-950/35 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5 no-print">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5 leading-relaxed">
                <div className="font-semibold">Paused for Today</div>
                <p>
                  Daily list loading has paused and will reopen automatically later today. You can
                  still send quick test emails to your own inbox right now.
                </p>
              </div>
            </div>
          )}

          {/* Simple Horizontal Section Switcher */}
          <div
            className="flex items-center gap-1.5 overflow-x-auto pb-1 no-print"
            role="tablist"
            aria-label="Abudant workspace views"
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeSection === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => selectSection(item.key)}
                  className={`inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer border ${
                    active
                      ? 'bg-[#111827] dark:bg-white text-white dark:text-[#111827] border-[#111827] dark:border-white'
                      : 'bg-white dark:bg-[#0F1623] text-[#4B5563] dark:text-slate-300 border-[#E5E7EB] dark:border-slate-800 hover:bg-[#F8FAFC] dark:hover:bg-slate-900'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{item.shortLabel}</span>
                  {item.count !== undefined && (
                    <span
                      className={`text-[11px] font-mono tabular-nums ${
                        active ? 'opacity-80' : 'text-[#9CA3AF] dark:text-slate-500'
                      }`}
                    >
                      {item.count.toLocaleString()}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {feedback && (
            <div
              key={feedback.id}
              role="status"
              aria-live="polite"
              className={`rounded-xl px-4 py-3 text-xs sm:text-[13px] border flex items-center justify-between gap-3 ${
                feedback.tone === 'error'
                  ? 'dispatch-banner-enter bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-900/70 text-red-900 dark:text-red-200'
                  : feedback.tone === 'success'
                  ? 'dispatch-success-banner bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300/90 dark:border-emerald-800/80 text-emerald-950 dark:text-emerald-100'
                  : 'dispatch-banner-enter bg-white dark:bg-slate-900 border-[#E5E7EB] dark:border-slate-700 text-[#111827] dark:text-slate-200'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {feedback.tone === 'error' ? (
                  <AlertCircle className="w-4 h-4 text-[#DC2626] dark:text-red-400 shrink-0" />
                ) : (
                  <Info className="w-4 h-4 text-[#16A34A] dark:text-emerald-400 shrink-0" />
                )}
                <span className="font-medium leading-snug">{feedback.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                className="text-xs font-semibold underline shrink-0 cursor-pointer whitespace-nowrap"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Default Simple Non-Developer Quick Sender OR Full Studio Tabs */}
          {activeSection === 'quick' ? (
            <QuickSenderView
              authedFetch={authedFetch}
              emailWaves={emailWaves}
              setEmailWaves={setEmailWaves}
              campaigns={campaigns}
              setCampaigns={setCampaigns}
              recentPortalVisits={recentPortalVisits}
              resendQuota={resendQuota}
              setResendQuota={setResendQuota}
              mailerPolicy={mailerPolicy}
              activeSubscriberCount={activeSubscriberCount}
              resendConfigured={resendConfigured}
              configuredProviders={configuredProviders}
              soundEnabled={soundEnabled}
              senderOnlyMode={senderOnlyMode}
              onAudienceRefreshed={(payload) => {
                if (Array.isArray(payload.waves)) setEmailWaves(payload.waves);
                if (Array.isArray(payload.subscribers)) setSubscribers(payload.subscribers);
                if (payload.subscriberCounts) setSubscriberCounts(payload.subscriberCounts);
                if (Array.isArray(payload.tagCounts)) setTagCounts(payload.tagCounts);
              }}
              onRefreshWorkspace={() => fetchAbundantWorkspace(false)}
              onOpenSection={(target) => selectSection(target)}
              onD1QuotaExceeded={() => setD1QuotaExceeded(true)}
              showStatusMessage={showStatusMessage}
            />
          ) : (
            <EmailStudioTab
              adminToken={adminToken}
              onUnauthorized={() =>
                lockSession('Session locked or expired. Enter your workspace access code.')
              }
              onCopySenderLink={handleCopySenderLink}
              activeSection={activeSection}
              onRequestSectionChange={(sec) => setActiveSection(sec)}
              subscribers={subscribers}
              setSubscribers={setSubscribers}
              subscriberCounts={subscriberCounts}
              setSubscriberCounts={setSubscriberCounts}
              tagCounts={tagCounts}
              setTagCounts={setTagCounts}
              resendQuota={resendQuota}
              setResendQuota={setResendQuota}
              mailerPolicy={mailerPolicy}
              setMailerPolicy={setMailerPolicy}
              campaigns={campaigns}
              setCampaigns={setCampaigns}
              dripCampaigns={dripCampaigns}
              setDripCampaigns={setDripCampaigns}
              emailWaves={emailWaves}
              setEmailWaves={setEmailWaves}
              sendLogs={sendLogs}
              sessions={sessions}
              accounts={accounts}
              resendConfigured={resendConfigured}
              configuredProviders={configuredProviders}
              webhookConfigured={webhookConfigured}
              d1QuotaExceeded={d1QuotaExceeded}
              adminAlertEmail={alertEmail}
              showStatusMessage={showStatusMessage}
              onRefreshDashboard={fetchAbundantWorkspace}
            />
          )}
        </main>
      </div>

      {/* Mobile Sticky Bottom Tab Bar (Compact <= 15% combined viewport height) */}
      <nav
        aria-label="Abudant mobile navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 dark:bg-[#0D1320]/95 backdrop-blur-md border-t border-[#E5E7EB] dark:border-slate-800 pb-[env(safe-area-inset-bottom)] no-print"
      >
        <div
          className={`grid h-15 px-1 ${senderOnlyMode ? 'grid-cols-4' : 'grid-cols-5'}`}
        >
          {(senderOnlyMode
            ? [
                { key: 'quick' as const, label: 'Send', icon: Send },
                { key: 'waves' as const, label: 'Groups', icon: Layers },
                { key: 'history' as const, label: 'History', icon: History },
              ]
            : [
                { key: 'quick' as const, label: 'Send', icon: Send },
                { key: 'audience' as const, label: 'Contacts', icon: Users },
                { key: 'waves' as const, label: 'Groups', icon: Layers },
                { key: 'history' as const, label: 'History', icon: History },
              ]
          ).map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => selectSection(item.key)}
                className={`flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-semibold transition-colors cursor-pointer min-h-[44px] ${
                  active
                    ? 'text-[#2563EB] dark:text-blue-400'
                    : 'text-[#6B7280] dark:text-slate-400 hover:text-[#111827] dark:hover:text-slate-200'
                }`}
              >
                <Icon className={`w-4 h-4 ${active ? 'stroke-[2.4]' : ''}`} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            className="flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-semibold text-[#6B7280] dark:text-slate-400 hover:text-[#2563EB] dark:hover:text-blue-400 transition-colors cursor-pointer min-h-[44px]"
          >
            <LayoutGrid className="w-4 h-4" />
            <span className="truncate">Apps</span>
          </button>
        </div>
      </nav>
    </div>
  );
};
