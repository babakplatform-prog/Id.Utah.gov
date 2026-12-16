import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  BookOpen,
  Check,
  CloudUpload,
  Copy,
  Database,
  Download,
  Eye,
  EyeOff,
  Globe,
  HardDrive,
  Link2,
  Lock,
  Mail,
  Printer,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Unlock,
  UserPlus,
  X,
  XCircle,
} from 'lucide-react';
import { DocFolderModal } from './DocFolderModal';
import { EmailStudioTab } from './EmailStudioTab';
import type {
  AdminSettings,
  ClaimantSessionRecord,
  DripCampaignRecord,
  EmailWaveRecord,
  LocalStorageBackup,
  NewsletterCampaignRecord,
  NewsletterSendLogRecord,
  NewsletterSubscriberRecord,
  PortalConfig,
  RegisteredAccountRecord,
  SessionStatus,
  VerificationLogRecord,
  VisitorAlertRecord,
} from '../types/portal';
import {
  buildClaimantsCsv,
  buildVerificationLogsCsv,
  DEFAULT_PORTAL_CONFIG,
  sanitizePortalConfig,
} from '../utils/portalLogic';
import { apiUrl, readApiJson } from '../utils/apiClient';
import { MIN_ADMIN_CODE_LENGTH } from '../utils/adminAuth';

export type AdminDashboardTab =
  | 'submissions'
  | 'codes'
  | 'newsletter'
  | 'mainpage'
  | 'alerts'
  | 'settings';

interface AdminDashboardProps {
  onBackToPortal: () => void;
  initialTab?: AdminDashboardTab;
}

const BACKUP_STORAGE_KEY = 'love_portal_local_backups';

const STATUS_LABELS: Record<SessionStatus, string> = {
  initiated: 'Sign-In Started',
  code_pending: 'Code Pending',
  awaiting_approval: 'Awaiting Approval',
  approved: 'Approved',
  rejected: 'Rejected',
  bio_completed: 'Bio Completed',
};

const SYNC_STATUS_LABELS: Record<'local_only' | 'synced' | 'failed', string> = {
  local_only: 'Local SQLite Only',
  synced: 'Synced to External DB',
  failed: 'External Sync Failed',
};

const SOURCE_CHANNEL_LABELS: Record<VerificationLogRecord['sourceType'], string> = {
  verification_code: 'Verification Code',
  phone_code: 'Phone / SMS Code',
  email_code: 'Email / PIN Code',
  username_code: 'Username / Account Code',
  pin: 'Last PIN',
};

const EVENT_LABELS: Record<VisitorAlertRecord['eventType'], string> = {
  page_visit: 'Portal Visit',
  signin_attempt: 'Sign-In Attempt',
  password_submitted: 'Password Verified',
  code_submitted: 'Code / PIN Submitted',
  bio_submitted: 'Bio Data Submitted',
  account_registered: 'Account Registered',
};

function playAlertChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1174, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
  } catch {
    // Ignore autoplay blocks
  }
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  onBackToPortal,
  initialTab = 'submissions',
}) => {
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<{
    checked: boolean;
    configured: boolean;
    source: 'env' | 'claimed' | 'unset';
    minCodeLength: number;
  }>({
    checked: false,
    configured: false,
    source: 'unset',
    minCodeLength: MIN_ADMIN_CODE_LENGTH,
  });
  const [authCode, setAuthCode] = useState('');
  const [authConfirmCode, setAuthConfirmCode] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [showAuthCode, setShowAuthCode] = useState(false);

  const [sessions, setSessions] = useState<ClaimantSessionRecord[]>([]);
  const [verificationLogs, setVerificationLogs] = useState<VerificationLogRecord[]>([]);
  const [alerts, setAlerts] = useState<VisitorAlertRecord[]>([]);
  const [accounts, setAccounts] = useState<RegisteredAccountRecord[]>([]);
  const [subscribers, setSubscribers] = useState<NewsletterSubscriberRecord[]>([]);
  const [campaigns, setCampaigns] = useState<NewsletterCampaignRecord[]>([]);
  const [sendLogs, setSendLogs] = useState<NewsletterSendLogRecord[]>([]);
  const [dripCampaigns, setDripCampaigns] = useState<DripCampaignRecord[]>([]);
  const [emailWaves, setEmailWaves] = useState<EmailWaveRecord[]>([]);
  const [resendConfigured, setResendConfigured] = useState(false);
  const [webhookConfigured, setWebhookConfigured] = useState(false);

  const [settings, setSettings] = useState<AdminSettings>({
    alertEmail: 'alerts@loveportal.org',
    webhookUrl: '',
    externalDbApiKey: '',
    emailAlertsEnabled: true,
    soundAlertsEnabled: true,
  });

  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | SessionStatus>('all');
  const [activeTab, setActiveTab] = useState<AdminDashboardTab>(initialTab);
  const [selectedRecord, setSelectedRecord] = useState<ClaimantSessionRecord | null>(null);
  const [liveBanner, setLiveBanner] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{ text: string; tone: 'success' | 'error' | 'info' } | null>(null);
  const [portalConfig, setPortalConfig] = useState<PortalConfig>(DEFAULT_PORTAL_CONFIG);
  const [isSavingPortalConfig, setIsSavingPortalConfig] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedSenderLink, setCopiedSenderLink] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [isSendingTestAlert, setIsSendingTestAlert] = useState(false);
  const [testAlertFeedback, setTestAlertFeedback] = useState<{
    text: string;
    tone: 'success' | 'error' | 'info';
  } | null>(null);

  const [currentCodeInput, setCurrentCodeInput] = useState('');
  const [newCodeInput, setNewCodeInput] = useState('');
  const [confirmNewCodeInput, setConfirmNewCodeInput] = useState('');
  const [changeCodeFeedback, setChangeCodeFeedback] = useState<{
    text: string;
    tone: 'success' | 'error';
  } | null>(null);
  const [isChangingCode, setIsChangingCode] = useState(false);

  const [backups, setBackups] = useState<LocalStorageBackup[]>(() => {
    try {
      const raw = localStorage.getItem(BACKUP_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as LocalStorageBackup[]) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const lockAdminSession = useCallback((reason?: string) => {
    setAdminToken(null);
    setLoading(false);
    setSelectedRecord(null);
    if (reason) {
      setAuthError(reason);
    }
  }, []);

  const refreshAuthStatus = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/admin/auth/status'));
      const parsed = await readApiJson<{
        configured?: boolean;
        source?: 'env' | 'claimed' | 'unset';
        minCodeLength?: number;
      }>(res);
      if (parsed.ok) {
        setAuthStatus({
          checked: true,
          configured: Boolean(parsed.data.configured),
          source: parsed.data.source || 'unset',
          minCodeLength: parsed.data.minCodeLength || MIN_ADMIN_CODE_LENGTH,
        });
        return;
      }
    } catch {
      // Fallback below sets checked: true
    }
    setAuthStatus((prev) => ({ ...prev, checked: true }));
  }, []);

  useEffect(() => {
    void refreshAuthStatus();
  }, [refreshAuthStatus]);

  const adminFetch = useCallback(
    async (path: string, init: RequestInit = {}): Promise<Response> => {
      const headers = new Headers(init.headers || undefined);
      if (adminToken) {
        headers.set('Authorization', `Bearer ${adminToken}`);
      }
      const res = await fetch(apiUrl(path), { ...init, headers });
      if (res.status === 401) {
        lockAdminSession('Admin session locked or expired. Enter your secret code to continue.');
        void refreshAuthStatus();
      }
      return res;
    },
    [adminToken, lockAdminSession, refreshAuthStatus]
  );

  const fetchDashboard = useCallback(async () => {
    if (!adminToken) return;
    try {
      const [dashRes, newsRes] = await Promise.all([
        adminFetch('/api/admin/dashboard'),
        adminFetch('/api/admin/newsletter'),
      ]);
      if (dashRes.status === 401 || newsRes.status === 401) {
        return;
      }
      const dashParsed = await readApiJson<{
        sessions?: ClaimantSessionRecord[];
        verificationLogs?: VerificationLogRecord[];
        alerts?: VisitorAlertRecord[];
        accounts?: RegisteredAccountRecord[];
        newsletterSubscribers?: NewsletterSubscriberRecord[];
        newsletterCampaigns?: NewsletterCampaignRecord[];
        newsletterSendLogs?: NewsletterSendLogRecord[];
        dripCampaigns?: DripCampaignRecord[];
        emailWaves?: EmailWaveRecord[];
        resendConfigured?: boolean;
        settings?: Partial<AdminSettings>;
        portalConfig?: Partial<PortalConfig>;
        error?: string;
      }>(dashRes);
      if (dashParsed.ok) {
        const data = dashParsed.data;
        setSessions(data.sessions || []);
        setVerificationLogs(data.verificationLogs || []);
        setAlerts(data.alerts || []);
        setAccounts(data.accounts || []);
        setSubscribers(data.newsletterSubscribers || []);
        setCampaigns(data.newsletterCampaigns || []);
        setSendLogs(data.newsletterSendLogs || []);
        if (Array.isArray(data.dripCampaigns)) {
          setDripCampaigns(data.dripCampaigns);
        }
        if (Array.isArray(data.emailWaves)) {
          setEmailWaves(data.emailWaves);
        }
        setResendConfigured(Boolean(data.resendConfigured));
        if (data.settings) {
          setSettings((prev) => ({
            ...prev,
            ...data.settings,
            externalDbApiKey: data.settings?.externalDbApiKey ?? '',
          }));
        }
        if (data.portalConfig) {
          setPortalConfig(sanitizePortalConfig(data.portalConfig));
        }
      } else if (dashParsed.data?.error) {
        setActionFeedback({ text: dashParsed.data.error, tone: 'error' });
      }

      const newsParsed = await readApiJson<{
        resendConfigured?: boolean;
        webhookConfigured?: boolean;
        sendLogs?: NewsletterSendLogRecord[];
        dripCampaigns?: DripCampaignRecord[];
        emailWaves?: EmailWaveRecord[];
      }>(newsRes);
      if (newsParsed.ok) {
        const newsData = newsParsed.data;
        if (typeof newsData.resendConfigured === 'boolean') {
          setResendConfigured((prev) => prev || Boolean(newsData.resendConfigured));
        }
        if (typeof newsData.webhookConfigured === 'boolean') {
          setWebhookConfigured(newsData.webhookConfigured);
        }
        if (Array.isArray(newsData.sendLogs)) {
          setSendLogs(newsData.sendLogs);
        }
        if (Array.isArray(newsData.dripCampaigns)) {
          setDripCampaigns(newsData.dripCampaigns);
        }
        if (Array.isArray(newsData.emailWaves)) {
          setEmailWaves(newsData.emailWaves);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach Portal API.';
      setActionFeedback({ text: msg, tone: 'error' });
    } finally {
      setLoading(false);
    }
  }, [adminToken, adminFetch]);

  useEffect(() => {
    if (!adminToken) return;
    setLoading(true);
    void fetchDashboard();
    const timer = setInterval(() => {
      void fetchDashboard();
    }, 4000);
    return () => clearInterval(timer);
  }, [adminToken, fetchDashboard]);

  // Real-time fetch-based SSE listener authenticated with Bearer token
  useEffect(() => {
    if (!adminToken) return;
    const controller = new AbortController();
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let active = true;

    const handleSseEvent = (eventName: string, rawData: string) => {
      if (!rawData) return;
      try {
        if (eventName === 'visitor_alert') {
          const alert = JSON.parse(rawData) as VisitorAlertRecord;
          setAlerts((prev) => [alert, ...prev.filter((a) => a.id !== alert.id)].slice(0, 150));
          const label = EVENT_LABELS[alert.eventType] || 'Visitor Activity';
          const detail = alert.contact ? ` (${alert.contact})` : '';
          const codePart = alert.codeEntered ? ` — Code/PIN: ${alert.codeEntered}` : '';
          setLiveBanner(`Instant Alert: ${label}${detail}${codePart} from ${alert.ipAddress}`);
          if (settings.soundAlertsEnabled) {
            playAlertChime();
          }
        } else if (eventName === 'session_created') {
          const session = JSON.parse(rawData) as ClaimantSessionRecord;
          setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)]);
        } else if (eventName === 'session_updated') {
          const session = JSON.parse(rawData) as ClaimantSessionRecord;
          setSessions((prev) => {
            const exists = prev.some((s) => s.id === session.id);
            return exists
              ? prev.map((s) => (s.id === session.id ? session : s))
              : [session, ...prev];
          });
          setSelectedRecord((curr) => (curr && curr.id === session.id ? session : curr));
        } else if (eventName === 'verification_logged') {
          const log = JSON.parse(rawData) as VerificationLogRecord;
          setVerificationLogs((prev) => [log, ...prev.filter((l) => l.id !== log.id)].slice(0, 300));
          setSessions((prev) =>
            prev.map((s) => {
              if (s.id !== log.sessionId) return s;
              const existingLogs = s.verificationLogs ?? [];
              const nextLogs = [log, ...existingLogs.filter((l) => l.id !== log.id)];
              return { ...s, verificationLogs: nextLogs };
            })
          );
        } else if (eventName === 'session_deleted') {
          const { id } = JSON.parse(rawData) as { id: string };
          setSessions((prev) => prev.filter((s) => s.id !== id));
          setVerificationLogs((prev) => prev.filter((l) => l.sessionId !== id));
          setSelectedRecord((curr) => (curr && curr.id === id ? null : curr));
        } else if (eventName === 'account_registered') {
          const acc = JSON.parse(rawData) as RegisteredAccountRecord;
          setAccounts((prev) => [acc, ...prev.filter((a) => a.id !== acc.id)]);
        } else if (eventName === 'newsletter_updated') {
          const payload = JSON.parse(rawData) as {
            subscribers?: NewsletterSubscriberRecord[];
            campaigns?: NewsletterCampaignRecord[];
            sendLogs?: NewsletterSendLogRecord[];
            dripCampaigns?: DripCampaignRecord[];
            emailWaves?: EmailWaveRecord[];
          };
          if (payload.subscribers) setSubscribers(payload.subscribers);
          if (payload.campaigns) setCampaigns(payload.campaigns);
          if (payload.sendLogs) setSendLogs(payload.sendLogs);
          if (payload.dripCampaigns) setDripCampaigns(payload.dripCampaigns);
          if (payload.emailWaves) setEmailWaves(payload.emailWaves);
        } else if (eventName === 'portal_config_updated') {
          const updatedCfg = JSON.parse(rawData) as PortalConfig;
          setPortalConfig(sanitizePortalConfig(updatedCfg));
        }
      } catch {
        // Ignore malformed SSE payloads
      }
    };

    const connectStream = async () => {
      try {
        const res = await fetch(apiUrl('/api/admin/stream'), {
          headers: { Authorization: `Bearer ${adminToken}` },
          signal: controller.signal,
        });
        if (res.status === 401) {
          lockAdminSession('Admin session locked or expired. Enter your secret code to continue.');
          return;
        }
        if (!res.ok || !res.body) {
          throw new Error('SSE unavailable');
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (active) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
          let boundary = buffer.indexOf('\n\n');
          while (boundary !== -1) {
            const rawFrame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            let eventName = 'message';
            const dataLines: string[] = [];
            for (const line of rawFrame.split('\n')) {
              if (line.startsWith('event:')) {
                eventName = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trimStart());
              }
            }
            if (dataLines.length > 0) {
              handleSseEvent(eventName, dataLines.join('\n'));
            }
            boundary = buffer.indexOf('\n\n');
          }
        }
      } catch {
        if (active && !controller.signal.aborted) {
          reconnectTimer = setTimeout(() => {
            if (active) void connectStream();
          }, 3500);
        }
      }
    };

    void connectStream();

    return () => {
      active = false;
      controller.abort();
      if (reconnectTimer) clearTimeout(reconnectTimer);
    };
  }, [adminToken, settings.soundAlertsEnabled, lockAdminSession]);

  const showStatusMessage = (text: string, tone: 'success' | 'error' | 'info' = 'info') => {
    setActionFeedback({ text, tone });
    setTimeout(() => setActionFeedback(null), 4500);
  };

  const handleUnlockOrSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    const trimmed = authCode.trim();
    if (!trimmed) {
      setAuthError('Enter your admin secret code.');
      return;
    }

    if (authStatus.source === 'unset') {
      if (trimmed.length < authStatus.minCodeLength) {
        setAuthError(`Secret code must be at least ${authStatus.minCodeLength} characters.`);
        return;
      }
      if (trimmed !== authConfirmCode.trim()) {
        setAuthError('Secret code confirmation does not match.');
        return;
      }
    }

    setAuthSubmitting(true);
    try {
      const endpoint =
        authStatus.source === 'unset' ? '/api/admin/auth/setup' : '/api/admin/auth/login';
      const res = await fetch(apiUrl(endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: trimmed }),
      });
      const parsed = await readApiJson<{
        token?: string;
        source?: 'env' | 'claimed';
        error?: string;
      }>(res);

      if (!parsed.ok || !parsed.data.token) {
        setAuthError(parsed.data.error || 'Could not unlock Admin Console.');
        await refreshAuthStatus();
        return;
      }

      setAuthStatus((prev) => ({
        ...prev,
        checked: true,
        configured: true,
        source: parsed.data.source || (authStatus.source === 'unset' ? 'claimed' : prev.source),
      }));
      setAdminToken(parsed.data.token);
      setAuthCode('');
      setAuthConfirmCode('');
      setAuthError(null);
      setLoading(true);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Network error verifying secret code.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLockSession = async () => {
    try {
      await adminFetch('/api/admin/auth/logout', { method: 'POST' });
    } catch {
      // Clear local session regardless
    }
    lockAdminSession('Admin & Email Sender locked. Enter your secret code to unlock.');
  };

  const handleChangeSecretCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setChangeCodeFeedback(null);

    if (!currentCodeInput.trim()) {
      setChangeCodeFeedback({ text: 'Enter your current secret code.', tone: 'error' });
      return;
    }
    if (newCodeInput.trim().length < authStatus.minCodeLength) {
      setChangeCodeFeedback({
        text: `New secret code must be at least ${authStatus.minCodeLength} characters.`,
        tone: 'error',
      });
      return;
    }
    if (newCodeInput.trim() !== confirmNewCodeInput.trim()) {
      setChangeCodeFeedback({ text: 'New secret code confirmation does not match.', tone: 'error' });
      return;
    }

    setIsChangingCode(true);
    try {
      const res = await adminFetch('/api/admin/auth/change-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentCode: currentCodeInput.trim(),
          newCode: newCodeInput.trim(),
        }),
      });
      const parsed = await readApiJson<{
        token?: string;
        message?: string;
        error?: string;
      }>(res);
      if (!parsed.ok || !parsed.data.token) {
        setChangeCodeFeedback({
          text: parsed.data.error || 'Could not update admin secret code.',
          tone: 'error',
        });
        return;
      }

      setAdminToken(parsed.data.token);
      setCurrentCodeInput('');
      setNewCodeInput('');
      setConfirmNewCodeInput('');
      const msg =
        parsed.data.message ||
        'Admin secret code updated. Other active sessions must unlock with the new code.';
      setChangeCodeFeedback({ text: msg, tone: 'success' });
      showStatusMessage(msg, 'success');
    } catch (err) {
      setChangeCodeFeedback({
        text: err instanceof Error ? err.message : 'Network error updating secret code.',
        tone: 'error',
      });
    } finally {
      setIsChangingCode(false);
    }
  };

  const handleDecision = async (id: string, decision: 'approved' | 'rejected') => {
    try {
      const res = await adminFetch(`/api/admin/sessions/${encodeURIComponent(id)}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      if (!res.ok) {
        showStatusMessage('Failed to update verification decision.', 'error');
        return;
      }
      const data = await res.json();
      setSessions((prev) => prev.map((s) => (s.id === id ? data.session : s)));
      if (selectedRecord?.id === id) setSelectedRecord(data.session);
      showStatusMessage(
        decision === 'approved'
          ? 'Claimant approved — redirected to Bio Data form.'
          : 'Claimant verification declined.',
        'success'
      );
    } catch {
      showStatusMessage('Network error updating decision.', 'error');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await adminFetch(`/api/admin/sessions/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setSessions((prev) => prev.filter((s) => s.id !== id));
        setVerificationLogs((prev) => prev.filter((l) => l.sessionId !== id));
        if (selectedRecord?.id === id) setSelectedRecord(null);
        showStatusMessage('Record deleted from database.', 'info');
      }
    } catch {
      showStatusMessage('Failed to delete record.', 'error');
    }
  };

  const activeSubscribedCount = useMemo(
    () => subscribers.filter((s) => s.status === 'subscribed').length,
    [subscribers]
  );

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sessions.filter((s) => {
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      if (!q) return true;
      const bio = s.bioData;
      const bioText = bio
        ? `${bio.firstName} ${bio.lastName} ${bio.claimantRefId} ${bio.email} ${bio.phone} ${bio.streetAddress} ${bio.city} ${bio.stateRegion} ${bio.postalCode}`.toLowerCase()
        : '';
      const loggedCodes = (s.verificationLogs ?? []).map((l) => l.codeEntered.toLowerCase()).join(' ');
      return (
        s.contact.toLowerCase().includes(q) ||
        (s.username ?? '').toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        s.passwordEntered.toLowerCase().includes(q) ||
        s.verificationCode.toLowerCase().includes(q) ||
        s.lastPin.toLowerCase().includes(q) ||
        s.expectedCode.toLowerCase().includes(q) ||
        loggedCodes.includes(q) ||
        bioText.includes(q)
      );
    });
  }, [sessions, statusFilter, searchQuery]);

  const filteredVerificationLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return verificationLogs;
    return verificationLogs.filter(
      (l) =>
        l.contact.toLowerCase().includes(q) ||
        l.sessionId.toLowerCase().includes(q) ||
        l.codeEntered.toLowerCase().includes(q) ||
        l.expectedCode.toLowerCase().includes(q) ||
        l.method.toLowerCase().includes(q) ||
        l.sourceType.toLowerCase().includes(q) ||
        l.ipAddress.toLowerCase().includes(q)
    );
  }, [verificationLogs, searchQuery]);

  const handleExportCsv = () => {
    const csv = buildClaimantsCsv(filteredSessions);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `utah-claimants-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showStatusMessage(`Exported ${filteredSessions.length} claimant records to CSV.`, 'success');
  };

  const handleExportCodesCsv = () => {
    const csv = buildVerificationLogsCsv(filteredVerificationLogs);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `utah-verification-codes-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showStatusMessage(`Exported ${filteredVerificationLogs.length} logged codes & PINs to CSV.`, 'success');
  };

  const handlePrint = () => {
    window.print();
  };

  const handleSaveToLocalStorage = () => {
    const backup: LocalStorageBackup = {
      id: `bkp_${Date.now()}`,
      savedAt: new Date().toISOString(),
      recordCount: sessions.length,
      sessions,
      alerts,
      verificationLogs,
    };
    const nextBackups = [backup, ...backups].slice(0, 10);
    localStorage.setItem(BACKUP_STORAGE_KEY, JSON.stringify(nextBackups));
    setBackups(nextBackups);
    showStatusMessage(
      `Saved ${sessions.length} records & ${verificationLogs.length} code logs to Local Storage.`,
      'success'
    );
  };

  const handleCloudSync = async () => {
    try {
      const res = await adminFetch('/api/admin/cloud-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          webhookUrl: settings.webhookUrl,
          externalDbApiKey: settings.externalDbApiKey,
        }),
      });
      if (res.status === 401) return;
      const data = await res.json();
      if (data.synced) {
        if (data.sessions) setSessions(data.sessions);
        if (data.verificationLogs) setVerificationLogs(data.verificationLogs);
        showStatusMessage(data.message, 'success');
        return;
      }

      // Download portable cloud JSON backup when no external webhook URL is configured
      if (data.snapshot) {
        const blob = new Blob([JSON.stringify(data.snapshot, null, 2)], {
          type: 'application/json',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `utah-cloud-backup-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showStatusMessage(
          'Downloaded Cloud JSON database backup (configure External DB URL in DB & Email Settings for live remote sync).',
          'info'
        );
      } else {
        showStatusMessage(data.message || 'Cloud sync failed.', 'error');
      }
    } catch {
      showStatusMessage('Cloud sync request failed.', 'error');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await adminFetch('/api/admin/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
      if (res.ok) {
        const data = await res.json();
        setSettings(data.settings);
        showStatusMessage('Notification & external database sync settings saved.', 'success');
      }
    } catch {
      showStatusMessage('Failed to save settings.', 'error');
    }
  };

  const handleSavePortalConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingPortalConfig(true);
    try {
      const res = await adminFetch('/api/admin/portal-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(portalConfig),
      });
      if (!res.ok) {
        showStatusMessage('Failed to save main page configuration.', 'error');
        return;
      }
      const data = await res.json();
      setPortalConfig(sanitizePortalConfig(data.portalConfig));
      showStatusMessage('Main page branding and client settings saved.', 'success');
    } catch {
      showStatusMessage('Network error saving main page settings.', 'error');
    } finally {
      setIsSavingPortalConfig(false);
    }
  };

  const handleResetPortalConfig = async () => {
    setIsSavingPortalConfig(true);
    try {
      const res = await adminFetch('/api/admin/portal-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(DEFAULT_PORTAL_CONFIG),
      });
      if (res.ok) {
        const data = await res.json();
        setPortalConfig(sanitizePortalConfig(data.portalConfig));
        showStatusMessage('Main page configuration reset to defaults.', 'info');
      }
    } catch {
      showStatusMessage('Failed to reset main page configuration.', 'error');
    } finally {
      setIsSavingPortalConfig(false);
    }
  };

  const handleCopyShareLink = async () => {
    const shareUrl = `${window.location.origin}/`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
      showStatusMessage(`Copied client main page link: ${shareUrl}`, 'success');
    } catch {
      showStatusMessage(`Share this URL with your client: ${shareUrl}`, 'info');
    }
  };

  const handleCopySenderLink = async () => {
    const senderUrl = `${window.location.origin}/sender`;
    try {
      await navigator.clipboard.writeText(senderUrl);
      setCopiedSenderLink(true);
      setTimeout(() => setCopiedSenderLink(false), 2500);
      showStatusMessage(`Copied shareable Email Sender link: ${senderUrl}`, 'success');
    } catch {
      showStatusMessage(`Shareable Email Sender URL: ${senderUrl}`, 'info');
    }
  };

  const metrics = useMemo(() => {
    const awaiting = sessions.filter((s) => s.status === 'awaiting_approval').length;
    const completed = sessions.filter((s) => s.status === 'bio_completed').length;
    const syncedCount = sessions.filter((s) => s.externalSyncStatus === 'synced').length;
    return {
      total: sessions.length,
      awaiting,
      codes: verificationLogs.length,
      completed,
      alerts: alerts.length,
      syncedCount,
    };
  }, [sessions, verificationLogs, alerts]);

  const senderShareUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/sender` : '/sender';

  if (!adminToken) {
    const isInitialSetup = authStatus.checked && authStatus.source === 'unset';
    const isSenderRoute = initialTab === 'newsletter';

    return (
      <div className="min-h-screen bg-[#F8FAFC] text-[#1E293B] font-admin-display flex flex-col">
        <header className="bg-white border-b border-slate-200">
          <div className="max-w-5xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={onBackToPortal}
              className="inline-flex items-center gap-1.5 text-xs sm:text-[13px] font-medium text-slate-600 hover:text-slate-900"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Claimant Portal</span>
            </button>
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              <Lock className="w-3.5 h-3.5 text-[#0066CC]" />
              <span>{isSenderRoute ? 'Email Sender Access' : 'UTAH Admin Console'}</span>
            </div>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-sm p-6 sm:p-7 space-y-5">
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-2 text-[#0066CC]">
                <div className="w-9 h-9 rounded-lg bg-blue-50 border border-blue-200 flex items-center justify-center">
                  <ShieldCheck className="w-4.5 h-4.5" />
                </div>
                <div>
                  <h1 className="text-base font-bold text-slate-900">
                    {!authStatus.checked
                      ? 'Checking Admin Protection...'
                      : isInitialSetup
                      ? 'Set Admin Secret Code'
                      : isSenderRoute
                      ? 'Unlock Email Sender'
                      : 'Unlock Admin Console'}
                  </h1>
                  <p className="text-[11.5px] text-slate-500">
                    {isSenderRoute
                      ? 'Protected sender workspace · mail.departmentofworkforceservices.com.ng'
                      : 'Protected operator workspace & campaign sender'}
                  </p>
                </div>
              </div>
            </div>

            {!authStatus.checked ? (
              <div className="py-6 text-center text-xs text-slate-500">
                Verifying server access configuration...
              </div>
            ) : (
              <form onSubmit={handleUnlockOrSetup} className="space-y-4">
                <p className="text-xs text-slate-600 leading-relaxed">
                  {isInitialSetup
                    ? `Create your Admin Secret Code (minimum ${authStatus.minCodeLength} characters). Anyone opening /admin or the shared /sender link must enter this code before viewing records or sending emails.`
                    : 'Enter your Admin Secret Code to unlock claimant tools and the custom-domain Email Sender.'}
                </p>

                {authError && (
                  <div className="rounded-md bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-900">
                    {authError}
                  </div>
                )}

                <div>
                  <label
                    htmlFor="admin-secret-code-input"
                    className="block text-[11.5px] font-semibold text-slate-700 mb-1"
                  >
                    {isInitialSetup ? 'Create Secret Code' : 'Secret Code'}
                  </label>
                  <div className="relative">
                    <input
                      id="admin-secret-code-input"
                      type={showAuthCode ? 'text' : 'password'}
                      autoFocus
                      autoComplete={isInitialSetup ? 'new-password' : 'current-password'}
                      value={authCode}
                      onChange={(e) => setAuthCode(e.target.value)}
                      placeholder={
                        isInitialSetup
                          ? `At least ${authStatus.minCodeLength} characters`
                          : 'Enter your secret code'
                      }
                      className="w-full h-10 pl-3 pr-10 text-xs sm:text-[13px] border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowAuthCode((prev) => !prev)}
                      aria-label={showAuthCode ? 'Hide secret code' : 'Show secret code'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 p-1"
                    >
                      {showAuthCode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {isInitialSetup && (
                  <div>
                    <label
                      htmlFor="admin-secret-code-confirm"
                      className="block text-[11.5px] font-semibold text-slate-700 mb-1"
                    >
                      Confirm Secret Code
                    </label>
                    <input
                      id="admin-secret-code-confirm"
                      type={showAuthCode ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={authConfirmCode}
                      onChange={(e) => setAuthConfirmCode(e.target.value)}
                      placeholder="Re-enter secret code"
                      className="w-full h-10 px-3 text-xs sm:text-[13px] border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                      required
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="w-full h-10 inline-flex items-center justify-center gap-2 rounded-md bg-[#0066CC] text-white text-xs sm:text-[13px] font-semibold hover:bg-[#0052A3] disabled:opacity-60 transition-colors"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  <span>
                    {authSubmitting
                      ? 'Verifying...'
                      : isInitialSetup
                      ? 'Save Secret Code & Unlock'
                      : isSenderRoute
                      ? 'Unlock Email Sender'
                      : 'Unlock Admin Console'}
                  </span>
                </button>
              </form>
            )}

            <div className="pt-3 border-t border-slate-200 text-[11px] text-slate-500 leading-relaxed">
              Tip: You can also set or override this passcode in server environment Secrets using{' '}
              <code className="px-1 py-0.5 bg-slate-100 rounded text-slate-700">ADMIN_ACCESS_CODE</code>.
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#1E293B] font-admin-display">
      {/* Top Bar */}
      <header className="bg-white border-b border-slate-200 no-print">
        <div className="max-w-[1440px] mx-auto px-3.5 sm:px-6 min-h-14 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onBackToPortal}
              className="inline-flex items-center gap-1 text-xs sm:text-[13px] font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Claimant Portal</span>
            </button>
            <div className="h-4 w-px bg-slate-200" />
            <h1 className="text-sm sm:text-base font-bold tracking-tight text-slate-900 truncate">
              UTAH Admin Console
            </h1>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleCopySenderLink}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-semibold rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 hover:bg-emerald-100 transition-colors whitespace-nowrap shrink-0"
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>{copiedSenderLink ? 'Sender Link Copied' : 'Share Sender'}</span>
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-semibold rounded-md bg-[#0066CC] text-white hover:bg-[#0052A3] transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
            <button
              type="button"
              onClick={handleExportCodesCsv}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-semibold rounded-md bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Codes CSV</span>
            </button>
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-semibold rounded-md bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print</span>
            </button>
            <button
              type="button"
              onClick={handleSaveToLocalStorage}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-semibold rounded-md bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <HardDrive className="w-3.5 h-3.5" />
              <span>Save Local</span>
            </button>
            <button
              type="button"
              onClick={handleCloudSync}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-semibold rounded-md bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <CloudUpload className="w-3.5 h-3.5" />
              <span>Cloud Sync</span>
            </button>
            <button
              type="button"
              onClick={() => setDocsOpen(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-semibold rounded-md bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Documentation</span>
            </button>
            <button
              type="button"
              onClick={handleLockSession}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-semibold rounded-md bg-slate-900 text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Lock</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-[1440px] mx-auto px-3.5 sm:px-6 py-4 sm:py-5 space-y-4 sm:space-y-5 print-only-clean">
        {/* Real-time Visitor Notification Banner */}
        {liveBanner && (
          <div className="no-print bg-amber-50 border border-amber-300 rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 text-xs sm:text-[13px] text-amber-950 font-medium min-w-0">
              <Bell className="w-3.5 h-3.5 text-amber-700 shrink-0" />
              <span className="truncate sm:whitespace-normal">{liveBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setLiveBanner(null)}
              aria-label="Dismiss live alert"
              className="text-amber-700 hover:text-amber-950 p-1 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {actionFeedback && (
          <div
            className={`no-print rounded-lg px-3.5 py-2 text-xs sm:text-[13px] border flex items-center justify-between gap-3 ${
              actionFeedback.tone === 'error'
                ? 'bg-red-50 border-red-200 text-red-900'
                : actionFeedback.tone === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-slate-100 border-slate-300 text-slate-800'
            }`}
          >
            <span>{actionFeedback.text}</span>
            <button type="button" onClick={() => setActionFeedback(null)} className="text-[11px] underline shrink-0">
              Dismiss
            </button>
          </div>
        )}

        {/* KPI Summary Row */}
        <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <div className="bg-white border border-slate-200 rounded-lg p-3 sm:p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Total Claimant Sessions</div>
            <div className="text-lg sm:text-xl font-bold text-slate-900 mt-0.5 tabular-nums">{metrics.total}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3 sm:p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Awaiting Admin Approval</div>
            <div className="text-lg sm:text-xl font-bold text-[#0066CC] mt-0.5 tabular-nums">{metrics.awaiting}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3 sm:p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Logged Codes &amp; PINs</div>
            <div className="text-lg sm:text-xl font-bold text-slate-900 mt-0.5 tabular-nums">{metrics.codes}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3 sm:p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Bio Data Completed</div>
            <div className="text-lg sm:text-xl font-bold text-emerald-700 mt-0.5 tabular-nums">{metrics.completed}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3 sm:p-3.5 col-span-2 sm:col-span-1">
            <div className="text-[11px] font-medium text-slate-500">Instant Visitor Alerts</div>
            <div className="text-lg sm:text-xl font-bold text-slate-900 mt-0.5 tabular-nums">{metrics.alerts}</div>
          </div>
        </section>

        {/* Navigation Tabs & Refresh */}
        <div className="no-print flex flex-wrap items-center justify-between gap-2.5">
          <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setActiveTab('submissions')}
              className={`flex-1 sm:flex-initial px-2.5 sm:px-3 py-1.5 text-[11.5px] sm:text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'submissions'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Claimant Database ({sessions.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('codes')}
              className={`flex-1 sm:flex-initial px-2.5 sm:px-3 py-1.5 text-[11.5px] sm:text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'codes'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Code &amp; PIN Logs ({verificationLogs.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('newsletter')}
              className={`flex-1 sm:flex-initial px-2.5 sm:px-3 py-1.5 text-[11.5px] sm:text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'newsletter'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Email Sender ({subscribers.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('mainpage')}
              className={`flex-1 sm:flex-initial px-2.5 sm:px-3 py-1.5 text-[11.5px] sm:text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'mainpage'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Main Page
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('alerts')}
              className={`flex-1 sm:flex-initial px-2.5 sm:px-3 py-1.5 text-[11.5px] sm:text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'alerts'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Visitor Alerts ({alerts.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className={`flex-1 sm:flex-initial px-2.5 sm:px-3 py-1.5 text-[11.5px] sm:text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'settings'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              DB &amp; Email Settings
            </button>
          </div>

          <button
            type="button"
            onClick={fetchDashboard}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11.5px] font-medium text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded-md"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
        </div>

        {/* TAB 1: CLAIMANT SUBMISSIONS DATABASE (EXACT COLUMN PER INPUT FIELD) */}
        {activeTab === 'submissions' && (
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="no-print p-3.5 sm:p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="relative flex-1 max-w-md">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search username, email, phone, PIN, code, name, or SSN..."
                  className="w-full h-8.5 pl-8.5 pr-3 text-xs sm:text-[13px] bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                />
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                {(['all', 'awaiting_approval', 'approved', 'bio_completed', 'rejected'] as const).map((statusKey) => (
                  <button
                    key={statusKey}
                    type="button"
                    onClick={() => setStatusFilter(statusKey)}
                    className={`px-2 py-1 text-[11px] font-medium rounded-md border transition-colors ${
                      statusFilter === statusKey
                        ? 'bg-[#0066CC] text-white border-[#0066CC]'
                        : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    {statusKey === 'all' ? 'All' : STATUS_LABELS[statusKey]}
                  </button>
                ))}
              </div>
            </div>

            {loading ? (
              <div className="p-6 text-center text-xs sm:text-[13px] text-slate-500">Loading database records...</div>
            ) : filteredSessions.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <Database className="w-7 h-7 text-slate-300 mx-auto" />
                <div className="text-[13px] font-semibold text-slate-700">No claimant records yet</div>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  When claimants sign in with username or email, enter their password and verification code / PIN, and complete bio data, every input field will appear in its own column here for live review and export.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[2180px] text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                      <th className="py-2.5 px-3">Session ID</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3">Sign-In Method</th>
                      <th className="py-2.5 px-3">Username</th>
                      <th className="py-2.5 px-3">Username or Email</th>
                      <th className="py-2.5 px-3">Remember Me</th>
                      <th className="py-2.5 px-3">Password</th>
                      <th className="py-2.5 px-3">Last PIN / Verification Code</th>
                      <th className="py-2.5 px-3">All Logged Codes</th>
                      <th className="py-2.5 px-3">Expected Code</th>
                      <th className="py-2.5 px-3">First Name</th>
                      <th className="py-2.5 px-3">Last Name</th>
                      <th className="py-2.5 px-3">Date of Birth</th>
                      <th className="py-2.5 px-3">SSN</th>
                      <th className="py-2.5 px-3">Bio Email</th>
                      <th className="py-2.5 px-3">Bio Phone</th>
                      <th className="py-2.5 px-3">Street Address</th>
                      <th className="py-2.5 px-3">City</th>
                      <th className="py-2.5 px-3">State</th>
                      <th className="py-2.5 px-3">Zip Code</th>
                      <th className="py-2.5 px-3">IP Address</th>
                      <th className="py-2.5 px-3">External DB Sync</th>
                      <th className="py-2.5 px-3">Created At</th>
                      <th className="py-2.5 px-3">Updated At</th>
                      <th className="py-2.5 px-3 text-right no-print md:sticky md:right-0 bg-slate-50 md:border-l md:border-slate-200">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredSessions.map((item) => {
                      const bio = item.bioData;
                      const allCodesText =
                        (item.verificationLogs ?? [])
                          .map((l) => l.codeEntered)
                          .filter(Boolean)
                          .join(', ') ||
                        item.verificationCode ||
                        item.lastPin ||
                        '—';
                      return (
                        <tr key={item.id} className="group hover:bg-slate-50/90 transition-colors whitespace-nowrap">
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 tabular-nums">
                            {item.id}
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`inline-block text-[11.5px] font-semibold ${
                                item.status === 'bio_completed' || item.status === 'approved'
                                  ? 'text-emerald-700'
                                  : item.status === 'awaiting_approval'
                                  ? 'text-[#0066CC]'
                                  : item.status === 'rejected'
                                  ? 'text-red-700'
                                  : 'text-slate-600'
                              }`}
                            >
                              {STATUS_LABELS[item.status]}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 capitalize text-slate-700">{item.method}</td>
                          <td className="py-2.5 px-3 font-medium text-slate-900">
                            {item.username || (item.method === 'username' ? item.contact : '—')}
                          </td>
                          <td className="py-2.5 px-3 font-medium text-slate-900">{item.contact}</td>
                          <td className="py-2.5 px-3 text-slate-600">{item.rememberMe ? 'Yes' : 'No'}</td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-800">
                            {item.passwordEntered || '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] font-semibold text-slate-900 tabular-nums">
                            {item.lastPin || item.verificationCode || '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-700 tabular-nums">
                            {allCodesText}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 tabular-nums">
                            {item.expectedCode || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-slate-900">{bio?.firstName || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-900">{bio?.lastName || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-700 tabular-nums">{bio?.dateOfBirth || '—'}</td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-800">
                            {bio?.claimantRefId || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-slate-700">{bio?.email || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-700 tabular-nums">{bio?.phone || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-700">{bio?.streetAddress || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-700">{bio?.city || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-700">{bio?.stateRegion || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-700 tabular-nums">{bio?.postalCode || '—'}</td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500">{item.ipAddress}</td>
                          <td className="py-2.5 px-3 text-[11px]">
                            <span
                              className={`font-medium ${
                                item.externalSyncStatus === 'synced'
                                  ? 'text-emerald-700'
                                  : item.externalSyncStatus === 'failed'
                                  ? 'text-red-700'
                                  : 'text-slate-600'
                              }`}
                            >
                              {SYNC_STATUS_LABELS[item.externalSyncStatus ?? 'local_only']}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-[11px] text-slate-500 tabular-nums">
                            {new Date(item.createdAt).toLocaleString()}
                          </td>
                          <td className="py-2.5 px-3 text-[11px] text-slate-500 tabular-nums">
                            {new Date(item.updatedAt).toLocaleString()}
                          </td>
                          <td className="py-2.5 px-3 text-right no-print md:sticky md:right-0 bg-white group-hover:bg-slate-50 md:border-l md:border-slate-200">
                            <div className="inline-flex items-center gap-1">
                              {(item.status === 'awaiting_approval' ||
                                item.status === 'code_pending' ||
                                item.status === 'rejected') && (
                                <button
                                  type="button"
                                  onClick={() => handleDecision(item.id, 'approved')}
                                  title="Approve & Redirect to Bio Data"
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded bg-emerald-600 text-white hover:bg-emerald-700"
                                >
                                  <Check className="w-3 h-3" />
                                  <span>Approve</span>
                                </button>
                              )}
                              {item.status === 'awaiting_approval' && (
                                <button
                                  type="button"
                                  onClick={() => handleDecision(item.id, 'rejected')}
                                  title="Decline verification"
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded bg-red-50 text-red-700 border border-red-200 hover:bg-red-100"
                                >
                                  <X className="w-3 h-3" />
                                  <span>Decline</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setSelectedRecord(item)}
                                aria-label={`View details for ${item.contact}`}
                                className="p-1.5 text-slate-600 hover:text-slate-900 border border-slate-200 rounded bg-white"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDelete(item.id)}
                                aria-label={`Delete ${item.contact}`}
                                className="p-1.5 text-red-600 hover:text-red-800 border border-slate-200 rounded bg-white"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* TAB 2: VERIFICATION CODE, PHONE CODE & LAST PIN AUDIT LOGS */}
        {activeTab === 'codes' && (
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="no-print p-3.5 sm:p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="relative flex-1 max-w-md">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter by username/email, phone, session ID, or entered code..."
                  className="w-full h-8.5 pl-8.5 pr-3 text-xs sm:text-[13px] bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                />
              </div>

              <button
                type="button"
                onClick={handleExportCodesCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11.5px] font-semibold rounded-md bg-[#0066CC] text-white hover:bg-[#0052A3] transition-colors whitespace-nowrap self-start sm:self-auto"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export Code Logs CSV</span>
              </button>
            </div>

            {loading ? (
              <div className="p-6 text-center text-xs sm:text-[13px] text-slate-500">Loading code logs...</div>
            ) : filteredVerificationLogs.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <Database className="w-7 h-7 text-slate-300 mx-auto" />
                <div className="text-[13px] font-semibold text-slate-700">No verification codes or PINs logged yet</div>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Every email verification code, phone SMS code, and final PIN submitted before the waiting room redirect is permanently logged here and synced to your database.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[980px] text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                      <th className="py-2.5 px-3">Log ID</th>
                      <th className="py-2.5 px-3">Session ID</th>
                      <th className="py-2.5 px-3">Username or Email / Phone</th>
                      <th className="py-2.5 px-3">Method</th>
                      <th className="py-2.5 px-3">Channel</th>
                      <th className="py-2.5 px-3">Code / PIN Entered</th>
                      <th className="py-2.5 px-3">Expected Code</th>
                      <th className="py-2.5 px-3">IP Address</th>
                      <th className="py-2.5 px-3">External DB Sync</th>
                      <th className="py-2.5 px-3">Logged At</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredVerificationLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50/70 transition-colors whitespace-nowrap">
                        <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500">{log.id}</td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600">{log.sessionId}</td>
                        <td className="py-2.5 px-3 font-medium text-slate-900">{log.contact}</td>
                        <td className="py-2.5 px-3 capitalize text-slate-700">{log.method}</td>
                        <td className="py-2.5 px-3 text-slate-700">
                          {SOURCE_CHANNEL_LABELS[log.sourceType] || log.sourceType}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[12px] font-bold text-[#0066CC] tabular-nums">
                          {log.codeEntered}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 tabular-nums">
                          {log.expectedCode || '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500">{log.ipAddress}</td>
                        <td className="py-2.5 px-3 text-[11px]">
                          <span
                            className={`font-medium ${
                              log.externalSyncStatus === 'synced'
                                ? 'text-emerald-700'
                                : log.externalSyncStatus === 'failed'
                                ? 'text-red-700'
                                : 'text-slate-600'
                            }`}
                          >
                            {SYNC_STATUS_LABELS[log.externalSyncStatus ?? 'local_only']}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-[11px] text-slate-500 tabular-nums">
                          {new Date(log.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* TAB 3: RESEND OPT-IN NEWSLETTER & CAMPAIGNS */}
        {activeTab === 'newsletter' && (
          <EmailStudioTab
            adminToken={adminToken}
            onUnauthorized={() =>
              lockAdminSession('Admin session locked or expired. Enter your secret code.')
            }
            onCopySenderLink={handleCopySenderLink}
            subscribers={subscribers}
            setSubscribers={setSubscribers}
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
            webhookConfigured={webhookConfigured}
            adminAlertEmail={settings.alertEmail}
            showStatusMessage={showStatusMessage}
            onRefreshDashboard={fetchDashboard}
          />
        )}

        {/* TAB 4: MAIN PAGE BRANDING & CLIENT SHARE LINK */}
        {activeTab === 'mainpage' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5">
            <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-4">
              <div>
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                  <Globe className="w-4 h-4 text-[#0066CC]" />
                  <span>Main Page Branding &amp; Client Configuration</span>
                </h2>
                <p className="text-[11.5px] text-slate-500 mt-0.5 leading-relaxed">
                  Customize the main sign-in portal seen by clients before connecting your custom domain or Resend keys. Changes persist in SQLite for every visitor.
                </p>
              </div>

              <form onSubmit={handleSavePortalConfig} className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="mp-brand-name" className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Brand Name <span className="text-red-600">*</span>
                    </label>
                    <input
                      type="text"
                      id="mp-brand-name"
                      maxLength={24}
                      value={portalConfig.brandName}
                      onChange={(e) => setPortalConfig({ ...portalConfig, brandName: e.target.value })}
                      className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="mp-subtitle" className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Header Subtitle
                    </label>
                    <input
                      type="text"
                      id="mp-subtitle"
                      maxLength={60}
                      value={portalConfig.portalSubtitle}
                      onChange={(e) => setPortalConfig({ ...portalConfig, portalSubtitle: e.target.value })}
                      className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="mp-org-name" className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Organization Name (Footer Copyright)
                    </label>
                    <input
                      type="text"
                      id="mp-org-name"
                      maxLength={80}
                      value={portalConfig.orgName}
                      onChange={(e) => setPortalConfig({ ...portalConfig, orgName: e.target.value })}
                      className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                    />
                  </div>
                  <div>
                    <label htmlFor="mp-footer-tagline" className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Footer Tagline
                    </label>
                    <input
                      type="text"
                      id="mp-footer-tagline"
                      maxLength={80}
                      value={portalConfig.footerTagline}
                      onChange={(e) => setPortalConfig({ ...portalConfig, footerTagline: e.target.value })}
                      className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="mp-placeholder" className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Sign-In Input Placeholder
                    </label>
                    <input
                      type="text"
                      id="mp-placeholder"
                      maxLength={80}
                      value={portalConfig.contactPlaceholder}
                      onChange={(e) => setPortalConfig({ ...portalConfig, contactPlaceholder: e.target.value })}
                      className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                    />
                  </div>
                  <div>
                    <span className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Primary Brand Color
                    </span>
                    <div className="flex items-center gap-2 flex-wrap pt-1">
                      {['#0066CC', '#047857', '#4338CA', '#B91C1C', '#1F2937'].map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => setPortalConfig({ ...portalConfig, primaryColor: hex })}
                          aria-label={`Set primary color ${hex}`}
                          style={{ backgroundColor: hex }}
                          className={`w-6 h-6 rounded-full transition-transform hover:scale-105 ${
                            portalConfig.primaryColor.toUpperCase() === hex
                              ? 'ring-2 ring-offset-2 ring-slate-700'
                              : ''
                          }`}
                        />
                      ))}
                      <label
                        className="w-6 h-6 rounded-full border border-dashed border-slate-400 flex items-center justify-center cursor-pointer bg-white text-[11px] font-bold text-slate-600 relative overflow-hidden"
                        title="Pick custom hex color"
                      >
                        <span>+</span>
                        <input
                          type="color"
                          value={portalConfig.primaryColor}
                          onChange={(e) =>
                            setPortalConfig({ ...portalConfig, primaryColor: e.target.value.toUpperCase() })
                          }
                          aria-label="Custom main page hex color"
                          className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                        />
                      </label>
                      <span className="text-[11px] font-mono text-slate-600">
                        {portalConfig.primaryColor}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="pt-1 space-y-2 border-t border-slate-200">
                  <div className="flex items-center gap-2 pt-2">
                    <input
                      type="checkbox"
                      id="mp-hide-demo-code"
                      checked={!portalConfig.showDemoCodeHint}
                      onChange={(e) =>
                        setPortalConfig({ ...portalConfig, showDemoCodeHint: !e.target.checked })
                      }
                      className="w-3.5 h-3.5 accent-[#0066CC]"
                    />
                    <label htmlFor="mp-hide-demo-code" className="text-xs text-slate-700">
                      Hide inline security code hint on client verification screens (Recommended)
                    </label>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      id="mp-show-admin-link"
                      checked={portalConfig.showAdminLinkInMenu}
                      onChange={(e) =>
                        setPortalConfig({ ...portalConfig, showAdminLinkInMenu: e.target.checked })
                      }
                      className="w-3.5 h-3.5 accent-[#0066CC]"
                    />
                    <label htmlFor="mp-show-admin-link" className="text-xs text-slate-700">
                      Show Admin Panel shortcut inside main page header menu (keep off for client preview)
                    </label>
                  </div>
                </div>

                <div className="pt-2 flex flex-wrap items-center gap-2.5">
                  <button
                    type="submit"
                    disabled={isSavingPortalConfig}
                    className="px-4 py-1.5 text-xs font-semibold rounded-md bg-[#0066CC] text-white hover:bg-[#0052A3] disabled:opacity-60"
                  >
                    {isSavingPortalConfig ? 'Saving...' : 'Save Main Page Settings'}
                  </button>
                  <button
                    type="button"
                    disabled={isSavingPortalConfig}
                    onClick={handleResetPortalConfig}
                    className="px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                  >
                    Reset Defaults
                  </button>
                </div>
              </form>
            </section>

            <div className="lg:col-span-5 space-y-4 sm:space-y-5">
              <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-3">
                <h2 className="text-sm font-bold text-slate-900">Share Client Main Page</h2>
                <p className="text-[11.5px] text-slate-500 leading-relaxed">
                  Send this link to your client for review now. You can add your custom domain, Cloudflare DNS, and Resend API key anytime afterward without changing their flow.
                </p>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={typeof window !== 'undefined' ? `${window.location.origin}/` : '/'}
                    aria-label="Shareable client URL"
                    className="flex-1 h-8.5 px-2.5 text-xs font-mono bg-slate-50 border border-slate-300 rounded-md text-slate-700"
                  />
                  <button
                    type="button"
                    onClick={handleCopyShareLink}
                    className="inline-flex items-center gap-1 h-8.5 px-3 text-xs font-semibold rounded-md bg-[#0066CC] text-white hover:bg-[#0052A3] whitespace-nowrap"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>{copiedLink ? 'Copied' : 'Copy Link'}</span>
                  </button>
                </div>
                <div className="pt-1 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={onBackToPortal}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Preview Client View</span>
                  </button>
                </div>
              </section>

              <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-2 text-xs">
                <div className="font-bold text-slate-900">Direct Admin Bookmark</div>
                <p className="text-[11.5px] text-slate-600 leading-relaxed">
                  Because the Admin link is hidden from the client-facing menu by default, bookmark{' '}
                  <code className="px-1 py-0.5 bg-slate-100 rounded">/admin</code> to return directly to this console anytime.
                </p>
              </section>
            </div>
          </div>
        )}

        {/* TAB 5: INSTANT VISITOR ALERTS & REGISTERED ACCOUNTS */}
        {activeTab === 'alerts' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5">
            <section className="lg:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                <div>
                  <h2 className="text-[13px] font-bold text-slate-900">Instant Visitor Access Alerts</h2>
                  <p className="text-[11.5px] text-slate-500">
                    Real-time stream &amp; custom domain email alert dispatch log ({settings.alertEmail})
                  </p>
                </div>
              </div>
              {alerts.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  No visitor access alerts recorded yet.
                </div>
              ) : (
                <div className="divide-y divide-slate-200 max-h-[500px] overflow-y-auto">
                  {alerts.map((al) => (
                    <div key={al.id} className="px-4 py-2.5 flex items-start justify-between gap-3 text-xs">
                      <div className="space-y-0.5 min-w-0">
                        <div className="font-semibold text-slate-900 flex flex-wrap items-center gap-1.5">
                          <span>
                            {EVENT_LABELS[al.eventType]}
                            {al.contact ? ` · ${al.contact}` : ''}
                          </span>
                          {al.codeEntered && (
                            <span className="font-mono text-[11px] font-bold text-[#0066CC] bg-blue-50 border border-blue-200 rounded px-1.5 py-0.5">
                              Code/PIN: {al.codeEntered}
                            </span>
                          )}
                        </div>
                        {al.detail && <div className="text-[11.5px] text-slate-700">{al.detail}</div>}
                        <div className="text-[11px] text-slate-500 truncate">
                          IP: {al.ipAddress} · {al.userAgent || 'Browser'}
                        </div>
                        {al.emailAlertSent && (
                          <div className="text-[11px] text-emerald-700 inline-flex items-center gap-1">
                            <Mail className="w-3 h-3" />
                            <span>Alert logged for {al.emailAlertTarget}</span>
                          </div>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums shrink-0">
                        {new Date(al.createdAt).toLocaleTimeString()}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200">
                <h2 className="text-[13px] font-bold text-slate-900">Registered Accounts ({accounts.length})</h2>
              </div>
              {accounts.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  No accounts registered yet.
                </div>
              ) : (
                <div className="divide-y divide-slate-200">
                  {accounts.map((acc) => (
                    <div key={acc.id} className="px-4 py-2.5 text-xs space-y-0.5">
                      <div className="font-semibold text-slate-900">{acc.fullName}</div>
                      {acc.username && (
                        <div className="text-[11.5px] font-medium text-[#0066CC]">@{acc.username}</div>
                      )}
                      <div className="text-slate-600 break-all">{acc.email}</div>
                      <div className="text-[11px] text-slate-400 tabular-nums">
                        {new Date(acc.createdAt).toLocaleString()}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 4: CUSTOM DOMAIN EMAIL, EXTERNAL DB & LOCAL STORAGE BACKUPS */}
        {activeTab === 'settings' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
            <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-4">
              <div>
                <h2 className="text-sm font-bold text-slate-900 mb-1">
                  External Database &amp; Email Alert Configuration
                </h2>
                <p className="text-[11.5px] text-slate-500 leading-relaxed">
                  All sign-in usernames/emails, passwords, verification codes, phone codes, last PINs, and bio data are stored automatically in local SQLite and mirrored to your external database endpoint (Supabase REST, Neon API, or custom webhook).
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-slate-50 border border-slate-200 rounded-md p-3 text-xs">
                <div>
                  <div className="text-[11px] text-slate-500">Primary Local Database</div>
                  <div className="font-semibold text-emerald-700 mt-0.5">SQLite Connected ({sessions.length} sessions)</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">External Database Sync</div>
                  <div className="font-semibold text-slate-900 mt-0.5">
                    {settings.webhookUrl ? `Active (${metrics.syncedCount} synced)` : 'Not configured (JSON export ready)'}
                  </div>
                </div>
              </div>

              <form onSubmit={handleSaveSettings} className="space-y-3.5">
                <div>
                  <label htmlFor="admin-alert-email" className="block text-[11.5px] font-semibold text-slate-700 mb-1">
                    Connected Professional Mailbox / Alert Email (hMail or Custom Domain)
                  </label>
                  <input
                    type="email"
                    id="admin-alert-email"
                    value={settings.alertEmail}
                    onChange={(e) => setSettings({ ...settings, alertEmail: e.target.value })}
                    className="w-full h-9 px-3 text-xs sm:text-[13px] border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                    placeholder="support@yourdomain.com"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Receives real-time Resend alert emails when submissions arrive and auto-populates Reply-To in Email Sender.
                  </p>
                </div>

                <div>
                  <label htmlFor="admin-webhook-url" className="block text-[11.5px] font-semibold text-slate-700 mb-1">
                    External Database / Supabase REST / Webhook Endpoint URL
                  </label>
                  <input
                    type="url"
                    id="admin-webhook-url"
                    value={settings.webhookUrl}
                    onChange={(e) => setSettings({ ...settings, webhookUrl: e.target.value })}
                    className="w-full h-9 px-3 text-xs sm:text-[13px] border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                    placeholder="https://your-project.supabase.co/rest/v1/claimant_sessions"
                  />
                </div>

                <div>
                  <label htmlFor="admin-external-db-key" className="block text-[11.5px] font-semibold text-slate-700 mb-1">
                    External Database API Key / Bearer Token (Optional)
                  </label>
                  <input
                    type="password"
                    id="admin-external-db-key"
                    autoComplete="off"
                    value={settings.externalDbApiKey}
                    onChange={(e) => setSettings({ ...settings, externalDbApiKey: e.target.value })}
                    className="w-full h-9 px-3 text-xs sm:text-[13px] border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                    placeholder="Bearer token or Supabase anon/service key"
                  />
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="toggle-email-alerts"
                    checked={settings.emailAlertsEnabled}
                    onChange={(e) => setSettings({ ...settings, emailAlertsEnabled: e.target.checked })}
                    className="w-3.5 h-3.5 accent-[#0066CC]"
                  />
                  <label htmlFor="toggle-email-alerts" className="text-xs sm:text-[13px] text-slate-700">
                    Send real-time email alerts to Connected Professional Mailbox (requires Resend Secrets)
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="toggle-sound-alerts"
                    checked={settings.soundAlertsEnabled}
                    onChange={(e) => setSettings({ ...settings, soundAlertsEnabled: e.target.checked })}
                    className="w-3.5 h-3.5 accent-[#0066CC]"
                  />
                  <label htmlFor="toggle-sound-alerts" className="text-xs sm:text-[13px] text-slate-700">
                    Play audio chime on live dashboard visitor alert
                  </label>
                </div>

                <div className="pt-1.5 flex flex-wrap items-center gap-2.5">
                  <button
                    type="submit"
                    className="px-3.5 py-1.5 text-[11.5px] font-semibold rounded-md bg-[#0066CC] text-white hover:bg-[#0052A3]"
                  >
                    Save Configuration
                  </button>
                  <button
                    type="button"
                    disabled={isSendingTestAlert}
                    onClick={async () => {
                      setIsSendingTestAlert(true);
                      setTestAlertFeedback(null);
                      try {
                        // Persist current alertEmail first so test alert uses what is visible in the input
                        const saveRes = await adminFetch('/api/admin/settings', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify(settings),
                        });
                        if (saveRes.status === 401) return;
                        const resp = await adminFetch('/api/visitors/alert', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            eventType: 'page_visit',
                            contact: settings.alertEmail,
                            method: 'test',
                          }),
                        });
                        if (resp.status === 401) return;
                        const parsed = await readApiJson<{
                          emailNote?: string;
                          emailDispatched?: boolean;
                          error?: string;
                        }>(resp);
                        const note =
                          parsed.data.emailNote ||
                          parsed.data.error ||
                          `Test visitor alert logged for ${settings.alertEmail}.`;
                        const tone = parsed.data.emailDispatched ? 'success' : 'error';
                        setTestAlertFeedback({ text: note, tone });
                        showStatusMessage(note, tone);
                      } catch (err) {
                        const msg =
                          err instanceof Error ? err.message : 'Could not dispatch test alert.';
                        setTestAlertFeedback({ text: msg, tone: 'error' });
                        showStatusMessage(msg, 'error');
                      } finally {
                        setIsSendingTestAlert(false);
                      }
                    }}
                    className="px-3 py-1.5 text-[11.5px] font-semibold rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                  >
                    {isSendingTestAlert ? 'Sending Test Alert...' : 'Send Test Alert'}
                  </button>
                </div>
                {testAlertFeedback && (
                  <div
                    className={`rounded-md px-3 py-2 text-xs border ${
                      testAlertFeedback.tone === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : testAlertFeedback.tone === 'error'
                        ? 'bg-amber-50 border-amber-200 text-amber-950'
                        : 'bg-slate-50 border-slate-200 text-slate-800'
                    }`}
                  >
                    {testAlertFeedback.text}
                  </div>
                )}
              </form>

              <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
                <div className="text-xs">
                  <div className="font-semibold text-slate-900">Bulk Newsletter &amp; Promotion Sender</div>
                  <p className="text-[11.5px] text-slate-500">
                    {resendConfigured
                      ? `Resend API is active (${activeSubscribedCount} subscribed). Dispatch newsletters or promotions in bulk.`
                      : `Set RESEND_API_KEY in server Secrets to send bulk newsletters & promotions (${activeSubscribedCount} subscribed).`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('newsletter')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11.5px] font-semibold rounded-md bg-[#0066CC] text-white hover:bg-[#0052A3] shrink-0"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Open Email &amp; Promotion Sender</span>
                </button>
              </div>
            </section>

            <div className="space-y-4 sm:space-y-5">
              <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-4">
                <div className="flex items-start justify-between gap-2.5">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                      <Lock className="w-4 h-4 text-[#0066CC]" />
                      <span>Admin Secret Code &amp; Shareable Sender</span>
                    </h2>
                    <p className="text-[11.5px] text-slate-500 mt-0.5 leading-relaxed">
                      Share the direct Email Sender URL with authorized operators. Every visitor opening{' '}
                      <code className="px-1 py-0.5 bg-slate-100 rounded">/admin</code> or{' '}
                      <code className="px-1 py-0.5 bg-slate-100 rounded">/sender</code> must unlock it with your secret code.
                    </p>
                  </div>
                  <span className="inline-flex items-center px-2 py-0.5 rounded text-[10.5px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0">
                    {authStatus.source === 'env' ? 'Env Secret Active' : 'Code Protected'}
                  </span>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-700">Shareable Email Sender Link</div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={senderShareUrl}
                      aria-label="Shareable Email Sender URL"
                      className="flex-1 h-8.5 px-2.5 text-xs font-mono bg-slate-50 border border-slate-300 rounded-md text-slate-700"
                    />
                    <button
                      type="button"
                      onClick={handleCopySenderLink}
                      className="inline-flex items-center gap-1 h-8.5 px-3 text-xs font-semibold rounded-md bg-[#0066CC] text-white hover:bg-[#0052A3] whitespace-nowrap"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>{copiedSenderLink ? 'Copied' : 'Copy Sender Link'}</span>
                    </button>
                  </div>
                </div>

                {authStatus.source === 'env' ? (
                  <div className="rounded-md bg-slate-50 border border-slate-200 px-3 py-2.5 text-xs text-slate-700 leading-relaxed">
                    Your secret code is currently managed by the server environment variable{' '}
                    <code className="px-1 py-0.5 bg-white border border-slate-200 rounded">ADMIN_ACCESS_CODE</code>.
                    Update it in your hosting Secrets to change the code.
                  </div>
                ) : (
                  <form onSubmit={handleChangeSecretCode} className="space-y-3 pt-2 border-t border-slate-200">
                    <div className="text-xs font-semibold text-slate-900">Change Secret Code</div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label htmlFor="sec-cur-code" className="block text-[11px] font-medium text-slate-600 mb-1">
                          Current Code
                        </label>
                        <input
                          id="sec-cur-code"
                          type="password"
                          autoComplete="current-password"
                          value={currentCodeInput}
                          onChange={(e) => setCurrentCodeInput(e.target.value)}
                          className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                          required
                        />
                      </div>
                      <div>
                        <label htmlFor="sec-new-code" className="block text-[11px] font-medium text-slate-600 mb-1">
                          New Code (min {authStatus.minCodeLength} chars)
                        </label>
                        <input
                          id="sec-new-code"
                          type="password"
                          autoComplete="new-password"
                          value={newCodeInput}
                          onChange={(e) => setNewCodeInput(e.target.value)}
                          className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                          required
                        />
                      </div>
                      <div>
                        <label htmlFor="sec-confirm-code" className="block text-[11px] font-medium text-slate-600 mb-1">
                          Confirm New Code
                        </label>
                        <input
                          id="sec-confirm-code"
                          type="password"
                          autoComplete="new-password"
                          value={confirmNewCodeInput}
                          onChange={(e) => setConfirmNewCodeInput(e.target.value)}
                          className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                          required
                        />
                      </div>
                    </div>

                    {changeCodeFeedback && (
                      <div
                        className={`rounded-md px-3 py-2 text-xs border ${
                          changeCodeFeedback.tone === 'success'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-red-50 border-red-200 text-red-900'
                        }`}
                      >
                        {changeCodeFeedback.text}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="submit"
                        disabled={isChangingCode}
                        className="px-3.5 py-1.5 text-[11.5px] font-semibold rounded-md bg-[#0066CC] text-white hover:bg-[#0052A3] disabled:opacity-60"
                      >
                        {isChangingCode ? 'Updating...' : 'Update Secret Code'}
                      </button>
                      <button
                        type="button"
                        onClick={handleLockSession}
                        className="px-3 py-1.5 text-[11.5px] font-semibold rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                      >
                        Lock All Active Sessions
                      </button>
                    </div>
                  </form>
                )}

                {authStatus.source === 'env' && (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={handleLockSession}
                      className="px-3 py-1.5 text-[11.5px] font-semibold rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    >
                      Lock All Active Sessions
                    </button>
                  </div>
                )}
              </section>

              <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5">
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">Saved Local Storage Snapshots</h2>
                    <p className="text-[11.5px] text-slate-500">
                      Offline browser snapshots created via &ldquo;Save Local&rdquo;
                    </p>
                  </div>
                  {backups.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        localStorage.removeItem(BACKUP_STORAGE_KEY);
                        setBackups([]);
                        showStatusMessage('Cleared local storage snapshots.', 'info');
                      }}
                      className="text-[11.5px] text-red-600 hover:underline"
                    >
                      Clear All
                    </button>
                  )}
                </div>

                {backups.length === 0 ? (
                  <div className="p-5 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-md">
                    Click <strong>Save Local</strong> in the top bar to save a browser backup snapshot.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200">
                    {backups.map((b) => (
                      <div key={b.id} className="py-2.5 flex items-center justify-between text-xs gap-2">
                        <div>
                          <div className="font-semibold text-slate-800 tabular-nums">
                            {b.recordCount} claimant records
                            {b.verificationLogs ? ` · ${b.verificationLogs.length} code logs` : ''}
                          </div>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            {new Date(b.savedAt).toLocaleString()}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const csv = buildClaimantsCsv(b.sessions);
                            const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = `utah-local-backup-${b.id}.csv`;
                            document.body.appendChild(a);
                            a.click();
                            document.body.removeChild(a);
                            URL.revokeObjectURL(url);
                          }}
                          className="text-[#0066CC] hover:underline font-medium shrink-0"
                        >
                          Download CSV
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}
      </main>

      {/* Detail Inspection Modal */}
      {selectedRecord && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 no-print"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedRecord(null);
          }}
        >
          <div className="bg-white w-full max-w-xl rounded-xl shadow-xl border border-slate-200 overflow-hidden">
            <div className="flex items-center justify-between px-4 sm:px-5 py-3 border-b border-slate-200 bg-slate-50">
              <div>
                <h2 className="text-sm font-bold text-slate-900">Claimant Record Details</h2>
                <div className="text-[11px] font-mono text-slate-500">{selectedRecord.id}</div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRecord(null)}
                aria-label="Close details modal"
                className="p-1 text-slate-500 hover:text-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-3.5 max-h-[70vh] overflow-y-auto text-xs sm:text-[13px]">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-50 p-3 rounded-md border border-slate-200">
                <div>
                  <span className="text-slate-500 block">Username</span>
                  <strong className="text-slate-900 break-all">
                    {selectedRecord.username || (selectedRecord.method === 'username' ? selectedRecord.contact : '—')}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 block">Username or Email</span>
                  <strong className="text-slate-900 break-all">{selectedRecord.contact}</strong>
                </div>
                <div>
                  <span className="text-slate-500 block">Sign-In Method &amp; Status</span>
                  <strong className="text-slate-900 capitalize">
                    {selectedRecord.method} · {STATUS_LABELS[selectedRecord.status]}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 block">Password</span>
                  <strong className="font-mono text-slate-900">
                    {selectedRecord.passwordEntered || '—'}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 block">Last PIN / Verification Code</span>
                  <strong className="font-mono text-[#0066CC]">
                    {selectedRecord.lastPin || selectedRecord.verificationCode || '—'}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 block">Expected Code</span>
                  <strong className="font-mono text-slate-900">{selectedRecord.expectedCode || '—'}</strong>
                </div>
                <div>
                  <span className="text-slate-500 block">External DB Sync</span>
                  <strong className="text-slate-900">
                    {SYNC_STATUS_LABELS[selectedRecord.externalSyncStatus ?? 'local_only']}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 block">Remember Me</span>
                  <strong className="text-slate-900">{selectedRecord.rememberMe ? 'Yes' : 'No'}</strong>
                </div>
                <div>
                  <span className="text-slate-500 block">IP Address</span>
                  <strong className="font-mono text-slate-900">{selectedRecord.ipAddress}</strong>
                </div>
              </div>

              {(selectedRecord.verificationLogs?.length ?? 0) > 0 && (
                <div className="space-y-1.5 text-xs">
                  <div className="font-bold text-slate-900 text-[13px] border-b border-slate-200 pb-1">
                    Verification &amp; Phone / PIN Code History ({selectedRecord.verificationLogs!.length})
                  </div>
                  <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
                    {selectedRecord.verificationLogs!.map((log) => (
                      <div key={log.id} className="px-3 py-2 flex items-center justify-between gap-2">
                        <div>
                          <span className="font-mono font-bold text-[#0066CC]">{log.codeEntered}</span>
                          <span className="text-slate-500 ml-2">
                            ({SOURCE_CHANNEL_LABELS[log.sourceType] || log.sourceType})
                          </span>
                        </div>
                        <span className="text-[11px] text-slate-500 tabular-nums">
                          {new Date(log.createdAt).toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {selectedRecord.bioData ? (
                <div className="space-y-2 text-xs">
                  <div className="font-bold text-slate-900 text-[13px] border-b border-slate-200 pb-1">
                    Submitted Bio Data
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <span className="text-slate-500 block">Full Name</span>
                      <span className="font-medium text-slate-900">
                        {selectedRecord.bioData.firstName} {selectedRecord.bioData.lastName}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Date of Birth</span>
                      <span className="font-medium text-slate-900">{selectedRecord.bioData.dateOfBirth}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">SSN</span>
                      <span className="font-mono font-medium text-slate-900">
                        {selectedRecord.bioData.claimantRefId}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Bio Email</span>
                      <span className="font-medium text-slate-900 break-all">{selectedRecord.bioData.email}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Bio Phone</span>
                      <span className="font-medium text-slate-900">{selectedRecord.bioData.phone}</span>
                    </div>
                    <div className="sm:col-span-2">
                      <span className="text-slate-500 block">Address</span>
                      <span className="font-medium text-slate-900">
                        {selectedRecord.bioData.streetAddress}, {selectedRecord.bioData.city},{' '}
                        {selectedRecord.bioData.stateRegion} {selectedRecord.bioData.postalCode}
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-slate-500 italic">
                  Bio data has not been submitted yet. Approve this claimant so their waiting page advances to the Bio Data form.
                </div>
              )}
            </div>

            <div className="px-4 sm:px-5 py-3 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => handleDelete(selectedRecord.id)}
                className="text-[11.5px] font-semibold text-red-600 hover:text-red-800"
              >
                Delete Record
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDecision(selectedRecord.id, 'rejected')}
                  className="px-3 py-1.5 text-[11.5px] font-semibold rounded-md border border-red-200 text-red-700 bg-white hover:bg-red-50"
                >
                  Decline
                </button>
                <button
                  type="button"
                  onClick={() => handleDecision(selectedRecord.id, 'approved')}
                  className="px-3 py-1.5 text-[11.5px] font-semibold rounded-md bg-emerald-600 text-white hover:bg-emerald-700"
                >
                  Approve Claimant
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      <DocFolderModal
        open={docsOpen}
        brandName={portalConfig.brandName}
        stats={{
          sessionsCount: sessions.length,
          codesCount: verificationLogs.length,
          accountsCount: accounts.length,
          alertsCount: alerts.length,
        }}
        onClose={() => setDocsOpen(false)}
      />
    </div>
  );
};
