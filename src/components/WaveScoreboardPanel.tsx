import React, { useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';
import type {
  NewsletterCampaignRecord,
  PortalVisitSample,
  ResendQuotaStatus,
} from '../types/portal';
import { buildWaveDeliveryScoreboard } from '../utils/waveAnalytics';

interface WaveScoreboardPanelProps {
  campaigns: NewsletterCampaignRecord[];
  recentPortalVisits: PortalVisitSample[];
  resendQuota: ResendQuotaStatus | null;
  onRefresh: () => Promise<void>;
  onOpenHistory?: () => void;
}

function formatShortTimestamp(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '—';
  const date = new Date(ts);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} · ${date.toLocaleTimeString(
    [],
    { hour: 'numeric', minute: '2-digit' }
  )}`;
}

export const WaveScoreboardPanel: React.FC<WaveScoreboardPanelProps> = ({
  campaigns,
  recentPortalVisits,
  resendQuota,
  onRefresh,
  onOpenHistory,
}) => {
  const [expanded, setExpanded] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const scoreboard = useMemo(
    () => buildWaveDeliveryScoreboard(campaigns, recentPortalVisits, resendQuota),
    [campaigns, recentPortalVisits, resendQuota]
  );

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const dailyPct =
    scoreboard.dailyLimit > 0
      ? Math.min(100, Math.round((scoreboard.sentLast24h / scoreboard.dailyLimit) * 100))
      : 0;

  return (
    <section
      aria-label="Wave delivery and portal-visit scoreboard"
      className="rounded-2xl bg-white dark:bg-[#0F1623] border border-[#E5E7EB] dark:border-slate-800 overflow-hidden"
    >
      {/* Header Row */}
      <div className="px-4 sm:px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#E5E7EB] dark:border-slate-800">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#EBF4FF] dark:bg-blue-950/60 flex items-center justify-center shrink-0">
            <BarChart3 className="w-4.5 h-4.5 text-[#2563EB] dark:text-blue-400" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm sm:text-[15px] font-bold text-[#111827] dark:text-white tracking-tight">
              Wave Delivery &amp; Portal-Visit Scoreboard
            </h3>
            <p className="text-xs text-[#6B7280] dark:text-slate-400">
              Real mailer acceptance paired with claimant portal visits within 3h of each wave.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-xl border border-[#E5E7EB] dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-[#F8FAFC] dark:hover:bg-slate-800 text-xs font-semibold text-[#111827] dark:text-slate-200 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#2563EB] ${refreshing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-xl border border-[#E5E7EB] dark:border-slate-700 text-xs font-semibold text-[#4B5563] dark:text-slate-300 hover:bg-[#F8FAFC] dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <span>{expanded ? 'Hide Table' : 'Show Table'}</span>
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* 4-Metric Hairline KPI Strip (Single Elevation, Zero Nested Cards) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#E5E7EB] dark:divide-slate-800 border-b border-[#E5E7EB] dark:border-slate-800">
        <div className="px-4 sm:px-5 py-3.5 space-y-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] dark:text-slate-400">
            Sent Last 24h
          </div>
          <div className="flex items-baseline gap-1.5 tabular-nums">
            <span className="text-xl sm:text-2xl font-bold font-mono text-[#111827] dark:text-white">
              {scoreboard.sentLast24h.toLocaleString()}
            </span>
            <span className="text-xs font-mono text-[#6B7280] dark:text-slate-400">
              / {scoreboard.dailyLimit.toLocaleString()}
            </span>
          </div>
          <div className="text-[11.5px] text-[#6B7280] dark:text-slate-400 tabular-nums">
            {scoreboard.setsOf150CompletedToday} set
            {scoreboard.setsOf150CompletedToday === 1 ? '' : 's'} of 150 · {dailyPct}% cap
          </div>
        </div>

        <div className="px-4 sm:px-5 py-3.5 space-y-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] dark:text-slate-400">
            Mailer Acceptance
          </div>
          <div className="flex items-baseline gap-1.5 tabular-nums">
            <span
              className={`text-xl sm:text-2xl font-bold font-mono ${
                scoreboard.sentLast24h === 0
                  ? 'text-[#111827] dark:text-white'
                  : scoreboard.acceptanceRate24h >= 95
                  ? 'text-[#16A34A] dark:text-emerald-400'
                  : scoreboard.acceptanceRate24h >= 80
                  ? 'text-[#D97706] dark:text-amber-400'
                  : 'text-[#DC2626] dark:text-red-400'
              }`}
            >
              {scoreboard.sentLast24h > 0 ? `${scoreboard.acceptanceRate24h.toFixed(1)}%` : '—'}
            </span>
          </div>
          <div className="text-[11.5px] text-[#6B7280] dark:text-slate-400 tabular-nums">
            {scoreboard.wavesDispatchedLast24h} wave
            {scoreboard.wavesDispatchedLast24h === 1 ? '' : 's'} ·{' '}
            {scoreboard.failedLast24h.toLocaleString()} failed
          </div>
        </div>

        <div className="px-4 sm:px-5 py-3.5 space-y-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] dark:text-slate-400">
            Portal Visits (24h)
          </div>
          <div className="flex items-baseline gap-1.5 tabular-nums">
            <span className="text-xl sm:text-2xl font-bold font-mono text-[#2563EB] dark:text-blue-400">
              {scoreboard.portalVisitsLast24h.toLocaleString()}
            </span>
          </div>
          <div className="text-[11.5px] text-[#6B7280] dark:text-slate-400">
            Verified visitor hits logged
          </div>
        </div>

        <div className="px-4 sm:px-5 py-3.5 space-y-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] dark:text-slate-400">
            Portal Sign-Ins (24h)
          </div>
          <div className="flex items-baseline gap-1.5 tabular-nums">
            <span className="text-xl sm:text-2xl font-bold font-mono text-[#16A34A] dark:text-emerald-400">
              {scoreboard.signInsLast24h.toLocaleString()}
            </span>
          </div>
          <div className="text-[11.5px] text-[#6B7280] dark:text-slate-400">
            Sign-in, code &amp; bio events
          </div>
        </div>
      </div>

      {/* Wave-by-Wave Scoreboard Rows */}
      {expanded && (
        <div>
          {scoreboard.rows.length === 0 ? (
            <div className="px-5 py-8 text-center space-y-1.5">
              <Activity className="w-5 h-5 text-[#9CA3AF] dark:text-slate-500 mx-auto" />
              <div className="text-sm font-semibold text-[#111827] dark:text-white">
                No dispatched waves recorded yet
              </div>
              <p className="text-xs text-[#6B7280] dark:text-slate-400 max-w-md mx-auto">
                Launch your first 50-contact wave above and this scoreboard will automatically pair
                mailer delivery acceptance with real portal visits.
              </p>
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#E5E7EB] dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] dark:text-slate-400 bg-[#F9FAFB] dark:bg-slate-900/50">
                      <th className="py-2.5 pl-5 pr-3">Wave &amp; Subject</th>
                      <th className="py-2.5 px-3">Mailer</th>
                      <th className="py-2.5 px-3 text-right">Accepted</th>
                      <th className="py-2.5 px-3 text-right">Portal Visits (3h)</th>
                      <th className="py-2.5 pl-3 pr-5 text-right">Dispatched</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5E7EB] dark:divide-slate-800 text-xs">
                    {scoreboard.rows.map((row) => (
                      <tr
                        key={row.campaignId}
                        className="hover:bg-[#F9FAFB] dark:hover:bg-slate-900/40 transition-colors"
                      >
                        <td className="py-3 pl-5 pr-3 max-w-[300px]">
                          <div className="flex items-center gap-2 min-w-0">
                            <CheckCircle2
                              className={`w-3.5 h-3.5 shrink-0 ${
                                row.failedCount === 0 && row.sentCount > 0
                                  ? 'text-[#16A34A] dark:text-emerald-400'
                                  : row.sentCount > 0
                                  ? 'text-[#D97706] dark:text-amber-400'
                                  : 'text-[#DC2626] dark:text-red-400'
                              }`}
                            />
                            <span className="font-bold text-[#111827] dark:text-white truncate">
                              {row.waveTag}
                            </span>
                          </div>
                          <div className="text-[11.5px] text-[#6B7280] dark:text-slate-400 truncate mt-0.5 pl-5.5">
                            {row.subject}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-[#374151] dark:text-slate-300 font-medium whitespace-nowrap">
                          {row.providerSummary}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                          <span className="font-bold text-[#111827] dark:text-white">
                            {row.sentCount.toLocaleString()}
                          </span>
                          <span className="text-[#6B7280] dark:text-slate-400">
                            {' '}
                            / {row.recipientCount.toLocaleString()}
                          </span>
                          <div className="text-[11px] text-[#6B7280] dark:text-slate-400">
                            {row.acceptanceRate.toFixed(0)}%
                            {row.failedCount > 0 ? ` · ${row.failedCount} failed` : ''}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                          <span
                            className={`font-bold ${
                              row.portalVisitsAfterWave > 0
                                ? 'text-[#2563EB] dark:text-blue-400'
                                : 'text-[#6B7280] dark:text-slate-500'
                            }`}
                          >
                            {row.portalVisitsAfterWave.toLocaleString()} visit
                            {row.portalVisitsAfterWave === 1 ? '' : 's'}
                          </span>
                          {row.signInsAfterWave > 0 && (
                            <div className="text-[11px] text-[#16A34A] dark:text-emerald-400">
                              {row.signInsAfterWave.toLocaleString()} sign-in
                              {row.signInsAfterWave === 1 ? '' : 's'}
                            </div>
                          )}
                        </td>
                        <td className="py-3 pl-3 pr-5 text-right text-[#6B7280] dark:text-slate-400 tabular-nums whitespace-nowrap">
                          {formatShortTimestamp(row.createdAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Hairline List */}
              <div className="md:hidden divide-y divide-[#E5E7EB] dark:divide-slate-800">
                {scoreboard.rows.map((row) => (
                  <div key={row.campaignId} className="px-4 py-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#111827] dark:text-white truncate">
                        {row.waveTag}
                      </span>
                      <span className="text-[11px] text-[#6B7280] dark:text-slate-400 tabular-nums shrink-0">
                        {formatShortTimestamp(row.createdAt)}
                      </span>
                    </div>
                    <div className="text-[11.5px] text-[#6B7280] dark:text-slate-400 truncate">
                      {row.subject}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums pt-0.5">
                      <span className="text-[#4B5563] dark:text-slate-300 font-medium">
                        {row.providerSummary} ·{' '}
                        <strong className="font-mono text-[#111827] dark:text-white">
                          {row.sentCount}/{row.recipientCount}
                        </strong>{' '}
                        ({row.acceptanceRate.toFixed(0)}%)
                      </span>
                      <span
                        className={`font-mono font-semibold ${
                          row.portalVisitsAfterWave > 0
                            ? 'text-[#2563EB] dark:text-blue-400'
                            : 'text-[#6B7280] dark:text-slate-500'
                        }`}
                      >
                        {row.portalVisitsAfterWave} visit{row.portalVisitsAfterWave === 1 ? '' : 's'}
                        {row.signInsAfterWave > 0 ? ` · ${row.signInsAfterWave} sign-in` : ''}
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              {onOpenHistory && (
                <div className="px-4 sm:px-5 py-2.5 border-t border-[#E5E7EB] dark:border-slate-800 bg-[#F9FAFB] dark:bg-slate-900/40 flex items-center justify-between text-xs">
                  <span className="text-[#6B7280] dark:text-slate-400">
                    Showing latest {scoreboard.rows.length} wave
                    {scoreboard.rows.length === 1 ? '' : 's'}
                  </span>
                  <button
                    type="button"
                    onClick={onOpenHistory}
                    className="inline-flex items-center gap-1 font-semibold text-[#2563EB] dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    <span>Full Receipts Archive</span>
                    <ExternalLink className="w-3 h-3" />
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
};
