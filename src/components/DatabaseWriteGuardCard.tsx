import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Database,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import {
  clearDailyWriteGuardState,
  D1_WRITE_GUARD_EVENT,
  evaluateWriteGuardSummary,
  readDailyWriteGuardState,
  setDailyWriteGuardPercentOverride,
  type WriteGuardSeverity,
} from '../utils/writeQuotaGuard';

interface DatabaseWriteGuardCardProps {
  d1QuotaExceeded?: boolean;
  compact?: boolean;
}

const GUARD_THEMES: Record<
  WriteGuardSeverity,
  {
    container: string;
    banner: string;
    bar: string;
    badge: string;
    label: string;
    Icon: React.ComponentType<{ className?: string }>;
  }
> = {
  healthy: {
    container: 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623]',
    banner: '',
    bar: 'bg-emerald-600 dark:bg-emerald-500',
    badge: 'text-emerald-700 dark:text-emerald-400',
    label: 'Safe',
    Icon: CheckCircle2,
  },
  warning: {
    container: 'border-amber-300 dark:border-amber-800/80 bg-white dark:bg-[#0F1623]',
    banner:
      'border-amber-200 dark:border-amber-800/70 bg-amber-50/90 dark:bg-amber-950/35 text-amber-950 dark:text-amber-200',
    bar: 'bg-amber-500 dark:bg-amber-400',
    badge: 'text-amber-700 dark:text-amber-300',
    label: 'Watch',
    Icon: AlertTriangle,
  },
  critical: {
    container: 'border-orange-300 dark:border-orange-800/80 bg-white dark:bg-[#0F1623]',
    banner:
      'border-orange-200 dark:border-orange-800/70 bg-orange-50/90 dark:bg-orange-950/35 text-orange-950 dark:text-orange-200',
    bar: 'bg-orange-600 dark:bg-orange-500',
    badge: 'text-orange-700 dark:text-orange-300',
    label: 'Near Limit',
    Icon: ShieldAlert,
  },
  exhausted: {
    container: 'border-red-300 dark:border-red-800/80 bg-white dark:bg-[#0F1623]',
    banner:
      'border-red-200 dark:border-red-800/70 bg-red-50/90 dark:bg-red-950/35 text-red-950 dark:text-red-200',
    bar: 'bg-red-600 dark:bg-red-500',
    badge: 'text-red-700 dark:text-red-300',
    label: 'Paused',
    Icon: XCircle,
  },
};

export const DatabaseWriteGuardCard: React.FC<DatabaseWriteGuardCardProps> = ({
  d1QuotaExceeded = false,
  compact = false,
}) => {
  const [state, setState] = useState(() => readDailyWriteGuardState());
  const [tickNow, setTickNow] = useState(() => Date.now());
  const [showGuide, setShowGuide] = useState(!compact);
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncInput, setSyncInput] = useState('');

  useEffect(() => {
    const handleSync = () => {
      setState(readDailyWriteGuardState());
      setTickNow(Date.now());
    };
    window.addEventListener(D1_WRITE_GUARD_EVENT, handleSync);
    window.addEventListener('storage', handleSync);
    const interval = window.setInterval(() => {
      setTickNow(Date.now());
      setState(readDailyWriteGuardState());
    }, 60_000);
    return () => {
      window.removeEventListener(D1_WRITE_GUARD_EVENT, handleSync);
      window.removeEventListener('storage', handleSync);
      window.clearInterval(interval);
    };
  }, []);

  const summary = evaluateWriteGuardSummary(state, d1QuotaExceeded, new Date(tickNow));
  const theme = GUARD_THEMES[summary.severity];
  const StatusIcon = theme.Icon;

  const handleApplyAlertPercent = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = Number(syncInput.replace(/[^\d.]/g, ''));
    if (!Number.isFinite(cleaned) || cleaned < 0 || cleaned > 100) return;
    setDailyWriteGuardPercentOverride(cleaned);
    setState(readDailyWriteGuardState());
    setSyncInput('');
    setSyncOpen(false);
  };

  return (
    <section
      aria-label="Daily Database Write Guard"
      className={`rounded-xl border p-3.5 space-y-2.5 text-xs transition-colors ${theme.container}`}
      data-write-guard-severity={summary.severity}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
          <Database className="w-3.5 h-3.5 text-[#0F2A44] dark:text-teal-400 shrink-0" />
          <span className="font-bold text-[12px] text-slate-900 dark:text-slate-100">
            Daily Write Guard
          </span>
          <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
            ·
          </span>
          <span className={`font-semibold inline-flex items-center gap-1 ${theme.badge}`}>
            <StatusIcon className="w-3.5 h-3.5" />
            <span>{theme.label}</span>
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
            <Clock className="w-3 h-3" />
            <span>Resets in {summary.resetCountdown} (00:00 UTC)</span>
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setSyncOpen((v) => !v)}
            className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer whitespace-nowrap"
          >
            {syncOpen ? 'Close' : 'Sync Alert %'}
          </button>
          <button
            type="button"
            onClick={() => setShowGuide((v) => !v)}
            className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <span>Guide</span>
            {showGuide ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
        </div>
      </div>

      {/* Progress Bar */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
          <span className="text-slate-600 dark:text-slate-300">
            Estimated today:{' '}
            <strong className="text-slate-900 dark:text-slate-100">
              {summary.usedRows.toLocaleString()}
            </strong>{' '}
            / {summary.limitRows.toLocaleString()} writes ({summary.percentUsed}%)
          </span>
          <span className="text-slate-500 dark:text-slate-400">
            ~{summary.remainingRows.toLocaleString()} left
          </span>
        </div>
        <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-300 ${theme.bar}`}
            style={{ width: `${Math.max(summary.percentUsed > 0 ? 2 : 0, summary.percentUsed)}%` }}
          />
        </div>
        <p className="text-[10.5px] text-slate-500 dark:text-slate-400 leading-snug">
          Tracked right in this browser (0 database writes used). Use <strong>Sync Alert %</strong>{' '}
          if you receive a Cloudflare usage email to update today’s gauge instantly.
        </p>
      </div>

      {/* Dynamic Warning Banner */}
      {summary.severity !== 'healthy' && (
        <div
          role="alert"
          className={`rounded-lg border px-3 py-2 flex items-start gap-2 ${theme.banner}`}
        >
          <StatusIcon className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="font-bold text-[11.5px] leading-snug">{summary.headline}</p>
            <p className="text-[11px] leading-snug opacity-90">{summary.guidance}</p>
          </div>
        </div>
      )}

      {/* Sync from Cloudflare Alert % Form */}
      {syncOpen && (
        <form
          onSubmit={handleApplyAlertPercent}
          className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/50 p-2.5 flex flex-wrap items-center gap-2"
        >
          <label
            htmlFor="write-guard-sync-input"
            className="text-[11px] font-medium text-slate-700 dark:text-slate-300"
          >
            Cloudflare alert % used today:
          </label>
          <input
            id="write-guard-sync-input"
            type="number"
            min={0}
            max={100}
            step={1}
            value={syncInput}
            onChange={(e) => setSyncInput(e.target.value)}
            placeholder="e.g. 89"
            className="w-24 h-8 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B101B] text-xs font-mono"
            required
          />
          <button
            type="submit"
            className="h-8 px-3 rounded-md bg-[#0F2A44] hover:bg-[#163b5f] text-white text-[11px] font-semibold cursor-pointer"
          >
            Apply %
          </button>
          <button
            type="button"
            onClick={() => {
              clearDailyWriteGuardState();
              setState(readDailyWriteGuardState());
              setSyncOpen(false);
            }}
            className="h-8 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer ml-auto"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset Local Counter</span>
          </button>
        </form>
      )}

      {/* Action Cheat Sheet */}
      {showGuide && (
        <div className="pt-2 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px]">
          <div className="rounded-lg bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200/80 dark:border-emerald-900/60 p-2.5 space-y-1">
            <div className="font-bold text-emerald-900 dark:text-emerald-300">
              Light Actions (Safe Anytime)
            </div>
            <ul className="space-y-0.5 text-emerald-950/85 dark:text-emerald-200/90 leading-snug">
              <li>• Viewing contacts, groups &amp; history: 0 writes</li>
              <li>• Quick test emails to your inbox: 0 writes</li>
              <li>• Sending one 50-contact group: ~150 writes</li>
              <li>• Sending 1,000 emails in a full day: ~3,000 writes</li>
            </ul>
          </div>

          <div className="rounded-lg bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200/80 dark:border-amber-900/60 p-2.5 space-y-1">
            <div className="font-bold text-amber-900 dark:text-amber-300">
              Heavy Actions (Do Once Per Day)
            </div>
            <ul className="space-y-0.5 text-amber-950/85 dark:text-amber-200/90 leading-snug">
              <li>• Importing 10,000 CSV contacts: ~40,000 writes</li>
              <li>• Re-splitting all 10,000 into groups: ~30,000 writes</li>
              <li>• Running Start Fresh reset: ~30,000+ writes</li>
              <li>• Avoid repeating these on the same UTC day</li>
            </ul>
          </div>

          {summary.events.length > 0 && (
            <div className="sm:col-span-2 rounded-lg bg-slate-50 dark:bg-slate-900/40 border border-slate-200 dark:border-slate-800 px-2.5 py-2 space-y-1">
              <div className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide">
                Recent Today (Local Estimate)
              </div>
              <div className="space-y-0.5">
                {summary.events.slice(0, 4).map((ev, idx) => (
                  <div
                    key={`${ev.at}-${idx}`}
                    className="flex items-center justify-between gap-2 text-[11px] tabular-nums text-slate-700 dark:text-slate-300"
                  >
                    <span className="truncate">{ev.label}</span>
                    <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400 shrink-0">
                      {ev.kind === 'sync' ? `=${ev.rows.toLocaleString()}` : `+${ev.rows.toLocaleString()}`}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
