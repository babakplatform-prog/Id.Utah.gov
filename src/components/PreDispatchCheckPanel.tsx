import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Download,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  EmailBlacklistEntry,
  NewsletterSubscriberRecord,
  PreDispatchCheckReport,
  PreDispatchFlagCategory,
  PreDispatchFlaggedItem,
  SubscriberCountsSummary,
  SubscriberTagCount,
} from '../types/portal';
import {
  buildFlaggedRecipientsCsv,
  evaluateRecipientsPreDispatch,
  filterAudienceSubscribers,
} from '../utils/preDispatchCheck';
import { inspectEmailSpamRisk } from '../utils/portalLogic';
import { readApiJson } from '../utils/apiClient';

interface PreDispatchCheckPanelProps {
  subscribers: NewsletterSubscriberRecord[];
  setSubscribers: React.Dispatch<React.SetStateAction<NewsletterSubscriberRecord[]>>;
  blacklist: EmailBlacklistEntry[];
  setBlacklist: React.Dispatch<React.SetStateAction<EmailBlacklistEntry[]>>;
  audienceTag: string;
  audienceTotalCount?: number;
  draft: {
    fromEmail: string;
    replyTo: string;
    subject: string;
    previewText: string;
    bodyText: string;
    ctaLabel: string;
    ctaUrl: string;
    physicalAddress: string;
  };
  excludeFlagged: boolean;
  setExcludeFlagged: React.Dispatch<React.SetStateAction<boolean>>;
  authedFetch: (path: string, init?: RequestInit) => Promise<Response>;
  showStatusMessage: (text: string, tone?: 'success' | 'error' | 'info') => void;
  onServerReportChange?: (report: PreDispatchCheckReport | null) => void;
  onCountsUpdated?: (counts?: SubscriberCountsSummary, tagCounts?: SubscriberTagCount[]) => void;
}

type FlagFilterTab =
  | 'all'
  | 'invalid_syntax'
  | 'disposable_domain'
  | 'blacklisted'
  | 'no_mx_record'
  | 'domain_typo';

const CATEGORY_BADGE: Record<PreDispatchFlagCategory, { label: string; cls: string }> = {
  invalid_syntax: {
    label: 'Invalid Syntax',
    cls: 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-400 border-red-200 dark:border-red-900/70',
  },
  disposable_domain: {
    label: 'Disposable',
    cls: 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-900/70',
  },
  blacklisted: {
    label: 'Blacklisted',
    cls: 'bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border-rose-300 dark:border-rose-800/80',
  },
  no_mx_record: {
    label: 'Bounce / No MX',
    cls: 'bg-orange-50 dark:bg-orange-950/50 text-orange-800 dark:text-orange-300 border-orange-200 dark:border-orange-800/80',
  },
  suppressed_status: {
    label: 'Suppressed',
    cls: 'bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700',
  },
  domain_typo: {
    label: 'Domain Typo',
    cls: 'bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-300 border-sky-200 dark:border-sky-900/70',
  },
};

function downloadCsv(filename: string, csvText: string) {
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

export const PreDispatchCheckPanel: React.FC<PreDispatchCheckPanelProps> = ({
  subscribers,
  setSubscribers,
  blacklist,
  setBlacklist,
  audienceTag,
  audienceTotalCount,
  draft,
  excludeFlagged,
  setExcludeFlagged,
  authedFetch,
  showStatusMessage,
  onServerReportChange,
  onCountsUpdated,
}) => {
  const [isScanningServer, setIsScanningServer] = useState(false);
  const [serverReport, setServerReport] = useState<PreDispatchCheckReport | null>(null);
  const [filterTab, setFilterTab] = useState<FlagFilterTab>('all');
  const [showFlaggedList, setShowFlaggedList] = useState(true);
  const [showBlacklistManager, setShowBlacklistManager] = useState(false);

  // Blacklist Manager state
  const [blacklistInput, setBlacklistInput] = useState('');
  const [blacklistReason, setBlacklistReason] = useState('');
  const [blacklistSearch, setBlacklistSearch] = useState('');
  const [isSavingBlacklist, setIsSavingBlacklist] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [isQuarantiningAll, setIsQuarantiningAll] = useState(false);

  const [showSpamDetails, setShowSpamDetails] = useState(true);

  const audienceRecipients = useMemo(
    () => filterAudienceSubscribers(subscribers, audienceTag),
    [subscribers, audienceTag]
  );

  // Live pre-dispatch content spam risk inspection (subject, preheader, body, links, subdomain & footer)
  const contentSpamRisk = useMemo(
    () =>
      inspectEmailSpamRisk({
        fromEmail: draft.fromEmail,
        replyTo: draft.replyTo,
        subject: draft.subject,
        previewText: draft.previewText,
        bodyText: draft.bodyText,
        ctaLabel: draft.ctaLabel,
        ctaUrl: draft.ctaUrl,
        physicalAddress: draft.physicalAddress,
      }),
    [draft]
  );

  // Instant live local evaluation (updates immediately when subscribers, audienceTag, or blacklist change)
  const localReport = useMemo(
    () =>
      evaluateRecipientsPreDispatch({
        recipients: audienceRecipients,
        blacklist,
        audienceTag,
      }),
    [audienceRecipients, blacklist, audienceTag]
  );

  const effectiveAudienceCount = Math.max(audienceRecipients.length, audienceTotalCount ?? 0);

  // Use server MX-enriched report if it matches the current audience & recipient count; otherwise fall back to live local report
  const activeReport = useMemo(() => {
    if (
      serverReport &&
      serverReport.audienceTag === audienceTag &&
      serverReport.totalScanned === effectiveAudienceCount
    ) {
      return serverReport;
    }
    return localReport;
  }, [serverReport, audienceTag, effectiveAudienceCount, localReport]);

  const filteredFlaggedItems = useMemo(() => {
    if (filterTab === 'all') return activeReport.flaggedItems;
    return activeReport.flaggedItems.filter((item) => item.categories.includes(filterTab));
  }, [activeReport.flaggedItems, filterTab]);

  const filteredBlacklist = useMemo(() => {
    const q = blacklistSearch.trim().toLowerCase();
    if (!q) return blacklist;
    return blacklist.filter(
      (b) =>
        b.pattern.toLowerCase().includes(q) ||
        b.reason.toLowerCase().includes(q) ||
        b.matchType.includes(q)
    );
  }, [blacklist, blacklistSearch]);

  const handleRunDeepScan = async () => {
    setIsScanningServer(true);
    try {
      const res = await authedFetch('/api/admin/newsletter/pre-dispatch-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audienceTag,
          checkMx: true,
          ...draft,
        }),
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        report?: PreDispatchCheckReport;
        blacklist?: EmailBlacklistEntry[];
      }>(res);
      if (!ok || !data.report) {
        showStatusMessage(data.error || 'Pre-dispatch scan failed.', 'error');
        return;
      }
      if (Array.isArray(data.blacklist)) {
        setBlacklist(data.blacklist);
      }
      setServerReport(data.report);
      onServerReportChange?.(data.report);
      setShowFlaggedList(data.report.flaggedCount > 0);
      showStatusMessage(
        data.report.blockedCount > 0
          ? `Pre-dispatch scan complete: ${data.report.blockedCount} high-risk email${
              data.report.blockedCount === 1 ? '' : 's'
            } flagged across ${data.report.totalScanned} recipients (${data.report.mxDomainsChecked} domains MX-checked).`
          : `Pre-dispatch scan passed: ${data.report.cleanCount} clean recipients verified (${data.report.mxDomainsChecked} custom domains MX-checked).`,
        data.report.blockedCount > 0 ? 'info' : 'success'
      );
    } catch (err) {
      showStatusMessage(
        err instanceof Error ? err.message : 'Network error running pre-dispatch scan.',
        'error'
      );
    } finally {
      setIsScanningServer(false);
    }
  };

  const handleAddBlacklist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!blacklistInput.trim()) return;
    setIsSavingBlacklist(true);
    try {
      const res = await authedFetch('/api/admin/newsletter/blacklist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawInput: blacklistInput,
          reason: blacklistReason.trim() || 'Blocked via Pre-Dispatch Hygiene Manager',
        }),
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        message?: string;
        blacklist?: EmailBlacklistEntry[];
      }>(res);
      if (!ok) {
        showStatusMessage(data.error || 'Could not add blacklist entries.', 'error');
        return;
      }
      if (Array.isArray(data.blacklist)) {
        setBlacklist(data.blacklist);
      }
      setServerReport(null);
      setBlacklistInput('');
      setBlacklistReason('');
      showStatusMessage(data.message || 'Blacklist updated.', 'success');
    } catch (err) {
      showStatusMessage(
        err instanceof Error ? err.message : 'Network error saving blacklist.',
        'error'
      );
    } finally {
      setIsSavingBlacklist(false);
    }
  };

  const handleDeleteBlacklistEntry = async (id: string) => {
    setBusyActionId(id);
    try {
      const res = await authedFetch(`/api/admin/newsletter/blacklist/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        message?: string;
        blacklist?: EmailBlacklistEntry[];
      }>(res);
      if (!ok) {
        showStatusMessage(data.error || 'Could not remove blacklist entry.', 'error');
        return;
      }
      if (Array.isArray(data.blacklist)) {
        setBlacklist(data.blacklist);
      }
      setServerReport(null);
      showStatusMessage(data.message || 'Removed from blacklist.', 'info');
    } catch (err) {
      showStatusMessage(
        err instanceof Error ? err.message : 'Network error removing blacklist entry.',
        'error'
      );
    } finally {
      setBusyActionId(null);
    }
  };

  const handleBlacklistSingleItem = async (item: PreDispatchFlaggedItem) => {
    setBusyActionId(`bl_${item.subscriberId}`);
    try {
      const res = await authedFetch('/api/admin/newsletter/blacklist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawInput: item.email,
          reason: item.reasons[0] || 'Flagged in pre-dispatch check',
        }),
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        message?: string;
        blacklist?: EmailBlacklistEntry[];
      }>(res);
      if (!ok) {
        showStatusMessage(data.error || 'Could not blacklist email.', 'error');
        return;
      }
      if (Array.isArray(data.blacklist)) {
        setBlacklist(data.blacklist);
      }
      setServerReport(null);
      showStatusMessage(data.message || `Blacklisted ${item.email}.`, 'info');
    } catch (err) {
      showStatusMessage(
        err instanceof Error ? err.message : 'Network error blacklisting email.',
        'error'
      );
    } finally {
      setBusyActionId(null);
    }
  };

  const handleQuarantineSubscribers = async (
    subscriberIds: string[],
    addToBlacklist = false
  ) => {
    if (subscriberIds.length === 0) return;
    const isBulk = subscriberIds.length > 1;
    if (isBulk) setIsQuarantiningAll(true);
    else setBusyActionId(`sup_${subscriberIds[0]}`);

    try {
      const res = await authedFetch('/api/admin/newsletter/subscribers/bulk-suppress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscriberIds,
          action: 'bounced',
          addToBlacklist,
          reason: 'Quarantined by pre-dispatch spam & bounce check',
        }),
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        message?: string;
        subscribers?: NewsletterSubscriberRecord[];
        blacklist?: EmailBlacklistEntry[];
        subscriberCounts?: SubscriberCountsSummary;
        tagCounts?: SubscriberTagCount[];
      }>(res);
      if (!ok) {
        showStatusMessage(data.error || 'Could not suppress flagged recipients.', 'error');
        return;
      }
      if (Array.isArray(data.subscribers)) {
        setSubscribers(data.subscribers);
      }
      if (Array.isArray(data.blacklist)) {
        setBlacklist(data.blacklist);
      }
      onCountsUpdated?.(data.subscriberCounts, data.tagCounts);
      setServerReport(null);
      showStatusMessage(data.message || 'Flagged recipients quarantined.', 'success');
    } catch (err) {
      showStatusMessage(
        err instanceof Error ? err.message : 'Network error quarantining recipients.',
        'error'
      );
    } finally {
      setIsQuarantiningAll(false);
      setBusyActionId(null);
    }
  };

  const handleExportFlaggedCsv = () => {
    if (activeReport.flaggedItems.length === 0) return;
    const csv = buildFlaggedRecipientsCsv(activeReport.flaggedItems);
    downloadCsv('pre-dispatch-flagged-emails.csv', csv);
    showStatusMessage(
      `Exported ${activeReport.flaggedItems.length} flagged recipient${
        activeReport.flaggedItems.length === 1 ? '' : 's'
      } to CSV.`,
      'info'
    );
  };

  const hasBlocked = activeReport.blockedCount > 0;
  const hasWarnings = activeReport.warningCount > 0;
  const hasSpamRisk = contentSpamRisk.status !== 'pass';
  const bounceAndBlacklistCount =
    activeReport.counts.blacklisted + activeReport.counts.noMxRecord;

  return (
    <div
      className={`rounded-lg border p-3.5 space-y-3 text-xs ${
        hasBlocked || contentSpamRisk.status === 'fail'
          ? 'border-amber-300 dark:border-amber-800/70 bg-amber-50/40 dark:bg-amber-950/25'
          : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60'
      }`}
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {hasBlocked || contentSpamRisk.status === 'fail' ? (
            <ShieldAlert className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
          ) : (
            <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-bold text-slate-900 dark:text-slate-100">
                Pre-Dispatch Spam &amp; Bounce Risk Checker
              </span>
              <span
                className={`px-2 py-0.5 text-[10.5px] font-bold rounded border tabular-nums ${
                  contentSpamRisk.status === 'pass'
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/70'
                    : contentSpamRisk.status === 'warn'
                    ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-900/70'
                    : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-900/70'
                }`}
              >
                Spam Score {contentSpamRisk.score}/100
              </span>
              {activeReport.totalScanned === 0 ? (
                <span className="px-2 py-0.5 text-[10.5px] font-semibold rounded border bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800">
                  No Recipients Selected
                </span>
              ) : hasBlocked ? (
                <span className="px-2 py-0.5 text-[10.5px] font-bold rounded border bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-900/70 tabular-nums">
                  {activeReport.blockedCount} Bounce/Spam Flagged
                  {hasWarnings ? ` · ${activeReport.warningCount} Typo` : ''}
                </span>
              ) : hasWarnings ? (
                <span className="px-2 py-0.5 text-[10.5px] font-bold rounded border bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-300 border-sky-200 dark:border-sky-900/70 tabular-nums">
                  List Clean · {activeReport.warningCount} Typo Warning
                  {activeReport.warningCount === 1 ? '' : 's'}
                </span>
              ) : (
                <span className="px-2 py-0.5 text-[10.5px] font-bold rounded border bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/70">
                  All {activeReport.cleanCount} Clean
                </span>
              )}
              {activeReport.mxChecked && (
                <span className="text-[10.5px] text-slate-500 dark:text-slate-400">
                  MX verified ({activeReport.mxDomainsChecked} domain
                  {activeReport.mxDomainsChecked === 1 ? '' : 's'})
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
              Checks draft content for spam triggers and screens recipients for syntax errors, disposable domains, blacklists, and missing MX records.
              {effectiveAudienceCount > audienceRecipients.length &&
                (!serverReport || serverReport.audienceTag !== audienceTag) && (
                  <span className="block text-[10.5px] font-medium text-[#0066CC] dark:text-sky-400 mt-0.5">
                    Local preview covers {audienceRecipients.length.toLocaleString()} loaded contacts — click{' '}
                    <strong>Run Full Scan (+ MX)</strong> to verify all {effectiveAudienceCount.toLocaleString()} matching DB recipients.
                  </span>
                )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={isScanningServer || effectiveAudienceCount === 0}
            onClick={handleRunDeepScan}
            className="inline-flex items-center gap-1.5 h-7.5 px-2.5 rounded border border-[#0F2A44] bg-[#0F2A44] text-white hover:bg-[#163b5f] text-[11px] font-semibold disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3 h-3 ${isScanningServer ? 'animate-spin' : ''}`} />
            <span>{isScanningServer ? 'Scanning MX...' : 'Run Full Scan (+ MX)'}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowBlacklistManager((v) => !v)}
            className={`inline-flex items-center gap-1.5 h-7.5 px-2.5 rounded border text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
              showBlacklistManager
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/60'
            }`}
          >
            <Ban className="w-3 h-3" />
            <span>Blacklist ({blacklist.length})</span>
          </button>
        </div>
      </div>

      {/* Draft Content Spam Risk Readout */}
      <div
        className={`rounded-md border px-3 py-2 space-y-1.5 ${
          contentSpamRisk.status === 'pass'
            ? 'border-emerald-200/80 dark:border-emerald-900/70 bg-emerald-50/50 dark:bg-emerald-950/25'
            : contentSpamRisk.status === 'warn'
            ? 'border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/35'
            : 'border-rose-200 dark:border-rose-900/70 bg-rose-50/70 dark:bg-rose-950/35'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            {contentSpamRisk.status === 'pass' ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : contentSpamRisk.status === 'warn' ? (
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            ) : (
              <XCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
            )}
            <span className="text-[11px] font-semibold text-slate-900 dark:text-slate-100">
              Draft Content Spam Risk:{' '}
              <span
                className={
                  contentSpamRisk.status === 'pass'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : contentSpamRisk.status === 'warn'
                    ? 'text-amber-800 dark:text-amber-300'
                    : 'text-rose-700 dark:text-rose-300'
                }
              >
                {contentSpamRisk.status === 'pass'
                  ? 'Low Risk (Spam-Safe)'
                  : contentSpamRisk.status === 'warn'
                  ? `Moderate Risk (${contentSpamRisk.warnings.length} notice${contentSpamRisk.warnings.length === 1 ? '' : 's'})`
                  : `High Risk (${contentSpamRisk.warnings.length} issue${contentSpamRisk.warnings.length === 1 ? '' : 's'})`}
              </span>
            </span>
          </div>
          {hasSpamRisk && (
            <button
              type="button"
              onClick={() => setShowSpamDetails((v) => !v)}
              className="text-[10.5px] font-semibold text-slate-700 dark:text-slate-300 hover:underline cursor-pointer"
            >
              {showSpamDetails ? 'Hide details' : 'Show details'}
            </button>
          )}
        </div>

        {contentSpamRisk.warnings.length === 0 ? (
          <p className="text-[10.5px] text-emerald-800 dark:text-emerald-300">
            Subject, body copy, links, sending subdomain, and compliance footer passed all anti-spam checks.
          </p>
        ) : (
          showSpamDetails && (
            <ul className="space-y-1 pt-1 border-t border-slate-200/70 dark:border-slate-700/60">
              {contentSpamRisk.warnings.map((w, idx) => (
                <li key={`${w.code}-${idx}`} className="text-[10.5px] leading-snug text-slate-800 dark:text-slate-200">
                  <span
                    className={`font-semibold ${
                      w.level === 'fail'
                        ? 'text-rose-700 dark:text-rose-300'
                        : 'text-amber-800 dark:text-amber-300'
                    }`}
                  >
                    {w.level === 'fail' ? 'High:' : 'Notice:'}
                  </span>{' '}
                  {w.message}{' '}
                  {w.fix && <span className="text-slate-500 dark:text-slate-400">— {w.fix}</span>}
                </li>
              ))}
            </ul>
          )
        )}
      </div>

      {/* Breakdown Counters */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623] px-2.5 py-2">
          <div className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">Clean to Send</div>
          <div className="text-sm font-bold text-emerald-700 dark:text-emerald-400 tabular-nums mt-0.5">
            {activeReport.cleanCount.toLocaleString()}
          </div>
        </div>
        <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623] px-2.5 py-2">
          <div className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">Invalid Syntax</div>
          <div
            className={`text-sm font-bold tabular-nums mt-0.5 ${
              activeReport.counts.invalidSyntax > 0 ? 'text-red-700 dark:text-red-400' : 'text-slate-800 dark:text-slate-200'
            }`}
          >
            {activeReport.counts.invalidSyntax.toLocaleString()}
          </div>
        </div>
        <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623] px-2.5 py-2">
          <div className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">Disposable Domains</div>
          <div
            className={`text-sm font-bold tabular-nums mt-0.5 ${
              activeReport.counts.disposableDomain > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-slate-800 dark:text-slate-200'
            }`}
          >
            {activeReport.counts.disposableDomain.toLocaleString()}
          </div>
        </div>
        <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623] px-2.5 py-2">
          <div className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">Blacklisted / Bounce</div>
          <div
            className={`text-sm font-bold tabular-nums mt-0.5 ${
              bounceAndBlacklistCount > 0 ? 'text-rose-700 dark:text-rose-400' : 'text-slate-800 dark:text-slate-200'
            }`}
          >
            {bounceAndBlacklistCount.toLocaleString()}
            {activeReport.counts.domainTypo > 0 && (
              <span className="text-[10px] font-semibold text-sky-700 dark:text-sky-300 ml-1.5">
                +{activeReport.counts.domainTypo} typo
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Auto-Exclude Protection Toggle */}
      <label className="flex items-start gap-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623] px-2.5 py-2 cursor-pointer">
        <input
          type="checkbox"
          checked={excludeFlagged}
          onChange={(e) => setExcludeFlagged(e.target.checked)}
          className="mt-0.5 accent-[#0F2A44]"
        />
        <span className="text-[11px] text-slate-700 dark:text-slate-300 leading-snug">
          <strong className="text-slate-900 dark:text-slate-100">
            Automatically exclude flagged addresses before dispatching batches
          </strong>{' '}
          (enforced server-side on broadcast batches and automated drip waves).
          {hasBlocked && excludeFlagged && (
            <span className="block text-[10.5px] text-emerald-800 dark:text-emerald-300 font-semibold mt-0.5">
              Dispatch will send to {activeReport.cleanCount.toLocaleString()} clean recipient
              {activeReport.cleanCount === 1 ? '' : 's'} and skip {activeReport.blockedCount}{' '}
              flagged address{activeReport.blockedCount === 1 ? '' : 'es'}.
            </span>
          )}
        </span>
      </label>

      {/* Flagged Recipients Table */}
      {activeReport.flaggedItems.length > 0 && (
        <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623] overflow-hidden">
          <div className="px-3 py-2 bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: 'all', label: `All (${activeReport.flaggedItems.length})` },
                  { id: 'invalid_syntax', label: `Syntax (${activeReport.counts.invalidSyntax})` },
                  { id: 'disposable_domain', label: `Disposable (${activeReport.counts.disposableDomain})` },
                  { id: 'blacklisted', label: `Blacklisted (${activeReport.counts.blacklisted})` },
                  { id: 'no_mx_record', label: `No MX (${activeReport.counts.noMxRecord})` },
                  ...(activeReport.counts.domainTypo > 0
                    ? [{ id: 'domain_typo' as const, label: `Typos (${activeReport.counts.domainTypo})` }]
                    : []),
                ] as Array<{ id: FlagFilterTab; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setFilterTab(tab.id);
                    setShowFlaggedList(true);
                  }}
                  className={`px-2 py-0.5 rounded text-[10.5px] font-semibold border cursor-pointer ${
                    filterTab === tab.id
                      ? 'bg-[#0F2A44] text-white border-[#0F2A44]'
                      : 'bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {activeReport.blockedRecipientIds.length > 0 && (
                <button
                  type="button"
                  disabled={isQuarantiningAll}
                  onClick={() =>
                    handleQuarantineSubscribers(activeReport.blockedRecipientIds, false)
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-[10.5px] font-semibold disabled:opacity-50 cursor-pointer"
                >
                  <XCircle className="w-3 h-3" />
                  <span>
                    {isQuarantiningAll
                      ? 'Quarantining...'
                      : `Suppress ${activeReport.blockedRecipientIds.length} Flagged`}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={handleExportFlaggedCsv}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60 text-[10.5px] font-semibold cursor-pointer"
              >
                <Download className="w-3 h-3" />
                <span>Flagged CSV</span>
              </button>
              <button
                type="button"
                onClick={() => setShowFlaggedList((v) => !v)}
                className="text-[10.5px] font-semibold text-[#0066CC] dark:text-sky-400 hover:underline px-1 cursor-pointer"
              >
                {showFlaggedList ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>

          {showFlaggedList && (
            <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
              {filteredFlaggedItems.length === 0 ? (
                <div className="px-3 py-4 text-center text-[11px] text-slate-500 dark:text-slate-400">
                  No recipients match this flag category.
                </div>
              ) : (
                filteredFlaggedItems.slice(0, 150).map((item) => {
                  const isBlacklisted = item.categories.includes('blacklisted');
                  const rowBusy =
                    busyActionId === `bl_${item.subscriberId}` ||
                    busyActionId === `sup_${item.subscriberId}`;
                  return (
                    <div
                      key={item.subscriberId}
                      className="px-3 py-2 flex flex-wrap items-start justify-between gap-2 hover:bg-slate-50/70 dark:hover:bg-slate-800/50"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 break-all">
                            {item.email}
                          </span>
                          {item.waveTag && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-800 text-[10px] font-mono text-slate-600 dark:text-slate-400">
                              #{item.waveTag}
                            </span>
                          )}
                          {item.categories.map((cat) => {
                            const badge = CATEGORY_BADGE[cat];
                            return (
                              <span
                                key={cat}
                                className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${badge.cls}`}
                              >
                                {badge.label}
                              </span>
                            );
                          })}
                        </div>
                        <div className="text-[10.5px] text-slate-600 dark:text-slate-400">
                          {item.reasons.join(' · ')}
                          {item.suggestedFix && (
                            <span className="ml-1.5 text-sky-700 dark:text-sky-300 font-semibold">
                              Did you mean <span className="font-mono">{item.suggestedFix}</span>?
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {!isBlacklisted && (
                          <button
                            type="button"
                            disabled={rowBusy}
                            onClick={() => handleBlacklistSingleItem(item)}
                            className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] hover:bg-slate-100 dark:hover:bg-slate-800 text-[10.5px] font-semibold text-slate-700 dark:text-slate-300 disabled:opacity-50 cursor-pointer"
                          >
                            Blacklist
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() => handleQuarantineSubscribers([item.subscriberId], false)}
                          className="px-2 py-0.5 rounded border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-[10.5px] font-semibold text-amber-900 dark:text-amber-200 disabled:opacity-50 cursor-pointer"
                        >
                          Suppress
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
              {filteredFlaggedItems.length > 150 && (
                <div className="px-3 py-2 text-center text-[10.5px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900/70">
                  Showing first 150 of {filteredFlaggedItems.length} flagged emails. Export Flagged CSV for the full list.
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Collapsible Email & Domain Blacklist Manager */}
      {showBlacklistManager && (
        <div className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <Ban className="w-3.5 h-3.5 text-rose-700" />
                <span>Persistent Email &amp; Domain Blacklist ({blacklist.length})</span>
              </h4>
              <p className="text-[10.5px] text-slate-500 dark:text-slate-400">
                Add exact emails (<code>spam@example.com</code>) or entire domains (<code>@bad-domain.com</code> or <code>bad-domain.com</code>). Matched addresses are flagged and blocked before batch dispatch.
              </p>
            </div>
          </div>

          <form onSubmit={handleAddBlacklist} className="space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div className="sm:col-span-2">
                <label htmlFor="bl-input" className="block text-[10.5px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Email(s) or Domain(s) — one per line or comma-separated
                </label>
                <textarea
                  id="bl-input"
                  rows={2}
                  value={blacklistInput}
                  onChange={(e) => setBlacklistInput(e.target.value)}
                  placeholder="bad@domain.com, @spam-network.org, throwaway-domain.net"
                  className="w-full p-2 text-xs font-mono border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                />
              </div>
              <div className="flex flex-col justify-between gap-2">
                <div>
                  <label htmlFor="bl-reason" className="block text-[10.5px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Reason (optional)
                  </label>
                  <input
                    id="bl-reason"
                    type="text"
                    value={blacklistReason}
                    onChange={(e) => setBlacklistReason(e.target.value)}
                    placeholder="Hard bounce / spam trap"
                    className="w-full h-8 px-2 text-xs border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={isSavingBlacklist || !blacklistInput.trim()}
                  className="h-8 px-3 rounded bg-rose-700 text-white hover:bg-rose-800 text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {isSavingBlacklist ? 'Adding...' : 'Add to Blacklist'}
                </button>
              </div>
            </div>
          </form>

          {blacklist.length > 0 && (
            <div className="space-y-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                <input
                  type="text"
                  value={blacklistSearch}
                  onChange={(e) => setBlacklistSearch(e.target.value)}
                  placeholder="Filter blacklisted emails or domains..."
                  className="w-full h-7.5 pl-8 pr-2.5 text-[11px] border border-slate-200 dark:border-slate-800 rounded focus:outline-none focus:border-[#0F2A44]"
                />
              </div>

              <div className="max-h-40 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded divide-y divide-slate-100 dark:divide-slate-800/70">
                {filteredBlacklist.map((entry) => (
                  <div
                    key={entry.id}
                    className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                  >
                    <div className="min-w-0 flex flex-wrap items-center gap-1.5">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold uppercase border ${
                          entry.matchType === 'domain'
                            ? 'bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 border-purple-200 dark:border-purple-900/70'
                            : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-900/70'
                        }`}
                      >
                        {entry.matchType}
                      </span>
                      <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                        {entry.matchType === 'domain' ? `@${entry.pattern}` : entry.pattern}
                      </span>
                      {entry.reason && (
                        <span className="text-slate-500 dark:text-slate-400 truncate">— {entry.reason}</span>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={busyActionId === entry.id}
                      onClick={() => handleDeleteBlacklistEntry(entry.id)}
                      title="Remove from blacklist"
                      className="p-1 text-slate-400 hover:text-red-600 disabled:opacity-40 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                {filteredBlacklist.length === 0 && (
                  <div className="px-3 py-3 text-center text-[11px] text-slate-500 dark:text-slate-400">
                    No blacklist entries match "{blacklistSearch}".
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Clean pass notice when no issues and audience > 0 */}
      {activeReport.totalScanned > 0 && activeReport.flaggedItems.length === 0 && (
        <div className="flex items-center gap-2 text-[11px] text-emerald-800 dark:text-emerald-300">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span>
            No syntax errors, disposable domains, or blacklisted addresses found in the selected audience.
          </span>
        </div>
      )}

      {hasWarnings && !hasBlocked && (
        <div className="flex items-center gap-2 text-[11px] text-sky-900 dark:text-sky-200">
          <AlertTriangle className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
          <span>
            Potential consumer domain typos detected above. Review before sending to prevent avoidable hard bounces.
          </span>
        </div>
      )}
    </div>
  );
};
