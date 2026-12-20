import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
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
  Mail,
  Menu,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Upload,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { AbundantBrandMark, ThemeToggleButton } from './AbundantBrandMark';
import { EmailStudioTab, type AbundantWorkspaceSection } from './EmailStudioTab';
import { OfflineIndicator, PWAInstallButton } from './PWAInstallButton';
import { buildSubscribersCsv } from '../utils/portalLogic';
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
  NewsletterCampaignRecord,
  NewsletterSendLogRecord,
  NewsletterSubscriberRecord,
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

const SECTION_META: Record<
  AbundantWorkspaceSection,
  { label: string; shortLabel: string; description: string }
> = {
  all: {
    label: 'All-in-One Studio',
    shortLabel: 'All-in-One',
    description: 'View audience, composer, waves, deliverability, and logs together on one page.',
  },
  audience: {
    label: 'Audience & Import',
    shortLabel: 'Audience',
    description: 'Import contacts, deduplicate lists, export filtered CSVs, and manage subscriber status.',
  },
  compose: {
    label: 'Compose & Send',
    shortLabel: 'Compose',
    description: 'Write your email, run the pre-dispatch spam & bounce risk check, preview, and send.',
  },
  waves: {
    label: 'Waves & Automation',
    shortLabel: 'Waves',
    description: 'Permanent wave sectioning and scheduled multi-batch drip queues.',
  },
  deliverability: {
    label: 'Deliverability & DNS',
    shortLabel: 'Deliverability',
    description: 'Dedicated subdomain SPF, DKIM, DMARC, and compliance checklist.',
  },
  history: {
    label: 'Campaigns & Logs',
    shortLabel: 'History',
    description: 'Sent campaign performance and per-recipient Resend delivery logs.',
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

  const [activeSection, setActiveSection] = useState<AbundantWorkspaceSection>('compose');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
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
  const [campaigns, setCampaigns] = useState<NewsletterCampaignRecord[]>([]);
  const [sendLogs, setSendLogs] = useState<NewsletterSendLogRecord[]>([]);
  const [dripCampaigns, setDripCampaigns] = useState<DripCampaignRecord[]>([]);
  const [emailWaves, setEmailWaves] = useState<EmailWaveRecord[]>([]);
  const [sessions, setSessions] = useState<ClaimantSessionRecord[]>([]);
  const [accounts, setAccounts] = useState<RegisteredAccountRecord[]>([]);
  const [resendConfigured, setResendConfigured] = useState(false);
  const [configuredProviders, setConfiguredProviders] = useState<EmailProviderId[]>([]);
  const [webhookConfigured, setWebhookConfigured] = useState(false);
  const [d1QuotaExceeded, setD1QuotaExceeded] = useState(false);
  const [alertEmail, setAlertEmail] = useState('');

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
          campaigns?: NewsletterCampaignRecord[];
          sendLogs?: NewsletterSendLogRecord[];
          dripCampaigns?: DripCampaignRecord[];
          emailWaves?: EmailWaveRecord[];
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
          setCampaigns(parsed.data.campaigns ?? []);
          setSendLogs(parsed.data.sendLogs ?? []);
          setDripCampaigns(parsed.data.dripCampaigns ?? []);
          setEmailWaves(parsed.data.emailWaves ?? []);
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
        err instanceof Error ? err.message : 'Unable to reach centralized database API.',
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

  const handleQuickExportCsv = useCallback(async () => {
    const totalKnown = subscriberCounts?.total ?? subscribers.length;
    if (totalKnown === 0 && subscribers.length === 0) {
      showStatusMessage('No subscribers yet to export. Import a CSV list first.', 'info');
      setActiveSection('audience');
      return;
    }

    let exportList = subscribers;
    if (totalKnown > subscribers.length) {
      showStatusMessage(`Preparing CSV export (${totalKnown.toLocaleString()} contacts, 500/page)...`, 'info');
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

  const handleJumpToTestSend = useCallback(() => {
    setActiveSection('compose');
    window.setTimeout(() => {
      const testInput = document.getElementById('cmp-test-email') as HTMLInputElement | null;
      if (testInput) {
        testInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
        testInput.focus();
      }
    }, 80);
  }, []);

  const activeSubscriberCount = useMemo(
    () => subscriberCounts?.subscribed ?? subscribers.filter((s) => s.status === 'subscribed').length,
    [subscriberCounts, subscribers]
  );

  const activeDripCount = useMemo(
    () => dripCampaigns.filter((d) => d.status === 'scheduled' || d.status === 'sending').length,
    [dripCampaigns]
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

  const navItems: Array<{
    key: AbundantWorkspaceSection;
    label: string;
    shortLabel: string;
    icon: React.FC<{ className?: string }>;
    count?: number;
  }> = [
    { key: 'compose', label: 'Compose & Send', shortLabel: 'Compose', icon: Send },
    {
      key: 'audience',
      label: 'Audience & Import',
      shortLabel: 'Audience',
      icon: Users,
      count: activeSubscriberCount,
    },
    {
      key: 'waves',
      label: 'Waves & Automation',
      shortLabel: 'Waves',
      icon: Layers,
      count: emailWaves.length,
    },
    {
      key: 'deliverability',
      label: 'Deliverability & DNS',
      shortLabel: 'Deliverability',
      icon: ShieldCheck,
    },
    {
      key: 'history',
      label: 'Campaigns & Logs',
      shortLabel: 'History',
      icon: History,
      count: campaigns.length,
    },
  ];

  const selectSection = (key: AbundantWorkspaceSection) => {
    setActiveSection(key);
    setMobileNavOpen(false);
  };

  const currentMeta = SECTION_META[activeSection];

  const sidebarContent = (
    <div className="flex flex-col h-full">
      {/* Brand */}
      <div className="h-14 px-4 flex items-center justify-between bg-gradient-to-r from-[#0E44E3] to-[#0931AD] text-white shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <AbundantBrandMark size={28} className="ring-1 ring-white/25 rounded-[9px]" />
          <span className="text-[15px] font-bold tracking-tight text-white whitespace-nowrap">
            Abudant
          </span>
        </div>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          aria-label="Close navigation menu"
          className="lg:hidden p-1.5 rounded-lg text-blue-100 hover:bg-white/15 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
        <div className="space-y-1">
          <div className="px-2.5 pb-1.5 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
            Workspace
          </div>
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => selectSection(item.key)}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-[13px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-blue-50 dark:bg-blue-950/60 text-[#0E44E3] dark:text-blue-200 font-semibold'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100/80 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      active
                        ? 'text-[#0E44E3] dark:text-blue-400'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.count !== undefined && (
                  <span
                    className={`text-[11px] font-mono tabular-nums shrink-0 ${
                      active
                        ? 'text-[#0E44E3] dark:text-blue-300 font-semibold'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {item.count.toLocaleString()}
                  </span>
                )}
              </button>
            );
          })}
          <div className="pt-2 mt-2 border-t border-slate-200/70 dark:border-slate-800/70">
            <button
              type="button"
              onClick={() => selectSection('all')}
              className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-[12.5px] font-medium transition-colors cursor-pointer ${
                activeSection === 'all'
                  ? 'bg-blue-50 dark:bg-blue-950/60 text-[#0E44E3] dark:text-blue-200 font-semibold'
                  : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100/80 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <LayoutGrid
                  className={`w-4 h-4 shrink-0 ${
                    activeSection === 'all'
                      ? 'text-[#0E44E3] dark:text-blue-400'
                      : 'text-slate-400 dark:text-slate-500'
                  }`}
                />
                <span className="truncate">All-in-One View</span>
              </span>
            </button>
          </div>
        </div>

        {/* Live Telemetry Summary */}
        <div className="px-2.5 pt-4 border-t border-slate-200/80 dark:border-slate-800/80 space-y-2.5">
          <div className="text-[11px] font-semibold text-slate-400 dark:text-slate-500">
            Delivery Pulse
          </div>
          <div className="space-y-1.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-slate-500 dark:text-slate-400">Active Audience</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                {activeSubscriberCount.toLocaleString()}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500 dark:text-slate-400">Active Automations</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                {activeDripCount}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500 dark:text-slate-400">Live Visitors (3m)</span>
              <span className="font-mono font-semibold text-[#10B981] tabular-nums">
                {activeVisitorsCount}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500 dark:text-slate-400">Email Engine</span>
              <span
                className={`font-medium ${
                  resendConfigured
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                {resendConfigured
                  ? configuredProviders.length > 1
                    ? `${configuredProviders.length} Active`
                    : 'Connected'
                  : 'Setup Needed'}
              </span>
            </div>
          </div>
        </div>
      </nav>

      {/* Bottom App Switcher & PWA Install */}
      <div className="p-3 border-t border-slate-200/80 dark:border-slate-800/80 space-y-2 shrink-0">
        <PWAInstallButton variant="sidebar" />
        {currentUser && (
          <div className="px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200/70 dark:border-slate-800/80">
            <div className="text-[11.5px] font-semibold text-slate-800 dark:text-slate-100 truncate">
              {currentUser.fullName || currentUser.email}
            </div>
            <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate capitalize">
              {currentUser.role} · {currentUser.email}
            </div>
          </div>
        )}
        <button
          type="button"
          onClick={handleCopySenderLink}
          className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100/80 dark:bg-slate-800/70 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-2 truncate">
            <Copy className="w-3.5 h-3.5 text-[#0E44E3] dark:text-blue-400 shrink-0" />
            <span>{copiedLink ? 'Abudant Link Copied' : 'Copy Abudant Link'}</span>
          </span>
        </button>

        <button
          type="button"
          onClick={onOpenAdmin}
          className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B101B] hover:border-[#0E44E3]/40 dark:hover:border-blue-700 transition-colors cursor-pointer text-left"
        >
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
              UTAH Admin Console
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              Live traffic &amp; database logs
            </div>
          </div>
          <ArrowUpRight className="w-4 h-4 text-[#0E44E3] dark:text-blue-400 shrink-0" />
        </button>
      </div>
    </div>
  );

  const greetingName = currentUser?.fullName?.split(' ')[0] || currentUser?.email?.split('@')[0] || 'Admin';
  const setupTasksCompleted = [
    resendConfigured,
    activeSubscriberCount > 0,
    emailWaves.length > 0,
    campaigns.length > 0,
    pushEnabled,
  ].filter(Boolean).length;

  return (
    <div className="min-h-screen overflow-x-hidden bg-[#F4F6FB] dark:bg-[#090D16] text-slate-900 dark:text-slate-100 font-admin-display flex transition-colors duration-200">
      {/* Desktop Persistent Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 lg:left-0 bg-white dark:bg-[#0D1320] border-r border-slate-200/90 dark:border-slate-800/80 z-30 no-print">
        {sidebarContent}
      </aside>

      {/* Mobile Slide-Over Drawer */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex no-print"
          role="dialog"
          aria-modal="true"
          aria-label="Abudant navigation"
        >
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-[2px]"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-72 max-w-[85vw] bg-white dark:bg-[#0D1320] border-r border-slate-200 dark:border-slate-800 h-full shadow-2xl">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        <OfflineIndicator />
        {/* Cobalt Blue Top App Bar */}
        <header className="sticky top-0 z-20 h-14 bg-gradient-to-r from-[#134DF0] via-[#0E44E3] to-[#0931AD] text-white shadow-sm no-print">
          <div className="h-full px-3.5 sm:px-6 flex items-center justify-between gap-2 sm:gap-4">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                aria-label="Open navigation menu"
                className="lg:hidden inline-flex items-center justify-center w-9 h-9 rounded-xl bg-white/15 hover:bg-white/25 text-white cursor-pointer shrink-0"
              >
                <Menu className="w-4 h-4" />
              </button>
              <div className="flex items-center gap-2 text-xs sm:text-[13px] min-w-0">
                <AbundantBrandMark size={24} className="lg:hidden ring-1 ring-white/30 rounded-md" />
                <span className="font-bold text-white whitespace-nowrap shrink-0">
                  Abudant
                </span>
                <span className="text-blue-200/70 hidden sm:inline" aria-hidden="true">
                  /
                </span>
                <h1 className="font-medium text-blue-100 truncate hidden sm:block">
                  {currentMeta.label}
                </h1>
              </div>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <PWAInstallButton variant="header" />

              <button
                type="button"
                onClick={onToggleSound}
                aria-label={soundEnabled ? 'Mute visitor alert sound' : 'Enable visitor alert sound'}
                title={soundEnabled ? 'Visitor sound alerts on' : 'Visitor sound alerts muted'}
                className={`inline-flex items-center justify-center w-9 h-9 rounded-full border transition-colors cursor-pointer ${
                  soundEnabled
                    ? 'border-white/30 bg-white/15 text-white hover:bg-white/25'
                    : 'border-white/15 bg-black/15 text-blue-200 hover:bg-white/15'
                }`}
              >
                {soundEnabled ? (
                  <Volume2 className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <VolumeX className="w-3.5 h-3.5 shrink-0" />
                )}
              </button>

              <button
                type="button"
                onClick={async () => {
                  const res = await onTogglePushAlerts();
                  showStatusMessage(res.message, res.tone);
                }}
                title={
                  pushEnabled
                    ? 'Live visitor & session push pop-ups are active on this device'
                    : 'Enable device push alerts for live visitor sessions'
                }
                className={`inline-flex items-center gap-1.5 h-9 px-2.5 sm:px-3 rounded-full border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  pushEnabled
                    ? 'border-emerald-300/60 bg-emerald-500 text-white hover:bg-emerald-400'
                    : 'border-white/30 bg-white/15 text-white hover:bg-white/25'
                }`}
              >
                {pushEnabled ? (
                  <BellRing className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <BellOff className="w-3.5 h-3.5 shrink-0" />
                )}
                <span className="hidden md:inline">
                  {pushEnabled ? 'Push On' : 'Push Alerts'}
                </span>
              </button>

              <button
                type="button"
                onClick={onTestPushPopup}
                title="Test live push popup & audio chime"
                className="hidden sm:inline-flex items-center gap-1.5 h-9 px-3 rounded-full border border-white/25 bg-white/10 hover:bg-white/20 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
              >
                <span>Test Alert</span>
              </button>

              <button
                type="button"
                onClick={() => void fetchAbundantWorkspace()}
                disabled={refreshing}
                aria-label="Refresh centralized database"
                className="inline-flex items-center gap-1.5 h-9 px-2.5 rounded-full border border-white/25 bg-white/10 hover:bg-white/20 text-xs font-medium text-white transition-colors cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Sync</span>
              </button>

              <ThemeToggleButton theme={theme} onToggle={onToggleTheme} compact />

              <button
                type="button"
                onClick={handleLock}
                className="inline-flex items-center gap-1.5 h-9 px-3 rounded-full bg-white text-[#0E44E3] text-xs font-bold hover:bg-blue-50 transition-colors cursor-pointer whitespace-nowrap shadow-xs"
              >
                <Lock className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Lock</span>
              </button>
            </div>
          </div>
        </header>

        {/* Workspace Viewport */}
        <main className="flex-1 w-full max-w-[1440px] mx-auto px-3.5 sm:px-6 pt-4 pb-24 lg:py-6 space-y-5">
          {d1QuotaExceeded && (
            <div className="rounded-2xl border border-amber-300/80 dark:border-amber-700/70 bg-amber-50/90 dark:bg-amber-950/35 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5 no-print">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5 leading-relaxed">
                <div className="font-semibold">D1-Lite Test Mode Active</div>
                <p>
                  Cloudflare D1 reached its daily read limit (automatically resets at midnight UTC).
                  You can still edit email copy, run spam &amp; deliverability checks, and send live{' '}
                  <strong>Resend inbox tests</strong> right now — database-backed audience lists and campaign history will resume automatically once D1 resets.
                </p>
              </div>
            </div>
          )}

          {/* Cobalt Blue Hero Greeting & Quick-Action Card (inspired by screenshot) */}
          <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#134DF0] via-[#0E44E3] to-[#0931AD] text-white p-5 sm:p-6 shadow-md no-print">
            <div
              className="pointer-events-none absolute -right-12 -top-12 w-56 h-56 rounded-full bg-white/10 blur-2xl"
              aria-hidden="true"
            />
            <div className="relative flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-2 min-w-0">
                <div className="inline-flex items-center gap-2 rounded-full bg-white/15 border border-white/20 px-3 py-1 text-xs font-semibold">
                  <span className="w-2 h-2 rounded-full bg-[#F5A623]" />
                  <span className="tabular-nums">
                    {activeSubscriberCount.toLocaleString()} Active · {emailWaves.length} Waves ·{' '}
                    {activeVisitorsCount > 0
                      ? `${activeVisitorsCount} Live on Site`
                      : `${campaigns.length} Sent`}
                  </span>
                </div>
                <h2 className="text-xl sm:text-2xl font-bold tracking-tight">
                  Hello {greetingName}, {currentMeta.label}
                </h2>
                <p className="text-xs sm:text-[13px] text-blue-100 max-w-2xl leading-relaxed">
                  {currentMeta.description}
                </p>
                {/* Emerald progress bar like "Finish setting up" */}
                <div className="pt-1 max-w-xs space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-blue-100/90 font-medium">
                    <span>Studio Readiness</span>
                    <span className="tabular-nums">{setupTasksCompleted} of 5 active</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/20 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#10B981] transition-all duration-300"
                      style={{ width: `${Math.max(20, (setupTasksCompleted / 5) * 100)}%` }}
                    />
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => selectSection('compose')}
                  className="inline-flex items-center justify-center gap-1.5 h-10 px-5 rounded-full bg-[#F5A623] hover:bg-[#E59614] text-slate-950 text-xs sm:text-[13px] font-bold shadow-sm transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Quick Compose</span>
                </button>
                <button
                  type="button"
                  onClick={() => selectSection('waves')}
                  className="inline-flex items-center justify-center gap-1.5 h-10 px-5 rounded-full bg-white hover:bg-blue-50 text-[#0E44E3] text-xs sm:text-[13px] font-bold shadow-sm transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>View Waves</span>
                </button>
                <PWAInstallButton variant="hero" />
              </div>
            </div>
          </section>

          {/* 1-Tap Quick Section Tabs + Quick Admin CMS Workflow Strip */}
          <div className="space-y-3 pb-1">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-print" role="tablist" aria-label="Abudant workspace sections">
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
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer border ${
                      active
                        ? 'bg-[#0E44E3] text-white border-[#0E44E3] shadow-xs'
                        : 'bg-white dark:bg-[#0F1623] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-[#0E44E3]/40'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{item.shortLabel}</span>
                    {item.count !== undefined && (
                      <span
                        className={`text-[10.5px] font-mono tabular-nums ${
                          active ? 'text-blue-100' : 'text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        {item.count.toLocaleString()}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Quick Admin CMS Workflow Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 no-print">
              <div className="rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#0F1623] px-3.5 py-2.5 flex items-center justify-between gap-2 shadow-2xs">
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    01. Audience CSV
                  </div>
                  <div className="text-xs font-bold text-slate-900 dark:text-slate-100 tabular-nums truncate">
                    {activeSubscriberCount.toLocaleString()} active
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => selectSection('audience')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-blue-50 dark:bg-blue-950/60 text-[#0E44E3] dark:text-blue-300 hover:bg-blue-100 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Upload className="w-3 h-3 shrink-0" />
                    <span>Import</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleQuickExportCsv}
                    title="Export all subscribers as CSV"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3 h-3 shrink-0" />
                    <span>CSV</span>
                  </button>
                </div>
              </div>

              <button
                type="button"
                onClick={() => selectSection('compose')}
                className="rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#0F1623] hover:border-[#0E44E3]/40 px-3.5 py-2.5 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer shadow-2xs"
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    02. Content &amp; Hygiene
                  </div>
                  <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                    Auto-bounce shield on
                  </div>
                </div>
                <ShieldCheck className="w-4 h-4 text-[#10B981] shrink-0" />
              </button>

              <button
                type="button"
                onClick={handleJumpToTestSend}
                className="rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#0F1623] hover:border-[#0E44E3]/40 px-3.5 py-2.5 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer shadow-2xs"
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    03. Inbox Test
                  </div>
                  <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                    Send test (1–5 emails)
                  </div>
                </div>
                <Mail className="w-4 h-4 text-[#0E44E3] dark:text-blue-400 shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => selectSection('history')}
                className="rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#0F1623] hover:border-[#0E44E3]/40 px-3.5 py-2.5 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer shadow-2xs"
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    04. Delivery Log
                  </div>
                  <div className="text-xs font-bold text-slate-900 dark:text-slate-100 tabular-nums truncate">
                    {campaigns.length} sent · {resendConfigured ? 'Ready' : 'Check API key'}
                  </div>
                </div>
                <Activity className="w-4 h-4 text-[#F5A623] shrink-0" />
              </button>
            </div>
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
                  : 'dispatch-banner-enter bg-slate-100 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                {feedback.tone === 'success' ? (
                  <span
                    className="relative inline-flex items-center justify-center w-7 h-7 shrink-0"
                    aria-hidden="true"
                  >
                    <span className="dispatch-pulse-ring absolute inset-0 rounded-full bg-emerald-400/50 dark:bg-emerald-500/40 pointer-events-none" />
                    <span className="dispatch-check-badge relative inline-flex items-center justify-center w-7 h-7 rounded-full bg-emerald-600 dark:bg-emerald-500 text-white shadow-xs">
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        className="w-4 h-4"
                        stroke="currentColor"
                        strokeWidth={2.75}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path className="dispatch-check-path" d="M5 13l4.5 4.5L19 7.5" />
                      </svg>
                    </span>
                  </span>
                ) : feedback.tone === 'error' ? (
                  <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" aria-hidden="true" />
                ) : (
                  <Info className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" aria-hidden="true" />
                )}
                <span className="font-medium leading-snug">{feedback.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                className="text-[11.5px] font-semibold underline shrink-0 cursor-pointer whitespace-nowrap"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Core Abundant Engine */}
          <EmailStudioTab
            adminToken={adminToken}
            onUnauthorized={() =>
              lockSession('Session locked or expired. Enter your workspace access code.')
            }
            onCopySenderLink={handleCopySenderLink}
            activeSection={activeSection}
            onRequestSectionChange={setActiveSection}
            subscribers={subscribers}
            setSubscribers={setSubscribers}
            subscriberCounts={subscriberCounts}
            setSubscriberCounts={setSubscriberCounts}
            tagCounts={tagCounts}
            setTagCounts={setTagCounts}
            resendQuota={resendQuota}
            setResendQuota={setResendQuota}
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
        </main>
      </div>

      {/* Mobile Cobalt Floating + Action Button */}
      {activeSection !== 'compose' && (
        <button
          type="button"
          onClick={() => selectSection('compose')}
          aria-label="Quick Compose Email"
          className="lg:hidden fixed right-4 bottom-20 z-30 w-12 h-12 rounded-full bg-[#0E44E3] hover:bg-[#0931AD] text-white shadow-lg flex items-center justify-center transition-transform active:scale-95 cursor-pointer no-print"
        >
          <Plus className="w-5 h-5" />
        </button>
      )}

      {/* Mobile Sticky Bottom App Navigation Bar */}
      <nav
        aria-label="Abudant mobile bottom navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 dark:bg-[#0D1320]/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 pb-[env(safe-area-inset-bottom)] no-print"
      >
        <div className="grid grid-cols-5 h-16 px-1">
          {[
            { key: 'compose' as const, label: 'Compose', icon: Send },
            { key: 'audience' as const, label: 'Audience', icon: Users },
            { key: 'waves' as const, label: 'Waves', icon: Layers },
            { key: 'history' as const, label: 'Logs', icon: History },
          ].map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => selectSection(item.key)}
                className={`flex flex-col items-center justify-center gap-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'text-[#0E44E3] dark:text-blue-400'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                <Icon className={`w-4 h-4 ${active ? 'stroke-[2.4]' : ''}`} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={onOpenAdmin}
            className="flex flex-col items-center justify-center gap-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400 hover:text-[#0E44E3] dark:hover:text-blue-400 transition-colors cursor-pointer"
          >
            <ShieldCheck className="w-4 h-4" />
            <span className="truncate">Admin</span>
          </button>
        </div>
      </nav>
    </div>
  );
};
