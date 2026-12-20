import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type { EmailDispatchRoute, EmailProviderId, ResendQuotaStatus } from '../types/portal';
import {
  EMAIL_PROVIDER_ORDER,
  evaluateDailyQuotaThreshold,
  type QuotaThresholdSeverity,
} from '../utils/emailProviders';

export interface DailyQuotaMeterProps {
  quotaStatus: ResendQuotaStatus | null | undefined;
  providerRoute: EmailDispatchRoute;
  plannedDispatchCount?: number;
  deliveryMode?: 'drip' | 'instant';
  combinedDailyLimit?: number;
  lastUpdatedAt?: string | null;
  isRefreshing?: boolean;
  d1QuotaExceeded?: boolean;
  onRefreshQuota?: () => void;
  onApplySafePreset?: () => void;
  variant?: 'dispatch' | 'deliverability';
}

interface SeverityTheme {
  containerCls: string;
  bannerCls: string;
  barCls: string;
  statusTextCls: string;
  statusTag: string;
  Icon: React.ComponentType<{ className?: string }>;
}

const SEVERITY_THEMES: Record<QuotaThresholdSeverity, SeverityTheme> = {
  healthy: {
    containerCls:
      'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623]',
    bannerCls: '',
    barCls: 'bg-emerald-600 dark:bg-emerald-500',
    statusTextCls: 'text-emerald-700 dark:text-emerald-400',
    statusTag: 'Nominal',
    Icon: CheckCircle2,
  },
  warning: {
    containerCls:
      'border-amber-300 dark:border-amber-800/80 bg-white dark:bg-[#0F1623]',
    bannerCls:
      'border-amber-200 dark:border-amber-800/70 bg-amber-50/90 dark:bg-amber-950/35 text-amber-950 dark:text-amber-200',
    barCls: 'bg-amber-500 dark:bg-amber-400',
    statusTextCls: 'text-amber-700 dark:text-amber-300',
    statusTag: '75%+ Warning',
    Icon: AlertTriangle,
  },
  critical: {
    containerCls:
      'border-orange-300 dark:border-orange-800/80 bg-white dark:bg-[#0F1623]',
    bannerCls:
      'border-orange-200 dark:border-orange-800/70 bg-orange-50/90 dark:bg-orange-950/35 text-orange-950 dark:text-orange-200',
    barCls: 'bg-orange-600 dark:bg-orange-500',
    statusTextCls: 'text-orange-700 dark:text-orange-300',
    statusTag: '90%+ Critical',
    Icon: ShieldAlert,
  },
  exhausted: {
    containerCls:
      'border-red-300 dark:border-red-800/80 bg-white dark:bg-[#0F1623]',
    bannerCls:
      'border-red-200 dark:border-red-800/70 bg-red-50/90 dark:bg-red-950/35 text-red-950 dark:text-red-200',
    barCls: 'bg-red-600 dark:bg-red-500',
    statusTextCls: 'text-red-700 dark:text-red-300',
    statusTag: '100% Exhausted',
    Icon: XCircle,
  },
};

function formatSyncTimestamp(iso?: string | null): string {
  if (!iso) return 'Sync pending';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return 'Sync pending';
  return `Updated ${new Date(parsed).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })}`;
}

export const DailyQuotaMeter: React.FC<DailyQuotaMeterProps> = ({
  quotaStatus,
  providerRoute,
  plannedDispatchCount = 0,
  deliveryMode = 'drip',
  combinedDailyLimit,
  lastUpdatedAt,
  isRefreshing = false,
  d1QuotaExceeded = false,
  onRefreshQuota,
  onApplySafePreset,
  variant = 'dispatch',
}) => {
  const summary = evaluateDailyQuotaThreshold(
    quotaStatus,
    providerRoute,
    plannedDispatchCount
  );
  const theme = SEVERITY_THEMES[summary.severity];
  const StatusIcon = theme.Icon;
  const effectiveCombinedLimit =
    combinedDailyLimit ?? quotaStatus?.dailyLimit ?? summary.dailyLimit;

  const showWarningBanner =
    summary.severity !== 'healthy' || summary.exceedsPlannedDispatch || d1QuotaExceeded;

  const statusTagLabel =
    summary.severity === 'warning' && summary.percentUsed < 75 && summary.exceedsPlannedDispatch
      ? 'Over Remaining'
      : theme.statusTag;

  return (
    <div
      className={`rounded-xl border p-3.5 space-y-3 text-xs transition-colors ${theme.containerCls}`}
      data-quota-severity={summary.severity}
    >
      {/* Top Warning Banner when at >=75% threshold, batch overflow, or exhausted */}
      {showWarningBanner && (
        <div
          role="alert"
          className={`rounded-lg border px-3 py-2 flex flex-wrap items-start justify-between gap-2.5 ${
            d1QuotaExceeded && summary.severity === 'healthy'
              ? SEVERITY_THEMES.warning.bannerCls
              : theme.bannerCls
          }`}
        >
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <StatusIcon className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-0.5 min-w-0">
              <p className="font-bold text-[12px] leading-snug">
                {d1QuotaExceeded && summary.severity === 'healthy'
                  ? 'Database daily read quota active — live polling paused until 00:00 UTC'
                  : summary.headline}
              </p>
              <p className="text-[11px] leading-snug opacity-90">
                {d1QuotaExceeded && summary.severity === 'healthy'
                  ? 'Cloudflare D1 row-read protection is active. Cached quota readings stay visible and automated dispatches resume cleanly after reset.'
                  : summary.guidance}
              </p>
            </div>
          </div>

          {onApplySafePreset && summary.exceedsPlannedDispatch && summary.severity !== 'exhausted' && (
            <button
              type="button"
              onClick={onApplySafePreset}
              className="w-full sm:w-auto min-h-[38px] sm:min-h-0 px-3 py-1.5 sm:py-1 rounded-md bg-[#0F2A44] hover:bg-[#163b5f] text-white text-[11px] font-semibold whitespace-nowrap cursor-pointer shrink-0"
            >
              {effectiveCombinedLimit >= 500
                ? 'Use 500/Day Multi-Engine'
                : 'Switch to Safe 45/Day'}
            </button>
          )}
        </div>
      )}

      {/* Header Row: Route Label, Live Counts, Refresh Action */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
          <span className="font-bold text-[12px] text-slate-900 dark:text-slate-100">
            {summary.routeLabel}
          </span>
          <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
            ·
          </span>
          <span className={`font-semibold inline-flex items-center gap-1 ${theme.statusTextCls}`}>
            <StatusIcon className="w-3.5 h-3.5" />
            <span>{statusTagLabel}</span>
          </span>
          {variant === 'deliverability' && (
            <>
              <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                ·
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Rolling 24h sending ceiling
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <span className="text-[10.5px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {formatSyncTimestamp(lastUpdatedAt)}
          </span>
          {onRefreshQuota && (
            <button
              type="button"
              onClick={onRefreshQuota}
              disabled={isRefreshing || d1QuotaExceeded}
              title="Refresh live 24h provider usage"
              className="inline-flex items-center justify-center gap-1 min-h-[36px] sm:min-h-0 px-2.5 sm:px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>{isRefreshing ? 'Syncing' : 'Refresh'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Progress Bar with 75% Warning & 90% Critical Threshold Ticks */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {summary.usedLast24h.toLocaleString()} / {summary.dailyLimit.toLocaleString()}
            </span>
            <span className="text-slate-500 dark:text-slate-400">used in 24h</span>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
              ·
            </span>
            <span className={`font-mono font-semibold tabular-nums ${theme.statusTextCls}`}>
              {summary.remainingLast24h.toLocaleString()} remaining
            </span>
            {variant === 'dispatch' && summary.plannedDispatchCount > 0 && (
              <>
                <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                  ·
                </span>
                <span className="text-slate-600 dark:text-slate-300 font-mono tabular-nums">
                  {deliveryMode === 'drip' ? 'Wave' : 'Batch'} need:{' '}
                  {summary.plannedDispatchCount.toLocaleString()}
                </span>
              </>
            )}
          </div>
          <span className={`font-mono font-bold tabular-nums ${theme.statusTextCls}`}>
            {summary.percentUsed}%
          </span>
        </div>

        <div
          role="progressbar"
          aria-label={`${summary.routeLabel} usage`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={summary.percentUsed}
          className="relative h-2.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden border border-slate-200/80 dark:border-slate-700/70"
        >
          <div
            className={`h-full transition-all duration-300 rounded-full ${theme.barCls}`}
            style={{ width: `${summary.percentUsed}%` }}
          />
          <div
            aria-hidden="true"
            title="75% warning threshold"
            className="absolute inset-y-0 left-[75%] w-px bg-amber-500/75 dark:bg-amber-400/70 pointer-events-none"
          />
          <div
            aria-hidden="true"
            title="90% critical threshold"
            className="absolute inset-y-0 left-[90%] w-px bg-red-500/80 dark:bg-red-400/75 pointer-events-none"
          />
        </div>

        <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
          <span>0%</span>
          <span className="hidden sm:inline">75% warn · 90% critical</span>
          <span>100% cap</span>
        </div>
      </div>

      {/* Per-Provider Breakdown Strip */}
      {quotaStatus?.providers && (
        <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 overflow-hidden">
          {EMAIL_PROVIDER_ORDER.map((pid: EmailProviderId) => {
            const p = quotaStatus.providers![pid];
            const pPercent =
              p.configured && p.dailyLimit > 0
                ? Math.min(100, Math.round((p.usedLast24h / p.dailyLimit) * 100))
                : 0;
            const pBarCls =
              !p.configured
                ? 'bg-slate-300 dark:bg-slate-700'
                : pPercent >= 100
                ? 'bg-red-600 dark:bg-red-500'
                : pPercent >= 90
                ? 'bg-orange-500'
                : pPercent >= 75
                ? 'bg-amber-500'
                : 'bg-emerald-600 dark:bg-emerald-500';
            const isSelected = providerRoute === pid;

            return (
              <div
                key={pid}
                className={`px-2.5 py-2 space-y-1.5 ${
                  isSelected ? 'bg-blue-50/60 dark:bg-blue-950/25' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span
                    className={`font-semibold truncate ${
                      p.configured
                        ? 'text-slate-800 dark:text-slate-200'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {p.label}
                    {isSelected ? ' (Active)' : ''}
                  </span>
                  <span className="font-mono tabular-nums text-[10.5px] text-slate-600 dark:text-slate-300 shrink-0">
                    {p.configured
                      ? `${p.usedLast24h}/${p.dailyLimit}`
                      : `0/${p.dailyLimit} off`}
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${pBarCls}`}
                    style={{ width: `${pPercent}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Visitor Alert Email Footnote when Resend quota includes alert emails */}
      {summary.alertEmailsLast24h > 0 && (
        <p className="text-[10.5px] leading-snug text-amber-800 dark:text-amber-300">
          {summary.alertEmailsLast24h} email{summary.alertEmailsLast24h === 1 ? '' : 's'} in the past
          24h came from Admin visitor email alerts (counted on Resend). Disable Email Alerts in Admin
          Settings and rely on Browser Push + Sound Alerts to preserve full bulk sending capacity.
        </p>
      )}
    </div>
  );
};
