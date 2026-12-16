import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Clock,
  Database,
  Download,
  Layers,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import type { EmailWaveRecord, NewsletterSubscriberRecord } from '../types/portal';
import {
  buildSubscribersCsv,
  computeWavePartitionPlan,
  normalizeWaveKey,
  parseSubscriberBulkInput,
  type WavePartitionStrategy,
} from '../utils/portalLogic';
import { readApiJson } from '../utils/apiClient';

interface EmailWavePlannerProps {
  emailWaves: EmailWaveRecord[];
  subscribers: NewsletterSubscriberRecord[];
  authedFetch: (path: string, init?: RequestInit) => Promise<Response>;
  onWavesUpdated: (
    waves: EmailWaveRecord[],
    subscribers?: NewsletterSubscriberRecord[]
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

  const [strategy, setStrategy] = useState<WavePartitionStrategy>('progressive_warmup');
  const [fixedSize, setFixedSize] = useState(50);
  const [autoIntervalMinutes, setAutoIntervalMinutes] = useState(45);
  const [onlyUnassigned, setOnlyUnassigned] = useState(false);
  const [isAutoStructuring, setIsAutoStructuring] = useState(false);

  const [expandedWaveKey, setExpandedWaveKey] = useState<string | null>(null);
  const [busyDeleteKey, setBusyDeleteKey] = useState<string | null>(null);
  const [plannerFeedback, setPlannerFeedback] = useState<{
    text: string;
    tone: 'success' | 'error' | 'info';
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeSubscribers = useMemo(
    () => subscribers.filter((s) => s.status === 'subscribed'),
    [subscribers]
  );

  const unassignedActiveCount = useMemo(
    () => activeSubscribers.filter((s) => !s.tags.some((t) => t.startsWith('wave-'))).length,
    [activeSubscribers]
  );

  const parsedBulkPreview = useMemo(
    () => parseSubscriberBulkInput(waveBulkText),
    [waveBulkText]
  );

  const autoCandidateCount = onlyUnassigned ? unassignedActiveCount : activeSubscribers.length;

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
      }>(res);
      if (!ok) {
        setPlannerFeedback({ text: data.error || 'Could not save wave.', tone: 'error' });
        return;
      }
      if (Array.isArray(data.emailWaves)) {
        onWavesUpdated(data.emailWaves, data.subscribers);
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
      }>(res);
      if (!ok) {
        setPlannerFeedback({ text: data.error || 'Failed to structure waves.', tone: 'error' });
        return;
      }
      if (Array.isArray(data.emailWaves)) {
        onWavesUpdated(data.emailWaves, data.subscribers);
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
      }>(res);
      if (!ok) {
        setPlannerFeedback({ text: data.error || 'Could not delete wave.', tone: 'error' });
        return;
      }
      if (Array.isArray(data.emailWaves)) {
        onWavesUpdated(data.emailWaves, data.subscribers);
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

  return (
    <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-md bg-[#0F2A44] text-[#E8C97A] flex items-center justify-center shrink-0">
            <Layers className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-xs font-bold text-slate-900">
              Structured Email Waves &amp; Permanent Database Logger ({emailWaves.length})
            </h3>
            <p className="text-[11px] text-slate-500">
              Organize recipients into permanent waves stored in SQLite/D1 and inspect or automate each wave from the Admin panel.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700 font-semibold">
            <Database className="w-3 h-3 text-[#0066CC]" />
            {activeSubscribers.length} Active in DB
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 font-semibold">
            {unassignedActiveCount} Unassigned
          </span>
        </div>
      </div>

      <div className="p-4 space-y-4">
        {plannerFeedback && (
          <div
            role="status"
            className={`px-3 py-2 rounded-md border text-xs font-medium ${
              plannerFeedback.tone === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : plannerFeedback.tone === 'error'
                ? 'bg-red-50 border-red-200 text-red-700'
                : 'bg-blue-50 border-blue-200 text-[#0F2A44]'
            }`}
          >
            {plannerFeedback.text}
          </div>
        )}

        {/* Two-column Wave Creation + Auto-Structuring Controls */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left: Add Emails to a Specific Wave */}
          <form
            onSubmit={handleSaveWaveAndEmails}
            className="lg:col-span-7 border border-slate-200 rounded-lg p-3.5 bg-slate-50/40 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <Plus className="w-3.5 h-3.5 text-[#0066CC]" />
                <span>Create Wave &amp; Permanently Log Emails</span>
              </div>
              <select
                value={selectedExistingWave}
                onChange={(e) => handleSelectWaveDropdown(e.target.value)}
                className="h-7 px-2 text-[11px] font-semibold bg-white border border-slate-300 rounded text-slate-700"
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
                <label className="block text-[10.5px] font-semibold text-slate-600 mb-0.5">
                  Wave Key
                </label>
                <input
                  type="text"
                  value={waveKeyInput}
                  onChange={(e) => setWaveKeyInput(e.target.value)}
                  placeholder="wave-1"
                  required
                  className="w-full h-8 px-2 text-xs font-mono bg-white border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block text-[10.5px] font-semibold text-slate-600 mb-0.5">
                  Wave Label
                </label>
                <input
                  type="text"
                  value={waveLabelInput}
                  onChange={(e) => setWaveLabelInput(e.target.value)}
                  placeholder="Wave 1 — Priority"
                  className="w-full h-8 px-2 text-xs bg-white border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block text-[10.5px] font-semibold text-slate-600 mb-0.5">
                  Batch Size
                </label>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  value={waveTargetSize}
                  onChange={(e) => setWaveTargetSize(Number(e.target.value) || 50)}
                  className="w-full h-8 px-2 text-xs bg-white border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block text-[10.5px] font-semibold text-slate-600 mb-0.5">
                  Interval
                </label>
                <select
                  value={waveIntervalMinutes}
                  onChange={(e) => setWaveIntervalMinutes(Number(e.target.value))}
                  className="w-full h-8 px-2 text-xs bg-white border border-slate-300 rounded"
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
                <label className="text-[10.5px] font-semibold text-slate-600">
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
                    className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-[#0066CC] hover:underline cursor-pointer"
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
                className="w-full p-2 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:border-[#0F2A44]"
              />
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                <span>
                  Detected:{' '}
                  <strong className="text-emerald-700">{parsedBulkPreview.valid.length}</strong> valid
                  email{parsedBulkPreview.valid.length === 1 ? '' : 's'}
                  {parsedBulkPreview.invalid.length > 0 && (
                    <span className="text-amber-700 ml-1">
                      ({parsedBulkPreview.invalid.length} invalid skipped)
                    </span>
                  )}
                </span>
                <span>Suppressed / unsubscribed contacts are automatically protected.</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <input
                type="text"
                value={waveNotes}
                onChange={(e) => setWaveNotes(e.target.value)}
                placeholder="Optional wave notes (e.g., Cohort A, Priority Notice)"
                className="flex-1 min-w-[180px] h-8 px-2.5 text-xs bg-white border border-slate-300 rounded"
              />
              <button
                type="submit"
                disabled={isSavingWave}
                className="h-8 px-3.5 rounded bg-[#0F2A44] hover:bg-[#173B5E] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <Database className="w-3.5 h-3.5" />
                {isSavingWave
                  ? 'Logging to DB...'
                  : parsedBulkPreview.valid.length > 0
                  ? `Log ${parsedBulkPreview.valid.length} Email${parsedBulkPreview.valid.length === 1 ? '' : 's'} to Wave`
                  : 'Save Wave Definition'}
              </button>
            </div>
          </form>

          {/* Right: Auto-Structure Existing Subscribers */}
          <div className="lg:col-span-5 border border-slate-200 rounded-lg p-3.5 bg-slate-50/40 space-y-3 flex flex-col justify-between">
            <div className="space-y-3">
              <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <Wand2 className="w-3.5 h-3.5 text-[#C8A24A]" />
                <span>Auto-Structure Existing Subscribers into Waves</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setStrategy('progressive_warmup')}
                  className={`text-left p-2.5 rounded-lg border text-xs transition-colors cursor-pointer ${
                    strategy === 'progressive_warmup'
                      ? 'bg-white border-[#0F2A44] ring-1 ring-[#0F2A44]/20'
                      : 'bg-white/60 border-slate-200 hover:bg-white'
                  }`}
                >
                  <div className="font-bold text-slate-900 flex items-center justify-between gap-1">
                    <span>Progressive Warm-Up</span>
                    <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                      Best
                    </span>
                  </div>
                  <div className="text-[10.5px] text-slate-500 mt-0.5">
                    Ramps 50 &rarr; 100 &rarr; 200 &rarr; 400 &rarr; 500 per wave
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setStrategy('fixed_size')}
                  className={`text-left p-2.5 rounded-lg border text-xs transition-colors cursor-pointer ${
                    strategy === 'fixed_size'
                      ? 'bg-white border-[#0F2A44] ring-1 ring-[#0F2A44]/20'
                      : 'bg-white/60 border-slate-200 hover:bg-white'
                  }`}
                >
                  <div className="font-bold text-slate-900">Fixed Batch Waves</div>
                  <div className="text-[10.5px] text-slate-500 mt-0.5">
                    Uniform equal-sized waves across your list
                  </div>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {strategy === 'fixed_size' ? (
                  <div>
                    <label className="block text-[10.5px] font-semibold text-slate-600 mb-0.5">
                      Emails per Wave
                    </label>
                    <select
                      value={fixedSize}
                      onChange={(e) => setFixedSize(Number(e.target.value))}
                      className="w-full h-8 px-2 text-xs bg-white border border-slate-300 rounded"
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
                    <label className="block text-[10.5px] font-semibold text-slate-600 mb-0.5">
                      Ramp Schedule
                    </label>
                    <div className="h-8 px-2 flex items-center text-[11px] font-mono bg-slate-100 border border-slate-200 rounded text-slate-700">
                      50, 100, 200, 400, 500
                    </div>
                  </div>
                )}
                <div>
                  <label className="block text-[10.5px] font-semibold text-slate-600 mb-0.5">
                    Recommended Cadence
                  </label>
                  <select
                    value={autoIntervalMinutes}
                    onChange={(e) => setAutoIntervalMinutes(Number(e.target.value))}
                    className="w-full h-8 px-2 text-xs bg-white border border-slate-300 rounded"
                  >
                    <option value={30}>Every 30 min</option>
                    <option value={45}>Every 45 min (Optimal)</option>
                    <option value={60}>Every 60 min (Warm-Up)</option>
                    <option value={1440}>Every 24 hours</option>
                  </select>
                </div>
              </div>

              <label className="flex items-center gap-2 text-[11.5px] text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyUnassigned}
                  onChange={(e) => setOnlyUnassigned(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Only partition unassigned active subscribers ({unassignedActiveCount})</span>
              </label>

              {/* Planned Preview */}
              <div className="bg-white border border-slate-200 rounded-md p-2.5 text-[11px] space-y-1.5">
                <div className="font-semibold text-slate-700 flex items-center justify-between">
                  <span>Wave Plan Preview ({autoCandidateCount} active)</span>
                  <span className="text-slate-500">{autoPlanPreview.length} wave(s)</span>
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
                        className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-[10.5px] text-slate-800"
                      >
                        #{b.waveKey}: <strong>{b.assignedCount}</strong>
                      </span>
                    ))}
                    {autoPlanPreview.length > 8 && (
                      <span className="text-slate-500">+{autoPlanPreview.length - 8} more</span>
                    )}
                  </div>
                )}
              </div>
            </div>

            <button
              type="button"
              disabled={isAutoStructuring || autoCandidateCount === 0}
              onClick={handleAutoStructure}
              className="w-full h-8.5 px-3 rounded bg-[#0066CC] hover:bg-[#0052A3] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {isAutoStructuring
                ? 'Structuring Waves in DB...'
                : `Auto-Structure ${autoCandidateCount} Subscribers into Permanent Waves`}
            </button>
          </div>
        </div>

        {/* Logged Waves Registry */}
        <div className="border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
            <span className="font-bold text-slate-900">
              Permanent Wave Registry ({emailWaves.length})
            </span>
            <span className="text-[11px] text-slate-500">
              Click any wave to inspect logged emails, target the composer, or launch batch automation
            </span>
          </div>

          {emailWaves.length === 0 ? (
            <div className="p-5 text-center text-xs text-slate-500">
              No structured waves saved yet. Paste emails into <strong>Create Wave</strong> on the left or click{' '}
              <strong>Auto-Structure</strong> on the right to organize your subscriber list into permanent waves.
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {emailWaves.map((wave) => {
                const members = membersByWaveKey.get(wave.waveKey) ?? [];
                const isExpanded = expandedWaveKey === wave.waveKey;
                const pctSent =
                  wave.activeCount > 0
                    ? Math.min(100, Math.round((wave.sentCount / wave.activeCount) * 100))
                    : 0;
                return (
                  <div key={wave.id} className="bg-white">
                    <div className="p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-[#0F2A44] text-white">
                            #{wave.waveKey}
                          </span>
                          <span className="font-bold text-slate-900">{wave.label}</span>
                          <span
                            className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded border ${
                              wave.status === 'completed'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : wave.status === 'ready'
                                ? 'bg-blue-50 text-[#0F2A44] border-blue-200'
                                : 'bg-slate-100 text-slate-600 border-slate-200'
                            }`}
                          >
                            {wave.status}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-600">
                          <span>
                            <strong className="text-slate-900">{wave.totalCount}</strong> logged
                          </span>
                          <span>
                            <strong className="text-emerald-700">{wave.activeCount}</strong> active
                          </span>
                          <span>
                            <strong className="text-[#0066CC]">{wave.sentCount}</strong> sent ({pctSent}%)
                          </span>
                          {wave.suppressedCount > 0 && (
                            <span className="text-amber-700">{wave.suppressedCount} suppressed</span>
                          )}
                          <span className="inline-flex items-center gap-1 text-slate-500">
                            <Clock className="w-3 h-3" />
                            Recommended: {wave.targetSize}/batch every{' '}
                            {formatIntervalLabel(wave.recommendedIntervalMinutes)}
                          </span>
                        </div>
                        {wave.notes && (
                          <div className="text-[11px] text-slate-500">{wave.notes}</div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedWaveKey(isExpanded ? null : wave.waveKey)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 cursor-pointer"
                        >
                          {isExpanded ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                          <span>Emails ({members.length})</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onTargetWaveInComposer(wave, false)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-semibold text-[#0F2A44] cursor-pointer"
                        >
                          <Send className="w-3 h-3" />
                          <span>Target Wave</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onTargetWaveInComposer(wave, true)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#0F2A44] hover:bg-[#173B5E] text-white text-[11px] font-semibold cursor-pointer"
                        >
                          <Clock className="w-3 h-3" />
                          <span>Automate Wave</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyDeleteKey === wave.waveKey}
                          onClick={() => handleDeleteWave(wave.waveKey, false)}
                          title="Delete wave record (keeps subscribers in database)"
                          className="p-1.5 rounded border border-slate-200 text-slate-400 hover:text-red-600 hover:border-red-200 hover:bg-red-50 disabled:opacity-40 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Expanded Logged Emails Drawer */}
                    {isExpanded && (
                      <div className="border-t border-slate-200 bg-slate-50/80 p-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="font-semibold text-slate-700">
                            Permanently Logged Emails in #{wave.waveKey} ({members.length})
                          </span>
                          <div className="flex items-center gap-2">
                            {members.length > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  downloadCsv(
                                    `${wave.waveKey}-emails.csv`,
                                    buildSubscribersCsv(members)
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                              >
                                <Download className="w-3 h-3" />
                                Export Wave CSV
                              </button>
                            )}
                          </div>
                        </div>

                        {members.length === 0 ? (
                          <div className="text-[11px] text-slate-500 py-2">
                            No emails assigned to this wave yet. Select <strong>Add to #{wave.waveKey}</strong> above to log emails here.
                          </div>
                        ) : (
                          <div className="overflow-x-auto max-h-56 overflow-y-auto bg-white border border-slate-200 rounded">
                            <table className="w-full text-left border-collapse text-[11px]">
                              <thead>
                                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                                  <th className="py-1.5 px-2.5">Email</th>
                                  <th className="py-1.5 px-2.5">Name</th>
                                  <th className="py-1.5 px-2.5">Status</th>
                                  <th className="py-1.5 px-2.5">Sends</th>
                                  <th className="py-1.5 px-2.5">Source</th>
                                  <th className="py-1.5 px-2.5">Logged At</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {members.slice(0, 200).map((sub) => (
                                  <tr key={sub.id}>
                                    <td className="py-1.5 px-2.5 font-mono text-slate-800">
                                      {sub.email}
                                    </td>
                                    <td className="py-1.5 px-2.5 text-slate-700">
                                      {sub.name || '—'}
                                    </td>
                                    <td className="py-1.5 px-2.5 capitalize font-semibold">
                                      <span
                                        className={
                                          sub.status === 'subscribed'
                                            ? 'text-emerald-700'
                                            : 'text-amber-700'
                                        }
                                      >
                                        {sub.status}
                                      </span>
                                    </td>
                                    <td className="py-1.5 px-2.5 tabular-nums text-slate-700">
                                      {sub.sendCount}
                                    </td>
                                    <td className="py-1.5 px-2.5 text-slate-500">
                                      {sub.source || sub.consentSource}
                                    </td>
                                    <td className="py-1.5 px-2.5 text-slate-500 whitespace-nowrap">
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
