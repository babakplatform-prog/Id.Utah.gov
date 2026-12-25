import React from 'react';
import {
  AlertTriangle,
  Flame,
  Minus,
  PauseCircle,
  Plus,
  ShieldCheck,
  Sliders,
  Sparkles,
} from 'lucide-react';
import type {
  EmailProviderDiagnosticItem,
  EmailProviderId,
  MailerRoutingPolicy,
  MailerSendAllocationMap,
  ResendQuotaStatus,
} from '../types/portal';
import {
  EMAIL_PROVIDER_META,
  EMAIL_PROVIDER_ORDER,
  getEffectiveProviderSafeRemaining,
  normalizeMailerRoutingPolicy,
} from '../utils/emailProviders';

export function buildSafeDefaultAllocations(params: {
  configuredProviders: EmailProviderId[];
  totalRecipients: number;
  quotaStatus: ResendQuotaStatus | null | undefined;
  mailerPolicy?: MailerRoutingPolicy | null;
  blockedProviderIds?: Set<EmailProviderId>;
}): MailerSendAllocationMap {
  const {
    configuredProviders,
    totalRecipients,
    quotaStatus,
    mailerPolicy,
    blockedProviderIds,
  } = params;
  const policy = normalizeMailerRoutingPolicy(mailerPolicy);
  const allocations: MailerSendAllocationMap = {};
  const target = Math.max(0, Math.floor(totalRecipients));

  const eligible: Array<{ id: EmailProviderId; cap: number; isWarmup: boolean }> = [];
  for (const id of EMAIL_PROVIDER_ORDER) {
    if (!configuredProviders.includes(id)) continue;
    const provPolicy = policy.providers[id];
    const blocked = Boolean(blockedProviderIds?.has(id));
    if (blocked || provPolicy.mode === 'paused') {
      allocations[id] = 0;
      continue;
    }
    const safeRemaining = getEffectiveProviderSafeRemaining(id, quotaStatus, policy);
    // Warm-up mailers get capped softly per send run so new domains ramp safely
    const runCeiling =
      provPolicy.mode === 'warmup'
        ? Math.min(safeRemaining, Math.max(1, provPolicy.maxPerBatch))
        : safeRemaining;
    if (runCeiling <= 0) {
      allocations[id] = 0;
      continue;
    }
    allocations[id] = 0;
    eligible.push({ id, cap: runCeiling, isWarmup: provPolicy.mode === 'warmup' });
  }

  if (target <= 0 || eligible.length === 0) {
    return allocations;
  }

  let left = target;
  const activePool = eligible.filter((e) => !e.isWarmup);
  const warmupPool = eligible.filter((e) => e.isWarmup);

  // Give warm-up mailers a small controlled drip first only if we have room, then fill active mailers proportionally
  for (const w of warmupPool) {
    if (left <= 0) break;
    const take = Math.min(left, w.cap, Math.max(1, Math.min(10, Math.floor(target * 0.15) || 5)));
    allocations[w.id] = take;
    left -= take;
  }

  if (left > 0 && activePool.length > 0) {
    const totalActiveCap = activePool.reduce((s, p) => s + p.cap, 0);
    // Proportional split by remaining safe daily quota
    let assignedProportional = 0;
    for (const p of activePool) {
      const share = Math.min(p.cap, Math.floor((left * p.cap) / Math.max(1, totalActiveCap)));
      allocations[p.id] = (allocations[p.id] ?? 0) + share;
      assignedProportional += share;
    }
    left -= assignedProportional;

    // Distribute remainder across active mailers with capacity left (largest capacity first)
    const sortedActive = [...activePool].sort((a, b) => b.cap - a.cap);
    for (const p of sortedActive) {
      if (left <= 0) break;
      const room = p.cap - (allocations[p.id] ?? 0);
      if (room <= 0) continue;
      const add = Math.min(left, room);
      allocations[p.id] = (allocations[p.id] ?? 0) + add;
      left -= add;
    }
  }

  // If still left over (e.g. only warm-up mailers active), use remaining warm-up room
  if (left > 0 && warmupPool.length > 0) {
    for (const w of warmupPool) {
      if (left <= 0) break;
      const room = w.cap - (allocations[w.id] ?? 0);
      if (room <= 0) continue;
      const add = Math.min(left, room);
      allocations[w.id] = (allocations[w.id] ?? 0) + add;
      left -= add;
    }
  }

  return allocations;
}

/**
 * Slices a per-wave / per-chunk allocation from an admin's total run budget while
 * strictly preserving explicit `0` exclusions on EVERY wave so 0-set mailers are
 * never touched even during auto-overflow.
 */
export function sliceBatchProviderAllocations(
  remainingBudget: MailerSendAllocationMap,
  batchSize: number,
  configuredProviders: EmailProviderId[],
  excludedProviderIds?: Set<EmailProviderId>
): MailerSendAllocationMap {
  const slice: MailerSendAllocationMap = {};
  const target = Math.max(0, Math.floor(batchSize));

  const positives: Array<{ id: EmailProviderId; budget: number }> = [];
  for (const id of EMAIL_PROVIDER_ORDER) {
    if (!configuredProviders.includes(id) && !(id in remainingBudget)) continue;
    if (excludedProviderIds?.has(id)) {
      // Strictly exclude mailers the admin set to 0 on every wave/chunk
      slice[id] = 0;
      continue;
    }
    const val = Math.max(0, Math.floor(Number(remainingBudget[id] ?? 0)));
    if (val === 0) {
      if (!excludedProviderIds) {
        slice[id] = 0;
      }
      // When excludedProviderIds is provided and this id is NOT in it,
      // it already met its exact Phase-1 target on an earlier wave, so omit it
      // rather than setting 0 so Phase-2 auto-overflow can still use it.
    } else {
      positives.push({ id, budget: val });
    }
  }

  if (target <= 0 || positives.length === 0) {
    return slice;
  }

  const totalBudget = positives.reduce((s, p) => s + p.budget, 0);
  if (totalBudget <= target) {
    for (const p of positives) {
      slice[p.id] = p.budget;
    }
    return slice;
  }

  // Proportional slice across positive mailers so each wave balances across them
  let remaining = target;
  for (const p of positives) {
    const share = Math.min(p.budget, Math.floor((target * p.budget) / totalBudget));
    slice[p.id] = share;
    remaining -= share;
  }

  // Fill remainder into mailers with largest remaining budget
  const sorted = [...positives].sort(
    (a, b) => (b.budget - (slice[b.id] ?? 0)) - (a.budget - (slice[a.id] ?? 0))
  );
  for (const p of sorted) {
    if (remaining <= 0) break;
    const room = p.budget - (slice[p.id] ?? 0);
    if (room <= 0) continue;
    const add = Math.min(remaining, room);
    slice[p.id] = (slice[p.id] ?? 0) + add;
    remaining -= add;
  }

  // Never downgrade a positive-budget mailer to 0 accidentally inside a wave if we want overflow to still allow it
  for (const p of positives) {
    if ((slice[p.id] ?? 0) === 0 && p.budget > 0) {
      delete slice[p.id];
    }
  }

  return slice;
}

export function deductSentCountsFromBudget(
  budget: MailerSendAllocationMap,
  providerCounts?: Partial<Record<EmailProviderId, number>>
): MailerSendAllocationMap {
  const next: MailerSendAllocationMap = { ...budget };
  if (!providerCounts) return next;
  for (const id of EMAIL_PROVIDER_ORDER) {
    const sent = Math.max(0, Math.floor(Number(providerCounts[id] ?? 0)));
    if (sent <= 0) continue;
    if (typeof next[id] === 'number' && next[id]! > 0) {
      next[id] = Math.max(0, next[id]! - sent);
    }
  }
  return next;
}

interface PerMailerAllocationCardProps {
  configuredProviders: EmailProviderId[];
  quotaStatus: ResendQuotaStatus | null | undefined;
  mailerPolicy?: MailerRoutingPolicy | null;
  providerChecks?: EmailProviderDiagnosticItem[] | null;
  blockedProviderIds?: Set<EmailProviderId>;
  totalRecipients: number;
  enabled: boolean;
  onToggleEnabled: (next: boolean) => void;
  allocations: MailerSendAllocationMap;
  onChangeAllocations: (next: MailerSendAllocationMap) => void;
  onOpenMailerControls?: () => void;
  disabled?: boolean;
}

export const PerMailerAllocationCard: React.FC<PerMailerAllocationCardProps> = ({
  configuredProviders,
  quotaStatus,
  mailerPolicy,
  providerChecks,
  blockedProviderIds,
  totalRecipients,
  enabled,
  onToggleEnabled,
  allocations,
  onChangeAllocations,
  onOpenMailerControls,
  disabled = false,
}) => {
  const policy = normalizeMailerRoutingPolicy(mailerPolicy);
  const checkById = new Map((providerChecks ?? []).map((p) => [p.id, p]));

  const activeProviderIds = EMAIL_PROVIDER_ORDER.filter((id) =>
    configuredProviders.includes(id)
  );

  if (activeProviderIds.length === 0) return null;

  const totalAllocated = activeProviderIds.reduce(
    (sum, id) => sum + Math.max(0, Math.floor(Number(allocations[id] ?? 0))),
    0
  );
  const zeroExcludedCount = activeProviderIds.filter(
    (id) => Math.max(0, Math.floor(Number(allocations[id] ?? 0))) === 0
  ).length;
  const positiveCount = activeProviderIds.length - zeroExcludedCount;
  const overflowCount = Math.max(0, totalRecipients - totalAllocated);

  const handleSetCount = (id: EmailProviderId, rawVal: number) => {
    const clamped = Math.max(0, Math.min(1000, Math.floor(Number.isFinite(rawVal) ? rawVal : 0)));
    onChangeAllocations({
      ...allocations,
      [id]: clamped,
    });
  };

  const handleAutoFill = () => {
    onChangeAllocations(
      buildSafeDefaultAllocations({
        configuredProviders: activeProviderIds,
        totalRecipients,
        quotaStatus,
        mailerPolicy: policy,
        blockedProviderIds,
      })
    );
  };

  const handleClearAll = () => {
    const cleared: MailerSendAllocationMap = {};
    for (const id of activeProviderIds) {
      cleared[id] = 0;
    }
    onChangeAllocations(cleared);
  };

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700/90 bg-slate-50/75 dark:bg-slate-900/60 p-3.5 sm:p-4 space-y-3">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <Sliders className="w-4 h-4 text-[#2563EB] dark:text-sky-400 shrink-0" />
            <span className="text-xs sm:text-[13px] font-bold text-slate-900 dark:text-white">
              Per-Mailer Send Count
            </span>
            <span className="text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
              Admin Only
            </span>
            {enabled && (
              <span className="text-[10.5px] font-semibold px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300">
                Auto-Overflow ON
              </span>
            )}
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug">
            Pick exact emails per mailer before sending. Set any risky or broken mailer to{' '}
            <strong className="text-slate-800 dark:text-slate-200">0</strong> to skip it completely.
          </p>
        </div>

        <label className="inline-flex items-center gap-2 shrink-0 cursor-pointer select-none">
          <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
            {enabled ? 'Custom Split Active' : 'Use Custom Split'}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            disabled={disabled}
            onClick={() => {
              const next = !enabled;
              onToggleEnabled(next);
              if (next && totalAllocated === 0 && totalRecipients > 0) {
                handleAutoFill();
              }
            }}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
              enabled
                ? 'bg-[#2563EB] dark:bg-sky-500'
                : 'bg-slate-300 dark:bg-slate-700'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                enabled ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </label>
      </div>

      {enabled && (
        <div className="space-y-3 pt-1">
          {/* Quick Actions & Allocation Tally */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-2 text-[11px] tabular-nums">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                Allocated:{' '}
                <span
                  className={
                    positiveCount === 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : totalAllocated >= totalRecipients
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-300'
                  }
                >
                  {totalAllocated.toLocaleString()}
                </span>{' '}
                / {totalRecipients.toLocaleString()} recipients
              </span>
              {overflowCount > 0 && positiveCount > 0 && (
                <span className="text-slate-500 dark:text-slate-400">
                  · Remaining {overflowCount.toLocaleString()} auto-overflow to healthy &gt;0 mailers
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={disabled}
                onClick={handleAutoFill}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-800 dark:text-slate-200 cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="w-3 h-3 text-[#2563EB] dark:text-sky-400" />
                <span>Auto-Fill Safe Split</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={handleClearAll}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-[#0F1623] border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer disabled:opacity-50"
              >
                <span>Clear to 0</span>
              </button>
              {onOpenMailerControls && (
                <button
                  type="button"
                  onClick={onOpenMailerControls}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold text-[#2563EB] dark:text-sky-400 hover:underline cursor-pointer"
                >
                  <span>Mailer Rules →</span>
                </button>
              )}
            </div>
          </div>

          {/* Per-Mailer Count Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {activeProviderIds.map((id) => {
              const meta = EMAIL_PROVIDER_META[id];
              const provPolicy = policy.providers[id];
              const diag = checkById.get(id);
              const isAuthBlocked =
                Boolean(blockedProviderIds?.has(id)) || Boolean(diag && diag.configured && !diag.ok);
              const isPaused = provPolicy.mode === 'paused';
              const isWarmup = provPolicy.mode === 'warmup';
              const safeRemaining = getEffectiveProviderSafeRemaining(id, quotaStatus, policy);
              const hardRemaining = quotaStatus?.providers?.[id]?.remainingLast24h ?? meta.dailyLimit;
              const currentCount = Math.max(0, Math.floor(Number(allocations[id] ?? 0)));
              const overSafeCap = currentCount > safeRemaining && safeRemaining > 0;

              return (
                <div
                  key={id}
                  className={`rounded-lg border p-2.5 space-y-2 transition-colors ${
                    isAuthBlocked
                      ? 'border-amber-300 dark:border-amber-800/80 bg-amber-50/60 dark:bg-amber-950/25'
                      : currentCount === 0
                      ? 'border-slate-200 dark:border-slate-800 bg-white/70 dark:bg-[#0F1623]/70 opacity-85'
                      : 'border-blue-200 dark:border-sky-900/70 bg-white dark:bg-[#0F1623]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {meta.label}
                      </div>
                      <div className="text-[10.5px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {isPaused
                          ? `Paused (${hardRemaining}/${meta.dailyLimit} raw)`
                          : `${safeRemaining} safe left · ${hardRemaining}/${meta.dailyLimit}`}
                      </div>
                    </div>

                    {isAuthBlocked ? (
                      <span className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300 shrink-0">
                        <AlertTriangle className="w-2.5 h-2.5" />
                        <span>Auth Error</span>
                      </span>
                    ) : isPaused ? (
                      <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0">
                        <PauseCircle className="w-2.5 h-2.5" />
                        <span>Paused</span>
                      </span>
                    ) : isWarmup ? (
                      <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100/80 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 shrink-0">
                        <Flame className="w-2.5 h-2.5" />
                        <span>Warm-Up</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-100/80 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400 shrink-0">
                        <ShieldCheck className="w-2.5 h-2.5" />
                        <span>Ready</span>
                      </span>
                    )}
                  </div>

                  {/* Stepper + Input */}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={disabled || currentCount <= 0}
                      onClick={() => handleSetCount(id, Math.max(0, currentCount - 5))}
                      title={`Subtract 5 from ${meta.label}`}
                      className="h-8 w-8 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer shrink-0"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <input
                      type="number"
                      min={0}
                      max={1000}
                      disabled={disabled}
                      aria-label={`${meta.label} email count`}
                      value={currentCount}
                      onChange={(e) => handleSetCount(id, Number(e.target.value))}
                      className="w-full h-8 px-2 text-center text-xs font-bold tabular-nums rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:border-[#2563EB]"
                    />
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => handleSetCount(id, currentCount + 5)}
                      title={`Add 5 to ${meta.label}`}
                      className="h-8 w-8 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled || currentCount === 0}
                      onClick={() => handleSetCount(id, 0)}
                      title={`Skip ${meta.label}`}
                      className="h-8 px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[10.5px] font-bold text-slate-600 dark:text-slate-300 disabled:opacity-40 cursor-pointer shrink-0"
                    >
                      0
                    </button>
                  </div>

                  {/* Per-Card Micro Hint */}
                  <div className="text-[10px] leading-snug">
                    {isAuthBlocked ? (
                      <span className="text-amber-800 dark:text-amber-300 font-medium">
                        Returning 401/auth error — keep at 0 until key is replaced.
                      </span>
                    ) : currentCount === 0 ? (
                      <span className="text-slate-500 dark:text-slate-400">
                        Skipped (0) — excluded even during overflow.
                      </span>
                    ) : overSafeCap ? (
                      <span className="text-amber-700 dark:text-amber-300 font-medium">
                        Above safe cap ({safeRemaining}); excess auto-overflows.
                      </span>
                    ) : isWarmup ? (
                      <span className="text-amber-700 dark:text-amber-300">
                        Warm-up mailer — keep low (5–15) to protect reputation.
                      </span>
                    ) : (
                      <span className="text-emerald-700 dark:text-emerald-400">
                        Sends up to {currentCount} emails in this run.
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {positiveCount === 0 && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-900/70 bg-rose-50/70 dark:bg-rose-950/30 px-3 py-2 text-[11px] text-rose-800 dark:text-rose-200 flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>
                All mailers are set to 0. Set at least one mailer above 0 or click{' '}
                <strong>Auto-Fill Safe Split</strong> before sending.
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
