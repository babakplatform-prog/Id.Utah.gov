import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Bell,
  BellOff,
  BellRing,
  BookOpen,
  Check,
  CloudUpload,
  Copy,
  Database,
  Download,
  Eye,
  Globe,
  HardDrive,
  KeyRound,
  Lock,
  Mail,
  Menu,
  Printer,
  RefreshCw,
  Search,
  Send,
  Settings,
  Trash2,
  UserPlus,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { AbundantBrandMark, ThemeToggleButton, UtahAdminMark } from './AbundantBrandMark';
import { DocFolderModal } from './DocFolderModal';
import { NeonSupabaseMigrationDemo } from './NeonSupabaseMigrationDemo';
import { OfflineIndicator, PWAInstallButton } from './PWAInstallButton';
import {
  WorkspaceAuthGate,
  type WorkspaceAuthStatus,
  type WorkspaceEmailAuthPayload,
} from './WorkspaceAuthGate';
import type {
  AdminAccountRole,
  AdminSettings,
  AdminUserAccount,
  ClaimantSessionRecord,
  LocalStorageBackup,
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
import {
  MIN_ADMIN_CODE_LENGTH,
  MIN_ADMIN_PASSWORD_LENGTH,
  type AdminTokenUserClaim,
} from '../utils/adminAuth';
import type { PushPermissionState } from '../utils/adminNotifications';
import type { WorkspaceTheme } from '../utils/workspaceTheme';

export type AdminDashboardTab = 'submissions' | 'codes' | 'alerts' | 'mainpage' | 'settings' | 'migration';

interface AdminDashboardProps {
  theme: WorkspaceTheme;
  onToggleTheme: () => void;
  onBackToPortal: () => void;
  onOpenAbundant: () => void;
  adminToken: string | null;
  currentUser: AdminTokenUserClaim | null;
  onSessionChange: (token: string | null, user?: AdminTokenUserClaim | null) => void;
  pushEnabled: boolean;
  pushPermission: PushPermissionState;
  soundEnabled: boolean;
  activeVisitorsCount: number;
  onToggleSound: () => void;
  onTogglePushAlerts: () => Promise<{
    enabled: boolean;
    message: string;
    tone: 'success' | 'error' | 'info';
  }>;
  onTestPushPopup: () => void;
  initialTab?: AdminDashboardTab;
}

const ADMIN_SECTION_META: Record<AdminDashboardTab, { label: string; description: string }> = {
  submissions: {
    label: 'Claimant Database',
    description: 'Live session verification records, identity status, and full column inspection.',
  },
  codes: {
    label: 'Code & PIN Logs',
    description: 'Immutable audit trail of submitted verification codes, SMS tokens, and member PINs.',
  },
  alerts: {
    label: 'Visitor Alerts',
    description: 'Real-time portal activity events and newly registered claimant accounts.',
  },
  mainpage: {
    label: 'Main Page Branding',
    description: 'Configure portal display identity, branding colors, and shareable client link.',
  },
  settings: {
    label: 'DB & Email Settings',
    description: 'Centralized database sync, alert routing, access code security, and local backups.',
  },
  migration: {
    label: 'Neon / Supabase Migration',
    description: 'Verify and demo backend database migration from Cloudflare SQL (D1) to Neon or Supabase PostgreSQL.',
  },
};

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

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  theme,
  onToggleTheme,
  onBackToPortal,
  onOpenAbundant,
  adminToken,
  currentUser,
  onSessionChange,
  pushEnabled,
  pushPermission,
  soundEnabled,
  activeVisitorsCount,
  onToggleSound,
  onTogglePushAlerts,
  onTestPushPopup,
  initialTab = 'submissions',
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

  const [sessions, setSessions] = useState<ClaimantSessionRecord[]>([]);
  const [verificationLogs, setVerificationLogs] = useState<VerificationLogRecord[]>([]);
  const [alerts, setAlerts] = useState<VisitorAlertRecord[]>([]);
  const [accounts, setAccounts] = useState<RegisteredAccountRecord[]>([]);
  const [subscribers, setSubscribers] = useState<NewsletterSubscriberRecord[]>([]);
  const [activeSubscriberCount, setActiveSubscriberCount] = useState<number | null>(null);
  const [resendConfigured, setResendConfigured] = useState(false);
  const [adminUsers, setAdminUsers] = useState<AdminUserAccount[]>([]);

  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserName, setNewUserName] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserRole, setNewUserRole] = useState<AdminAccountRole>('sender');
  const [isCreatingUser, setIsCreatingUser] = useState(false);
  const [teamUserFeedback, setTeamUserFeedback] = useState<{
    text: string;
    tone: 'success' | 'error';
  } | null>(null);

  const [curAccountPassword, setCurAccountPassword] = useState('');
  const [nextAccountPassword, setNextAccountPassword] = useState('');
  const [confirmAccountPassword, setConfirmAccountPassword] = useState('');
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [passwordFeedback, setPasswordFeedback] = useState<{
    text: string;
    tone: 'success' | 'error';
  } | null>(null);

  const seenAlertIdsRef = useRef<Set<string>>(new Set());
  const alertsHydratedRef = useRef(false);

  const [settings, setSettings] = useState<AdminSettings>({
    alertEmail: 'alerts@loveportal.org',
    webhookUrl: '',
    externalDbApiKey: '',
    emailAlertsEnabled: false,
    soundAlertsEnabled: true,
  });

  const [loading, setLoading] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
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

  const lockAdminSession = useCallback(
    (reason?: string) => {
      onSessionChange(null, null);
      setLoading(false);
      setSelectedRecord(null);
      alertsHydratedRef.current = false;
      seenAlertIdsRef.current.clear();
      if (reason) {
        setAuthError(reason);
      }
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
      headers.set('X-Requested-With', 'XMLHttpRequest');
      const res = await fetch(apiUrl(path), { ...init, headers, credentials: 'include' });
      if (res.status === 401) {
        lockAdminSession('Admin session locked or expired. Sign in again to continue.');
        void refreshAuthStatus();
      }
      return res;
    },
    [adminToken, lockAdminSession, refreshAuthStatus]
  );

  const notifyForIncomingAlert = useCallback((alert: VisitorAlertRecord) => {
    if (seenAlertIdsRef.current.has(alert.id)) return;
    seenAlertIdsRef.current.add(alert.id);
    const label = EVENT_LABELS[alert.eventType] || 'Visitor Activity';
    const detail = alert.contact ? ` (${alert.contact})` : '';
    const codePart = alert.codeEntered ? ` — Code/PIN: ${alert.codeEntered}` : '';
    setLiveBanner(`Live Visitor Alert: ${label}${detail}${codePart} from ${alert.ipAddress}`);
  }, []);

  const fetchAdminUsers = useCallback(async () => {
    if (!adminToken) return;
    try {
      const res = await adminFetch('/api/admin/users');
      if (!res.ok) return;
      const parsed = await readApiJson<{ users?: AdminUserAccount[] }>(res);
      if (parsed.ok && Array.isArray(parsed.data.users)) {
        setAdminUsers(parsed.data.users);
      }
    } catch {
      // Non-blocking
    }
  }, [adminToken, adminFetch]);

  const fetchDashboard = useCallback(async () => {
    if (!adminToken) return;
    try {
      const dashRes = await adminFetch('/api/admin/dashboard');
      if (dashRes.status === 401) {
        return;
      }
      const dashParsed = await readApiJson<{
        sessions?: ClaimantSessionRecord[];
        verificationLogs?: VerificationLogRecord[];
        alerts?: VisitorAlertRecord[];
        accounts?: RegisteredAccountRecord[];
        activeSubscriberCount?: number;
        newsletterSubscribers?: NewsletterSubscriberRecord[];
        resendConfigured?: boolean;
        settings?: Partial<AdminSettings>;
        portalConfig?: Partial<PortalConfig>;
        error?: string;
      }>(dashRes);
      if (dashParsed.ok) {
        const data = dashParsed.data;
        const incomingAlerts = data.alerts || [];
        if (!alertsHydratedRef.current) {
          for (const existing of incomingAlerts) {
            seenAlertIdsRef.current.add(existing.id);
          }
          alertsHydratedRef.current = true;
        } else {
          // Trigger live device push notifications for any newly detected visitor alert (works on both Express & Cloudflare polling)
          const unseenAlerts = incomingAlerts.filter((a) => !seenAlertIdsRef.current.has(a.id));
          for (const freshAlert of unseenAlerts.slice(0, 3).reverse()) {
            notifyForIncomingAlert(freshAlert);
          }
          for (const a of incomingAlerts) {
            seenAlertIdsRef.current.add(a.id);
          }
        }
        setSessions(data.sessions || []);
        setVerificationLogs(data.verificationLogs || []);
        setAlerts(incomingAlerts);
        setAccounts(data.accounts || []);
        setSubscribers(data.newsletterSubscribers || []);
        setActiveSubscriberCount(
          typeof data.activeSubscriberCount === 'number' ? data.activeSubscriberCount : null
        );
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
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach Portal API.';
      setActionFeedback({ text: msg, tone: 'error' });
    } finally {
      setLoading(false);
    }
  }, [adminToken, adminFetch, notifyForIncomingAlert]);

  useEffect(() => {
    if (!adminToken) return;
    setLoading(true);
    void fetchDashboard();
    void fetchAdminUsers();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (authStatus.d1QuotaExceeded) return;
      void fetchDashboard();
    }, 120000);
    return () => clearInterval(timer);
  }, [adminToken, authStatus.d1QuotaExceeded, fetchDashboard, fetchAdminUsers]);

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
          notifyForIncomingAlert(alert);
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
          };
          if (payload.subscribers) setSubscribers(payload.subscribers);
        } else if (eventName === 'portal_config_updated') {
          const updatedCfg = JSON.parse(rawData) as PortalConfig;
          setPortalConfig(sanitizePortalConfig(updatedCfg));
        }
      } catch {
        // Ignore malformed SSE payloads
      }
    };

    const connectStream = async () => {
      let isCloudflareMode = false;
      try {
        const res = await fetch(apiUrl('/api/admin/stream'), {
          headers: { Authorization: `Bearer ${adminToken}` },
          credentials: 'include',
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
              const payloadStr = dataLines.join('\n');
              if (eventName === 'connected') {
                try {
                  const meta = JSON.parse(payloadStr) as { mode?: string };
                  if (meta.mode === 'cloudflare') {
                    isCloudflareMode = true;
                  }
                } catch {
                  // Ignore malformed connected event
                }
              } else {
                handleSseEvent(eventName, payloadStr);
              }
            }
            boundary = buffer.indexOf('\n\n');
          }
        }
      } catch {
        if (active && !controller.signal.aborted && !isCloudflareMode) {
          reconnectTimer = setTimeout(() => {
            if (active) void connectStream();
          }, 15000);
        }
      }
    };

    void connectStream();

    return () => {
      active = false;
      controller.abort();
      if (reconnectTimer) clearTimeout(reconnectTimer);
    };
  }, [adminToken, notifyForIncomingAlert, lockAdminSession]);

  const showStatusMessage = (text: string, tone: 'success' | 'error' | 'info' = 'info') => {
    setActionFeedback({ text, tone });
    setTimeout(() => setActionFeedback(null), 4500);
  };

  const handleTogglePushAlerts = async () => {
    const result = await onTogglePushAlerts();
    showStatusMessage(result.message, result.tone);
  };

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
        setAuthError('Password confirmation does not match.');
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

      setAuthStatus((prev) => ({
        ...prev,
        checked: true,
        configured: true,
        hasUserAccounts: true,
        userCount: Math.max(prev.userCount, 1),
        source: parsed.data.source || prev.source,
      }));
      onSessionChange(parsed.data.token, parsed.data.user ?? null);
      setAuthError(null);
      setLoading(true);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Network error verifying credentials.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleSubmitAuthCode = async (code: string, confirmCode: string) => {
    setAuthError(null);
    const trimmed = code.trim();
    if (!trimmed) {
      setAuthError('Enter your admin secret code.');
      return;
    }

    if (authStatus.source === 'unset') {
      if (trimmed.length < authStatus.minCodeLength) {
        setAuthError(`Secret code must be at least ${authStatus.minCodeLength} characters.`);
        return;
      }
      if (trimmed !== confirmCode.trim()) {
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
      onSessionChange(parsed.data.token, null);
      setAuthError(null);
      setLoading(true);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Network error verifying secret code.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleCreateTeamUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setTeamUserFeedback(null);
    if (!newUserEmail.trim() || !newUserPassword) {
      setTeamUserFeedback({ text: 'Enter an email address and password for the new account.', tone: 'error' });
      return;
    }
    if (newUserPassword.length < authStatus.minPasswordLength) {
      setTeamUserFeedback({
        text: `Password must be at least ${authStatus.minPasswordLength} characters.`,
        tone: 'error',
      });
      return;
    }

    setIsCreatingUser(true);
    try {
      const res = await adminFetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: newUserEmail.trim(),
          fullName: newUserName.trim(),
          password: newUserPassword,
          role: newUserRole,
        }),
      });
      const parsed = await readApiJson<{
        users?: AdminUserAccount[];
        message?: string;
        error?: string;
      }>(res);
      if (!parsed.ok) {
        setTeamUserFeedback({
          text: parsed.data.error || 'Could not create team account.',
          tone: 'error',
        });
        return;
      }
      if (Array.isArray(parsed.data.users)) {
        setAdminUsers(parsed.data.users);
      } else {
        await fetchAdminUsers();
      }
      setAuthStatus((prev) => ({
        ...prev,
        hasUserAccounts: true,
        userCount: Math.max(prev.userCount + 1, parsed.data.users?.length ?? 1),
      }));
      setNewUserEmail('');
      setNewUserName('');
      setNewUserPassword('');
      const msg = parsed.data.message || 'Team account created.';
      setTeamUserFeedback({ text: msg, tone: 'success' });
      showStatusMessage(msg, 'success');
    } catch (err) {
      setTeamUserFeedback({
        text: err instanceof Error ? err.message : 'Network error creating account.',
        tone: 'error',
      });
    } finally {
      setIsCreatingUser(false);
    }
  };

  const handleDeleteTeamUser = async (user: AdminUserAccount) => {
    setTeamUserFeedback(null);
    try {
      const res = await adminFetch(`/api/admin/users/${encodeURIComponent(user.id)}`, {
        method: 'DELETE',
      });
      const parsed = await readApiJson<{
        users?: AdminUserAccount[];
        error?: string;
      }>(res);
      if (!parsed.ok) {
        setTeamUserFeedback({
          text: parsed.data.error || 'Could not remove team account.',
          tone: 'error',
        });
        return;
      }
      if (Array.isArray(parsed.data.users)) {
        setAdminUsers(parsed.data.users);
      } else {
        setAdminUsers((prev) => prev.filter((u) => u.id !== user.id));
      }
      showStatusMessage(`Removed account ${user.email}.`, 'info');
    } catch {
      setTeamUserFeedback({ text: 'Network error removing account.', tone: 'error' });
    }
  };

  const handleChangeAccountPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordFeedback(null);
    if (!curAccountPassword || !nextAccountPassword) {
      setPasswordFeedback({ text: 'Enter your current and new password.', tone: 'error' });
      return;
    }
    if (nextAccountPassword.length < authStatus.minPasswordLength) {
      setPasswordFeedback({
        text: `New password must be at least ${authStatus.minPasswordLength} characters.`,
        tone: 'error',
      });
      return;
    }
    if (nextAccountPassword !== confirmAccountPassword) {
      setPasswordFeedback({ text: 'New password confirmation does not match.', tone: 'error' });
      return;
    }

    setIsChangingPassword(true);
    try {
      const res = await adminFetch('/api/admin/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: curAccountPassword,
          newPassword: nextAccountPassword,
        }),
      });
      const parsed = await readApiJson<{ message?: string; error?: string }>(res);
      if (!parsed.ok) {
        setPasswordFeedback({
          text: parsed.data.error || 'Could not update password.',
          tone: 'error',
        });
        return;
      }
      setCurAccountPassword('');
      setNextAccountPassword('');
      setConfirmAccountPassword('');
      const msg = parsed.data.message || 'Account password updated.';
      setPasswordFeedback({ text: msg, tone: 'success' });
      showStatusMessage(msg, 'success');
    } catch {
      setPasswordFeedback({ text: 'Network error updating password.', tone: 'error' });
    } finally {
      setIsChangingPassword(false);
    }
  };

  const handleLockSession = async () => {
    try {
      await adminFetch('/api/admin/auth/logout', { method: 'POST' });
    } catch {
      // Clear local session regardless
    }
    lockAdminSession('Workspace locked. Sign in to continue.');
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

      onSessionChange(parsed.data.token, currentUser);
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
    () =>
      activeSubscriberCount !== null
        ? activeSubscriberCount
        : subscribers.filter((s) => s.status === 'subscribed').length,
    [activeSubscriberCount, subscribers]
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

  const activeVisitorsNow = useMemo(() => {
    const cutoffMs = Date.now() - 3 * 60 * 1000;
    const uniqueIps = new Set<string>();
    for (const al of alerts) {
      const ts = new Date(al.createdAt).getTime();
      if (!Number.isNaN(ts) && ts >= cutoffMs) {
        uniqueIps.add(al.ipAddress || al.id);
      }
    }
    return uniqueIps.size;
  }, [alerts]);

  const senderShareUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/sender` : '/sender';

  if (!adminToken) {
    return (
      <WorkspaceAuthGate
        variant="admin"
        theme={theme}
        onToggleTheme={onToggleTheme}
        authStatus={authStatus}
        authError={authError}
        authSubmitting={authSubmitting}
        onSubmitEmailAuth={handleSubmitEmailAuth}
        onSubmitCode={handleSubmitAuthCode}
        onPasswordResetSuccess={(token, user) => {
          onSessionChange(token, user);
          showStatusMessage('Admin password updated and signed in.', 'success');
        }}
        onNavigateOtherApp={onOpenAbundant}
        onBackToPortal={onBackToPortal}
      />
    );
  }

  const currentSectionMeta = ADMIN_SECTION_META[activeTab];

  const primaryNavItems: Array<{
    key: AdminDashboardTab;
    label: string;
    icon: React.FC<{ className?: string }>;
    count?: number;
  }> = [
    { key: 'submissions', label: 'Claimant Database', icon: Database, count: sessions.length },
    { key: 'codes', label: 'Code & PIN Logs', icon: KeyRound, count: verificationLogs.length },
    { key: 'alerts', label: 'Visitor Alerts', icon: Bell, count: alerts.length },
  ];

  const configNavItems: Array<{
    key: AdminDashboardTab;
    label: string;
    icon: React.FC<{ className?: string }>;
  }> = [
    { key: 'mainpage', label: 'Main Page', icon: Globe },
    { key: 'settings', label: 'DB & Email Settings', icon: Settings },
    { key: 'migration', label: 'Neon / Supabase SQL', icon: Database },
  ];

  const selectTab = (tab: AdminDashboardTab) => {
    setActiveTab(tab);
    setMobileNavOpen(false);
  };

  const sidebarContent = (
    <div className="flex flex-col h-full">
      {/* Brand Lockup */}
      <div className="h-14 px-4 flex items-center justify-between bg-gradient-to-r from-[#0E44E3] to-[#0931AD] text-white shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <UtahAdminMark size={28} className="ring-1 ring-white/25 rounded-[9px]" />
          <span className="text-[15px] font-bold tracking-tight text-white whitespace-nowrap">
            UTAH Admin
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

      {/* Navigation Groups */}
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
        <div className="space-y-1">
          <div className="px-2.5 pb-1.5 text-[11px] font-semibold text-slate-400 dark:text-slate-500 flex items-center justify-between">
            <span>Operations</span>
            {activeVisitorsCount > 0 && (
              <span className="text-[10.5px] font-mono text-[#10B981] font-bold tabular-nums">
                {activeVisitorsCount} live
              </span>
            )}
          </div>
          {primaryNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => selectTab(item.key)}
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
        </div>

        <div className="space-y-1">
          <div className="px-2.5 pb-1.5 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
            Configuration
          </div>
          {configNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => selectTab(item.key)}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-[13px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-blue-50 dark:bg-blue-950/60 text-[#0E44E3] dark:text-blue-200 font-semibold'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100/80 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    active ? 'text-[#0E44E3] dark:text-blue-400' : 'text-slate-400 dark:text-slate-500'
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Data & Export Utilities */}
        <div className="pt-4 border-t border-slate-200/80 dark:border-slate-800/80 space-y-1.5">
          <div className="px-2.5 pb-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
            Data &amp; Backups
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={handleExportCsv}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100/80 dark:bg-slate-800/70 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
              <span className="truncate">Export CSV</span>
            </button>
            <button
              type="button"
              onClick={handleExportCodesCsv}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100/80 dark:bg-slate-800/70 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
              <span className="truncate">Codes CSV</span>
            </button>
            <button
              type="button"
              onClick={handleSaveToLocalStorage}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100/80 dark:bg-slate-800/70 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <HardDrive className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
              <span className="truncate">Save Local</span>
            </button>
            <button
              type="button"
              onClick={handleCloudSync}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100/80 dark:bg-slate-800/70 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <CloudUpload className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
              <span className="truncate">Cloud Sync</span>
            </button>
            <button
              type="button"
              onClick={handlePrint}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100/80 dark:bg-slate-800/70 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
              <span className="truncate">Print</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setDocsOpen(true);
                setMobileNavOpen(false);
              }}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100/80 dark:bg-slate-800/70 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <BookOpen className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
              <span className="truncate">Docs</span>
            </button>
          </div>
        </div>
      </nav>

      {/* Sister App Launcher: Abudant + PWA Install + Account Identity + Back to Portal */}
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
          onClick={onOpenAbundant}
          className="w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl border border-[#0E44E3]/25 dark:border-blue-800/70 bg-blue-50/75 dark:bg-blue-950/35 hover:bg-blue-100/75 dark:hover:bg-blue-950/55 transition-colors cursor-pointer text-left"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <AbundantBrandMark size={26} />
            <div className="min-w-0">
              <div className="text-xs font-bold text-[#0931AD] dark:text-blue-200 truncate">
                Abudant Studio
              </div>
              <div className="text-[11px] text-[#0E44E3]/90 dark:text-blue-400/90 truncate tabular-nums">
                {activeSubscribedCount.toLocaleString()} contacts · Same account
              </div>
            </div>
          </div>
          <ArrowUpRight className="w-4 h-4 text-[#0E44E3] dark:text-blue-400 shrink-0" />
        </button>

        <button
          type="button"
          onClick={onBackToPortal}
          className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
          <span>Back to Claimant Portal</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen overflow-x-hidden bg-[#F4F6FB] dark:bg-[#090D16] text-slate-900 dark:text-slate-100 font-admin-display flex transition-colors duration-200">
      {/* Persistent Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 lg:left-0 bg-white dark:bg-[#0D1320] border-r border-slate-200/90 dark:border-slate-800/80 z-30 no-print">
        {sidebarContent}
      </aside>

      {/* Mobile Slide-Over Drawer */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex no-print"
          role="dialog"
          aria-modal="true"
          aria-label="UTAH Admin navigation"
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

      {/* Main Content Shell */}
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
                <UtahAdminMark size={24} className="lg:hidden ring-1 ring-white/30 rounded-md" />
                <span className="font-bold text-white whitespace-nowrap shrink-0">
                  UTAH Admin
                </span>
                <span className="text-blue-200/70 hidden sm:inline" aria-hidden="true">
                  /
                </span>
                <h1 className="font-medium text-blue-100 truncate hidden sm:block">
                  {currentSectionMeta.label}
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
                onClick={() => void handleTogglePushAlerts()}
                title={
                  pushEnabled
                    ? 'Device push alerts are active for every visitor session'
                    : 'Turn on device push alerts when visitors arrive on your site'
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
                onClick={fetchDashboard}
                aria-label="Refresh centralized database"
                className="inline-flex items-center gap-1.5 h-9 px-2.5 rounded-full border border-white/25 bg-white/10 hover:bg-white/20 text-xs font-medium text-white transition-colors cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Refresh</span>
              </button>

              <ThemeToggleButton theme={theme} onToggle={onToggleTheme} compact />

              <button
                type="button"
                onClick={handleLockSession}
                className="inline-flex items-center gap-1.5 h-9 px-3 rounded-full bg-white text-[#0E44E3] text-xs font-bold hover:bg-blue-50 transition-colors cursor-pointer whitespace-nowrap shadow-xs"
              >
                <Lock className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Lock</span>
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 w-full max-w-[1440px] mx-auto px-3.5 sm:px-6 pt-4 pb-24 lg:py-6 space-y-5 print-only-clean">
          {/* Page Title */}
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 pb-4 border-b border-slate-200/80 dark:border-slate-800/80 no-print">
            <div className="space-y-1">
              <h2 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                {currentSectionMeta.label}
              </h2>
              <p className="text-xs sm:text-[13px] text-slate-500 dark:text-slate-400">
                {currentSectionMeta.description}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <PWAInstallButton variant="card" />
            </div>
          </div>

          {/* Real-time Visitor Notification Banner */}
          {liveBanner && (
            <div className="no-print bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-800/70 rounded-xl px-4 py-2.5 flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 text-xs sm:text-[13px] text-amber-950 dark:text-amber-200 font-medium min-w-0">
                <Bell className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
                <span className="truncate sm:whitespace-normal">{liveBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => setLiveBanner(null)}
                aria-label="Dismiss live alert"
                className="text-amber-700 dark:text-amber-300 hover:text-amber-950 dark:hover:text-white p-1 shrink-0 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {actionFeedback && (
            <div
              className={`no-print rounded-xl px-4 py-2.5 text-xs sm:text-[13px] border flex items-center justify-between gap-3 ${
                actionFeedback.tone === 'error'
                  ? 'bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-900/70 text-red-900 dark:text-red-200'
                  : actionFeedback.tone === 'success'
                  ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-900/70 text-emerald-900 dark:text-emerald-200'
                  : 'bg-slate-100 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200'
              }`}
            >
              <span>{actionFeedback.text}</span>
              <button
                type="button"
                onClick={() => setActionFeedback(null)}
                className="text-[11.5px] font-medium underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* KPI Summary Row */}
          <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            <div className="bg-white dark:bg-[#0F1623] border border-slate-200/90 dark:border-slate-800 rounded-xl p-3.5 sm:p-4">
              <div className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400">
                Total Claimant Sessions
              </div>
              <div className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white mt-1 tabular-nums">
                {metrics.total.toLocaleString()}
              </div>
            </div>
            <div className="bg-white dark:bg-[#0F1623] border border-slate-200/90 dark:border-slate-800 rounded-xl p-3.5 sm:p-4">
              <div className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400">
                Awaiting Approval
              </div>
              <div className="text-xl sm:text-2xl font-bold tracking-tight text-sky-600 dark:text-sky-400 mt-1 tabular-nums">
                {metrics.awaiting.toLocaleString()}
              </div>
            </div>
            <div className="bg-white dark:bg-[#0F1623] border border-slate-200/90 dark:border-slate-800 rounded-xl p-3.5 sm:p-4">
              <div className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400">
                Logged Codes &amp; PINs
              </div>
              <div className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white mt-1 tabular-nums">
                {metrics.codes.toLocaleString()}
              </div>
            </div>
            <div className="bg-white dark:bg-[#0F1623] border border-slate-200/90 dark:border-slate-800 rounded-xl p-3.5 sm:p-4">
              <div className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400">
                Bio Data Completed
              </div>
              <div className="text-xl sm:text-2xl font-bold tracking-tight text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">
                {metrics.completed.toLocaleString()}
              </div>
            </div>
            <div className="bg-white dark:bg-[#0F1623] border border-slate-200/90 dark:border-slate-800 rounded-xl p-3.5 sm:p-4 col-span-2 sm:col-span-1">
              <div className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400">
                Instant Visitor Alerts
              </div>
              <div className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white mt-1 tabular-nums">
                {metrics.alerts.toLocaleString()}
              </div>
            </div>
          </section>

        {/* TAB 1: CLAIMANT SUBMISSIONS DATABASE (EXACT COLUMN PER INPUT FIELD) */}
        {activeTab === 'submissions' && (
          <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="no-print p-3.5 sm:p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="relative flex-1 max-w-md">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search username, email, phone, PIN, code, name, or SSN..."
                  className="w-full h-10 sm:h-8.5 pl-8.5 pr-3 text-base sm:text-[13px] bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0066CC]"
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
                        : 'bg-white dark:bg-[#0F1623] text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:border-slate-300'
                    }`}
                  >
                    {statusKey === 'all' ? 'All' : STATUS_LABELS[statusKey]}
                  </button>
                ))}
              </div>
            </div>

            {loading ? (
              <div className="p-6 text-center text-xs sm:text-[13px] text-slate-500 dark:text-slate-400">Loading database records...</div>
            ) : filteredSessions.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <Database className="w-7 h-7 text-slate-300 mx-auto" />
                <div className="text-[13px] font-semibold text-slate-700 dark:text-slate-300">No claimant records yet</div>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                  When claimants sign in with username or email, enter their password and verification code / PIN, and complete bio data, every input field will appear in its own column here for live review and export.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[2180px] text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-600 dark:text-slate-400 whitespace-nowrap">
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
                      <th className="py-2.5 px-3 text-right no-print md:sticky md:right-0 bg-slate-50 dark:bg-slate-900/70 md:border-l md:border-slate-200 dark:md:border-slate-800">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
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
                        <tr key={item.id} className="group hover:bg-slate-50/90 dark:hover:bg-slate-800/50 transition-colors whitespace-nowrap">
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                            {item.id}
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`inline-block text-[11.5px] font-semibold ${
                                item.status === 'bio_completed' || item.status === 'approved'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : item.status === 'awaiting_approval'
                                  ? 'text-[#0066CC] dark:text-sky-400'
                                  : item.status === 'rejected'
                                  ? 'text-red-700 dark:text-red-400'
                                  : 'text-slate-600 dark:text-slate-400'
                              }`}
                            >
                              {STATUS_LABELS[item.status]}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 capitalize text-slate-700 dark:text-slate-300">{item.method}</td>
                          <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-slate-100">
                            {item.username || (item.method === 'username' ? item.contact : '—')}
                          </td>
                          <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-slate-100">{item.contact}</td>
                          <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400">{item.rememberMe ? 'Yes' : 'No'}</td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-800 dark:text-slate-200">
                            {item.passwordEntered || '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                            {item.lastPin || item.verificationCode || '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-700 dark:text-slate-300 tabular-nums">
                            {allCodesText}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            {item.expectedCode || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-slate-900 dark:text-slate-100">{bio?.firstName || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-900 dark:text-slate-100">{bio?.lastName || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300 tabular-nums">{bio?.dateOfBirth || '—'}</td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-800 dark:text-slate-200">
                            {bio?.claimantRefId || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">{bio?.email || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300 tabular-nums">{bio?.phone || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">{bio?.streetAddress || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">{bio?.city || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">{bio?.stateRegion || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300 tabular-nums">{bio?.postalCode || '—'}</td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 dark:text-slate-400">{item.ipAddress}</td>
                          <td className="py-2.5 px-3 text-[11px]">
                            <span
                              className={`font-medium ${
                                item.externalSyncStatus === 'synced'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : item.externalSyncStatus === 'failed'
                                  ? 'text-red-700 dark:text-red-400'
                                  : 'text-slate-600 dark:text-slate-400'
                              }`}
                            >
                              {SYNC_STATUS_LABELS[item.externalSyncStatus ?? 'local_only']}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            {new Date(item.createdAt).toLocaleString()}
                          </td>
                          <td className="py-2.5 px-3 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            {new Date(item.updatedAt).toLocaleString()}
                          </td>
                          <td className="py-2.5 px-3 text-right no-print md:sticky md:right-0 bg-white dark:bg-[#0F1623] group-hover:bg-slate-50 dark:group-hover:bg-slate-800/60 md:border-l md:border-slate-200 dark:md:border-slate-800">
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
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900/70 hover:bg-red-100 dark:hover:bg-red-900/60"
                                >
                                  <X className="w-3 h-3" />
                                  <span>Decline</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setSelectedRecord(item)}
                                aria-label={`View details for ${item.contact}`}
                                className="p-1.5 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-800 rounded bg-white dark:bg-[#0F1623]"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDelete(item.id)}
                                aria-label={`Delete ${item.contact}`}
                                className="p-1.5 text-red-600 dark:text-red-400 hover:text-red-800 border border-slate-200 dark:border-slate-800 rounded bg-white dark:bg-[#0F1623]"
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
          <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="no-print p-3.5 sm:p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="relative flex-1 max-w-md">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter by username/email, phone, session ID, or entered code..."
                  className="w-full h-8.5 pl-8.5 pr-3 text-xs sm:text-[13px] bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0066CC]"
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
              <div className="p-6 text-center text-xs sm:text-[13px] text-slate-500 dark:text-slate-400">Loading code logs...</div>
            ) : filteredVerificationLogs.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <Database className="w-7 h-7 text-slate-300 mx-auto" />
                <div className="text-[13px] font-semibold text-slate-700 dark:text-slate-300">No verification codes or PINs logged yet</div>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                  Every email verification code, phone SMS code, and final PIN submitted before the waiting room redirect is permanently logged here and synced to your database.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[980px] text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-600 dark:text-slate-400 whitespace-nowrap">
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
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {filteredVerificationLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/50 transition-colors whitespace-nowrap">
                        <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 dark:text-slate-400">{log.id}</td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-400">{log.sessionId}</td>
                        <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-slate-100">{log.contact}</td>
                        <td className="py-2.5 px-3 capitalize text-slate-700 dark:text-slate-300">{log.method}</td>
                        <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">
                          {SOURCE_CHANNEL_LABELS[log.sourceType] || log.sourceType}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[12px] font-bold text-[#0066CC] dark:text-sky-400 tabular-nums">
                          {log.codeEntered}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          {log.expectedCode || '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 dark:text-slate-400">{log.ipAddress}</td>
                        <td className="py-2.5 px-3 text-[11px]">
                          <span
                            className={`font-medium ${
                              log.externalSyncStatus === 'synced'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : log.externalSyncStatus === 'failed'
                                ? 'text-red-700 dark:text-red-400'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            {SYNC_STATUS_LABELS[log.externalSyncStatus ?? 'local_only']}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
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

        {/* TAB 4: MAIN PAGE BRANDING & CLIENT SHARE LINK */}
        {activeTab === 'mainpage' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5">
            <section className="lg:col-span-7 bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-lg p-4 sm:p-5 space-y-4">
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <Globe className="w-4 h-4 text-[#0066CC] dark:text-sky-400" />
                  <span>Main Page Branding &amp; Client Configuration</span>
                </h2>
                <p className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                  Customize the main sign-in portal seen by clients before connecting your custom domain or Resend keys. Changes persist in SQLite for every visitor.
                </p>
              </div>

              <form onSubmit={handleSavePortalConfig} className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="mp-brand-name" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Brand Name <span className="text-red-600 dark:text-red-400">*</span>
                    </label>
                    <input
                      type="text"
                      id="mp-brand-name"
                      maxLength={24}
                      value={portalConfig.brandName}
                      onChange={(e) => setPortalConfig({ ...portalConfig, brandName: e.target.value })}
                      className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0066CC]"
                      required
                    />
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      Primary agency or brand title shown at the top of the public claimant portal.
                    </p>
                  </div>
                  <div>
                    <label htmlFor="mp-subtitle" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Header Subtitle
                    </label>
                    <input
                      type="text"
                      id="mp-subtitle"
                      maxLength={60}
                      value={portalConfig.portalSubtitle}
                      onChange={(e) => setPortalConfig({ ...portalConfig, portalSubtitle: e.target.value })}
                      className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0066CC]"
                    />
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      Short secondary line displayed directly below the main portal name.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="mp-org-name" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Organization Name (Footer Copyright)
                    </label>
                    <input
                      type="text"
                      id="mp-org-name"
                      maxLength={80}
                      value={portalConfig.orgName}
                      onChange={(e) => setPortalConfig({ ...portalConfig, orgName: e.target.value })}
                      className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0066CC]"
                    />
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      Legal entity printed in the portal footer copyright notice.
                    </p>
                  </div>
                  <div>
                    <label htmlFor="mp-footer-tagline" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Footer Tagline
                    </label>
                    <input
                      type="text"
                      id="mp-footer-tagline"
                      maxLength={80}
                      value={portalConfig.footerTagline}
                      onChange={(e) => setPortalConfig({ ...portalConfig, footerTagline: e.target.value })}
                      className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0066CC]"
                    />
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      Brief trust or security message displayed along the bottom of the portal.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="mp-placeholder" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Sign-In Input Placeholder
                    </label>
                    <input
                      type="text"
                      id="mp-placeholder"
                      maxLength={80}
                      value={portalConfig.contactPlaceholder}
                      onChange={(e) => setPortalConfig({ ...portalConfig, contactPlaceholder: e.target.value })}
                      className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0066CC]"
                    />
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      Example hint shown inside the sign-in box before the visitor types.
                    </p>
                  </div>
                  <div>
                    <span className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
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
                        className="w-6 h-6 rounded-full border border-dashed border-slate-400 flex items-center justify-center cursor-pointer bg-white dark:bg-[#0F1623] text-[11px] font-bold text-slate-600 dark:text-slate-400 relative overflow-hidden"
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
                      <span className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
                        {portalConfig.primaryColor}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="pt-1 space-y-2 border-t border-slate-200 dark:border-slate-800">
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
                    <label htmlFor="mp-hide-demo-code" className="text-xs text-slate-700 dark:text-slate-300">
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
                    <label htmlFor="mp-show-admin-link" className="text-xs text-slate-700 dark:text-slate-300">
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
                    className="px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60"
                  >
                    Reset Defaults
                  </button>
                </div>
              </form>
            </section>

            <div className="lg:col-span-5 space-y-4 sm:space-y-5">
              <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-lg p-4 sm:p-5 space-y-3">
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Share Client Main Page</h2>
                <p className="text-[11.5px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  Send this link to your client for review now. You can add your custom domain, Cloudflare DNS, and Resend API key anytime afterward without changing their flow.
                </p>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={typeof window !== 'undefined' ? `${window.location.origin}/` : '/'}
                    aria-label="Shareable client URL"
                    className="flex-1 h-8.5 px-2.5 text-xs font-mono bg-slate-50 dark:bg-slate-900/70 border border-slate-300 dark:border-slate-700 rounded-md text-slate-700 dark:text-slate-300"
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
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Preview Client View</span>
                  </button>
                </div>
              </section>

              <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-lg p-4 sm:p-5 space-y-2 text-xs">
                <div className="font-bold text-slate-900 dark:text-slate-100">Direct Admin Bookmark</div>
                <p className="text-[11.5px] text-slate-600 dark:text-slate-400 leading-relaxed">
                  Because the Admin link is hidden from the client-facing menu by default, bookmark{' '}
                  <code className="px-1 py-0.5 bg-slate-100 dark:bg-slate-800/80 rounded">/admin</code> to return directly to this console anytime.
                </p>
              </section>
            </div>
          </div>
        )}

        {/* TAB 5: INSTANT VISITOR ALERTS & REGISTERED ACCOUNTS */}
        {activeTab === 'alerts' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5">
            <section className="lg:col-span-2 bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
                <div>
                  <h2 className="text-[13px] font-bold text-slate-900 dark:text-slate-100">
                    Instant Visitor Access Alerts
                  </h2>
                  <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                    Live site visits &amp; interactions ({activeVisitorsNow} active on site in last 3 min · mailbox {settings.alertEmail})
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={onTestPushPopup}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <span>Test Popup</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleTogglePushAlerts()}
                    className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                      pushEnabled
                        ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300'
                        : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    {pushEnabled ? <BellRing className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />}
                    <span>{pushEnabled ? 'Device Push Active' : 'Enable Device Push Pop-Ups'}</span>
                  </button>
                </div>
              </div>
              {alerts.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  No visitor access alerts recorded yet.
                </div>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-[500px] overflow-y-auto">
                  {alerts.map((al) => (
                    <div key={al.id} className="px-4 py-2.5 flex items-start justify-between gap-3 text-xs">
                      <div className="space-y-0.5 min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-slate-100 flex flex-wrap items-center gap-1.5">
                          <span>
                            {EVENT_LABELS[al.eventType]}
                            {al.contact ? ` · ${al.contact}` : ''}
                          </span>
                          {al.codeEntered && (
                            <span className="font-mono text-[11px] font-bold text-[#0066CC] dark:text-sky-400 bg-blue-50 dark:bg-sky-950/40 border border-blue-200 dark:border-sky-900/70 rounded px-1.5 py-0.5">
                              Code/PIN: {al.codeEntered}
                            </span>
                          )}
                        </div>
                        {al.detail && <div className="text-[11.5px] text-slate-700 dark:text-slate-300">{al.detail}</div>}
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          IP: {al.ipAddress} · {al.userAgent || 'Browser'}
                        </div>
                        {al.emailAlertSent && (
                          <div className="text-[11px] text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1">
                            <Mail className="w-3 h-3" />
                            <span>Alert logged for {al.emailAlertTarget}</span>
                          </div>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums shrink-0">
                        {new Date(al.createdAt).toLocaleTimeString()}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                <h2 className="text-[13px] font-bold text-slate-900 dark:text-slate-100">Registered Accounts ({accounts.length})</h2>
              </div>
              {accounts.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  No accounts registered yet.
                </div>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {accounts.map((acc) => (
                    <div key={acc.id} className="px-4 py-2.5 text-xs space-y-0.5">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">{acc.fullName}</div>
                      {acc.username && (
                        <div className="text-[11.5px] font-medium text-[#0066CC] dark:text-sky-400">@{acc.username}</div>
                      )}
                      <div className="text-slate-600 dark:text-slate-400 break-all">{acc.email}</div>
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
            <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-lg p-4 sm:p-5 space-y-4">
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 mb-1">
                  External Database &amp; Email Alert Configuration
                </h2>
                <p className="text-[11.5px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  All sign-in usernames/emails, passwords, verification codes, phone codes, last PINs, and bio data are stored automatically in local SQLite and mirrored to your external database endpoint (Supabase REST, Neon API, or custom webhook).
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-md p-3 text-xs">
                <div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Primary Local Database</div>
                  <div className="font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">SQLite Connected ({sessions.length} sessions)</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">External Database Sync</div>
                  <div className="font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                    {settings.webhookUrl ? `Active (${metrics.syncedCount} synced)` : 'Not configured (JSON export ready)'}
                  </div>
                </div>
              </div>

              <form onSubmit={handleSaveSettings} className="space-y-3.5">
                <div>
                  <label htmlFor="admin-alert-email" className="block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Connected Professional Mailbox / Alert Email (hMail or Custom Domain)
                  </label>
                  <input
                    type="email"
                    id="admin-alert-email"
                    value={settings.alertEmail}
                    onChange={(e) => setSettings({ ...settings, alertEmail: e.target.value })}
                    className="w-full h-9 px-3 text-xs sm:text-[13px] border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0066CC]"
                    placeholder="support@yourdomain.com"
                  />
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    Receives real-time Resend alert emails when submissions arrive and auto-populates Reply-To in Email Sender.
                  </p>
                </div>

                <div>
                  <label htmlFor="admin-webhook-url" className="block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    External Database / Supabase REST / Webhook Endpoint URL
                  </label>
                  <input
                    type="url"
                    id="admin-webhook-url"
                    value={settings.webhookUrl}
                    onChange={(e) => setSettings({ ...settings, webhookUrl: e.target.value })}
                    className="w-full h-9 px-3 text-xs sm:text-[13px] border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0066CC]"
                    placeholder="https://your-project.supabase.co/rest/v1/claimant_sessions"
                  />
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    Optional remote database or webhook URL to mirror every claimant submission automatically. Leave blank to keep everything in your centralized database.
                  </p>
                </div>

                <div>
                  <label htmlFor="admin-external-db-key" className="block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    External Database API Key / Bearer Token (Optional)
                  </label>
                  <input
                    type="password"
                    id="admin-external-db-key"
                    autoComplete="off"
                    value={settings.externalDbApiKey}
                    onChange={(e) => setSettings({ ...settings, externalDbApiKey: e.target.value })}
                    className="w-full h-9 px-3 text-xs sm:text-[13px] border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0066CC]"
                    placeholder="Bearer token or Supabase anon/service key"
                  />
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    Authentication secret sent in the Authorization header when mirroring records to your external webhook URL above.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      id="toggle-email-alerts"
                      checked={settings.emailAlertsEnabled}
                      onChange={(e) => setSettings({ ...settings, emailAlertsEnabled: e.target.checked })}
                      className="w-3.5 h-3.5 accent-[#0066CC]"
                    />
                    <label htmlFor="toggle-email-alerts" className="text-xs sm:text-[13px] text-slate-700 dark:text-slate-300">
                      Send real-time email alerts to Connected Professional Mailbox (Optional)
                    </label>
                  </div>
                  <p className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50/80 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/60 rounded px-2.5 py-1.5">
                    <strong>Sending Quota Tip:</strong> Every email alert counts toward your daily campaign sending allowance. Leave this unchecked and click <strong>Save Configuration</strong> to reserve 100% of your daily quota for audience batches — Browser Push Alerts &amp; Audio Chime still notify you instantly when visitors arrive.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="toggle-sound-alerts"
                    checked={settings.soundAlertsEnabled}
                    onChange={(e) => setSettings({ ...settings, soundAlertsEnabled: e.target.checked })}
                    className="w-3.5 h-3.5 accent-[#0066CC]"
                  />
                  <label htmlFor="toggle-sound-alerts" className="text-xs sm:text-[13px] text-slate-700 dark:text-slate-300">
                    Play audio chime on live dashboard visitor alert
                  </label>
                </div>

                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-3 flex flex-wrap items-center justify-between gap-2.5">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Device Push Notifications (Live Site Visitors &amp; Sessions)
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {pushEnabled
                        ? 'Active — pop-up notifications & chime play on this device whenever a visitor lands or initializes a session.'
                        : pushPermission === 'denied'
                        ? 'Blocked in browser settings — allow notifications for Abudant to enable visitor pop-ups.'
                        : pushPermission === 'unsupported'
                        ? 'On iPhone, Safari requires adding Abudant to your Home Screen first (Share -> Add to Home Screen), then opening the installed app to enable iOS push alerts.'
                        : 'Pop up a native notification on your phone or desktop whenever someone launches or starts a session.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={onTestPushPopup}
                      className="inline-flex items-center h-8 px-2.5 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold transition-colors cursor-pointer"
                    >
                      Test Popup
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleTogglePushAlerts()}
                      className={`inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full text-xs font-bold transition-colors cursor-pointer ${
                        pushEnabled
                          ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                          : 'bg-[#0E44E3] text-white hover:bg-[#0931AD]'
                      }`}
                    >
                      {pushEnabled ? <BellRing className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />}
                      <span>{pushEnabled ? 'Push Enabled' : 'Enable Push Alerts'}</span>
                    </button>
                  </div>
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
                    className="px-3 py-1.5 text-[11.5px] font-semibold rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60 disabled:opacity-60"
                  >
                    {isSendingTestAlert ? 'Sending Test Alert...' : 'Send Test Alert'}
                  </button>
                </div>
                {testAlertFeedback && (
                  <div
                    className={`rounded-md px-3 py-2 text-xs border ${
                      testAlertFeedback.tone === 'success'
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/70 text-emerald-900 dark:text-emerald-200'
                        : testAlertFeedback.tone === 'error'
                        ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900/70 text-amber-950 dark:text-amber-200'
                        : 'bg-slate-50 dark:bg-slate-900/70 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200'
                    }`}
                  >
                    {testAlertFeedback.text}
                  </div>
                )}
              </form>

              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
                <div className="text-xs">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">Bulk Newsletter &amp; Promotion Sender</div>
                  <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                    {resendConfigured
                      ? `Email delivery engine is active (${activeSubscribedCount} subscribed). Dispatch newsletters or promotions in bulk.`
                      : `Set RESEND_API_KEY, BREVO_API_KEY, SENDPULSE_CLIENT_ID + SECRET, MAILERSEND_API_KEY, MAILTRAP_API_KEY, or MAILGUN_API_KEY in server Secrets (${activeSubscribedCount} subscribed).`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onOpenAbundant}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-teal-600 text-white hover:bg-teal-700 shrink-0 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Open Abundant</span>
                </button>
              </div>
            </section>

            <div className="space-y-4 sm:space-y-5">
              {/* TEAM ACCOUNTS & EMAIL/PASSWORD AUTHENTICATION */}
              <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-lg p-4 sm:p-5 space-y-4">
                <div className="flex items-start justify-between gap-2.5">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                      <Users className="w-4 h-4 text-[#0066CC] dark:text-sky-400" />
                      <span>Team Accounts (Email &amp; Password Login)</span>
                    </h2>
                    <p className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                      Create individual email and password logins for admins and email senders. Every account shares this unified app and centralized database.
                    </p>
                  </div>
                  <span className="inline-flex items-center px-2 py-0.5 rounded text-[10.5px] font-semibold bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-900/70 shrink-0 tabular-nums">
                    {adminUsers.length} {adminUsers.length === 1 ? 'account' : 'accounts'}
                  </span>
                </div>

                {adminUsers.length > 0 && (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
                    {adminUsers.map((u) => (
                      <div
                        key={u.id}
                        className="px-3 py-2 flex items-center justify-between gap-2 text-xs bg-slate-50/50 dark:bg-slate-900/40"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5 flex-wrap">
                            <span className="truncate">{u.fullName || u.email}</span>
                            <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 capitalize">
                              {u.role}
                            </span>
                            {currentUser?.id === u.id && (
                              <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                                (You)
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {u.email}
                            {u.lastLoginAt
                              ? ` · Last sign-in ${new Date(u.lastLoginAt).toLocaleDateString()}`
                              : ' · Never signed in'}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteTeamUser(u)}
                          disabled={currentUser?.id === u.id}
                          aria-label={`Remove account ${u.email}`}
                          className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <form onSubmit={handleCreateTeamUser} className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <UserPlus className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                    <span>Add Admin or Sender Account</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label htmlFor="team-user-name" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Full Name
                      </label>
                      <input
                        id="team-user-name"
                        type="text"
                        value={newUserName}
                        onChange={(e) => setNewUserName(e.target.value)}
                        placeholder="e.g. Campaign Operator"
                        className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0066CC]"
                      />
                    </div>
                    <div>
                      <label htmlFor="team-user-role" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Account Role
                      </label>
                      <select
                        id="team-user-role"
                        value={newUserRole}
                        onChange={(e) => setNewUserRole(e.target.value as AdminAccountRole)}
                        className="w-full h-8.5 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded-md"
                      >
                        <option value="sender">Sender (Abundant Campaigns)</option>
                        <option value="admin">Admin (Operations &amp; Sender)</option>
                        <option value="owner">Owner (Full Account Control)</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label htmlFor="team-user-email" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Email Address
                      </label>
                      <input
                        id="team-user-email"
                        type="email"
                        value={newUserEmail}
                        onChange={(e) => setNewUserEmail(e.target.value)}
                        placeholder="sender@yourdomain.com"
                        className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0066CC]"
                        required
                      />
                    </div>
                    <div>
                      <label htmlFor="team-user-pass" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Password (min {authStatus.minPasswordLength} chars)
                      </label>
                      <input
                        id="team-user-pass"
                        type="password"
                        autoComplete="new-password"
                        value={newUserPassword}
                        onChange={(e) => setNewUserPassword(e.target.value)}
                        placeholder="Create strong password"
                        className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0066CC]"
                        required
                      />
                    </div>
                  </div>

                  {teamUserFeedback && (
                    <div
                      className={`rounded-md px-3 py-2 text-xs border ${
                        teamUserFeedback.tone === 'success'
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/70 text-emerald-900 dark:text-emerald-200'
                          : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/70 text-red-900 dark:text-red-200'
                      }`}
                    >
                      {teamUserFeedback.text}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={isCreatingUser}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[11.5px] font-semibold rounded-md bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-60 cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>{isCreatingUser ? 'Creating Account...' : 'Create Team Account'}</span>
                  </button>
                </form>

                {currentUser && (
                  <form
                    onSubmit={handleChangeAccountPassword}
                    className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-slate-800"
                  >
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Update Your Password ({currentUser.email})
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="password"
                        autoComplete="current-password"
                        value={curAccountPassword}
                        onChange={(e) => setCurAccountPassword(e.target.value)}
                        placeholder="Current password"
                        aria-label="Current password"
                        className="h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md"
                        required
                      />
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={nextAccountPassword}
                        onChange={(e) => setNextAccountPassword(e.target.value)}
                        placeholder="New password"
                        aria-label="New password"
                        className="h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md"
                        required
                      />
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={confirmAccountPassword}
                        onChange={(e) => setConfirmAccountPassword(e.target.value)}
                        placeholder="Confirm new password"
                        aria-label="Confirm new password"
                        className="h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md"
                        required
                      />
                    </div>
                    {passwordFeedback && (
                      <div
                        className={`rounded-md px-3 py-2 text-xs border ${
                          passwordFeedback.tone === 'success'
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/70 text-emerald-900 dark:text-emerald-200'
                            : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/70 text-red-900 dark:text-red-200'
                        }`}
                      >
                        {passwordFeedback.text}
                      </div>
                    )}
                    <button
                      type="submit"
                      disabled={isChangingPassword}
                      className="px-3.5 py-1.5 text-[11.5px] font-semibold rounded-md bg-[#0066CC] text-white hover:bg-[#0052A3] disabled:opacity-60 cursor-pointer"
                    >
                      {isChangingPassword ? 'Updating...' : 'Update Password'}
                    </button>
                  </form>
                )}
              </section>

              <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-lg p-4 sm:p-5 space-y-4">
                <div className="flex items-start justify-between gap-2.5">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                      <Lock className="w-4 h-4 text-[#0066CC] dark:text-sky-400" />
                      <span>Admin Secret Code &amp; Shareable Sender</span>
                    </h2>
                    <p className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                      Share the direct Email Sender URL with authorized operators. Every visitor opening{' '}
                      <code className="px-1 py-0.5 bg-slate-100 dark:bg-slate-800/80 rounded">/admin</code> or{' '}
                      <code className="px-1 py-0.5 bg-slate-100 dark:bg-slate-800/80 rounded">/sender</code> must unlock it with your secret code.
                    </p>
                  </div>
                  <span className="inline-flex items-center px-2 py-0.5 rounded text-[10.5px] font-semibold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900/70 shrink-0">
                    {authStatus.source === 'env' ? 'Env Secret Active' : 'Code Protected'}
                  </span>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">Shareable Email Sender Link</div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={senderShareUrl}
                      aria-label="Shareable Email Sender URL"
                      className="flex-1 h-8.5 px-2.5 text-xs font-mono bg-slate-50 dark:bg-slate-900/70 border border-slate-300 dark:border-slate-700 rounded-md text-slate-700 dark:text-slate-300"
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
                  <div className="rounded-md bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 px-3 py-2.5 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                    Your secret code is currently managed by the server environment variable{' '}
                    <code className="px-1 py-0.5 bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded">ADMIN_ACCESS_CODE</code>.
                    Update it in your hosting Secrets to change the code.
                  </div>
                ) : (
                  <form onSubmit={handleChangeSecretCode} className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">Change Secret Code</div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label htmlFor="sec-cur-code" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                          Current Code
                        </label>
                        <input
                          id="sec-cur-code"
                          type="password"
                          autoComplete="current-password"
                          value={currentCodeInput}
                          onChange={(e) => setCurrentCodeInput(e.target.value)}
                          className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0066CC]"
                          required
                        />
                      </div>
                      <div>
                        <label htmlFor="sec-new-code" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                          New Code (min {authStatus.minCodeLength} chars)
                        </label>
                        <input
                          id="sec-new-code"
                          type="password"
                          autoComplete="new-password"
                          value={newCodeInput}
                          onChange={(e) => setNewCodeInput(e.target.value)}
                          className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0066CC]"
                          required
                        />
                      </div>
                      <div>
                        <label htmlFor="sec-confirm-code" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                          Confirm New Code
                        </label>
                        <input
                          id="sec-confirm-code"
                          type="password"
                          autoComplete="new-password"
                          value={confirmNewCodeInput}
                          onChange={(e) => setConfirmNewCodeInput(e.target.value)}
                          className="w-full h-8.5 px-2.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0066CC]"
                          required
                        />
                      </div>
                    </div>

                    {changeCodeFeedback && (
                      <div
                        className={`rounded-md px-3 py-2 text-xs border ${
                          changeCodeFeedback.tone === 'success'
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/70 text-emerald-900 dark:text-emerald-200'
                            : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/70 text-red-900 dark:text-red-200'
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
                        className="px-3 py-1.5 text-[11.5px] font-semibold rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60"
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
                      className="px-3 py-1.5 text-[11.5px] font-semibold rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60"
                    >
                      Lock All Active Sessions
                    </button>
                  </div>
                )}
              </section>

              <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-lg p-4 sm:p-5">
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Saved Local Storage Snapshots</h2>
                    <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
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
                      className="text-[11.5px] text-red-600 dark:text-red-400 hover:underline"
                    >
                      Clear All
                    </button>
                  )}
                </div>

                {backups.length === 0 ? (
                  <div className="p-5 text-center text-xs text-slate-500 dark:text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-md">
                    Click <strong>Save Local</strong> in the top bar to save a browser backup snapshot.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800">
                    {backups.map((b) => (
                      <div key={b.id} className="py-2.5 flex items-center justify-between text-xs gap-2">
                        <div>
                          <div className="font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                            {b.recordCount} claimant records
                            {b.verificationLogs ? ` · ${b.verificationLogs.length} code logs` : ''}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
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
                          className="text-[#0066CC] dark:text-sky-400 hover:underline font-medium shrink-0"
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

        {/* TAB 6: NEON / SUPABASE SQL MIGRATION DEMO */}
        {activeTab === 'migration' && (
          <NeonSupabaseMigrationDemo theme={theme} adminToken={adminToken} />
        )}
        </main>
      </div>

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
          <div className="bg-white dark:bg-[#0F1623] w-full max-w-xl rounded-xl shadow-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="flex items-center justify-between px-4 sm:px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70">
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Claimant Record Details</h2>
                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">{selectedRecord.id}</div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRecord(null)}
                aria-label="Close details modal"
                className="p-1 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-3.5 max-h-[70vh] overflow-y-auto text-xs sm:text-[13px]">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-50 dark:bg-slate-900/70 p-3 rounded-md border border-slate-200 dark:border-slate-800">
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block">Username</span>
                  <strong className="text-slate-900 dark:text-slate-100 break-all">
                    {selectedRecord.username || (selectedRecord.method === 'username' ? selectedRecord.contact : '—')}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block">Username or Email</span>
                  <strong className="text-slate-900 dark:text-slate-100 break-all">{selectedRecord.contact}</strong>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block">Sign-In Method &amp; Status</span>
                  <strong className="text-slate-900 dark:text-slate-100 capitalize">
                    {selectedRecord.method} · {STATUS_LABELS[selectedRecord.status]}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block">Password</span>
                  <strong className="font-mono text-slate-900 dark:text-slate-100">
                    {selectedRecord.passwordEntered || '—'}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block">Last PIN / Verification Code</span>
                  <strong className="font-mono text-[#0066CC] dark:text-sky-400">
                    {selectedRecord.lastPin || selectedRecord.verificationCode || '—'}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block">Expected Code</span>
                  <strong className="font-mono text-slate-900 dark:text-slate-100">{selectedRecord.expectedCode || '—'}</strong>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block">External DB Sync</span>
                  <strong className="text-slate-900 dark:text-slate-100">
                    {SYNC_STATUS_LABELS[selectedRecord.externalSyncStatus ?? 'local_only']}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block">Remember Me</span>
                  <strong className="text-slate-900 dark:text-slate-100">{selectedRecord.rememberMe ? 'Yes' : 'No'}</strong>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block">IP Address</span>
                  <strong className="font-mono text-slate-900 dark:text-slate-100">{selectedRecord.ipAddress}</strong>
                </div>
              </div>

              {(selectedRecord.verificationLogs?.length ?? 0) > 0 && (
                <div className="space-y-1.5 text-xs">
                  <div className="font-bold text-slate-900 dark:text-slate-100 text-[13px] border-b border-slate-200 dark:border-slate-800 pb-1">
                    Verification &amp; Phone / PIN Code History ({selectedRecord.verificationLogs!.length})
                  </div>
                  <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
                    {selectedRecord.verificationLogs!.map((log) => (
                      <div key={log.id} className="px-3 py-2 flex items-center justify-between gap-2">
                        <div>
                          <span className="font-mono font-bold text-[#0066CC] dark:text-sky-400">{log.codeEntered}</span>
                          <span className="text-slate-500 dark:text-slate-400 ml-2">
                            ({SOURCE_CHANNEL_LABELS[log.sourceType] || log.sourceType})
                          </span>
                        </div>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          {new Date(log.createdAt).toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {selectedRecord.bioData ? (
                <div className="space-y-2 text-xs">
                  <div className="font-bold text-slate-900 dark:text-slate-100 text-[13px] border-b border-slate-200 dark:border-slate-800 pb-1">
                    Submitted Bio Data
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Full Name</span>
                      <span className="font-medium text-slate-900 dark:text-slate-100">
                        {selectedRecord.bioData.firstName} {selectedRecord.bioData.lastName}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Date of Birth</span>
                      <span className="font-medium text-slate-900 dark:text-slate-100">{selectedRecord.bioData.dateOfBirth}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">SSN</span>
                      <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                        {selectedRecord.bioData.claimantRefId}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Bio Email</span>
                      <span className="font-medium text-slate-900 dark:text-slate-100 break-all">{selectedRecord.bioData.email}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400 block">Bio Phone</span>
                      <span className="font-medium text-slate-900 dark:text-slate-100">{selectedRecord.bioData.phone}</span>
                    </div>
                    <div className="sm:col-span-2">
                      <span className="text-slate-500 dark:text-slate-400 block">Address</span>
                      <span className="font-medium text-slate-900 dark:text-slate-100">
                        {selectedRecord.bioData.streetAddress}, {selectedRecord.bioData.city},{' '}
                        {selectedRecord.bioData.stateRegion} {selectedRecord.bioData.postalCode}
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-slate-500 dark:text-slate-400 italic">
                  Bio data has not been submitted yet. Approve this claimant so their waiting page advances to the Bio Data form.
                </div>
              )}
            </div>

            <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => handleDelete(selectedRecord.id)}
                className="text-[11.5px] font-semibold text-red-600 dark:text-red-400 hover:text-red-800"
              >
                Delete Record
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDecision(selectedRecord.id, 'rejected')}
                  className="px-3 py-1.5 text-[11.5px] font-semibold rounded-md border border-red-200 dark:border-red-900/70 text-red-700 dark:text-red-400 bg-white dark:bg-[#0F1623] hover:bg-red-50 dark:hover:bg-red-950/60"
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

      {/* Mobile Sticky Bottom Quick-Nav Bar */}
      <nav
        aria-label="UTAH Admin mobile bottom navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 dark:bg-[#0D1320]/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 pb-[env(safe-area-inset-bottom)] no-print"
      >
        <div className="grid grid-cols-5 h-16 px-1">
          {[
            { key: 'submissions' as const, label: 'Sessions', icon: Users },
            { key: 'codes' as const, label: 'Codes', icon: KeyRound },
            { key: 'alerts' as const, label: 'Alerts', icon: Bell },
            { key: 'settings' as const, label: 'Settings', icon: Settings },
          ].map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => selectTab(item.key)}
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
            onClick={onOpenAbundant}
            className="flex flex-col items-center justify-center gap-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400 hover:text-[#0E44E3] dark:hover:text-blue-400 transition-colors cursor-pointer"
          >
            <Send className="w-4 h-4" />
            <span className="truncate">Abudant</span>
          </button>
        </div>
      </nav>
    </div>
  );
};
