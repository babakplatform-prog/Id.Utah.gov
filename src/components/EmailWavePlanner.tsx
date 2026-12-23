import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Clock,
  Database,
  Download,
  FileSpreadsheet,
  Layers,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { AnimatedCounter } from './AnimatedCounter';
import type {
  EmailWaveRecord,
  NewsletterSubscriberRecord,
  SubscriberCountsSummary,
  SubscriberTagCount,
} from '../types/portal';
import {
  buildSubscribersCsv,
  computeWavePartitionPlan,
  normalizeWaveKey,
  parseSubscriberBulkInput,
  type WavePartitionStrategy,
} from '../utils/portalLogic';
import {
  cleanEmailCandidate,
  detectColumnMapping,
  isValidSubscriberEmail,
  parseDelimitedMatrix,
} from '../utils/subscriberImport';
import { parseXlsxBufferToRows } from '../utils/xlsxReader';
import { readApiJson } from '../utils/apiClient';
import {
  estimateSplitWrites,
  readDailyWriteGuardState,
  recordDailyWriteGuardEvent,
  shouldRequireHeavyWriteConfirm,
} from '../utils/writeQuotaGuard';

interface EmailWavePlannerProps {
  emailWaves: EmailWaveRecord[];
  subscribers: NewsletterSubscriberRecord[];
  totalActiveSubscribers?: number;
  authedFetch: (path: string, init?: RequestInit) => Promise<Response>;
  onWavesUpdated: (
    waves: EmailWaveRecord[],
    subscribers?: NewsletterSubscriberRecord[],
    subscriberCounts?: SubscriberCountsSummary,
    tagCounts?: SubscriberTagCount[]
  ) => void;
  onTargetWaveInComposer: (wave: EmailWaveRecord, automate: boolean) => void;
  showStatusMessage: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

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

function formatIntervalLabel(minutes: number): string {
  if (minutes >= 1440 && minutes % 1440 === 0) {
    const days = minutes / 1440;
    return `${days}d`;
  }
  if (minutes >= 60 && minutes % 60 === 0) {
    return `${minutes / 60}h`;
  }
  return `${minutes}m`;
}

export const EmailWavePlanner: React.FC<EmailWavePlannerProps> = ({
  emailWaves,
  subscribers,
  totalActiveSubscribers,
  authedFetch,
  onWavesUpdated,
  onTargetWaveInComposer,
  showStatusMessage,
}) => {
  const nextDefaultWaveNum = emailWaves.length + 1;
  const [selectedExistingWave, setSelectedExistingWave] = useState<string>('__new__');
  const [waveKeyInput, setWaveKeyInput] = useState(`wave-${nextDefaultWaveNum}`);
  const [waveLabelInput, setWaveLabelInput] = useState(`Wave ${nextDefaultWaveNum}`);
  const [waveTargetSize, setWaveTargetSize] = useState(50);
  const [waveIntervalMinutes, setWaveIntervalMinutes] = useState(45);
  const [waveNotes, setWaveNotes] = useState('');
  const [waveBulkText, setWaveBulkText] = useState('');
  const [isSavingWave, setIsSavingWave] = useState(false);

  const [strategy, setStrategy] = useState<WavePartitionStrategy>('fixed_size');
  const [fixedSize, setFixedSize] = useState(50);
  const [autoIntervalMinutes, setAutoIntervalMinutes] = useState(15);
  const [onlyUnassigned, setOnlyUnassigned] = useState(false);
  const [isAutoStructuring, setIsAutoStructuring] = useState(false);
  const [confirmHeavySplit, setConfirmHeavySplit] = useState(false);

  const [expandedWaveKey, setExpandedWaveKey] = useState<string | null>(null);
  const [busyDeleteKey, setBusyDeleteKey] = useState<string | null>(null);
  const [plannerFeedback, setPlannerFeedback] = useState<{
    text: string;
    tone: 'success' | 'error' | 'info';
  } | null>(null);

  // 10,000+ CSV / XLSX Direct Wave Splitter state
  const [csvFileName, setCsvFileName] = useState('');
  const [csvEntries, setCsvEntries] = useState<Array<{ email: string; name: string }>>([]);
  const [csvStats, setCsvStats] = useState<{
    totalRows: number;
    duplicatesRemoved: number;
    invalidSkipped: number;
  } | null>(null);
  const [csvStrategy, setCsvStrategy] = useState<WavePartitionStrategy>('progressive_warmup');
  const [csvFixedSize, setCsvFixedSize] = useState(500);
  const [csvIntervalMinutes, setCsvIntervalMinutes] = useState(45);
  const [csvStartWaveNumber, setCsvStartWaveNumber] = useState(1);
  const [csvSplitProgress, setCsvSplitProgress] = useState<{
    active: boolean;
    currentWaveIndex: number;
    totalWaves: number;
    currentWaveKey: string;
    loggedCount: number;
    totalCount: number;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bulkCsvInputRef = useRef<HTMLInputElement | null>(null);

  const activeSubscribers = useMemo(
    () => subscribers.filter((s) => s.status === 'subscribed'),
    [subscribers]
  );

  const effectiveActiveCount = Math.max(activeSubscribers.length, totalActiveSubscribers ?? 0);

  const unassignedActiveCount = useMemo(
    () => activeSubscribers.filter((s) => !s.tags.some((t) => t.startsWith('wave-'))).length,
    [activeSubscribers]
  );

  const parsedBulkPreview = useMemo(
    () => parseSubscriberBulkInput(waveBulkText),
    [waveBulkText]
  );

  const autoCandidateCount = onlyUnassigned ? unassignedActiveCount : effectiveActiveCount;

  const autoPlanPreview = useMemo(
    () => computeWavePartitionPlan(autoCandidateCount, strategy, fixedSize),
    [autoCandidateCount, strategy, fixedSize]
  );

  const membersByWaveKey = useMemo(() => {
    const map = new Map<string, NewsletterSubscriberRecord[]>();
    for (const sub of subscribers) {
      for (const tag of sub.tags) {
        const list = map.get(tag) ?? [];
        list.push(sub);
        map.set(tag, list);
      }
    }
    return map;
  }, [subscribers]);

  const handleSelectWaveDropdown = (val: string) => {
    setSelectedExistingWave(val);
    if (val === '__new__') {
      const n = emailWaves.length + 1;
      setWaveKeyInput(`wave-${n}`);
      setWaveLabelInput(`Wave ${n}`);
      setWaveTargetSize(50);
      setWaveIntervalMinutes(45);
      setWaveNotes('');
    } else {
      const found = emailWaves.find((w) => w.waveKey === val);
      if (found) {
        setWaveKeyInput(found.waveKey);
        setWaveLabelInput(found.label);
        setWaveTargetSize(found.targetSize);
        setWaveIntervalMinutes(found.recommendedIntervalMinutes);
        setWaveNotes(found.notes);
      }
    }
  };

  const csvWavePlan = useMemo(
    () => computeWavePartitionPlan(csvEntries.length, csvStrategy, csvFixedSize),
    [csvEntries.length, csvStrategy, csvFixedSize]
  );

  const handleBulkCsvFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPlannerFeedback(null);
    try {
      let matrix: string[][] = [];
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.xlsx')) {
        const buf = await file.arrayBuffer();
        matrix = parseXlsxBufferToRows(buf);
      } else {
        const text = await file.text();
        const parsed = parseDelimitedMatrix(text);
        matrix = parsed.rows;
      }

      if (matrix.length === 0) {
        setPlannerFeedback({ text: 'That file appears to be empty.', tone: 'error' });
        return;
      }

      const mapping = detectColumnMapping(matrix);
      const startRow = mapping.hasHeader ? 1 : 0;
      const seen = new Set<string>();
      const validEntries: Array<{ email: string; name: string }> = [];
      let duplicatesRemoved = 0;
      let invalidSkipped = 0;

      for (let i = startRow; i < matrix.length; i += 1) {
        const row = matrix[i] ?? [];
        let rawEmail = row[mapping.emailCol] ?? '';
        if (!rawEmail || !rawEmail.includes('@')) {
          const fallbackCell = row.find((cell) => cell && cell.includes('@'));
          if (fallbackCell) rawEmail = fallbackCell;
        }
        const email = cleanEmailCandidate(rawEmail);
        if (!isValidSubscriberEmail(email)) {
          if (row.some((c) => c.trim())) invalidSkipped += 1;
          continue;
        }
        if (seen.has(email)) {
          duplicatesRemoved += 1;
          continue;
        }
        seen.add(email);
        const name =
          mapping.nameCol !== null && mapping.nameCol >= 0 && mapping.nameCol !== mapping.emailCol
            ? String(row[mapping.nameCol] ?? '').trim().slice(0, 120)
            : '';
        validEntries.push({ email, name });
      }

      if (validEntries.length === 0) {
        setPlannerFeedback({
          text: 'No valid email addresses were detected in that file. Ensure one column contains email addresses.',
          tone: 'error',
        });
        return;
      }

      setCsvFileName(file.name);
      setCsvEntries(validEntries);
      setCsvStats({
        totalRows: matrix.length - startRow,
        duplicatesRemoved,
        invalidSkipped,
      });
      setCsvStartWaveNumber(emailWaves.length > 0 ? emailWaves.length + 1 : 1);
      setPlannerFeedback({
        text: `Loaded ${validEntries.length.toLocaleString()} unique valid emails from "${file.name}". Review the wave breakdown below and click Section & Log All Waves to DB.`,
        tone: 'info',
      });
    } catch (err) {
      setPlannerFeedback({
        text: err instanceof Error ? err.message : 'Failed to parse CSV/XLSX file.',
        tone: 'error',
      });
    } finally {
      e.target.value = '';
    }
  };

  const handleCommitBulkCsvWaves = async () => {
    if (csvEntries.length === 0 || csvWavePlan.length === 0) return;
    setPlannerFeedback(null);
    const totalCount = csvEntries.length;
    const totalWaves = csvWavePlan.length;
    const startOffset = Math.max(1, Math.floor(csvStartWaveNumber) || 1);

    let cursor = 0;
    let totalAdded = 0;
    let totalAssigned = 0;
    let totalSuppressed = 0;
    let latestWaves: EmailWaveRecord[] = emailWaves;
    let latestSubs: NewsletterSubscriberRecord[] | undefined;
    let latestCounts: SubscriberCountsSummary | undefined;
    let latestTags: SubscriberTagCount[] | undefined;

    try {
      for (let wIdx = 0; wIdx < csvWavePlan.length; wIdx += 1) {
        const bucket = csvWavePlan[wIdx];
        const waveOrder = startOffset + wIdx;
        const waveKey = `wave-${waveOrder}`;
        const label =
          csvStrategy === 'progressive_warmup'
            ? wIdx === 0
              ? `Wave ${waveOrder} — Initial Warm-Up`
              : wIdx === 1
              ? `Wave ${waveOrder} — Reputation Ramp`
              : wIdx === 2
              ? `Wave ${waveOrder} — Steady Expansion`
              : `Wave ${waveOrder} — Scale Batch`
            : `Wave ${waveOrder} (${bucket.targetSize}/wave)`;

        const waveSlice = csvEntries.slice(cursor, cursor + bucket.assignedCount);
        cursor += waveSlice.length;

        // Chunk large waves into 200-row API calls to stay well within Cloudflare Worker/D1 limits
        const CHUNK_SIZE = 200;
        for (let cStart = 0; cStart < waveSlice.length; cStart += CHUNK_SIZE) {
          const chunk = waveSlice.slice(cStart, cStart + CHUNK_SIZE);
          const isFinalChunk =
            wIdx === csvWavePlan.length - 1 && cStart + CHUNK_SIZE >= waveSlice.length;
          setCsvSplitProgress({
            active: true,
            currentWaveIndex: wIdx + 1,
            totalWaves,
            currentWaveKey: waveKey,
            loggedCount: cursor - waveSlice.length + cStart,
            totalCount,
          });

          const res = await authedFetch('/api/admin/newsletter/waves', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              waveKey,
              label,
              waveOrder,
              targetSize: Math.min(500, bucket.targetSize),
              recommendedIntervalMinutes: csvIntervalMinutes || bucket.recommendedIntervalMinutes,
              notes: `CSV Wave Import (${csvFileName})`,
              entries: chunk,
              sourceLabel: `CSV Wave Import (${waveKey})`,
              skipListReturn: !isFinalChunk,
            }),
          });

          const { ok, data } = await readApiJson<{
            error?: string;
            addedNew?: number;
            assignedExisting?: number;
            skippedSuppressed?: number;
            emailWaves?: EmailWaveRecord[];
            subscribers?: NewsletterSubscriberRecord[];
            subscriberCounts?: SubscriberCountsSummary;
            tagCounts?: SubscriberTagCount[];
          }>(res);

          if (!ok) {
            throw new Error(data.error || `Failed while saving ${waveKey}.`);
          }
          totalAdded += Number(data.addedNew ?? 0);
          totalAssigned += Number(data.assignedExisting ?? 0);
          totalSuppressed += Number(data.skippedSuppressed ?? 0);
          if (Array.isArray(data.emailWaves)) latestWaves = data.emailWaves;
          if (Array.isArray(data.subscribers)) latestSubs = data.subscribers;
          if (data.subscriberCounts) latestCounts = data.subscriberCounts;
          if (Array.isArray(data.tagCounts)) latestTags = data.tagCounts;
        }

        setCsvSplitProgress({
          active: true,
          currentWaveIndex: wIdx + 1,
          totalWaves,
          currentWaveKey: waveKey,
          loggedCount: cursor,
          totalCount,
        });
      }

      onWavesUpdated(latestWaves, latestSubs, latestCounts, latestTags);
      const summaryMsg = `Successfully sectioned ${totalCount.toLocaleString()} emails into ${totalWaves} permanent waves (${totalAdded.toLocaleString()} new added, ${totalAssigned.toLocaleString()} existing tagged${totalSuppressed > 0 ? `, ${totalSuppressed} suppressed preserved` : ''}). Ready for automated dispatch!`;
      setPlannerFeedback({ text: summaryMsg, tone: 'success' });
      showStatusMessage(summaryMsg, 'success');
      setCsvEntries([]);
      setCsvFileName('');
      setCsvStats(null);
    } catch (err) {
      if (totalAdded > 0 || totalAssigned > 0) {
        try {
          const refreshRes = await authedFetch('/api/admin/newsletter?limit=500&offset=0');
          const refreshed = await readApiJson<{
            emailWaves?: EmailWaveRecord[];
            subscribers?: NewsletterSubscriberRecord[];
            subscriberCounts?: SubscriberCountsSummary;
            tagCounts?: SubscriberTagCount[];
          }>(refreshRes);
          if (refreshed.ok && Array.isArray(refreshed.data.emailWaves)) {
            onWavesUpdated(
              refreshed.data.emailWaves,
              refreshed.data.subscribers,
              refreshed.data.subscriberCounts,
              refreshed.data.tagCounts
            );
          }
        } catch {
          // Keep primary error visible
        }
      }
      setPlannerFeedback({
        text: err instanceof Error ? err.message : 'Error sectioning CSV into waves.',
        tone: 'error',
      });
    } finally {
      window.setTimeout(() => setCsvSplitProgress(null), 900);
    }
  };

  const handleFileLoad = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setWaveBulkText((prev) => (prev.trim() ? `${prev.trim()}\n${text}` : text));
      setPlannerFeedback({
        text: `Loaded "${file.name}" into the wave email box. Review and click Save Wave & Log Emails to DB.`,
        tone: 'info',
      });
    } catch {
      setPlannerFeedback({ text: 'Could not read that file.', tone: 'error' });
    } finally {
      e.target.value = '';
    }
  };

  const handleSaveWaveAndEmails = async (e: React.FormEvent) => {
    e.preventDefault();
    setPlannerFeedback(null);
    const cleanKey = normalizeWaveKey(waveKeyInput) || `wave-${nextDefaultWaveNum}`;
    setIsSavingWave(true);
    try {
      const res = await authedFetch('/api/admin/newsletter/waves', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          waveKey: cleanKey,
          label: waveLabelInput.trim() || undefined,
          targetSize: waveTargetSize,
          recommendedIntervalMinutes: waveIntervalMinutes,
          notes: waveNotes.trim(),
          bulkText: waveBulkText,
          sourceLabel: `Wave Logger (${cleanKey})`,
        }),
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        message?: string;
        emailWaves?: EmailWaveRecord[];
        subscribers?: NewsletterSubscriberRecord[];
        subscriberCounts?: SubscriberCountsSummary;
        tagCounts?: SubscriberTagCount[];
      }>(res);
      if (!ok) {
        setPlannerFeedback({ text: data.error || 'Could not save wave.', tone: 'error' });
        return;
      }
      if (Array.isArray(data.emailWaves)) {
        onWavesUpdated(data.emailWaves, data.subscribers, data.subscriberCounts, data.tagCounts);
      }
      setWaveBulkText('');
      setExpandedWaveKey(cleanKey);
      const msg = data.message || `Saved wave "${cleanKey}" permanently to the database.`;
      setPlannerFeedback({ text: msg, tone: 'success' });
      showStatusMessage(msg, 'success');
    } catch (err) {
      setPlannerFeedback({
        text: err instanceof Error ? err.message : 'Network error saving wave.',
        tone: 'error',
      });
    } finally {
      setIsSavingWave(false);
    }
  };

  const handleAutoStructure = async () => {
    setPlannerFeedback(null);
    if (autoCandidateCount === 0) {
      setPlannerFeedback({
        text: 'No active subscribers available to structure. Add or import subscribers first.',
        tone: 'error',
      });
      return;
    }
    const estimatedRows = estimateSplitWrites(autoCandidateCount);
    const guardState = readDailyWriteGuardState();
    const needsConfirm = shouldRequireHeavyWriteConfirm(
      estimatedRows,
      guardState.estimatedRowsWritten
    );
    if (needsConfirm && !confirmHeavySplit) {
      setConfirmHeavySplit(true);
      return;
    }
    setConfirmHeavySplit(false);
    setIsAutoStructuring(true);
    try {
      const res = await authedFetch('/api/admin/newsletter/waves/auto-structure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          strategy,
          fixedSize,
          recommendedIntervalMinutes: autoIntervalMinutes,
          onlyUnassigned,
          replaceExistingWaveTags: !onlyUnassigned,
        }),
      });
      const { ok, data } = await readApiJson<{
        error?: string;
        message?: string;
        emailWaves?: EmailWaveRecord[];
        subscribers?: NewsletterSubscriberRecord[];
        subscriberCounts?: SubscriberCountsSummary;
        tagCounts?: SubscriberTagCount[];
      }>(res);
      if (!ok) {
        setPlannerFeedback({ text: data.error || 'Failed to structure waves.', tone: 'error' });
        return;
      }
      recordDailyWriteGuardEvent(
        'split',
        `Split ${autoCandidateCount.toLocaleString()} contacts into groups`,
        estimatedRows
      );
      if (Array.isArray(data.emailWaves)) {
        onWavesUpdated(data.emailWaves, data.subscribers, data.subscriberCounts, data.tagCounts);
      }
      const msg = data.message || 'Subscribers structured into permanent waves.';
      setPlannerFeedback({ text: msg, tone: 'success' });
      showStatusMessage(msg, 'success');
    } catch (err) {
      setPlannerFeedback({
        text: err instanceof Error ? err.message : 'Network error structuring waves.',
        tone: 'error',
      });
    } finally {
      setIsAutoStructuring(false);
    }
  };

  const handleDeleteWave = async (waveKey: string, clearTags: boolean) => {
    setBusyDeleteKey(waveKey);
    try {
      const res = await authedFetch(
        `/api/admin/newsletter/waves/${encodeURIComponent(waveKey)}?clearTags=${clearTags ? '1' : '0'}`,
        { method: 'DELETE' }
      );
      const { ok, data } = await readApiJson<{
        error?: string;
        message?: string;
        emailWaves?: EmailWaveRecord[];
        subscribers?: NewsletterSubscriberRecord[];
        subscriberCounts?: SubscriberCountsSummary;
        tagCounts?: SubscriberTagCount[];
      }>(res);
      if (!ok) {
        setPlannerFeedback({ text: data.error || 'Could not delete wave.', tone: 'error' });
        return;
      }
      if (Array.isArray(data.emailWaves)) {
        onWavesUpdated(data.emailWaves, data.subscribers, data.subscriberCounts, data.tagCounts);
      }
      if (expandedWaveKey === waveKey) setExpandedWaveKey(null);
      const msg = data.message || `Deleted wave ${waveKey}.`;
      setPlannerFeedback({ text: msg, tone: 'info' });
      showStatusMessage(msg, 'info');
    } catch (err) {
      setPlannerFeedback({
        text: err instanceof Error ? err.message : 'Network error deleting wave.',
        tone: 'error',
      });
    } finally {
      setBusyDeleteKey(null);
    }
  };

  const handleExportWaveCsv = async (wave: EmailWaveRecord, loadedMembers: NewsletterSubscriberRecord[]) => {
    let list = loadedMembers;
    if (wave.totalCount > loadedMembers.length) {
      try {
        const collected: NewsletterSubscriberRecord[] = [];
        let offset = 0;
        let hasMore = true;
        while (hasMore && offset < 25000) {
          const res = await authedFetch(
            `/api/admin/newsletter/subscribers?limit=500&offset=${offset}&tag=${encodeURIComponent(wave.waveKey)}`
          );
          const parsed = await readApiJson<{
            subscribers?: NewsletterSubscriberRecord[];
            hasMore?: boolean;
          }>(res);
          if (!parsed.ok) break;
          const rows = parsed.data.subscribers ?? [];
          collected.push(...rows);
          hasMore = Boolean(parsed.data.hasMore) && rows.length > 0;
          offset += 500;
        }
        if (collected.length > 0) list = collected;
      } catch {
        // fallback to loadedMembers
      }
    }
    downloadCsv(`${wave.waveKey}-emails.csv`, buildSubscribersCsv(list));
  };

  return (
    <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-md bg-[#0F2A44] text-[#E8C97A] flex items-center justify-center shrink-0">
            <Layers className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">
              Sending Groups ({emailWaves.length})
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Organize your contacts into ready-to-send groups.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 font-semibold">
            {effectiveActiveCount.toLocaleString()} Active contacts
          </span>
          {emailWaves.length === 0 && unassignedActiveCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/70 text-amber-800 dark:text-amber-300 font-semibold">
              {unassignedActiveCount} Not grouped yet
            </span>
          )}
        </div>
      </div>

      <div className="p-4 space-y-4">
        {plannerFeedback && (
          <div
            role="status"
            className={`px-3 py-2 rounded-md border text-xs font-medium ${
              plannerFeedback.tone === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/70 text-emerald-800 dark:text-emerald-300'
                : plannerFeedback.tone === 'error'
                ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/70 text-red-700 dark:text-red-400'
                : 'bg-blue-50 dark:bg-sky-950/40 border-blue-200 dark:border-sky-900/70 text-[#0F2A44] dark:text-teal-400'
            }`}
          >
            {plannerFeedback.text}
          </div>
        )}

        {/* 10,000+ CSV / XLSX DIRECT WAVE SPLITTER */}
        <div className="border-2 border-dashed border-[#0F2A44]/25 rounded-lg p-3.5 bg-gradient-to-br from-slate-50 to-blue-50/40 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-md bg-[#0066CC]/10 text-[#0066CC] dark:text-sky-400 flex items-center justify-center shrink-0">
                <FileSpreadsheet className="w-4 h-4" />
              </div>
              <div>
                <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                  Upload Contact List &amp; Create Groups
                </div>
                <div className="text-[11px] text-slate-600 dark:text-slate-400">
                  Upload your contact list once to remove duplicates and organize everyone into groups automatically.
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 w-full sm:w-auto">
              <input
                ref={bulkCsvInputRef}
                type="file"
                accept=".csv,.txt,.xlsx"
                onChange={handleBulkCsvFileSelect}
                className="hidden"
              />
              <button
                type="button"
                disabled={Boolean(csvSplitProgress?.active)}
                onClick={() => bulkCsvInputRef.current?.click()}
                className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[40px] sm:min-h-0 px-3 py-1.5 rounded-md bg-[#0F2A44] hover:bg-[#173B5E] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer shadow-2xs"
              >
                <Upload className="w-3.5 h-3.5 text-[#E8C97A]" />
                <span>{csvEntries.length > 0 ? 'Choose Different CSV/XLSX' : 'Upload 10,000-Email CSV / XLSX'}</span>
              </button>
              {csvEntries.length > 0 && !csvSplitProgress?.active && (
                <button
                  type="button"
                  onClick={() => {
                    setCsvEntries([]);
                    setCsvFileName('');
                    setCsvStats(null);
                  }}
                  title="Clear loaded CSV"
                  className="min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {csvEntries.length > 0 && (
            <div className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-lg p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-slate-900 dark:text-slate-100">{csvFileName}</span>
                  <span className="px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900/70 font-semibold text-[11px]">
                    {csvEntries.length.toLocaleString()} unique valid emails
                  </span>
                  {csvStats && csvStats.duplicatesRemoved > 0 && (
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      {csvStats.duplicatesRemoved.toLocaleString()} duplicates removed
                    </span>
                  )}
                  {csvStats && csvStats.invalidSkipped > 0 && (
                    <span className="text-[11px] text-amber-700 dark:text-amber-300">
                      {csvStats.invalidSkipped.toLocaleString()} invalid skipped
                    </span>
                  )}
                </div>
                <span className="text-[11px] font-semibold text-[#0066CC] dark:text-sky-400">
                  &rarr; {csvWavePlan.length} permanent wave{csvWavePlan.length === 1 ? '' : 's'} ready
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-xs">
                <div>
                  <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                    Sectioning Strategy
                  </label>
                  <select
                    value={csvStrategy}
                    onChange={(e) => setCsvStrategy(e.target.value as WavePartitionStrategy)}
                    className="w-full h-8 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                  >
                    <option value="progressive_warmup">Progressive Warm-Up (50→100→200→400→500)</option>
                    <option value="fixed_size">Equal Fixed-Size Waves</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                    {csvStrategy === 'fixed_size' ? 'Emails per Wave' : 'Ramp Cap'}
                  </label>
                  {csvStrategy === 'fixed_size' ? (
                    <select
                      value={csvFixedSize}
                      onChange={(e) => setCsvFixedSize(Number(e.target.value))}
                      className="w-full h-8 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                    >
                      <option value={100}>100 / wave ({Math.ceil(csvEntries.length / 100)} waves)</option>
                      <option value={250}>250 / wave ({Math.ceil(csvEntries.length / 250)} waves)</option>
                      <option value={500}>500 / wave ({Math.ceil(csvEntries.length / 500)} waves — Best for 10k)</option>
                      <option value={1000}>1,000 / wave ({Math.ceil(csvEntries.length / 1000)} waves)</option>
                    </select>
                  ) : (
                    <div className="h-8 px-2 flex items-center text-[11px] font-mono bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-300">
                      50→100→200→400→500
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                    Batch Dispatch Interval
                  </label>
                  <select
                    value={csvIntervalMinutes}
                    onChange={(e) => setCsvIntervalMinutes(Number(e.target.value))}
                    className="w-full h-8 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                  >
                    <option value={30}>Every 30m (Established)</option>
                    <option value={45}>Every 45m (Optimal Default)</option>
                    <option value={60}>Every 60m (Warm-Up)</option>
                    <option value={1440}>Every 24h (1 wave/day)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                    Starting Wave #
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={csvStartWaveNumber}
                    onChange={(e) => setCsvStartWaveNumber(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full h-8 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded font-mono"
                  />
                </div>
              </div>

              {/* Preview Chips */}
              <div className="flex flex-wrap gap-1.5 text-[10.5px]">
                {csvWavePlan.slice(0, 12).map((b, idx) => (
                  <span
                    key={b.waveKey}
                    className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-800 font-mono text-slate-800 dark:text-slate-200"
                  >
                    #wave-{csvStartWaveNumber + idx}: <strong>{b.assignedCount}</strong>
                  </span>
                ))}
                {csvWavePlan.length > 12 && (
                  <span className="px-2 py-0.5 text-slate-500 dark:text-slate-400 font-medium">
                    +{csvWavePlan.length - 12} more waves (up to #wave-{csvStartWaveNumber + csvWavePlan.length - 1})
                  </span>
                )}
              </div>

              {/* Animated Progress Bar while saving 10,000 emails across waves */}
              {csvSplitProgress && (() => {
                const savePct = Math.min(
                  100,
                  Math.round((csvSplitProgress.loggedCount / Math.max(1, csvSplitProgress.totalCount)) * 100)
                );
                return (
                  <div className="p-3 rounded-md bg-blue-50/90 dark:bg-sky-950/45 border border-blue-200 dark:border-sky-800/70 space-y-2 text-xs wave-card-active-sky">
                    <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-[#0F2A44] dark:text-teal-300">
                      <span className="inline-flex items-center gap-2">
                        <span className="relative flex h-2.5 w-2.5 shrink-0 items-center justify-center" aria-hidden="true">
                          <span className="wave-beacon-ring absolute inset-0 rounded-full bg-[#0066CC] dark:bg-teal-400" />
                          <span className="wave-beacon-ring-delayed absolute inset-0 rounded-full bg-[#0066CC] dark:bg-teal-400" />
                          <span className="wave-beacon-core relative inline-flex h-1.5 w-1.5 rounded-full bg-[#0066CC] dark:bg-teal-400" />
                        </span>
                        <span>
                          Saving #{csvSplitProgress.currentWaveKey} (Wave{' '}
                          <AnimatedCounter value={csvSplitProgress.currentWaveIndex} /> of{' '}
                          {csvSplitProgress.totalWaves}) permanently to DB...
                        </span>
                      </span>
                      <span className="tabular-nums">
                        <AnimatedCounter value={csvSplitProgress.loggedCount} /> /{' '}
                        <AnimatedCounter value={csvSplitProgress.totalCount} highlightOnChange={false} /> (
                        <AnimatedCounter value={savePct} suffix="%" />)
                      </span>
                    </div>
                    <div
                      className="relative w-full h-2.5 bg-blue-100 dark:bg-slate-800/90 border border-blue-200/70 dark:border-slate-700/80 rounded-full wave-progress-pulse-glow"
                      role="progressbar"
                      aria-valuenow={savePct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div className="w-full h-full rounded-full overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-[#0F2A44] via-[#0066CC] to-[#2B6CB0] wave-progress-fill wave-progress-stripes wave-progress-shimmer rounded-full"
                          style={{
                            width: `${Math.max(4, savePct)}%`,
                          }}
                        />
                      </div>
                      <span
                        aria-hidden="true"
                        className="wave-progress-head-pulse"
                        style={{ left: `${Math.min(98, Math.max(4, savePct))}%` }}
                      />
                    </div>
                  </div>
                );
              })()}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  All {csvWavePlan.length} waves and {csvEntries.length.toLocaleString()} emails will be permanently logged in your database and ordered Wave {csvStartWaveNumber} &rarr; Wave {csvStartWaveNumber + csvWavePlan.length - 1} for automation.
                </span>
                <button
                  type="button"
                  disabled={Boolean(csvSplitProgress?.active)}
                  onClick={handleCommitBulkCsvWaves}
                  className="w-full sm:w-auto min-h-[40px] sm:min-h-0 h-auto sm:h-8.5 px-4 py-2 sm:py-0 rounded-md bg-[#0066CC] hover:bg-[#0052A3] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer shadow-xs"
                >
                  <Database className="w-3.5 h-3.5" />
                <span>
                  {csvSplitProgress?.active
                    ? 'Saving groups...'
                    : `Create All ${csvWavePlan.length} Groups (${csvEntries.length.toLocaleString()} Contacts)`}
                </span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Two-column Group Creation + One-Time Split (auto-hides after groups exist) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Add Emails to a Specific Group */}
        <form
          onSubmit={handleSaveWaveAndEmails}
          className={`${emailWaves.length === 0 ? 'lg:col-span-7' : 'lg:col-span-12'} border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 bg-slate-50/40 space-y-3`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5 text-[#0066CC] dark:text-sky-400" />
              <span>Create Group &amp; Add Emails</span>
            </div>
              <select
                value={selectedExistingWave}
                onChange={(e) => handleSelectWaveDropdown(e.target.value)}
                className="h-7 px-2 text-[11px] font-semibold bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded text-slate-700 dark:text-slate-300"
              >
                <option value="__new__">+ New Wave (wave-{nextDefaultWaveNum})</option>
                {emailWaves.map((w) => (
                  <option key={w.id} value={w.waveKey}>
                    Add to #{w.waveKey} ({w.activeCount} active)
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <div>
                <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                  Wave Key
                </label>
                <input
                  type="text"
                  value={waveKeyInput}
                  onChange={(e) => setWaveKeyInput(e.target.value)}
                  placeholder="wave-1"
                  required
                  className="w-full h-8 px-2 text-xs font-mono bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                />
              </div>
              <div>
                <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                  Wave Label
                </label>
                <input
                  type="text"
                  value={waveLabelInput}
                  onChange={(e) => setWaveLabelInput(e.target.value)}
                  placeholder="Wave 1 — Priority"
                  className="w-full h-8 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                />
              </div>
              <div>
                <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                  Batch Size
                </label>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  value={waveTargetSize}
                  onChange={(e) => setWaveTargetSize(Number(e.target.value) || 50)}
                  className="w-full h-8 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                />
              </div>
              <div>
                <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                  Interval
                </label>
                <select
                  value={waveIntervalMinutes}
                  onChange={(e) => setWaveIntervalMinutes(Number(e.target.value))}
                  className="w-full h-8 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                >
                  <option value={30}>Every 30m</option>
                  <option value={45}>Every 45m (Best)</option>
                  <option value={60}>Every 60m (Warm-Up)</option>
                  <option value={180}>Every 3h</option>
                  <option value={1440}>Every 24h</option>
                </select>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="text-[10.5px] font-semibold text-slate-600 dark:text-slate-400">
                  Emails to Log into This Wave (one per line, CSV, or <code>Name &lt;email&gt;</code>)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,.txt"
                    onChange={handleFileLoad}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-[#0066CC] dark:text-sky-400 hover:underline cursor-pointer"
                  >
                    <Upload className="w-3 h-3" />
                    Load CSV/TXT
                  </button>
                </div>
              </div>
              <textarea
                rows={4}
                value={waveBulkText}
                onChange={(e) => setWaveBulkText(e.target.value)}
                placeholder={
                  'alex@example.com, Alex Johnson\nMaria Lopez <maria@example.com>\nclaimant3@example.com'
                }
                className="w-full p-2 text-xs font-mono bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded focus:outline-none focus:border-[#0F2A44]"
              />
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span>
                  Detected:{' '}
                  <strong className="text-emerald-700 dark:text-emerald-400">{parsedBulkPreview.valid.length}</strong> valid
                  email{parsedBulkPreview.valid.length === 1 ? '' : 's'}
                  {parsedBulkPreview.invalid.length > 0 && (
                    <span className="text-amber-700 dark:text-amber-300 ml-1">
                      ({parsedBulkPreview.invalid.length} invalid skipped)
                    </span>
                  )}
                </span>
                <span>Suppressed / unsubscribed contacts are automatically protected.</span>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <input
                type="text"
                value={waveNotes}
                onChange={(e) => setWaveNotes(e.target.value)}
                placeholder="Optional wave notes (e.g., Cohort A, Priority Notice)"
                className="w-full sm:flex-1 min-w-0 sm:min-w-[180px] h-9 sm:h-8 px-2.5 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
              />
              <button
                type="submit"
                disabled={isSavingWave}
                className="w-full sm:w-auto min-h-[40px] sm:min-h-0 h-auto sm:h-8 px-3.5 rounded bg-[#0F2A44] hover:bg-[#173B5E] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer shrink-0"
              >
                <Database className="w-3.5 h-3.5" />
                {isSavingWave
                  ? 'Saving...'
                  : parsedBulkPreview.valid.length > 0
                  ? `Add ${parsedBulkPreview.valid.length} Email${parsedBulkPreview.valid.length === 1 ? '' : 's'} to Group`
                  : 'Save Group'}
              </button>
            </div>
          </form>

          {/* Right: One-Time Split Panel — automatically disappears once groups exist */}
          {emailWaves.length === 0 && (
          <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 bg-slate-50/40 space-y-3 flex flex-col justify-between">
            <div className="space-y-3">
              <div className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <Wand2 className="w-3.5 h-3.5 text-[#C8A24A]" />
                <span>Split Contact List into Groups</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setStrategy('progressive_warmup')}
                  className={`text-left p-2.5 rounded-lg border text-xs transition-colors cursor-pointer ${
                    strategy === 'progressive_warmup'
                      ? 'bg-white dark:bg-[#0F1623] border-[#0F2A44] ring-1 ring-[#0F2A44]/20'
                      : 'bg-white/60 border-slate-200 dark:border-slate-800 hover:bg-white'
                  }`}
                >
                  <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center justify-between gap-1">
                    <span>Progressive Warm-Up</span>
                    <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900/70">
                      Best
                    </span>
                  </div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Ramps 50 &rarr; 100 &rarr; 200 &rarr; 400 &rarr; 500 per wave
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setStrategy('fixed_size')}
                  className={`text-left p-2.5 rounded-lg border text-xs transition-colors cursor-pointer ${
                    strategy === 'fixed_size'
                      ? 'bg-white dark:bg-[#0F1623] border-[#0F2A44] ring-1 ring-[#0F2A44]/20'
                      : 'bg-white/60 border-slate-200 dark:border-slate-800 hover:bg-white'
                  }`}
                >
                  <div className="font-bold text-slate-900 dark:text-slate-100">Fixed Batch Waves</div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Uniform equal-sized waves across your list
                  </div>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {strategy === 'fixed_size' ? (
                  <div>
                    <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                      Emails per Wave
                    </label>
                    <select
                      value={fixedSize}
                      onChange={(e) => setFixedSize(Number(e.target.value))}
                      className="w-full h-9 sm:h-8 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                    >
                      <option value={25}>25 / wave</option>
                      <option value={50}>50 / wave</option>
                      <option value={100}>100 / wave</option>
                      <option value={250}>250 / wave</option>
                      <option value={500}>500 / wave</option>
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                      Ramp Schedule
                    </label>
                    <div className="h-9 sm:h-8 px-2 flex items-center text-[11px] font-mono bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-300">
                      50, 100, 200, 400, 500
                    </div>
                  </div>
                )}
                <div>
                  <label className="block text-[10.5px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                    Recommended Cadence
                  </label>
                  <select
                    value={autoIntervalMinutes}
                    onChange={(e) => setAutoIntervalMinutes(Number(e.target.value))}
                    className="w-full h-9 sm:h-8 px-2 text-xs bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 rounded"
                  >
                    <option value={30}>Every 30 min</option>
                    <option value={45}>Every 45 min (Optimal)</option>
                    <option value={60}>Every 60 min (Warm-Up)</option>
                    <option value={1440}>Every 24 hours</option>
                  </select>
                </div>
              </div>

              <label className="flex items-center gap-2 text-[11.5px] text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyUnassigned}
                  onChange={(e) => setOnlyUnassigned(e.target.checked)}
                  className="rounded border-slate-300 dark:border-slate-700"
                />
                <span>Only partition unassigned active subscribers ({unassignedActiveCount})</span>
              </label>

              {/* Planned Preview */}
              <div className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-md p-2.5 text-[11px] space-y-1.5">
                <div className="font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>Wave Plan Preview ({autoCandidateCount} active)</span>
                  <span className="text-slate-500 dark:text-slate-400">{autoPlanPreview.length} wave(s)</span>
                </div>
                {autoPlanPreview.length === 0 ? (
                  <div className="text-slate-400">
                    Add or import active subscribers to preview auto-structured waves.
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {autoPlanPreview.slice(0, 8).map((b) => (
                      <span
                        key={b.waveKey}
                        className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-800 font-mono text-[10.5px] text-slate-800 dark:text-slate-200"
                      >
                        #{b.waveKey}: <strong>{b.assignedCount}</strong>
                      </span>
                    ))}
                    {autoPlanPreview.length > 8 && (
                      <span className="text-slate-500 dark:text-slate-400">+{autoPlanPreview.length - 8} more</span>
                    )}
                  </div>
                )}
              </div>
            </div>

            {confirmHeavySplit && (
              <div className="rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/35 p-2.5 text-[11px] text-amber-950 dark:text-amber-200 space-y-2">
                <p className="leading-snug">
                  <strong>Daily write limit warning:</strong> Splitting{' '}
                  <strong>{autoCandidateCount.toLocaleString()}</strong> contacts uses roughly{' '}
                  <strong>{estimateSplitWrites(autoCandidateCount).toLocaleString()}</strong>{' '}
                  database writes (~{Math.min(100, Math.round((estimateSplitWrites(autoCandidateCount) / 100_000) * 100))}%
                  of the free daily limit). Only run this once after importing new contacts.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isAutoStructuring}
                    onClick={handleAutoStructure}
                    className="h-8 px-3 rounded bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold cursor-pointer"
                  >
                    Yes, Split Now
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmHeavySplit(false)}
                    className="h-8 px-3 rounded border border-amber-300 dark:border-amber-700 text-[11px] font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {!confirmHeavySplit && (
              <button
                type="button"
                disabled={isAutoStructuring || autoCandidateCount === 0}
                onClick={handleAutoStructure}
                className="w-full h-8.5 px-3 rounded bg-[#0066CC] hover:bg-[#0052A3] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {isAutoStructuring
                  ? 'Creating Groups...'
                  : `Split ${autoCandidateCount.toLocaleString()} Contacts into Groups`}
              </button>
            )}
          </div>
          )}
        </div>

        {/* Saved Groups List */}
        <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
            <span className="font-bold text-slate-900 dark:text-slate-100">
              Your Sending Groups ({emailWaves.length})
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Tap any group to view contacts or schedule sending
            </span>
          </div>

          {emailWaves.length === 0 ? (
            <div className="p-5 text-center text-xs text-slate-500 dark:text-slate-400">
              No groups created yet. Use <strong>Split Contact List into Groups</strong> once and
              your groups will appear here automatically.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {emailWaves.map((wave) => {
                const members = membersByWaveKey.get(wave.waveKey) ?? [];
                const isExpanded = expandedWaveKey === wave.waveKey;
                const pctSent =
                  wave.activeCount > 0
                    ? Math.min(100, Math.round((wave.sentCount / wave.activeCount) * 100))
                    : 0;
                const isWaveSending = wave.status === 'sending';
                return (
                  <div
                    key={wave.id}
                    className={`transition-colors duration-300 ${
                      isWaveSending
                        ? 'bg-emerald-50/35 dark:bg-emerald-950/20 wave-card-active-emerald'
                        : 'bg-white dark:bg-[#0F1623]'
                    }`}
                  >
                    <div className="p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          {isWaveSending && (
                            <span className="relative flex h-2.5 w-2.5 shrink-0 items-center justify-center" aria-hidden="true">
                              <span className="wave-beacon-ring absolute inset-0 rounded-full bg-emerald-500" />
                              <span className="wave-beacon-ring-delayed absolute inset-0 rounded-full bg-emerald-500" />
                              <span className="wave-beacon-core relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400" />
                            </span>
                          )}
                          <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-[#0F2A44] text-white">
                            #{wave.waveKey}
                          </span>
                          <span className="font-bold text-slate-900 dark:text-slate-100">{wave.label}</span>
                          <span
                            className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded border ${
                              wave.status === 'completed'
                                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/70'
                                : wave.status === 'sending'
                                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/80'
                                : wave.status === 'ready'
                                ? 'bg-blue-50 dark:bg-sky-950/40 text-[#0F2A44] dark:text-teal-400 border-blue-200 dark:border-sky-900/70'
                                : 'bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800'
                            }`}
                          >
                            {wave.status}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-600 dark:text-slate-400">
                          <span>
                            <strong className="text-slate-900 dark:text-slate-100">
                              <AnimatedCounter value={wave.totalCount} />
                            </strong>{' '}
                            logged
                          </span>
                          <span>
                            <strong className="text-emerald-700 dark:text-emerald-400">
                              <AnimatedCounter value={wave.activeCount} />
                            </strong>{' '}
                            active
                          </span>
                          <span>
                            <strong className="text-[#0066CC] dark:text-sky-400">
                              <AnimatedCounter value={wave.sentCount} />
                            </strong>{' '}
                            sent (<AnimatedCounter value={pctSent} suffix="%" />)
                          </span>
                          {wave.suppressedCount > 0 && (
                            <span className="text-amber-700 dark:text-amber-300">
                              <AnimatedCounter value={wave.suppressedCount} /> suppressed
                            </span>
                          )}
                          <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                            <Clock className="w-3 h-3" />
                            Recommended: {wave.targetSize}/batch every{' '}
                            {formatIntervalLabel(wave.recommendedIntervalMinutes)}
                          </span>
                        </div>
                        {wave.notes && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">{wave.notes}</div>
                        )}
                        {wave.activeCount > 0 && (
                          <div className="pt-1 max-w-md">
                            <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800/80 rounded-full overflow-hidden">
                              <div
                                className={`h-full rounded-full wave-progress-fill ${
                                  wave.status === 'completed'
                                    ? 'bg-emerald-500'
                                    : wave.status === 'sending'
                                    ? 'bg-gradient-to-r from-[#0F2A44] to-[#0066CC] wave-progress-stripes wave-progress-shimmer'
                                    : 'bg-[#0066CC]'
                                }`}
                                style={{ width: `${pctSent}%` }}
                              />
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedWaveKey(isExpanded ? null : wave.waveKey)
                          }
                          className="inline-flex items-center gap-1 min-h-[36px] sm:min-h-0 px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] hover:bg-slate-50 dark:hover:bg-slate-800/60 text-[11px] font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
                        >
                          {isExpanded ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                          <span>Emails ({wave.totalCount.toLocaleString()})</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onTargetWaveInComposer(wave, false)}
                          className="inline-flex items-center gap-1 min-h-[36px] sm:min-h-0 px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] hover:bg-slate-50 dark:hover:bg-slate-800/60 text-[11px] font-semibold text-[#0F2A44] dark:text-teal-400 cursor-pointer"
                        >
                          <Send className="w-3 h-3" />
                          <span>Target Wave</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onTargetWaveInComposer(wave, true)}
                          className="inline-flex items-center gap-1 min-h-[36px] sm:min-h-0 px-2.5 py-1.5 rounded bg-[#0F2A44] hover:bg-[#173B5E] text-white text-[11px] font-semibold cursor-pointer"
                        >
                          <Clock className="w-3 h-3" />
                          <span>Automate Wave</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyDeleteKey === wave.waveKey}
                          onClick={() => handleDeleteWave(wave.waveKey, false)}
                          title="Delete wave record (keeps subscribers in database)"
                          className="min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-1.5 rounded border border-slate-200 dark:border-slate-800 text-slate-400 hover:text-red-600 hover:border-red-200 hover:bg-red-50 dark:hover:bg-red-950/60 disabled:opacity-40 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Expanded Logged Emails Drawer */}
                    {isExpanded && (
                      <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/70 p-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="font-semibold text-slate-700 dark:text-slate-300">
                            Contacts in {wave.label || wave.waveKey} ({wave.totalCount.toLocaleString()}
                            {wave.totalCount > members.length ? ` · showing ${members.length}` : ''})
                          </span>
                          <div className="flex items-center gap-2">
                            {(members.length > 0 || wave.totalCount > 0) && (
                              <button
                                type="button"
                                onClick={() => void handleExportWaveCsv(wave, members)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold cursor-pointer"
                              >
                                <Download className="w-3 h-3" />
                                Export Wave CSV
                              </button>
                            )}
                          </div>
                        </div>

                        {members.length === 0 ? (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 py-2">
                            No emails assigned to this wave yet. Select <strong>Add to #{wave.waveKey}</strong> above to log emails here.
                          </div>
                        ) : (
                          <div className="overflow-x-auto max-h-56 overflow-y-auto bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded">
                            <table className="w-full text-left border-collapse text-[11px]">
                              <thead>
                                <tr className="bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
                                  <th className="py-1.5 px-2.5">Email</th>
                                  <th className="py-1.5 px-2.5">Name</th>
                                  <th className="py-1.5 px-2.5">Status</th>
                                  <th className="py-1.5 px-2.5">Sends</th>
                                  <th className="py-1.5 px-2.5">Source</th>
                                  <th className="py-1.5 px-2.5">Logged At</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                                {members.slice(0, 200).map((sub) => (
                                  <tr key={sub.id}>
                                    <td className="py-1.5 px-2.5 font-mono text-slate-800 dark:text-slate-200">
                                      {sub.email}
                                    </td>
                                    <td className="py-1.5 px-2.5 text-slate-700 dark:text-slate-300">
                                      {sub.name || '—'}
                                    </td>
                                    <td className="py-1.5 px-2.5 capitalize font-semibold">
                                      <span
                                        className={
                                          sub.status === 'subscribed'
                                            ? 'text-emerald-700 dark:text-emerald-400'
                                            : 'text-amber-700 dark:text-amber-300'
                                        }
                                      >
                                        {sub.status}
                                      </span>
                                    </td>
                                    <td className="py-1.5 px-2.5 tabular-nums text-slate-700 dark:text-slate-300">
                                      {sub.sendCount}
                                    </td>
                                    <td className="py-1.5 px-2.5 text-slate-500 dark:text-slate-400">
                                      {sub.source || sub.consentSource}
                                    </td>
                                    <td className="py-1.5 px-2.5 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                                      {new Date(sub.createdAt).toLocaleString()}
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
        </div>
      </div>
    </section>
  );
};
