import React, { useMemo, useRef, useState } from 'react';
import { parseXlsxBufferToRows } from '../utils/xlsxReader';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  Link2,
  Mail,
  Monitor,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  UserPlus,
  XCircle,
} from 'lucide-react';
import type {
  ClaimantSessionRecord,
  DeliverabilityReport,
  NewsletterCampaignRecord,
  NewsletterSendLogRecord,
  NewsletterSubscriberRecord,
  RegisteredAccountRecord,
  RejectedImportRow,
  SubscriberStatus,
} from '../types/portal';
import {
  buildResendEmailPayload,
  buildSubscribersCsv,
  CANONICAL_SITE_URL,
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
  isValidSubscriberEmail,
  normalizePastedListToMatrix,
  normalizeTagList,
  parseDelimitedMatrix,
  type ParsedImportPreviewRow,
  SUPPRESSED_SUBSCRIBER_STATUSES,
} from '../utils/subscriberImport';
import { apiUrl } from '../utils/apiClient';

interface EmailStudioTabProps {
  subscribers: NewsletterSubscriberRecord[];
  setSubscribers: React.Dispatch<React.SetStateAction<NewsletterSubscriberRecord[]>>;
  campaigns: NewsletterCampaignRecord[];
  setCampaigns: React.Dispatch<React.SetStateAction<NewsletterCampaignRecord[]>>;
  sendLogs: NewsletterSendLogRecord[];
  sessions: ClaimantSessionRecord[];
  accounts: RegisteredAccountRecord[];
  resendConfigured: boolean;
  webhookConfigured?: boolean;
  adminAlertEmail?: string;
  showStatusMessage: (text: string, tone?: 'success' | 'error' | 'info') => void;
  onRefreshDashboard: () => Promise<void>;
}

const SUBSCRIBER_STATUS_BADGE: Record<SubscriberStatus, string> = {
  subscribed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  pending: 'bg-sky-50 text-sky-700 border-sky-200',
  unsubscribed: 'bg-slate-100 text-slate-600 border-slate-200',
  bounced: 'bg-amber-50 text-amber-800 border-amber-200',
  complained: 'bg-red-50 text-red-700 border-red-200',
};

const PREVIEW_ROW_BADGE: Record<ParsedImportPreviewRow['status'], { label: string; cls: string }> = {
  ready: { label: 'Ready', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  duplicate_in_batch: { label: 'Duplicate', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
  already_subscribed: { label: 'Existing', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  suppressed: { label: 'Suppressed', cls: 'bg-red-50 text-red-700 border-red-200' },
  invalid: { label: 'Invalid', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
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
  subscribers,
  setSubscribers,
  campaigns,
  setCampaigns,
  sendLogs,
  sessions,
  accounts,
  resendConfigured,
  webhookConfigured = false,
  adminAlertEmail = '',
  showStatusMessage,
  onRefreshDashboard,
}) => {
  // KPI counts
  const kpiStats = useMemo(() => {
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
  }, [subscribers]);

  const existingStatusByEmail = useMemo(() => {
    const map = new Map<string, SubscriberStatus>();
    for (const s of subscribers) {
      map.set(s.email.trim().toLowerCase(), s.status);
    }
    return map;
  }, [subscribers]);

  const availableTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of subscribers) {
      if (s.status !== 'subscribed') continue;
      for (const tag of s.tags ?? []) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [subscribers]);

  // ---------------------------------------------------------------------------
  // 3-Path Subscriber Importer State
  // ---------------------------------------------------------------------------
  const [importPath, setImportPath] = useState<'file' | 'manual' | 'paste' | 'url'>('file');
  const [batchSource, setBatchSource] = useState('Opt-In Subscriber Import');
  const [batchTagsInput, setBatchTagsInput] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [importProgressText, setImportProgressText] = useState('');
  const [importSummary, setImportSummary] = useState<{
    added: number;
    skippedDuplicate: number;
    skippedSuppressed: number;
    rejectedInvalid: number;
    rejectedRows: RejectedImportRow[];
  } | null>(null);

  // Path A: File upload + column mapping
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [uploadedFileName, setUploadedFileName] = useState('');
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

  // Subscriber table filter
  const [subSearch, setSubSearch] = useState('');
  const [subStatusFilter, setSubStatusFilter] = useState<'all' | SubscriberStatus>('all');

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
  const [batchDelayMs, setBatchDelayMs] = useState(600);
  const [testEmailInput, setTestEmailInput] = useState(
    adminAlertEmail && adminAlertEmail.includes('@') && adminAlertEmail !== 'alerts@loveportal.org'
      ? adminAlertEmail
      : REQUIRED_REPLY_TO_EMAIL
  );
  const [largeSendConfirmText, setLargeSendConfirmText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [sendProgress, setSendProgress] = useState<{
    total: number;
    processed: number;
    sent: number;
    failed: number;
    suppressedSkipped: number;
  } | null>(null);

  // Live Email Preview controls
  const [previewViewport, setPreviewViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [previewMode, setPreviewMode] = useState<'html' | 'text'>('html');

  // Pre-flight Deliverability Tester state
  const [deliverabilityTarget, setDeliverabilityTarget] = useState(
    'mail.departmentofworkforceservices.com.ng'
  );
  const [isCheckingDeliverability, setIsCheckingDeliverability] = useState(false);
  const [deliverabilityReport, setDeliverabilityReport] = useState<DeliverabilityReport | null>(null);
  const [copiedDnsId, setCopiedDnsId] = useState<string | null>(null);
  const [lastTestedSeeds, setLastTestedSeeds] = useState<string[]>([]);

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

  // Target audience count (excluding suppressed)
  const targetAudienceCount = useMemo(() => {
    return subscribers.filter((s) => {
      if (s.status !== 'subscribed') return false;
      if (audienceTag && !(s.tags ?? []).includes(audienceTag)) return false;
      return true;
    }).length;
  }, [subscribers, audienceTag]);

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
  ]);

  // Filtered subscriber directory
  const filteredSubscribers = useMemo(() => {
    const q = subSearch.trim().toLowerCase();
    return subscribers.filter((s) => {
      if (subStatusFilter !== 'all' && s.status !== subStatusFilter) return false;
      if (!q) return true;
      return (
        s.email.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        (s.source || s.consentSource).toLowerCase().includes(q) ||
        (s.tags ?? []).some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [subscribers, subSearch, subStatusFilter]);

  // ---------------------------------------------------------------------------
  // Import Handlers
  // ---------------------------------------------------------------------------
  const processUploadedFile = async (file: File) => {
    const lowerName = file.name.toLowerCase();
    setImportSummary(null);
    try {
      if (lowerName.endsWith('.xlsx')) {
        const buffer = await file.arrayBuffer();
        const rows = parseXlsxBufferToRows(buffer);
        if (rows.length === 0) {
          showStatusMessage('No rows found inside the uploaded spreadsheet.', 'error');
          return;
        }
        setUploadedFileName(file.name);
        setFileRows(rows);
        setFileMapping(detectColumnMapping(rows));
        return;
      }

      const text = await file.text();
      const { rows } = parseDelimitedMatrix(text);
      if (rows.length === 0) {
        showStatusMessage('The uploaded file contains no readable rows.', 'error');
        return;
      }
      setUploadedFileName(file.name);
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
    setImportProgressText('');
    const CHUNK_SIZE = 1000;
    let totalAdded = 0;
    let serverDuplicates = 0;
    let serverSuppressed = 0;
    let serverRejected = 0;
    const allRejected = [...rejectedPreCheck];
    let latestSubscribers = subscribers;

    try {
      for (let i = 0; i < entries.length; i += CHUNK_SIZE) {
        const chunk = entries.slice(i, i + CHUNK_SIZE);
        setImportProgressText(
          `Importing chunk ${Math.floor(i / CHUNK_SIZE) + 1} of ${Math.ceil(entries.length / CHUNK_SIZE)}...`
        );
        const res = await fetch(apiUrl('/api/admin/newsletter/import-batch'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            entries: chunk,
            source: sourceLabel,
            batchTags: parsedBatchTags,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          showStatusMessage(data.error || 'Batch import failed and rolled back.', 'error');
          return;
        }
        totalAdded += Number(data.added ?? 0);
        serverDuplicates += Number(data.skippedDuplicate ?? 0);
        serverSuppressed += Number(data.skippedSuppressed ?? 0);
        serverRejected += Number(data.rejectedInvalid ?? 0);
        if (Array.isArray(data.rejectedRows)) {
          allRejected.push(...data.rejectedRows);
        }
        if (Array.isArray(data.subscribers)) {
          latestSubscribers = data.subscribers;
        }
      }

      setSubscribers(latestSubscribers);
      const summary = {
        added: totalAdded,
        skippedDuplicate: skippedDuplicatePreCheck + serverDuplicates,
        skippedSuppressed: skippedSuppressedPreCheck + serverSuppressed,
        rejectedInvalid: allRejected.length + serverRejected - rejectedPreCheck.length,
        rejectedRows: allRejected,
      };
      setImportSummary(summary);
      showStatusMessage(
        `Import complete: ${summary.added} added, ${summary.skippedDuplicate} duplicates, ${summary.skippedSuppressed} suppressed preserved, ${summary.rejectedInvalid} invalid.`,
        summary.added > 0 ? 'success' : 'info'
      );
      if (importPath === 'file') {
        setFileRows([]);
        setUploadedFileName('');
      } else if (importPath === 'paste') {
        setPasteText('');
      }
    } catch {
      showStatusMessage('Network error during transactional subscriber import.', 'error');
    } finally {
      setIsImporting(false);
      setImportProgressText('');
    }
  };

  const handleManualSingleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!singleSyntaxValid) {
      showStatusMessage('Enter a valid email address before adding.', 'error');
      singleEmailRef.current?.focus();
      return;
    }

    if (singleExistingStatus) {
      if (SUPPRESSED_SUBSCRIBER_STATUSES.has(singleExistingStatus)) {
        showStatusMessage(
          `${singleNormalized} is marked "${singleExistingStatus}" and cannot be silently re-subscribed.`,
          'error'
        );
      } else {
        showStatusMessage(`${singleNormalized} is already in your subscriber database.`, 'info');
      }
      singleEmailRef.current?.focus();
      return;
    }

    const rowTags = normalizeTagList([...parsedBatchTags, ...normalizeTagList(singleTag)]);
    setIsImporting(true);
    try {
      const res = await fetch(apiUrl('/api/admin/newsletter/subscribers'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: singleNormalized,
          name: singleName.trim(),
          tags: rowTags,
          source: batchSource.trim() || 'Manual Single Entry',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showStatusMessage(data.error || 'Could not save subscriber.', 'error');
        return;
      }
      if (Array.isArray(data.subscribers)) {
        setSubscribers(data.subscribers);
      }
      if (Number(data.added ?? 0) > 0) {
        setSessionAddedList((prev) => [
          { email: singleNormalized, name: singleName.trim(), tags: rowTags },
          ...prev,
        ]);
        showStatusMessage(`Added ${singleNormalized}`, 'success');
      } else if (Number(data.skippedSuppressed ?? 0) > 0) {
        showStatusMessage(`${singleNormalized} is suppressed and was preserved.`, 'error');
      } else {
        showStatusMessage(`${singleNormalized} already exists.`, 'info');
      }
      setSingleEmail('');
      setSingleName('');
    } catch {
      showStatusMessage('Network error saving subscriber.', 'error');
    } finally {
      setIsImporting(false);
      requestAnimationFrame(() => singleEmailRef.current?.focus());
    }
  };

  const handleUrlImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importUrl.trim()) return;
    setIsImporting(true);
    try {
      const res = await fetch(apiUrl('/api/admin/newsletter/import-url'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: importUrl.trim(),
          consentSource: batchSource.trim() || 'Google Drive / Sheets Import',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showStatusMessage(data.error || 'Could not import from URL.', 'error');
        return;
      }
      setSubscribers(data.subscribers || []);
      setImportUrl('');
      showStatusMessage(data.message || `Imported ${data.added} subscribers.`, 'success');
    } catch {
      showStatusMessage('Network error fetching subscriber URL.', 'error');
    } finally {
      setIsImporting(false);
    }
  };

  const handleSyncResendContacts = async () => {
    setIsSyncingResend(true);
    try {
      const res = await fetch(apiUrl('/api/admin/newsletter/import-resend'), { method: 'POST' });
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
      showStatusMessage('No portal or registered account emails available yet.', 'info');
      return;
    }
    setIsImportingPortal(true);
    try {
      const entries = Array.from(emailMap.entries()).map(([email, name]) => ({ email, name }));
      const res = await fetch(apiUrl('/api/admin/newsletter/import-batch'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entries,
          source: 'Portal Records Opt-In',
          batchTags: parsedBatchTags,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showStatusMessage(data.error || 'Failed to import portal emails.', 'error');
        return;
      }
      setSubscribers(data.subscribers || []);
      showStatusMessage(data.message || 'Imported portal emails.', 'success');
    } catch {
      showStatusMessage('Network error importing portal emails.', 'error');
    } finally {
      setIsImportingPortal(false);
    }
  };

  const handleToggleSubscriberStatus = async (sub: NewsletterSubscriberRecord) => {
    const nextStatus: SubscriberStatus = sub.status === 'subscribed' ? 'unsubscribed' : 'subscribed';
    try {
      const res = await fetch(apiUrl(`/api/admin/newsletter/subscribers/${encodeURIComponent(sub.id)}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: nextStatus,
          reason: nextStatus === 'unsubscribed' ? 'Manual admin suppression' : '',
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setSubscribers(data.subscribers || []);
        showStatusMessage(`${sub.email} updated to ${nextStatus}.`, 'info');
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
        showStatusMessage('Subscriber deleted.', 'info');
      }
    } catch {
      showStatusMessage('Failed to delete subscriber.', 'error');
    }
  };

  // ---------------------------------------------------------------------------
  // Campaign Send & Progress Loop
  // ---------------------------------------------------------------------------
  const handleSendTest = async () => {
    if (!subdomainCheck.ok) {
      showStatusMessage(subdomainCheck.error || 'Invalid sending subdomain.', 'error');
      return;
    }
    setIsSending(true);
    try {
      const res = await fetch(apiUrl('/api/admin/newsletter/send'), {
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
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showStatusMessage(data.error || 'Test send failed.', 'error');
        return;
      }
      if (Array.isArray(data.testedAddresses)) {
        setLastTestedSeeds(data.testedAddresses);
      }
      showStatusMessage(data.message || 'Test email sent via Resend.', 'success');
    } catch {
      showStatusMessage('Network error sending test email.', 'error');
    } finally {
      setIsSending(false);
    }
  };

  const handleBulkBroadcast = async () => {
    if (!subdomainCheck.ok) {
      showStatusMessage(subdomainCheck.error || 'Invalid sending subdomain.', 'error');
      return;
    }
    if (targetAudienceCount === 0) {
      showStatusMessage('No active subscribed recipients match the selected audience.', 'error');
      return;
    }
    if (targetAudienceCount > 500 && largeSendConfirmText.trim().toUpperCase() !== `SEND ${targetAudienceCount}`) {
      showStatusMessage(
        `Safety confirmation required: type "SEND ${targetAudienceCount}" before broadcasting to more than 500 subscribers.`,
        'error'
      );
      return;
    }

    setIsSending(true);
    setSendProgress({ total: targetAudienceCount, processed: 0, sent: 0, failed: 0, suppressedSkipped: 0 });
    try {
      const prepRes = await fetch(apiUrl('/api/admin/newsletter/campaigns/prepare'), {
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
        }),
      });
      const prepData = await prepRes.json();
      if (!prepRes.ok) {
        showStatusMessage(prepData.error || 'Could not initialize campaign.', 'error');
        setSendProgress(null);
        return;
      }

      const campaignId = String(prepData.campaignId);
      const recipientIds = (prepData.recipientIds || []) as string[];
      const total = recipientIds.length;
      let processed = 0;
      let sent = 0;
      let failed = 0;
      let suppressedSkipped = 0;

      for (let i = 0; i < recipientIds.length; i += 100) {
        if (i > 0) {
          await new Promise((r) => setTimeout(r, batchDelayMs));
        }
        const chunkIds = recipientIds.slice(i, i + 100);
        const batchRes = await fetch(apiUrl('/api/admin/newsletter/campaigns/send-batch'), {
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
          }),
        });
        const batchData = await batchRes.json();
        processed += chunkIds.length;
        if (batchRes.ok) {
          sent += Number(batchData.sentCount ?? 0);
          failed += Number(batchData.failedCount ?? 0);
          suppressedSkipped += Number(batchData.suppressedSkipped ?? 0);
        } else {
          failed += chunkIds.length;
        }
        setSendProgress({ total, processed, sent, failed, suppressedSkipped });
      }

      const doneRes = await fetch(apiUrl('/api/admin/newsletter/campaigns/complete'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ campaignId }),
      });
      const doneData = await doneRes.json();
      if (doneRes.ok && doneData.campaign) {
        setCampaigns((prev) => [doneData.campaign, ...prev.filter((c) => c.id !== doneData.campaign.id)]);
      }
      setLargeSendConfirmText('');
      await onRefreshDashboard();
      showStatusMessage(
        `Broadcast complete: ${sent} sent${failed > 0 ? `, ${failed} failed` : ''}${
          suppressedSkipped > 0 ? `, ${suppressedSkipped} skipped via suppression check` : ''
        }.`,
        sent > 0 ? 'success' : 'error'
      );
    } catch {
      showStatusMessage('Network error during batch broadcast.', 'error');
    } finally {
      setIsSending(false);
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
      const res = await fetch(apiUrl('/api/admin/newsletter/deliverability-check'), {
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
      const data = await res.json();
      if (!res.ok) {
        showStatusMessage(data.error || 'Could not run DNS check.', 'error');
        return;
      }
      setDeliverabilityReport(data.report);
      showStatusMessage(`Deliverability audit complete: ${data.report.score}/100.`, 'success');
    } catch {
      showStatusMessage('Network error auditing DNS records.', 'error');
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

  const maxColumns = Math.max(...fileRows.slice(0, 10).map((r) => r.length), 1);

  return (
    <div className="space-y-5">
      {/* 5 COMPLIANCE & LIST HEALTH KPI CARDS */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {[
          { label: 'Total Subscribers', val: kpiStats.total, cls: 'text-slate-900 border-slate-200 bg-white' },
          { label: 'Active (Sendable)', val: kpiStats.active, cls: 'text-emerald-700 border-emerald-200 bg-emerald-50/50' },
          { label: 'Unsubscribed', val: kpiStats.unsubscribed, cls: 'text-slate-700 border-slate-200 bg-white' },
          { label: 'Hard Bounces', val: kpiStats.bounced, cls: 'text-amber-800 border-amber-200 bg-amber-50/40' },
          { label: 'Spam Complaints', val: kpiStats.complained, cls: 'text-red-700 border-red-200 bg-red-50/40' },
        ].map((card) => (
          <div key={card.label} className={`rounded-lg border px-3.5 py-2.5 ${card.cls}`}>
            <div className="text-[11px] font-semibold uppercase tracking-wide opacity-80">{card.label}</div>
            <div className="text-xl font-bold tabular-nums mt-0.5">{card.val.toLocaleString()}</div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* LEFT COLUMN: 3-PATH SUBSCRIBER IMPORTER + SUBSCRIBER DIRECTORY */}
        <div className="lg:col-span-5 space-y-5">
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                  <UserPlus className="w-4 h-4 text-[#0F2A44]" />
                  <span>Subscriber Import &amp; List Hygiene</span>
                </h2>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Suppressed contacts (unsubscribed, bounced, complained) are never overwritten or mailed.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={isImportingPortal}
                  onClick={handleImportPortalEmails}
                  className="px-2 py-1 text-[11px] font-semibold rounded border border-blue-200 bg-blue-50 text-[#0F2A44] hover:bg-blue-100 disabled:opacity-60"
                >
                  {isImportingPortal ? 'Importing...' : 'Import Portal Emails'}
                </button>
                <button
                  type="button"
                  disabled={isSyncingResend}
                  onClick={handleSyncResendContacts}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 disabled:opacity-60"
                >
                  <RefreshCw className={`w-3 h-3 ${isSyncingResend ? 'animate-spin' : ''}`} />
                  <span>{isSyncingResend ? 'Syncing...' : 'Sync Resend'}</span>
                </button>
              </div>
            </div>

            <div className="p-4 space-y-3.5 bg-slate-50/50 border-b border-slate-200">
              {/* Entry Method Switcher */}
              <div className="grid grid-cols-4 gap-1 p-1 bg-slate-200/70 rounded-md text-[11px] font-semibold">
                {[
                  { id: 'file', label: 'File Upload' },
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
                    className={`py-1.5 px-2 rounded transition-colors ${
                      importPath === tab.id ? 'bg-white text-[#0F2A44] shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Shared Batch Source & Tags */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="imp-source" className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Batch Source Label
                  </label>
                  <input
                    id="imp-source"
                    type="text"
                    value={batchSource}
                    onChange={(e) => setBatchSource(e.target.value)}
                    placeholder="e.g. Excel Export / Signup Form"
                    className="w-full h-8 px-2.5 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
                  />
                </div>
                <div>
                  <label htmlFor="imp-tags" className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Batch Tags (comma-separated)
                  </label>
                  <input
                    id="imp-tags"
                    type="text"
                    value={batchTagsInput}
                    onChange={(e) => setBatchTagsInput(e.target.value)}
                    placeholder="claimants, december-2026"
                    className="w-full h-8 px-2.5 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
                  />
                </div>
              </div>

              {/* PATH 4a: FILE UPLOAD (.csv, .tsv, .txt, .xlsx) */}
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
                        : 'border-slate-300 bg-white hover:border-slate-400'
                    }`}
                  >
                    <FileSpreadsheet className="w-6 h-6 text-[#0F2A44] mx-auto mb-1.5" />
                    <p className="text-xs font-semibold text-slate-800">
                      Drag &amp; drop a spreadsheet or choose a file
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Supports <code>.csv</code>, <code>.tsv</code>, <code>.txt</code>, and <code>.xlsx</code> (Excel, Google Sheets, Mailchimp)
                    </p>
                    <label className="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1.5 text-[11.5px] font-semibold rounded bg-[#0F2A44] text-white hover:bg-[#163b5f] cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      <span>{uploadedFileName ? `Replace (${uploadedFileName})` : 'Select File'}</span>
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
                  </div>

                  {fileRows.length > 0 && (
                    <div className="bg-white border border-slate-200 rounded-md p-3 space-y-2.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-bold text-slate-800">
                          Column Mapping ({uploadedFileName})
                        </span>
                        <label className="inline-flex items-center gap-1.5 text-slate-600 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={fileMapping.hasHeader}
                            onChange={(e) =>
                              setFileMapping((m) => ({ ...m, hasHeader: e.target.checked }))
                            }
                          />
                          <span>First row is header</span>
                        </label>
                      </div>

                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label className="block text-[10.5px] font-semibold text-slate-600 mb-1">
                            Email Col <span className="text-red-600">*</span>
                          </label>
                          <select
                            value={fileMapping.emailCol}
                            onChange={(e) =>
                              setFileMapping((m) => ({ ...m, emailCol: Number(e.target.value) }))
                            }
                            className="w-full h-7 px-1.5 text-[11px] border border-slate-300 rounded bg-white"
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
                          <label className="block text-[10.5px] font-semibold text-slate-600 mb-1">
                            Name Col
                          </label>
                          <select
                            value={fileMapping.nameCol ?? -1}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              setFileMapping((m) => ({ ...m, nameCol: val >= 0 ? val : null }));
                            }}
                            className="w-full h-7 px-1.5 text-[11px] border border-slate-300 rounded bg-white"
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
                          <label className="block text-[10.5px] font-semibold text-slate-600 mb-1">
                            Tags Col
                          </label>
                          <select
                            value={fileMapping.tagsCol ?? -1}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              setFileMapping((m) => ({ ...m, tagsCol: val >= 0 ? val : null }));
                            }}
                            className="w-full h-7 px-1.5 text-[11px] border border-slate-300 rounded bg-white"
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
                <form onSubmit={handleManualSingleSubmit} className="space-y-2.5 bg-white border border-slate-200 rounded-md p-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div className="sm:col-span-1">
                      <label htmlFor="manual-email" className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Email <span className="text-red-600">*</span>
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
                            ? 'border-red-400 bg-red-50/40'
                            : singleExistingStatus
                            ? 'border-amber-400 bg-amber-50/40'
                            : 'border-slate-300 focus:border-[#0F2A44]'
                        }`}
                        required
                      />
                    </div>
                    <div>
                      <label htmlFor="manual-name" className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Name (Optional)
                      </label>
                      <input
                        id="manual-name"
                        type="text"
                        value={singleName}
                        onChange={(e) => setSingleName(e.target.value)}
                        placeholder="Full name"
                        className="w-full h-8 px-2.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
                      />
                    </div>
                    <div>
                      <label htmlFor="manual-tag" className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Tag (Optional)
                      </label>
                      <input
                        id="manual-tag"
                        type="text"
                        value={singleTag}
                        onChange={(e) => setSingleTag(e.target.value)}
                        placeholder="priority"
                        className="w-full h-8 px-2.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
                      />
                    </div>
                  </div>

                  {/* Inline Live Feedback */}
                  {singleEmail.trim() && !singleSyntaxValid && (
                    <p className="text-[11px] text-red-600 font-medium">
                      Invalid email syntax — please verify before submitting.
                    </p>
                  )}
                  {singleExistingStatus && (
                    <div
                      className={`text-[11px] px-2.5 py-1.5 rounded border font-medium ${
                        SUPPRESSED_SUBSCRIBER_STATUSES.has(singleExistingStatus)
                          ? 'bg-red-50 border-red-200 text-red-700'
                          : 'bg-amber-50 border-amber-200 text-amber-800'
                      }`}
                    >
                      {SUPPRESSED_SUBSCRIBER_STATUSES.has(singleExistingStatus)
                        ? `Suppressed address (${singleExistingStatus}) — cannot be re-added via import.`
                        : `Duplicate detected: ${singleNormalized} is already in your database (${singleExistingStatus}).`}
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[11px] text-slate-500 font-medium">
                      Added this session: <strong className="text-[#0F2A44]">{sessionAddedList.length}</strong>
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
                    <div className="pt-2 border-t border-slate-100 space-y-1">
                      <div className="text-[10.5px] font-semibold text-slate-500 uppercase">
                        Recent Session Entries
                      </div>
                      {sessionAddedList.slice(0, 5).map((item, idx) => (
                        <div key={`${item.email}-${idx}`} className="text-[11px] text-slate-700 flex justify-between">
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
                <div className="space-y-2.5 bg-white border border-slate-200 rounded-md p-3">
                  <label htmlFor="paste-list-area" className="block text-[11px] font-semibold text-slate-700">
                    Paste addresses separated by commas, semicolons, spaces, or newlines
                  </label>
                  <textarea
                    id="paste-list-area"
                    rows={4}
                    value={pasteText}
                    onChange={(e) => setPasteText(e.target.value)}
                    placeholder={'alice@example.com, bob@example.com\n"Carol Reed" <carol@example.com>; dave@example.org'}
                    className="w-full p-2.5 text-xs font-mono border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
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
                <form onSubmit={handleUrlImport} className="space-y-2 bg-white border border-slate-200 rounded-md p-3">
                  <label htmlFor="drive-url-input" className="block text-[11px] font-semibold text-slate-700">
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
                        className="w-full h-8 pl-8 pr-2.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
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
                <div className="bg-white border border-slate-300 rounded-md p-3 space-y-2 text-xs">
                  <div className="font-bold text-slate-900">Import Summary</div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    <div className="p-2 rounded bg-emerald-50 border border-emerald-200">
                      <div className="text-emerald-700 font-semibold">Added</div>
                      <div className="text-sm font-bold text-emerald-900 tabular-nums">{importSummary.added}</div>
                    </div>
                    <div className="p-2 rounded bg-slate-50 border border-slate-200">
                      <div className="text-slate-600 font-semibold">Duplicates</div>
                      <div className="text-sm font-bold text-slate-900 tabular-nums">
                        {importSummary.skippedDuplicate}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-red-50 border border-red-200">
                      <div className="text-red-700 font-semibold">Suppressed</div>
                      <div className="text-sm font-bold text-red-900 tabular-nums">
                        {importSummary.skippedSuppressed}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-amber-50 border border-amber-200">
                      <div className="text-amber-800 font-semibold">Invalid</div>
                      <div className="text-sm font-bold text-amber-950 tabular-nums">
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
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold rounded border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Rejected Rows CSV ({importSummary.rejectedRows.length})</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* SUBSCRIBER DIRECTORY WITH STATUS FILTER & EXPORT */}
            <div className="p-3 border-b border-slate-200 flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[160px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={subSearch}
                  onChange={(e) => setSubSearch(e.target.value)}
                  placeholder="Search email, name, tag, source..."
                  className="w-full h-8 pl-8 pr-2.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
                />
              </div>
              <select
                value={subStatusFilter}
                onChange={(e) => setSubStatusFilter(e.target.value as 'all' | SubscriberStatus)}
                className="h-8 px-2 text-xs border border-slate-300 rounded bg-white"
                aria-label="Filter subscribers by status"
              >
                <option value="all">All ({subscribers.length})</option>
                <option value="subscribed">Subscribed ({kpiStats.active})</option>
                <option value="pending">Pending</option>
                <option value="unsubscribed">Unsubscribed ({kpiStats.unsubscribed})</option>
                <option value="bounced">Bounced ({kpiStats.bounced})</option>
                <option value="complained">Complained ({kpiStats.complained})</option>
              </select>
              <button
                type="button"
                onClick={() =>
                  triggerCsvDownload(
                    `dws-subscribers-${new Date().toISOString().slice(0, 10)}.csv`,
                    buildSubscribersCsv(filteredSubscribers)
                  )
                }
                className="inline-flex items-center gap-1 h-8 px-2.5 text-[11px] font-semibold rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>CSV</span>
              </button>
            </div>

            <div className="divide-y divide-slate-200 max-h-[420px] overflow-y-auto">
              {filteredSubscribers.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  No subscribers match your current filter.
                </div>
              ) : (
                filteredSubscribers.map((sub) => (
                  <div key={sub.id} className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-medium text-slate-900 truncate">{sub.email}</span>
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border ${
                            SUBSCRIBER_STATUS_BADGE[sub.status]
                          }`}
                        >
                          {sub.status}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {sub.name ? `${sub.name} · ` : ''}
                        {sub.source || sub.consentSource}
                        {sub.sendCount > 0 ? ` · ${sub.sendCount} sent` : ''}
                      </div>
                      {sub.tags && sub.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {sub.tags.map((t) => (
                            <span
                              key={t}
                              className="px-1.5 py-0.5 text-[10px] rounded bg-slate-100 text-slate-700 border border-slate-200"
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
                        className="px-2 py-1 text-[11px] font-medium rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                      >
                        {sub.status === 'subscribed' ? 'Unsubscribe' : 'Resubscribe'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteSubscriber(sub.id)}
                        aria-label={`Delete ${sub.email}`}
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
        </div>

        {/* RIGHT COLUMN: COMPLIANT CAMPAIGN COMPOSER, DESKTOP/MOBILE LIVE PREVIEW & PRE-FLIGHT */}
        <div className="lg:col-span-7 space-y-5">
          <section className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                  <Send className="w-4 h-4 text-[#0F2A44]" />
                  <span>Compliant Bulk Email Composer (Resend Subdomain)</span>
                </h2>
                <p className="text-[11.5px] text-slate-500 mt-0.5">
                  Sends exclusively from <code>mail.departmentofworkforceservices.com.ng</code> with HMAC-SHA256 RFC-8058 one-click unsubscribe headers.
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${
                    resendConfigured
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                  }`}
                >
                  {resendConfigured ? 'Resend API Ready' : 'Missing RESEND_API_KEY'}
                </span>
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${
                    webhookConfigured
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-slate-100 text-slate-600 border-slate-200'
                  }`}
                >
                  {webhookConfigured ? 'Webhook Verified' : 'Webhook Secret Optional'}
                </span>
              </div>
            </div>

            {/* Sender Identity */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="cmp-from-name" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  From Name
                </label>
                <input
                  id="cmp-from-name"
                  type="text"
                  value={campFromName}
                  onChange={(e) => setCampFromName(e.target.value)}
                  className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
                />
              </div>
              <div>
                <label htmlFor="cmp-from-email" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Sending Address (<code>mail.</code> subdomain only)
                </label>
                <input
                  id="cmp-from-email"
                  type="email"
                  value={campFromEmail}
                  onChange={(e) => setCampFromEmail(e.target.value)}
                  className={`w-full h-8.5 px-2.5 text-xs border rounded focus:outline-none ${
                    subdomainCheck.ok ? 'border-slate-300 focus:border-[#0F2A44]' : 'border-red-400 bg-red-50/40'
                  }`}
                />
                {!subdomainCheck.ok && (
                  <p className="text-[10.5px] text-red-600 mt-1">{subdomainCheck.error}</p>
                )}
              </div>
              <div>
                <label htmlFor="cmp-reply-to" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Reply-To (HmailPlus Mailbox)
                </label>
                <input
                  id="cmp-reply-to"
                  type="email"
                  value={campReplyTo}
                  onChange={(e) => setCampReplyTo(e.target.value)}
                  className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
                />
              </div>
            </div>

            {/* Audience, Type, Batch Throttle */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 border border-slate-200 rounded-md p-3">
              <div>
                <label htmlFor="cmp-audience" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Target Audience ({targetAudienceCount} eligible)
                </label>
                <select
                  id="cmp-audience"
                  value={audienceTag}
                  onChange={(e) => setAudienceTag(e.target.value)}
                  className="w-full h-8 px-2 text-xs bg-white border border-slate-300 rounded"
                >
                  <option value="">All Active Subscribers ({kpiStats.active})</option>
                  {availableTags.map(([tag, count]) => (
                    <option key={tag} value={tag}>
                      Tag: #{tag} ({count})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Template Style
                </label>
                <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-200/70 rounded h-8">
                  <button
                    type="button"
                    onClick={() => setCampType('newsletter')}
                    className={`text-[11px] font-semibold rounded ${
                      campType === 'newsletter' ? 'bg-white text-[#0F2A44]' : 'text-slate-600'
                    }`}
                  >
                    Newsletter
                  </button>
                  <button
                    type="button"
                    onClick={() => setCampType('promotion')}
                    className={`text-[11px] font-semibold rounded ${
                      campType === 'promotion' ? 'bg-white text-[#0F2A44]' : 'text-slate-600'
                    }`}
                  >
                    Announcement
                  </button>
                </div>
              </div>
              <div>
                <label htmlFor="cmp-throttle" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Batch Rate Limit
                </label>
                <select
                  id="cmp-throttle"
                  value={batchDelayMs}
                  onChange={(e) => setBatchDelayMs(Number(e.target.value))}
                  className="w-full h-8 px-2 text-xs bg-white border border-slate-300 rounded"
                >
                  <option value={600}>Standard (100 / 0.6s)</option>
                  <option value={1000}>Safe Warmup (100 / 1.0s)</option>
                  <option value={1500}>Conservative (100 / 1.5s)</option>
                </select>
              </div>
            </div>

            {/* Subject & Preheader */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="cmp-subject" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Subject Line / Hero Heading <span className="text-red-600">*</span>
                </label>
                <input
                  id="cmp-subject"
                  type="text"
                  value={campSubject}
                  onChange={(e) => setCampSubject(e.target.value)}
                  className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
                />
              </div>
              <div>
                <label htmlFor="cmp-preheader" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Hidden Preheader Text (Inbox Snippet)
                </label>
                <input
                  id="cmp-preheader"
                  type="text"
                  value={campPreviewText}
                  onChange={(e) => setCampPreviewText(e.target.value)}
                  className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
                />
              </div>
            </div>

            {/* Body & CTA */}
            <div>
              <label htmlFor="cmp-body" className="block text-[11px] font-semibold text-slate-700 mb-1">
                Email Body Blocks (blank line creates new paragraph) <span className="text-red-600">*</span>
              </label>
              <textarea
                id="cmp-body"
                rows={5}
                value={campBodyText}
                onChange={(e) => setCampBodyText(e.target.value)}
                className="w-full p-2.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="cmp-cta-label" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Primary CTA Button Label
                </label>
                <input
                  id="cmp-cta-label"
                  type="text"
                  value={campCtaLabel}
                  onChange={(e) => setCampCtaLabel(e.target.value)}
                  className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
                />
              </div>
              <div>
                <label htmlFor="cmp-cta-url" className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Primary CTA Destination URL
                </label>
                <input
                  id="cmp-cta-url"
                  type="url"
                  value={campCtaUrl}
                  onChange={(e) => setCampCtaUrl(e.target.value)}
                  className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
                />
              </div>
            </div>

            <div>
              <label htmlFor="cmp-address" className="block text-[11px] font-semibold text-slate-700 mb-1">
                Physical Mailing Address Footer
              </label>
              <input
                id="cmp-address"
                type="text"
                value={campPhysicalAddress}
                onChange={(e) => setCampPhysicalAddress(e.target.value)}
                className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
              />
            </div>

            {/* Large Send Safety Confirmation (>500 recipients) */}
            {targetAudienceCount > 500 && (
              <div className="p-3 rounded-md bg-amber-50 border border-amber-300 space-y-2 text-xs">
                <div className="font-bold text-amber-950 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                  <span>Large Broadcast Confirmation ({targetAudienceCount} active subscribers)</span>
                </div>
                <p className="text-[11px] text-amber-900">
                  Type <code>SEND {targetAudienceCount}</code> below to unlock the bulk dispatch button.
                </p>
                <input
                  type="text"
                  value={largeSendConfirmText}
                  onChange={(e) => setLargeSendConfirmText(e.target.value)}
                  placeholder={`Type SEND ${targetAudienceCount}`}
                  className="w-full sm:w-64 h-8 px-2.5 text-xs bg-white border border-amber-300 rounded font-mono"
                />
              </div>
            )}

            {/* Progress Bar for Batch Send */}
            {sendProgress && (
              <div className="p-3 rounded-md bg-blue-50 border border-blue-200 space-y-1.5 text-xs">
                <div className="flex justify-between font-semibold text-[#0F2A44]">
                  <span>
                    Dispatching Batch Campaign: {sendProgress.processed} / {sendProgress.total}
                  </span>
                  <span className="tabular-nums">
                    {sendProgress.sent} sent · {sendProgress.failed} failed
                  </span>
                </div>
                <div className="w-full h-2 bg-blue-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[#0F2A44] transition-all"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round((sendProgress.processed / Math.max(1, sendProgress.total)) * 100)
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {/* Action Buttons: Send Test to Myself & Launch Broadcast */}
            <div className="pt-2 border-t border-slate-200 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
              <div className="flex items-end gap-2 flex-1">
                <div className="flex-1">
                  <label htmlFor="cmp-test-email" className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Test Inbox Address(es)
                  </label>
                  <input
                    id="cmp-test-email"
                    type="text"
                    value={testEmailInput}
                    onChange={(e) => setTestEmailInput(e.target.value)}
                    placeholder="you@gmail.com, hello@departmentofworkforceservices.com.ng"
                    className="w-full h-8.5 px-2.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
                  />
                </div>
                <button
                  type="button"
                  disabled={isSending || !subdomainCheck.ok}
                  onClick={handleSendTest}
                  className="h-8.5 px-3 text-[11.5px] font-semibold rounded border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                >
                  <Mail className="w-3.5 h-3.5 inline mr-1" />
                  Send test to myself
                </button>
              </div>

              <button
                type="button"
                disabled={
                  isSending ||
                  targetAudienceCount === 0 ||
                  !subdomainCheck.ok ||
                  (targetAudienceCount > 500 &&
                    largeSendConfirmText.trim().toUpperCase() !== `SEND ${targetAudienceCount}`)
                }
                onClick={handleBulkBroadcast}
                className="h-9 px-4 text-xs font-semibold rounded bg-[#0F2A44] text-white hover:bg-[#163b5f] disabled:opacity-50 whitespace-nowrap"
              >
                {isSending
                  ? 'Sending Batches...'
                  : `Send Campaign (${targetAudienceCount} Active)`}
              </button>
            </div>
          </section>

          {/* RESPONSIVE EMAIL TEMPLATE LIVE PREVIEW (DESKTOP 600px / MOBILE 320px / PLAIN TEXT) */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                <Eye className="w-4 h-4 text-[#0F2A44]" />
                <span>Responsive Template Live Preview</span>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] font-semibold">
                <button
                  type="button"
                  onClick={() => {
                    setPreviewMode('html');
                    setPreviewViewport('desktop');
                  }}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded border ${
                    previewMode === 'html' && previewViewport === 'desktop'
                      ? 'bg-[#0F2A44] text-white border-[#0F2A44]'
                      : 'bg-white text-slate-700 border-slate-300'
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
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded border ${
                    previewMode === 'html' && previewViewport === 'mobile'
                      ? 'bg-[#0F2A44] text-white border-[#0F2A44]'
                      : 'bg-white text-slate-700 border-slate-300'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>Mobile (320px)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewMode((m) => (m === 'html' ? 'text' : 'html'))}
                  className={`px-2.5 py-1 rounded border ${
                    previewMode === 'text'
                      ? 'bg-[#0F2A44] text-white border-[#0F2A44]'
                      : 'bg-white text-slate-700 border-slate-300'
                  }`}
                >
                  Plain Text
                </button>
              </div>
            </div>

            <div className="p-4 bg-slate-100 flex justify-center overflow-x-auto">
              {previewMode === 'text' ? (
                <pre className="w-full max-w-[600px] bg-white border border-slate-300 rounded p-4 text-[11.5px] font-mono text-slate-800 whitespace-pre-wrap leading-relaxed">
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

          {/* DELIVERABILITY & DNS PRE-FLIGHT CHECKER */}
          <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#0F2A44]" />
                  <span>Pre-Flight DNS &amp; Auth Verifier (SPF / DKIM / DMARC)</span>
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={deliverabilityTarget}
                  onChange={(e) => setDeliverabilityTarget(e.target.value)}
                  className="h-8 px-2.5 text-xs font-mono border border-slate-300 rounded w-60"
                />
                <button
                  type="button"
                  disabled={isCheckingDeliverability}
                  onClick={handleCheckDeliverability}
                  className="h-8 px-3 text-[11.5px] font-semibold rounded bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
                >
                  {isCheckingDeliverability ? 'Checking...' : 'Run Audit'}
                </button>
              </div>
            </div>

            {deliverabilityReport && (
              <div className="border border-slate-200 rounded overflow-hidden text-xs">
                <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex justify-between items-center">
                  <span className="font-mono font-bold">{deliverabilityReport.domain}</span>
                  <span className="font-bold tabular-nums">Score {deliverabilityReport.score}/100</span>
                </div>
                <div className="divide-y divide-slate-200">
                  {deliverabilityReport.checks.map((chk) => (
                    <div key={chk.id} className="p-2.5 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold flex items-center gap-1.5">
                          {chk.status === 'pass' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                          ) : chk.status === 'warn' ? (
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-red-600" />
                          )}
                          {chk.label}
                        </span>
                        <span className="uppercase text-[10px] font-bold">{chk.status}</span>
                      </div>
                      <p className="text-[11px] text-slate-600">{chk.summary}</p>
                      {chk.recommendedDnsRecord && (
                        <div className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded px-2 py-1 text-[10.5px] font-mono">
                          <span className="truncate">{chk.recommendedDnsRecord.value}</span>
                          <button
                            type="button"
                            onClick={() =>
                              handleCopyDnsValue(chk.id, chk.recommendedDnsRecord!.value)
                            }
                            className="shrink-0 text-[#0F2A44] font-semibold inline-flex items-center gap-1"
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
              <div className="p-2.5 rounded bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-900">
                Test sent to <strong>{lastTestedSeeds.join(', ')}</strong>. Verify Primary Inbox placement before sending to full list.
              </div>
            )}
          </section>
        </div>
      </div>

      {/* SENT CAMPAIGNS & DELIVERY LOGS */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 text-xs font-bold text-slate-900">
            Sent Campaigns ({campaigns.length})
          </div>
          {campaigns.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">No campaigns sent yet.</div>
          ) : (
            <div className="overflow-x-auto max-h-72 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-600">
                    <th className="py-2 px-3">Subject</th>
                    <th className="py-2 px-3">Sent / Total</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {campaigns.map((c) => (
                    <tr key={c.id}>
                      <td className="py-2 px-3 font-medium text-slate-900">
                        {c.subject}
                        {c.audienceTag ? (
                          <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                            #{c.audienceTag}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2 px-3 tabular-nums">
                        <span className="text-emerald-700 font-semibold">{c.sentCount}</span> / {c.recipientCount}
                      </td>
                      <td className="py-2 px-3 capitalize">{c.status}</td>
                      <td className="py-2 px-3 text-[11px] text-slate-500 whitespace-nowrap">
                        {new Date(c.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between text-xs">
            <span className="font-bold text-slate-900">Recent Delivery &amp; Webhook Logs ({sendLogs.length})</span>
            <span className="text-[11px] text-slate-500 font-mono">/api/webhooks/resend</span>
          </div>
          {sendLogs.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No send logs recorded yet. Metadata only (recipient email, status, Resend ID) is logged.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-72 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-600">
                    <th className="py-2 px-3">Recipient</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3">Message ID</th>
                    <th className="py-2 px-3">Sent At</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {sendLogs.map((l) => (
                    <tr key={l.id}>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-800">{l.recipientEmail}</td>
                      <td className="py-2 px-3 capitalize font-medium">{l.status}</td>
                      <td className="py-2 px-3 font-mono text-[10.5px] text-slate-500 truncate max-w-[120px]">
                        {l.resendMessageId || '—'}
                      </td>
                      <td className="py-2 px-3 text-[11px] text-slate-500 whitespace-nowrap">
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
  const first20 = plan.previewRows.slice(0, 20);
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5">
        <div className="flex flex-wrap gap-2">
          <span className="text-emerald-700 font-semibold">Ready: {plan.counts.ready}</span>
          <span className="text-slate-600">Duplicates: {plan.counts.duplicateInBatch + plan.counts.alreadySubscribed}</span>
          <span className="text-red-700">Suppressed: {plan.counts.suppressed}</span>
          <span className="text-amber-800">Invalid: {plan.counts.invalid}</span>
        </div>
        <button
          type="button"
          disabled={isImporting || (plan.counts.ready === 0 && plan.counts.invalid === 0)}
          onClick={onCommit}
          className="px-2.5 py-1 rounded bg-[#0F2A44] text-white font-semibold hover:bg-[#163b5f] disabled:opacity-50"
        >
          {isImporting
            ? progressText || 'Importing...'
            : `Commit ${plan.counts.ready} Ready Contact${plan.counts.ready === 1 ? '' : 's'}`}
        </button>
      </div>

      <div className="border border-slate-200 rounded overflow-x-auto max-h-56 overflow-y-auto">
        <table className="w-full text-left border-collapse text-[11px]">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <th className="py-1.5 px-2">#</th>
              <th className="py-1.5 px-2">Email</th>
              <th className="py-1.5 px-2">Name</th>
              <th className="py-1.5 px-2">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {first20.map((row) => {
              const badge = PREVIEW_ROW_BADGE[row.status];
              return (
                <tr key={row.rowNumber}>
                  <td className="py-1.5 px-2 text-slate-400 tabular-nums">{row.rowNumber}</td>
                  <td className="py-1.5 px-2 font-mono text-slate-900 truncate max-w-[160px]">
                    {row.email || row.rawEmail || '—'}
                  </td>
                  <td className="py-1.5 px-2 text-slate-600 truncate max-w-[100px]">{row.name || '—'}</td>
                  <td className="py-1.5 px-2">
                    <span className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border ${badge.cls}`}>
                      {badge.label}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {plan.previewRows.length > 20 && (
        <p className="text-[10.5px] text-slate-500">
          Showing first 20 of {plan.previewRows.length} parsed rows.
        </p>
      )}
    </div>
  );
};
