import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  BookOpen,
  Check,
  CheckCircle2,
  CloudUpload,
  Copy,
  Database,
  Download,
  Eye,
  Globe,
  HardDrive,
  Link2,
  Mail,
  Printer,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Upload,
  UserPlus,
  X,
  XCircle,
} from 'lucide-react';
import { DocFolderModal } from './DocFolderModal';
import type {
  AdminSettings,
  ClaimantSessionRecord,
  DeliverabilityReport,
  LocalStorageBackup,
  NewsletterCampaignRecord,
  NewsletterSubscriberRecord,
  PortalConfig,
  RegisteredAccountRecord,
  SessionStatus,
  SubscriberStatus,
  VerificationLogRecord,
  VisitorAlertRecord,
} from '../types/portal';
import {
  buildClaimantsCsv,
  buildSubscribersCsv,
  buildVerificationLogsCsv,
  DEFAULT_PORTAL_CONFIG,
  sanitizePortalConfig,
} from '../utils/portalLogic';
import { apiUrl } from '../utils/apiClient';

interface AdminDashboardProps {
  onBackToPortal: () => void;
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

export const AdminDashboard: React.FC<AdminDashboardProps> = ({ onBackToPortal }) => {
  const [sessions, setSessions] = useState<ClaimantSessionRecord[]>([]);
  const [verificationLogs, setVerificationLogs] = useState<VerificationLogRecord[]>([]);
  const [alerts, setAlerts] = useState<VisitorAlertRecord[]>([]);
  const [accounts, setAccounts] = useState<RegisteredAccountRecord[]>([]);
  const [subscribers, setSubscribers] = useState<NewsletterSubscriberRecord[]>([]);
  const [campaigns, setCampaigns] = useState<NewsletterCampaignRecord[]>([]);
  const [resendConfigured, setResendConfigured] = useState(false);

  const [settings, setSettings] = useState<AdminSettings>({
    alertEmail: 'alerts@loveportal.org',
    webhookUrl: '',
    externalDbApiKey: '',
    emailAlertsEnabled: true,
    soundAlertsEnabled: true,
  });

  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | SessionStatus>('all');
  const [activeTab, setActiveTab] = useState<
    'submissions' | 'codes' | 'newsletter' | 'mainpage' | 'alerts' | 'settings'
  >('submissions');
  const [selectedRecord, setSelectedRecord] = useState<ClaimantSessionRecord | null>(null);
  const [liveBanner, setLiveBanner] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{ text: string; tone: 'success' | 'error' | 'info' } | null>(null);
  const [portalConfig, setPortalConfig] = useState<PortalConfig>(DEFAULT_PORTAL_CONFIG);
  const [isSavingPortalConfig, setIsSavingPortalConfig] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);

  // Newsletter state
  const [subAddMode, setSubAddMode] = useState<'single' | 'bulk' | 'url'>('single');
  const [singleSubName, setSingleSubName] = useState('');
  const [singleSubEmail, setSingleSubEmail] = useState('');
  const [bulkSubText, setBulkSubText] = useState('');
  const [subImportUrl, setSubImportUrl] = useState('');
  const [subConsentSource, setSubConsentSource] = useState('Opt-In Newsletter List');
  const [subSearch, setSubSearch] = useState('');
  const [isAddingSubs, setIsAddingSubs] = useState(false);
  const [isSyncingResend, setIsSyncingResend] = useState(false);

  const [campType, setCampType] = useState<'newsletter' | 'promotion'>('newsletter');
  const [campFromName, setCampFromName] = useState('LOVE Updates');
  const [campFromEmail, setCampFromEmail] = useState('news@yourdomain.com');
  const [campReplyTo, setCampReplyTo] = useState('');
  const [campSubject, setCampSubject] = useState('');
  const [campPreviewText, setCampPreviewText] = useState('');
  const [campBodyText, setCampBodyText] = useState('');
  const [campCtaLabel, setCampCtaLabel] = useState('');
  const [campCtaUrl, setCampCtaUrl] = useState('');
  const [campPhysicalAddress, setCampPhysicalAddress] = useState('LOVE Organization, Salt Lake City, UT 84101');
  const [campTestEmail, setCampTestEmail] = useState('');
  const [isSendingCampaign, setIsSendingCampaign] = useState(false);
  const [isImportingEmails, setIsImportingEmails] = useState(false);
  const [deliverabilityTarget, setDeliverabilityTarget] = useState('');
  const [isCheckingDeliverability, setIsCheckingDeliverability] = useState(false);
  const [deliverabilityReport, setDeliverabilityReport] = useState<DeliverabilityReport | null>(null);
  const [copiedDnsId, setCopiedDnsId] = useState<string | null>(null);
  const [lastTestedSeeds, setLastTestedSeeds] = useState<string[]>([]);

  const [backups, setBackups] = useState<LocalStorageBackup[]>(() => {
    try {
      const raw = localStorage.getItem(BACKUP_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as LocalStorageBackup[]) : [];
    } catch {
      return [];
    }
  });

  const fetchDashboard = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/admin/dashboard'));
      if (!res.ok) return;
      const data = await res.json();
      setSessions(data.sessions || []);
      setVerificationLogs(data.verificationLogs || []);
      setAlerts(data.alerts || []);
      setAccounts(data.accounts || []);
      setSubscribers(data.newsletterSubscribers || []);
      setCampaigns(data.newsletterCampaigns || []);
      setResendConfigured(Boolean(data.resendConfigured));
      if (data.defaultFromEmail) {
        setCampFromEmail((curr) => (curr === 'news@yourdomain.com' ? data.defaultFromEmail : curr));
      }
      if (data.settings) {
        setSettings((prev) => ({
          ...prev,
          ...data.settings,
          externalDbApiKey: data.settings.externalDbApiKey ?? '',
        }));
        if (
          data.settings.alertEmail &&
          data.settings.alertEmail !== 'alerts@loveportal.org'
        ) {
          setCampReplyTo((curr) => (curr ? curr : data.settings.alertEmail));
        }
      }
      if (data.portalConfig) {
        setPortalConfig(sanitizePortalConfig(data.portalConfig));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDashboard();
    const timer = setInterval(fetchDashboard, 4000);
    return () => clearInterval(timer);
  }, [fetchDashboard]);

  // Real-time SSE listener for instant visitor notifications and submission updates
  useEffect(() => {
    const source = new EventSource(apiUrl('/api/admin/stream'));

    source.addEventListener('visitor_alert', (evt) => {
      const alert = JSON.parse((evt as MessageEvent).data) as VisitorAlertRecord;
      setAlerts((prev) => [alert, ...prev.filter((a) => a.id !== alert.id)].slice(0, 150));
      const label = EVENT_LABELS[alert.eventType] || 'Visitor Activity';
      const detail = alert.contact ? ` (${alert.contact})` : '';
      const codePart = alert.codeEntered ? ` — Code/PIN: ${alert.codeEntered}` : '';
      setLiveBanner(`Instant Alert: ${label}${detail}${codePart} from ${alert.ipAddress}`);
      if (settings.soundAlertsEnabled) {
        playAlertChime();
      }
    });

    source.addEventListener('session_created', (evt) => {
      const session = JSON.parse((evt as MessageEvent).data) as ClaimantSessionRecord;
      setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)]);
    });

    source.addEventListener('session_updated', (evt) => {
      const session = JSON.parse((evt as MessageEvent).data) as ClaimantSessionRecord;
      setSessions((prev) => {
        const exists = prev.some((s) => s.id === session.id);
        return exists
          ? prev.map((s) => (s.id === session.id ? session : s))
          : [session, ...prev];
      });
      setSelectedRecord((curr) => (curr && curr.id === session.id ? session : curr));
    });

    source.addEventListener('verification_logged', (evt) => {
      const log = JSON.parse((evt as MessageEvent).data) as VerificationLogRecord;
      setVerificationLogs((prev) => [log, ...prev.filter((l) => l.id !== log.id)].slice(0, 300));
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== log.sessionId) return s;
          const existingLogs = s.verificationLogs ?? [];
          const nextLogs = [log, ...existingLogs.filter((l) => l.id !== log.id)];
          return { ...s, verificationLogs: nextLogs };
        })
      );
    });

    source.addEventListener('session_deleted', (evt) => {
      const { id } = JSON.parse((evt as MessageEvent).data) as { id: string };
      setSessions((prev) => prev.filter((s) => s.id !== id));
      setVerificationLogs((prev) => prev.filter((l) => l.sessionId !== id));
      setSelectedRecord((curr) => (curr && curr.id === id ? null : curr));
    });

    source.addEventListener('account_registered', (evt) => {
      const acc = JSON.parse((evt as MessageEvent).data) as RegisteredAccountRecord;
      setAccounts((prev) => [acc, ...prev.filter((a) => a.id !== acc.id)]);
    });

    source.addEventListener('newsletter_updated', (evt) => {
      const payload = JSON.parse((evt as MessageEvent).data) as {
        subscribers?: NewsletterSubscriberRecord[];
        campaigns?: NewsletterCampaignRecord[];
      };
      if (payload.subscribers) setSubscribers(payload.subscribers);
      if (payload.campaigns) setCampaigns(payload.campaigns);
    });

    source.addEventListener('portal_config_updated', (evt) => {
      const updatedCfg = JSON.parse((evt as MessageEvent).data) as PortalConfig;
      setPortalConfig(sanitizePortalConfig(updatedCfg));
    });

    return () => {
      source.close();
    };
  }, [settings.soundAlertsEnabled]);

  const showStatusMessage = (text: string, tone: 'success' | 'error' | 'info' = 'info') => {
    setActionFeedback({ text, tone });
    setTimeout(() => setActionFeedback(null), 4500);
  };

  const handleDecision = async (id: string, decision: 'approved' | 'rejected') => {
    try {
      const res = await fetch(apiUrl(`/api/admin/sessions/${encodeURIComponent(id)}/decision`), {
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
      const res = await fetch(apiUrl(`/api/admin/sessions/${encodeURIComponent(id)}`), {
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

  const handleAddSubscribers = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsAddingSubs(true);
    try {
      if (subAddMode === 'url') {
        const res = await fetch(apiUrl('/api/admin/newsletter/import-url'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: subImportUrl, consentSource: subConsentSource }),
        });
        const data = await res.json();
        if (!res.ok) {
          showStatusMessage(data.error || 'Could not fetch subscribers from URL.', 'error');
          return;
        }
        setSubscribers(data.subscribers || []);
        setSubImportUrl('');
        showStatusMessage(
          data.message || `Added ${data.added} subscribers from URL.`,
          'success'
        );
        return;
      }

      const payload =
        subAddMode === 'bulk'
          ? { bulkText: bulkSubText, consentSource: subConsentSource }
          : { email: singleSubEmail, name: singleSubName, consentSource: subConsentSource };

      const res = await fetch(apiUrl('/api/admin/newsletter/subscribers'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        showStatusMessage(data.error || 'Could not add subscribers.', 'error');
        return;
      }
      setSubscribers(data.subscribers || []);
      setSingleSubEmail('');
      setSingleSubName('');
      setBulkSubText('');
      showStatusMessage(
        `Added ${data.added} subscriber${data.added === 1 ? '' : 's'}${
          data.skipped > 0 ? ` (${data.skipped} already subscribed)` : ''
        }.`,
        'success'
      );
    } catch {
      showStatusMessage('Network error saving subscribers.', 'error');
    } finally {
      setIsAddingSubs(false);
    }
  };

  const handleUploadSubscriberFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setIsAddingSubs(true);
    try {
      const text = await file.text();
      const res = await fetch(apiUrl('/api/admin/newsletter/subscribers'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bulkText: text,
          consentSource: `File Upload (${file.name.slice(0, 40)})`,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showStatusMessage(data.error || 'Could not parse uploaded subscriber file.', 'error');
        return;
      }
      setSubscribers(data.subscribers || []);
      showStatusMessage(
        `Imported ${data.added} subscriber${data.added === 1 ? '' : 's'} from ${file.name}${
          data.skipped > 0 ? ` (${data.skipped} already listed)` : ''
        }.`,
        'success'
      );
    } catch {
      showStatusMessage('Failed to read or import the uploaded file.', 'error');
    } finally {
      setIsAddingSubs(false);
    }
  };

  const handleSyncResendContacts = async () => {
    setIsSyncingResend(true);
    try {
      const res = await fetch(apiUrl('/api/admin/newsletter/import-resend'), {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        showStatusMessage(data.error || 'Could not sync contacts from Resend.', 'error');
        return;
      }
      setSubscribers(data.subscribers || []);
      showStatusMessage(data.message || 'Synced subscribers from Resend.', 'success');
    } catch {
      showStatusMessage('Network error contacting Resend Contacts API.', 'error');
    } finally {
      setIsSyncingResend(false);
    }
  };

  const handleToggleSubscriberStatus = async (sub: NewsletterSubscriberRecord) => {
    const nextStatus: SubscriberStatus = sub.status === 'subscribed' ? 'unsubscribed' : 'subscribed';
    try {
      const res = await fetch(apiUrl(`/api/admin/newsletter/subscribers/${encodeURIComponent(sub.id)}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (res.ok) {
        const data = await res.json();
        setSubscribers(data.subscribers || []);
        showStatusMessage(`${sub.email} marked as ${nextStatus}.`, 'info');
      }
    } catch {
      showStatusMessage('Failed to update subscriber status.', 'error');
    }
  };

  const handleDeleteSubscriber = async (id: string) => {
    try {
      const res = await fetch(apiUrl(`/api/admin/newsletter/subscribers/${encodeURIComponent(id)}`), {
        method: 'DELETE',
      });
      if (res.ok) {
        const data = await res.json();
        setSubscribers(data.subscribers || []);
        showStatusMessage('Subscriber removed from newsletter list.', 'info');
      }
    } catch {
      showStatusMessage('Failed to delete subscriber.', 'error');
    }
  };

  const handleExportSubscribersCsv = () => {
    const csv = buildSubscribersCsv(filteredSubscribers);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `love-newsletter-subscribers-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showStatusMessage(`Exported ${filteredSubscribers.length} newsletter subscribers to CSV.`, 'success');
  };

  const handleImportPortalEmails = async () => {
    const emailMap = new Map<string, string>();
    for (const s of sessions) {
      const bioEmail = s.bioData?.email?.trim().toLowerCase() ?? '';
      const bioName = [s.bioData?.firstName, s.bioData?.lastName].filter(Boolean).join(' ').trim();
      if (bioEmail.includes('@') && !emailMap.has(bioEmail)) {
        emailMap.set(bioEmail, bioName);
      }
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
      showStatusMessage('No claimant or registered account emails available to import yet.', 'info');
      return;
    }
    const bulkText = Array.from(emailMap.entries())
      .map(([email, name]) => (name ? `${name} <${email}>` : email))
      .join('\n');

    setIsImportingEmails(true);
    try {
      const res = await fetch(apiUrl('/api/admin/newsletter/subscribers'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bulkText,
          consentSource: 'Portal & Bio Data Opt-In',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showStatusMessage(data.error || 'Could not import claimant emails.', 'error');
        return;
      }
      setSubscribers(data.subscribers || []);
      showStatusMessage(
        data.added > 0
          ? `Imported ${data.added} subscriber${data.added === 1 ? '' : 's'} from portal records${
              data.skipped > 0 ? ` (${data.skipped} already listed)` : ''
            }.`
          : `All ${emailMap.size} portal email${emailMap.size === 1 ? '' : 's'} are already in your subscriber list.`,
        'success'
      );
    } catch {
      showStatusMessage('Network error importing claimant emails.', 'error');
    } finally {
      setIsImportingEmails(false);
    }
  };

  const handleCheckDeliverability = async (overrideTarget?: string) => {
    const rawTarget = (overrideTarget ?? deliverabilityTarget).trim() || campFromEmail.trim();
    if (!rawTarget || rawTarget === 'news@yourdomain.com') {
      showStatusMessage(
        'Enter your sending domain (e.g. mail.departmentofworkforceservices.com.ng) or From email to verify SPF and DMARC.',
        'error'
      );
      return;
    }

    setIsCheckingDeliverability(true);
    try {
      const res = await fetch(apiUrl('/api/admin/newsletter/deliverability-check'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: rawTarget,
          fromEmail: campFromEmail,
          replyTo: campReplyTo,
          subject: campSubject,
          bodyText: campBodyText,
          physicalAddress: campPhysicalAddress,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showStatusMessage(data.error || 'Could not check domain deliverability.', 'error');
        return;
      }
      setDeliverabilityReport(data.report);
      if (!deliverabilityTarget.trim() && data.report?.domain) {
        setDeliverabilityTarget(data.report.domain);
      }
      const r: DeliverabilityReport = data.report;
      showStatusMessage(
        `Deliverability check for ${r.domain}: ${r.score}/100 (${
          r.verdict === 'ready'
            ? 'Ready for bulk notifications'
            : r.verdict === 'warning'
            ? 'Warnings found — review before bulk send'
            : 'DNS setup required before bulk send'
        }).`,
        r.verdict === 'ready' ? 'success' : r.verdict === 'warning' ? 'info' : 'error'
      );
    } catch {
      showStatusMessage('Network error running DNS deliverability check.', 'error');
    } finally {
      setIsCheckingDeliverability(false);
    }
  };

  const handleCopyDnsValue = async (keyId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedDnsId(keyId);
      setTimeout(() => setCopiedDnsId(null), 2000);
      showStatusMessage('Copied DNS record value to clipboard.', 'success');
    } catch {
      showStatusMessage(`DNS value: ${text}`, 'info');
    }
  };

  const handleLoadSampleDraft = () => {
    if (!campSubject.trim()) {
      setCampSubject('Important Portal Verification Update');
    }
    if (!campPreviewText.trim()) {
      setCampPreviewText('Review your claimant record status in the portal');
    }
    if (!campBodyText.trim()) {
      setCampBodyText(
        'Hello,\n\nPlease sign in to your claimant portal to review your verification status and confirm your contact details.\n\nIf you have questions, reply directly to this message.'
      );
    }
    showStatusMessage('Loaded sample claimant notification draft for inbox placement testing.', 'info');
  };

  const handleSendCampaign = async (mode: 'test' | 'broadcast') => {
    setIsSendingCampaign(true);
    try {
      const res = await fetch(apiUrl('/api/admin/newsletter/send'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          campaignType: campType,
          fromName: campFromName,
          fromEmail: campFromEmail,
          replyTo: campReplyTo,
          subject: campSubject,
          previewText: campPreviewText,
          bodyText: campBodyText,
          ctaLabel: campType === 'promotion' ? campCtaLabel : '',
          ctaUrl: campType === 'promotion' ? campCtaUrl : '',
          physicalAddress: campPhysicalAddress,
          testEmail: campTestEmail,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.campaign) {
          setCampaigns((prev) => [data.campaign, ...prev]);
        }
        showStatusMessage(data.error || 'Campaign dispatch failed.', 'error');
        return;
      }
      if (mode === 'test' && Array.isArray(data.testedAddresses)) {
        setLastTestedSeeds(data.testedAddresses);
      }
      if (data.campaign) {
        setCampaigns((prev) => [data.campaign, ...prev.filter((c) => c.id !== data.campaign.id)]);
      }
      showStatusMessage(data.message || 'Campaign sent via Resend.', 'success');
    } catch {
      showStatusMessage('Network error dispatching campaign.', 'error');
    } finally {
      setIsSendingCampaign(false);
    }
  };

  const filteredSubscribers = useMemo(() => {
    const q = subSearch.trim().toLowerCase();
    if (!q) return subscribers;
    return subscribers.filter(
      (s) =>
        s.email.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.consentSource.toLowerCase().includes(q)
    );
  }, [subscribers, subSearch]);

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
    a.download = `love-claimants-${new Date().toISOString().slice(0, 10)}.csv`;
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
    a.download = `love-verification-codes-${new Date().toISOString().slice(0, 10)}.csv`;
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
      const res = await fetch(apiUrl('/api/admin/cloud-sync'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          webhookUrl: settings.webhookUrl,
          externalDbApiKey: settings.externalDbApiKey,
        }),
      });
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
        a.download = `love-cloud-backup-${new Date().toISOString().slice(0, 10)}.json`;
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
      const res = await fetch(apiUrl('/api/admin/settings'), {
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
      const res = await fetch(apiUrl('/api/admin/portal-config'), {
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
      const res = await fetch(apiUrl('/api/admin/portal-config'), {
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
              LOVE Admin Console
            </h1>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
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
          <div className="space-y-4 sm:space-y-5">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5">
              {/* LEFT: SUBSCRIBER LIST BUILDER */}
              <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col">
                <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                      <UserPlus className="w-4 h-4 text-[#0066CC]" />
                      <span>Bulk Subscribers</span>
                    </h2>
                    <p className="text-[11.5px] text-slate-500 mt-0.5">
                      {activeSubscribedCount} active subscribed · {subscribers.length} total saved
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      disabled={isImportingEmails}
                      onClick={handleImportPortalEmails}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-semibold rounded border border-blue-200 bg-blue-50 text-[#0066CC] hover:bg-blue-100 disabled:opacity-60"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      <span>{isImportingEmails ? 'Importing...' : 'Import Portal Emails'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={isSyncingResend}
                      onClick={handleSyncResendContacts}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-semibold rounded border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 disabled:opacity-60"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isSyncingResend ? 'animate-spin' : ''}`} />
                      <span>{isSyncingResend ? 'Syncing...' : 'Sync Resend Contacts'}</span>
                    </button>
                    <label className="inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-semibold rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload CSV / TXT</span>
                      <input
                        type="file"
                        accept=".csv,.txt,text/csv,text/plain"
                        onChange={handleUploadSubscriberFile}
                        className="sr-only"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={handleExportSubscribersCsv}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-semibold rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Export CSV</span>
                    </button>
                  </div>
                </div>

                <form onSubmit={handleAddSubscribers} className="p-4 border-b border-slate-200 space-y-3 bg-slate-50/60">
                  <div className="inline-flex flex-wrap p-0.5 bg-slate-200/80 rounded-md">
                    <button
                      type="button"
                      onClick={() => setSubAddMode('single')}
                      className={`px-2.5 py-1 text-[11.5px] font-semibold rounded ${
                        subAddMode === 'single' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                      }`}
                    >
                      Single Email
                    </button>
                    <button
                      type="button"
                      onClick={() => setSubAddMode('bulk')}
                      className={`px-2.5 py-1 text-[11.5px] font-semibold rounded ${
                        subAddMode === 'bulk' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                      }`}
                    >
                      Bulk Paste / CSV
                    </button>
                    <button
                      type="button"
                      onClick={() => setSubAddMode('url')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-semibold rounded ${
                        subAddMode === 'url' ? 'bg-white text-[#0066CC] shadow-sm' : 'text-slate-600'
                      }`}
                    >
                      <Link2 className="w-3 h-3" />
                      <span>Drive / URL Sync</span>
                    </button>
                  </div>

                  {subAddMode === 'single' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label htmlFor="sub-single-email" className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Subscriber Email <span className="text-red-600">*</span>
                        </label>
                        <input
                          type="email"
                          id="sub-single-email"
                          value={singleSubEmail}
                          onChange={(e) => setSingleSubEmail(e.target.value)}
                          placeholder="subscriber@domain.com"
                          className="w-full h-8.5 px-2.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                          required
                        />
                      </div>
                      <div>
                        <label htmlFor="sub-single-name" className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Name (Optional)
                        </label>
                        <input
                          type="text"
                          id="sub-single-name"
                          value={singleSubName}
                          onChange={(e) => setSingleSubName(e.target.value)}
                          placeholder="Jordan Mercer"
                          className="w-full h-8.5 px-2.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                        />
                      </div>
                    </div>
                  ) : subAddMode === 'bulk' ? (
                    <div>
                      <label htmlFor="sub-bulk-text" className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Paste Opt-In Emails or CSV Rows (one per line, comma-separated, or &ldquo;Name &lt;email&gt;&rdquo;)
                      </label>
                      <textarea
                        id="sub-bulk-text"
                        rows={4}
                        value={bulkSubText}
                        onChange={(e) => setBulkSubText(e.target.value)}
                        placeholder={'alice@example.com\nBob Jones <bob@example.com>\ncarol@example.com, Carol'}
                        className="w-full p-2.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC] font-mono"
                        required
                      />
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <label htmlFor="sub-import-url" className="block text-[11px] font-semibold text-slate-700">
                        Google Drive / Google Sheets Link or Previous Export URL <span className="text-red-600">*</span>
                      </label>
                      <input
                        type="url"
                        id="sub-import-url"
                        value={subImportUrl}
                        onChange={(e) => setSubImportUrl(e.target.value)}
                        placeholder="https://docs.google.com/spreadsheets/d/... or https://drive.google.com/file/d/..."
                        className="w-full h-8.5 px-2.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                        required
                      />
                      <p className="text-[11px] text-slate-500">
                        Share the Google Sheet/Drive CSV as <em>Anyone with the link (Viewer)</em>, or export it as CSV from Drive and click <strong>Upload CSV / TXT</strong> above.
                      </p>
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row sm:items-end gap-2.5">
                    <div className="flex-1">
                      <label htmlFor="sub-consent-source" className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Opt-In Source
                      </label>
                      <input
                        type="text"
                        id="sub-consent-source"
                        value={subConsentSource}
                        onChange={(e) => setSubConsentSource(e.target.value)}
                        className="w-full h-8.5 px-2.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                        placeholder="Website Signup / Previous List"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={isAddingSubs}
                      className="h-8.5 px-3.5 text-[11.5px] font-semibold rounded-md bg-[#0066CC] text-white hover:bg-[#0052A3] whitespace-nowrap shrink-0"
                    >
                      {isAddingSubs
                        ? 'Importing...'
                        : subAddMode === 'url'
                        ? 'Fetch Subscribers'
                        : subAddMode === 'bulk'
                        ? 'Add Emails to List'
                        : 'Add Subscriber'}
                    </button>
                  </div>
                </form>

                <div className="p-3 border-b border-slate-200">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={subSearch}
                      onChange={(e) => setSubSearch(e.target.value)}
                      placeholder="Filter subscribers by email, name, or source..."
                      className="w-full h-8 pl-8 pr-2.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                    />
                  </div>
                </div>

                <div className="divide-y divide-slate-200 max-h-[380px] overflow-y-auto">
                  {filteredSubscribers.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500">
                      No subscribers added yet. Add single or bulk opt-in emails above before composing a campaign.
                    </div>
                  ) : (
                    filteredSubscribers.map((sub) => (
                      <div key={sub.id} className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-900 truncate">
                            {sub.email}
                            {sub.name ? <span className="text-slate-500 font-normal"> · {sub.name}</span> : null}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {sub.consentSource} ·{' '}
                            <span
                              className={
                                sub.status === 'subscribed'
                                  ? 'text-emerald-700 font-semibold'
                                  : 'text-slate-500 font-medium'
                              }
                            >
                              {sub.status}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleToggleSubscriberStatus(sub)}
                            className="px-2 py-1 text-[11px] font-medium rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                          >
                            {sub.status === 'subscribed' ? 'Unsubscribe' : 'Resubscribe'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteSubscriber(sub.id)}
                            aria-label={`Delete subscriber ${sub.email}`}
                            className="p-1 text-red-600 hover:text-red-800 border border-slate-200 rounded bg-white"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>

              {/* RIGHT: RESEND CAMPAIGN COMPOSER & CLOUDFLARE DNS GUIDE */}
              <div className="lg:col-span-7 space-y-4 sm:space-y-5">
                <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                        <Send className="w-4 h-4 text-[#0066CC]" />
                        <span>Bulk Email &amp; Promotion Sender</span>
                      </h2>
                      <p className="text-[11.5px] text-slate-500 mt-0.5">
                        Send newsletters or promotions in bulk via Resend with HTML, plain-text, and one-click unsubscribe headers.
                      </p>
                    </div>
                    <span
                      className={`text-[11px] font-semibold px-2.5 py-1 rounded border ${
                        resendConfigured
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      {resendConfigured ? 'Resend API Connected' : 'Add RESEND_API_KEY in Secrets'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                    <span className="text-[11px] font-semibold text-slate-700">Campaign Type</span>
                    <div className="inline-flex p-0.5 bg-slate-100 border border-slate-200 rounded-md">
                      <button
                        type="button"
                        onClick={() => setCampType('newsletter')}
                        className={`px-3 py-1 text-[11.5px] font-semibold rounded ${
                          campType === 'newsletter'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Newsletter
                      </button>
                      <button
                        type="button"
                        onClick={() => setCampType('promotion')}
                        className={`px-3 py-1 text-[11.5px] font-semibold rounded ${
                          campType === 'promotion'
                            ? 'bg-white text-[#0066CC] shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Promotion
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label htmlFor="camp-from-name" className="block text-[11px] font-semibold text-slate-700 mb-1">
                        From Name
                      </label>
                      <input
                        type="text"
                        id="camp-from-name"
                        value={campFromName}
                        onChange={(e) => setCampFromName(e.target.value)}
                        className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                      />
                    </div>
                    <div>
                      <label htmlFor="camp-from-email" className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Verified Custom Domain Email <span className="text-red-600">*</span>
                      </label>
                      <input
                        type="email"
                        id="camp-from-email"
                        value={campFromEmail}
                        onChange={(e) => setCampFromEmail(e.target.value)}
                        placeholder="news@yourdomain.com"
                        className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                      />
                    </div>
                    <div>
                      <label htmlFor="camp-reply-to" className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Reply-To Professional Mailbox (Optional)
                      </label>
                      <input
                        type="email"
                        id="camp-reply-to"
                        value={campReplyTo}
                        onChange={(e) => setCampReplyTo(e.target.value)}
                        placeholder="support@yourdomain.com"
                        className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="camp-subject" className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Subject Line <span className="text-red-600">*</span>
                      </label>
                      <input
                        type="text"
                        id="camp-subject"
                        value={campSubject}
                        onChange={(e) => setCampSubject(e.target.value)}
                        placeholder={
                          campType === 'promotion'
                            ? 'Limited-Time Offer Inside'
                            : 'Monthly Updates & Announcements'
                        }
                        className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                      />
                    </div>
                    <div>
                      <label htmlFor="camp-preview" className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Preview Text (Inbox Snippet)
                      </label>
                      <input
                        type="text"
                        id="camp-preview"
                        value={campPreviewText}
                        onChange={(e) => setCampPreviewText(e.target.value)}
                        placeholder="Short summary shown next to subject"
                        className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                      />
                    </div>
                  </div>

                  {campType === 'promotion' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-blue-50/60 border border-blue-200 rounded-md p-3">
                      <div>
                        <label htmlFor="camp-cta-label" className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Promotion Button Label (Optional)
                        </label>
                        <input
                          type="text"
                          id="camp-cta-label"
                          value={campCtaLabel}
                          onChange={(e) => setCampCtaLabel(e.target.value)}
                          placeholder="Claim Offer Now"
                          className="w-full h-8.5 px-2.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                        />
                      </div>
                      <div>
                        <label htmlFor="camp-cta-url" className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Promotion Link URL (Optional)
                        </label>
                        <input
                          type="url"
                          id="camp-cta-url"
                          value={campCtaUrl}
                          onChange={(e) => setCampCtaUrl(e.target.value)}
                          placeholder="https://yourdomain.com/promo"
                          className="w-full h-8.5 px-2.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                        />
                      </div>
                    </div>
                  )}

                  <div>
                    <label htmlFor="camp-body" className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Message Body <span className="text-red-600">*</span>
                    </label>
                    <textarea
                      id="camp-body"
                      rows={5}
                      value={campBodyText}
                      onChange={(e) => setCampBodyText(e.target.value)}
                      placeholder={
                        campType === 'promotion'
                          ? 'Write your promotional message here. Include offer details, expiration date, or call to action.'
                          : 'Write your newsletter announcement here. Plain-text and responsive HTML with a physical footer and one-click unsubscribe link are generated automatically.'
                      }
                      className="w-full p-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                    />
                  </div>

                  <div>
                    <label htmlFor="camp-address" className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Physical Mailing Address Footer (Recommended for Inbox Placement)
                    </label>
                    <input
                      type="text"
                      id="camp-address"
                      value={campPhysicalAddress}
                      onChange={(e) => setCampPhysicalAddress(e.target.value)}
                      className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                    />
                  </div>

                  <div className="pt-2 border-t border-slate-200 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                    <div className="flex items-end gap-2 flex-1">
                      <div className="flex-1 max-w-md">
                        <label htmlFor="camp-test-email" className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Inbox Placement Seed Test (up to 5 comma-separated emails)
                        </label>
                        <input
                          type="text"
                          id="camp-test-email"
                          value={campTestEmail}
                          onChange={(e) => setCampTestEmail(e.target.value)}
                          placeholder="you@gmail.com, inbox@outlook.com, support@yourdomain.com"
                          className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={isSendingCampaign}
                        onClick={() => handleSendCampaign('test')}
                        className="h-8.5 px-3 text-[11.5px] font-semibold rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        Send Placement Test
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={isSendingCampaign || activeSubscribedCount === 0}
                      onClick={() => handleSendCampaign('broadcast')}
                      className="h-9 px-4 text-xs font-semibold rounded-md bg-[#0066CC] text-white hover:bg-[#0052A3] disabled:opacity-50 whitespace-nowrap"
                    >
                      {isSendingCampaign
                        ? 'Sending via Resend...'
                        : `Send ${campType === 'promotion' ? 'Promotion' : 'Newsletter'} (${activeSubscribedCount} Subscribed)`}
                    </button>
                  </div>
                </section>

                {/* PRE-SEND DELIVERABILITY & DNS VERIFICATION TOOL (SPF, DMARC, DKIM & INBOX TEST) */}
                <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-3.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                        <ShieldCheck className="w-4 h-4 text-[#0066CC]" />
                        <span>Deliverability &amp; DNS Pre-Flight Tester</span>
                      </h2>
                      <p className="text-[11.5px] text-slate-500 mt-0.5">
                        Verify live SPF, DMARC, DKIM, domain isolation, and spam triggers before sending bulk claimant notifications.
                      </p>
                    </div>
                    {(!campSubject.trim() || !campBodyText.trim()) && (
                      <button
                        type="button"
                        onClick={handleLoadSampleDraft}
                        className="px-2.5 py-1 text-[11px] font-semibold rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                      >
                        Load Sample Notification Draft
                      </button>
                    )}
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-end gap-2.5">
                    <div className="flex-1">
                      <label
                        htmlFor="deliv-domain-input"
                        className="block text-[11px] font-semibold text-slate-700 mb-1"
                      >
                        Sending Domain or From Email to Audit
                      </label>
                      <input
                        type="text"
                        id="deliv-domain-input"
                        value={deliverabilityTarget}
                        onChange={(e) => setDeliverabilityTarget(e.target.value)}
                        placeholder={
                          campFromEmail && campFromEmail !== 'news@yourdomain.com'
                            ? campFromEmail
                            : 'mail.departmentofworkforceservices.com.ng'
                        }
                        className="w-full h-8.5 px-2.5 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-[#0066CC]"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={isCheckingDeliverability}
                      onClick={() => handleCheckDeliverability()}
                      className="h-8.5 px-3.5 text-[11.5px] font-semibold rounded-md bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-60 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${isCheckingDeliverability ? 'animate-spin' : ''}`}
                      />
                      <span>
                        {isCheckingDeliverability ? 'Checking DNS...' : 'Verify SPF, DMARC & DKIM'}
                      </span>
                    </button>
                  </div>

                  {deliverabilityReport && (
                    <div className="border border-slate-200 rounded-md overflow-hidden">
                      <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="font-mono font-bold text-slate-900">
                            {deliverabilityReport.domain}
                          </span>
                          <span className="px-1.5 py-0.5 text-[10.5px] font-semibold rounded bg-slate-200/80 text-slate-700">
                            {deliverabilityReport.isSubdomain ? 'Dedicated Subdomain' : 'Root Domain'}
                          </span>
                          {deliverabilityReport.resendDomainStatus !== 'unconfigured' && (
                            <span
                              className={`px-1.5 py-0.5 text-[10.5px] font-semibold rounded border ${
                                deliverabilityReport.resendDomainStatus === 'verified'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : 'bg-amber-50 text-amber-800 border-amber-200'
                              }`}
                            >
                              Resend: {deliverabilityReport.resendDomainStatus}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span
                            className={`px-2 py-0.5 text-[11px] font-bold rounded border tabular-nums ${
                              deliverabilityReport.verdict === 'ready'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : deliverabilityReport.verdict === 'warning'
                                ? 'bg-amber-50 text-amber-800 border-amber-200'
                                : 'bg-red-50 text-red-700 border-red-200'
                            }`}
                          >
                            Score {deliverabilityReport.score}/100 ·{' '}
                            {deliverabilityReport.verdict === 'ready'
                              ? 'Ready for Bulk Send'
                              : deliverabilityReport.verdict === 'warning'
                              ? 'Review Warnings'
                              : 'Action Required'}
                          </span>
                        </div>
                      </div>

                      <div className="divide-y divide-slate-200">
                        {deliverabilityReport.checks.map((chk) => (
                          <div key={chk.id} className="p-3 space-y-1.5 text-xs">
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                                {chk.status === 'pass' ? (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                ) : chk.status === 'warn' ? (
                                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                ) : (
                                  <XCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                                )}
                                <span>{chk.label}</span>
                              </div>
                              <span
                                className={`px-1.5 py-0.5 text-[10px] font-bold uppercase rounded border shrink-0 ${
                                  chk.status === 'pass'
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : chk.status === 'warn'
                                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                                    : 'bg-red-50 text-red-700 border-red-200'
                                }`}
                              >
                                {chk.status}
                              </span>
                            </div>

                            <p className="text-[11.5px] text-slate-600 leading-relaxed">{chk.summary}</p>

                            {chk.recordsFound.length > 0 && (
                              <div className="bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 space-y-1">
                                {chk.recordsFound.map((rec, idx) => (
                                  <div
                                    key={`${chk.id}-rec-${idx}`}
                                    className="font-mono text-[10.5px] text-slate-700 break-all"
                                  >
                                    {rec}
                                  </div>
                                ))}
                              </div>
                            )}

                            {chk.recommendation && (
                              <p className="text-[11px] text-slate-700">
                                <strong>Fix:</strong> {chk.recommendation}
                              </p>
                            )}

                            {chk.recommendedDnsRecord && (
                              <div className="bg-blue-50/70 border border-blue-200 rounded px-2.5 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                <div className="text-[10.5px] font-mono text-slate-800 break-all space-y-0.5">
                                  <div>
                                    <span className="font-bold text-[#0066CC]">
                                      {chk.recommendedDnsRecord.type}
                                    </span>{' '}
                                    · Host: <strong>{chk.recommendedDnsRecord.host}</strong>
                                  </div>
                                  <div>Value: {chk.recommendedDnsRecord.value}</div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopyDnsValue(chk.id, chk.recommendedDnsRecord!.value)
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[10.5px] font-semibold rounded border border-blue-300 bg-white text-[#0066CC] hover:bg-blue-50 shrink-0 self-start sm:self-center"
                                >
                                  {copiedDnsId === chk.id ? (
                                    <Check className="w-3 h-3" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                  <span>{copiedDnsId === chk.id ? 'Copied' : 'Copy Value'}</span>
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {lastTestedSeeds.length > 0 && (
                    <div className="bg-emerald-50 border border-emerald-200 rounded-md p-3 space-y-1 text-[11.5px] text-emerald-950">
                      <div className="font-bold flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                        <span>
                          Inbox Placement Test Dispatched to {lastTestedSeeds.join(', ')}
                        </span>
                      </div>
                      <p className="text-emerald-900 leading-relaxed">
                        Open those inboxes, confirm the test landed in <strong>Primary Inbox</strong> (not Spam/Junk), and inspect message headers (&ldquo;Show original&rdquo; in Gmail) to verify <strong>SPF: PASS</strong>, <strong>DKIM: PASS</strong>, and <strong>DMARC: PASS</strong> before launching the full subscriber broadcast.
                      </p>
                    </div>
                  )}
                </section>

                {/* CLOUDFLARE DNS, ROOT VS SUBDOMAIN & PROFESSIONAL MAILBOX CHECKLIST */}
                <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-2 text-xs">
                  <div className="font-bold text-slate-900">
                    Subdomain + Professional Mailbox Deliverability Checklist
                  </div>
                  <ol className="list-decimal list-inside space-y-1.5 text-[11.5px] text-slate-600 leading-relaxed">
                    <li>
                      <strong>How to create the subdomain:</strong> In <strong>Resend → Domains → Add Domain</strong>, enter <code>mail.yourdomain.com</code> (no separate hosting needed), then add its DNS records (<code>TXT</code> DKIM, <code>MX</code>, and <code>TXT</code> SPF on <code>mail</code>/<code>send.mail</code>) as <strong>DNS only (Grey Cloud)</strong> in Cloudflare or your domain DNS.
                    </li>
                    <li>
                      <strong>Keep your 2 professional mailboxes on the root domain:</strong> Your 2 hMail/Hostinger mailboxes (<code>@yourdomain.com</code>) keep their root <code>MX</code> &amp; root <code>SPF</code> untouched so 1-on-1 mail works normally. Connect one as your <strong>Reply-To Professional Mailbox</strong> above and <strong>Alert Email</strong> in settings—never blast bulk lists directly from a 2-mailbox webmail account.
                    </li>
                    <li>
                      <strong>DMARC + Single SPF + Grey Cloud:</strong> Add a <code>_dmarc</code> TXT record (<code>v=DMARC1; p=none;</code> or <code>p=quarantine;</code>), never duplicate <code>v=spf1</code> on the same host, and warm up newly verified domains in smaller batches.
                    </li>
                    <li>
                      <strong>Server Secrets:</strong> Add <code>RESEND_API_KEY</code> and <code>RESEND_DEFAULT_FROM</code> in server environment Secrets (never in client code). For static Cloudflare Pages + external API setups, set <code>VITE_API_BASE_URL</code> and <code>CLOUDFLARE_PAGES_ORIGIN</code>.
                    </li>
                  </ol>
                </section>
              </div>
            </div>

            {/* CAMPAIGN HISTORY LOG */}
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200">
                <h2 className="text-[13px] font-bold text-slate-900">
                  Sent Newsletter Campaigns ({campaigns.length})
                </h2>
              </div>
              {campaigns.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  No campaigns sent yet. Pre-load opt-in subscribers above and send a test or broadcast via Resend.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[760px] text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                        <th className="py-2.5 px-3">Subject</th>
                        <th className="py-2.5 px-3">From</th>
                        <th className="py-2.5 px-3">Recipients</th>
                        <th className="py-2.5 px-3">Delivered</th>
                        <th className="py-2.5 px-3">Failed</th>
                        <th className="py-2.5 px-3">Status</th>
                        <th className="py-2.5 px-3">Sent At</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {campaigns.map((c) => (
                        <tr key={c.id} className="whitespace-nowrap">
                          <td className="py-2.5 px-3 font-medium text-slate-900">{c.subject}</td>
                          <td className="py-2.5 px-3 text-slate-600">
                            {c.fromName} &lt;{c.fromEmail}&gt;
                          </td>
                          <td className="py-2.5 px-3 tabular-nums">{c.recipientCount}</td>
                          <td className="py-2.5 px-3 text-emerald-700 font-semibold tabular-nums">{c.sentCount}</td>
                          <td className="py-2.5 px-3 text-red-700 tabular-nums">{c.failedCount}</td>
                          <td className="py-2.5 px-3 capitalize font-medium text-slate-700">{c.status}</td>
                          <td className="py-2.5 px-3 text-[11px] text-slate-500 tabular-nums">
                            {new Date(c.createdAt).toLocaleString()}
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
                    onClick={async () => {
                      try {
                        const resp = await fetch(apiUrl('/api/visitors/alert'), {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            eventType: 'page_visit',
                            contact: settings.alertEmail,
                            method: 'test',
                          }),
                        });
                        const data = await resp.json();
                        showStatusMessage(
                          data.emailNote || `Test visitor alert logged for ${settings.alertEmail}.`,
                          data.emailDispatched ? 'success' : 'info'
                        );
                      } catch {
                        showStatusMessage('Could not dispatch test alert.', 'error');
                      }
                    }}
                    className="px-3 py-1.5 text-[11.5px] font-semibold rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                  >
                    Send Test Alert
                  </button>
                </div>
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
                          a.download = `love-local-backup-${b.id}.csv`;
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
