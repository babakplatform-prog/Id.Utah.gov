import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Flame,
  PauseCircle,
  Save,
  ShieldCheck,
  Sliders,
  Zap,
} from 'lucide-react';
import type {
  EmailDispatchRoute,
  EmailProviderId,
  MailerPolicyPresetId,
  MailerRoutingMode,
  MailerRoutingPolicy,
  ResendQuotaStatus,
} from '../types/portal';
import {
  buildMailerPolicyPreset,
  computeEffectiveMailerPoolSummary,
  createDefaultMailerRoutingPolicy,
  EMAIL_PROVIDER_META,
  EMAIL_PROVIDER_ORDER,
  getEffectiveProviderSafeRemaining,
  normalizeMailerRoutingPolicy,
} from '../utils/emailProviders';

interface MailerControlPanelProps {
  policy: MailerRoutingPolicy | null;
  quotaStatus: ResendQuotaStatus | null;
  d1QuotaExceeded?: boolean;
  onSavePolicy: (next: MailerRoutingPolicy) => Promise<{ ok: boolean; error?: string; message?: string }>;
}

const PACING_OPTIONS = [
  { value: 300, label: 'Standard (0.3s)' },
  { value: 750, label: 'Gentle (0.75s)' },
  { value: 1200, label: 'Warm-Up (1.2s)' },
  { value: 2000, label: 'Extra Slow (2.0s)' },
];

export const MailerControlPanel: React.FC<MailerControlPanelProps> = ({
  policy,
  quotaStatus,
  d1QuotaExceeded = false,
  onSavePolicy,
}) => {
  const [draft, setDraft] = useState<MailerRoutingPolicy>(() =>
    policy ? normalizeMailerRoutingPolicy(policy) : createDefaultMailerRoutingPolicy()
  );
  const [dirty, setDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (policy && !dirty) {
      setDraft(normalizeMailerRoutingPolicy(policy));
    }
  }, [policy, dirty]);

  const summary = useMemo(
    () => computeEffectiveMailerPoolSummary(quotaStatus, draft),
    [quotaStatus, draft]
  );

  const updateProviderMode = (id: EmailProviderId, mode: MailerRoutingMode) => {
    const hardLimit = EMAIL_PROVIDER_META[id].dailyLimit;
    setDraft((prev) => {
      const current = prev.providers[id];
      let nextCap = current.dailyCap;
      let nextBatch = current.maxPerBatch;
      let nextPacing = current.pacingMs;

      if (mode === 'paused') {
        nextCap = 0;
      } else if (mode === 'warmup') {
        nextCap = Math.min(hardLimit, current.dailyCap > 0 && current.dailyCap <= 25 ? current.dailyCap : 15);
        nextBatch = Math.min(10, current.maxPerBatch || 10);
        nextPacing = Math.max(1200, current.pacingMs || 1200);
      } else {
        // active
        const recommendedActive = Math.max(10, Math.round(hardLimit * 0.85));
        nextCap = current.dailyCap <= 20 ? recommendedActive : Math.min(hardLimit, current.dailyCap);
        nextBatch = id === 'resend' || id === 'brevo' || id === 'mailgun' ? 50 : 15;
        nextPacing = id === 'resend' || id === 'brevo' || id === 'mailgun' ? 350 : 750;
      }

      const nextDefaultRoute =
        mode === 'paused' && prev.defaultRoute === id ? 'auto' : prev.defaultRoute;

      return {
        ...prev,
        defaultRoute: nextDefaultRoute,
        providers: {
          ...prev.providers,
          [id]: {
            mode,
            dailyCap: nextCap,
            maxPerBatch: nextBatch,
            pacingMs: nextPacing,
          },
        },
      };
    });
    setDirty(true);
    setFeedback(null);
  };

  const updateProviderField = (
    id: EmailProviderId,
    field: 'dailyCap' | 'maxPerBatch' | 'pacingMs',
    value: number
  ) => {
    const hardLimit = EMAIL_PROVIDER_META[id].dailyLimit;
    const isIndividual = id === 'elasticemail' || id === 'mailersend' || id === 'mailtrap';
    setDraft((prev) => {
      const current = prev.providers[id];
      const clamped =
        field === 'dailyCap'
          ? Math.max(1, Math.min(hardLimit, Math.floor(value || 1)))
          : field === 'maxPerBatch'
          ? Math.max(1, Math.min(isIndividual ? 25 : 100, Math.floor(value || 1)))
          : Math.max(0, Math.min(5000, Math.floor(value || 0)));

      return {
        ...prev,
        providers: {
          ...prev.providers,
          [id]: {
            ...current,
            [field]: clamped,
          },
        },
      };
    });
    setDirty(true);
    setFeedback(null);
  };

  const applyPreset = (presetId: MailerPolicyPresetId) => {
    setDraft(buildMailerPolicyPreset(presetId));
    setDirty(true);
    setFeedback(null);
  };

  const handleSave = async () => {
    setIsSaving(true);
    setFeedback(null);
    try {
      const normalized = normalizeMailerRoutingPolicy(draft);
      const res = await onSavePolicy(normalized);
      if (res.ok) {
        setDirty(false);
        setFeedback({
          type: 'ok',
          text: res.message || 'Mailer controls saved and active for Admin Tools & Simple Sender.',
        });
      } else {
        setFeedback({
          type: 'err',
          text: res.error || 'Could not save mailer controls.',
        });
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Network error saving mailer controls.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const allConfiguredPaused = summary.enabledCount === 0 && (quotaStatus?.configuredProviders?.length ?? 0) > 0;

  return (
    <section
      aria-label="Mailer Control and Warm-Up Guard"
      className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3.5 text-xs"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
        <div className="min-w-0 space-y-0.5">
          <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
            <Sliders className="w-4 h-4 text-[#0F2A44] dark:text-teal-400 shrink-0" />
            <span>Mailer Control &amp; Warm-Up Guard</span>
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
            Dynamically choose which mailers send, keep new accounts in gentle Warm-Up mode so they never blast bulk, and cap daily limits before hitting errors. Applies automatically to Admin Tools and your client’s Simple Sender.
          </p>
        </div>
        <div className="shrink-0 flex flex-wrap items-center gap-2 text-[11px] tabular-nums bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-1.5">
          <span className="text-slate-500 dark:text-slate-400">Safe Pool Today:</span>
          <strong className="text-slate-900 dark:text-slate-100">
            {summary.totalSafeRemaining.toLocaleString()} / {summary.totalSafeDailyCap.toLocaleString()}
          </strong>
          <span className="text-slate-400 dark:text-slate-500">
            (of {summary.totalHardDailyLimit.toLocaleString()} max)
          </span>
        </div>
      </div>

      {/* Dynamic Route Selector & One-Click Presets */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded-lg p-3">
        <div className="lg:col-span-5 space-y-1">
          <label
            htmlFor="mailer-policy-default-route"
            className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300"
          >
            Active Routing Mode (Admin &amp; Simple Sender)
          </label>
          <select
            id="mailer-policy-default-route"
            value={draft.defaultRoute}
            onChange={(e) => {
              setDraft((prev) => ({
                ...prev,
                defaultRoute: e.target.value as EmailDispatchRoute,
              }));
              setDirty(true);
              setFeedback(null);
            }}
            className="w-full h-8.5 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B101B] text-slate-900 dark:text-slate-100 text-xs font-medium"
          >
            <option value="auto">
              Smart Auto Pool ({summary.activeCount} bulk, {summary.warmupCount} warm-up, {summary.pausedCount} paused)
            </option>
            {EMAIL_PROVIDER_ORDER.map((id) => {
              const meta = EMAIL_PROVIDER_META[id];
              const p = draft.providers[id];
              const isConfigured = quotaStatus?.providers?.[id]?.configured ?? true;
              const modeNote =
                p.mode === 'paused'
                  ? 'Paused'
                  : p.mode === 'warmup'
                  ? `Warm-Up · ${p.dailyCap}/d, max ${p.maxPerBatch}/batch`
                  : `Active · ${p.dailyCap}/d`;
              return (
                <option key={id} value={id} disabled={p.mode === 'paused'}>
                  Pin: {meta.label} Only ({modeNote}){!isConfigured ? ' — key not set' : ''}
                </option>
              );
            })}
          </select>
        </div>

        <div className="lg:col-span-7 space-y-1">
          <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
            Quick Protection Presets
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => applyPreset('safe_warmup')}
              className="h-8.5 px-2.5 rounded-md border border-amber-300/90 dark:border-amber-800/80 bg-amber-50/80 dark:bg-amber-950/35 hover:bg-amber-100/80 dark:hover:bg-amber-900/45 text-amber-900 dark:text-amber-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <Flame className="w-3.5 h-3.5 shrink-0" />
              <span>Safe Warm-Up (Recommended)</span>
            </button>
            <button
              type="button"
              onClick={() => applyPreset('pause_new')}
              className="h-8.5 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B101B] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <PauseCircle className="w-3.5 h-3.5 shrink-0" />
              <span>Pause New Mailer</span>
            </button>
            <button
              type="button"
              onClick={() => applyPreset('full_balanced')}
              className="h-8.5 px-2.5 rounded-md border border-emerald-300/90 dark:border-emerald-800/80 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100/80 dark:hover:bg-emerald-900/40 text-emerald-900 dark:text-emerald-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <Zap className="w-3.5 h-3.5 shrink-0" />
              <span>Full Safe Stack (90%)</span>
            </button>
          </div>
        </div>
      </div>

      {allConfiguredPaused && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 dark:border-red-800/70 bg-red-50/80 dark:bg-red-950/35 px-3 py-2 flex items-start gap-2 text-red-900 dark:text-red-200 text-[11px]"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            All connected mailers are currently <strong>Paused</strong>. Set at least one mailer to{' '}
            <strong>Bulk OK</strong> or <strong>Warm-Up</strong> before sending.
          </span>
        </div>
      )}

      {/* Per-Mailer Controls Grid */}
      <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
        {EMAIL_PROVIDER_ORDER.map((id) => {
          const meta = EMAIL_PROVIDER_META[id];
          const p = draft.providers[id];
          const detail = quotaStatus?.providers?.[id];
          const configured = detail ? detail.configured : true;
          const used = detail?.usedLast24h ?? 0;
          const safeRemaining = getEffectiveProviderSafeRemaining(id, quotaStatus, draft);
          const capPct =
            p.mode === 'paused' || p.dailyCap <= 0
              ? 0
              : Math.min(100, Math.round((used / p.dailyCap) * 100));
          const isIndividual = id === 'elasticemail' || id === 'mailersend' || id === 'mailtrap';

          return (
            <div
              key={id}
              className={`p-3 grid grid-cols-1 xl:grid-cols-12 gap-2.5 items-center ${
                p.mode === 'paused'
                  ? 'bg-slate-50/80 dark:bg-slate-900/40 opacity-80'
                  : 'bg-white dark:bg-[#0F1623]'
              }`}
            >
              {/* Name + 24h Usage Bar */}
              <div className="xl:col-span-3 space-y-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900 dark:text-slate-100 truncate">
                    {meta.label}
                  </span>
                  <span
                    className={`text-[10.5px] font-semibold shrink-0 ${
                      configured
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {configured ? `${safeRemaining} safe left` : 'Key not set'}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[10.5px] text-slate-500 dark:text-slate-400 tabular-nums">
                  <div className="flex-1 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        p.mode === 'paused'
                          ? 'bg-slate-400'
                          : p.mode === 'warmup'
                          ? 'bg-amber-500'
                          : capPct >= 90
                          ? 'bg-red-500'
                          : 'bg-emerald-500'
                      }`}
                      style={{ width: `${capPct}%` }}
                    />
                  </div>
                  <span className="shrink-0">
                    {used}/{p.mode === 'paused' ? 0 : p.dailyCap} (max {meta.dailyLimit})
                  </span>
                </div>
              </div>

              {/* 3-Way Mode Switch */}
              <div className="xl:col-span-4">
                <div className="grid grid-cols-3 gap-1 p-0.5 rounded-md bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={() => updateProviderMode(id, 'active')}
                    className={`py-1 rounded transition-colors cursor-pointer ${
                      p.mode === 'active'
                        ? 'bg-emerald-600 text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    Bulk OK
                  </button>
                  <button
                    type="button"
                    onClick={() => updateProviderMode(id, 'warmup')}
                    className={`py-1 rounded transition-colors cursor-pointer ${
                      p.mode === 'warmup'
                        ? 'bg-amber-500 text-slate-950 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    Warm-Up
                  </button>
                  <button
                    type="button"
                    onClick={() => updateProviderMode(id, 'paused')}
                    className={`py-1 rounded transition-colors cursor-pointer ${
                      p.mode === 'paused'
                        ? 'bg-slate-700 dark:bg-slate-600 text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    Paused
                  </button>
                </div>
              </div>

              {/* Safe Daily Cap, Max/Batch, Pacing */}
              <div className="xl:col-span-5 grid grid-cols-3 gap-2">
                <label className="space-y-0.5">
                  <span className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                    Safe Cap / Day
                  </span>
                  <input
                    type="number"
                    min={p.mode === 'paused' ? 0 : 1}
                    max={meta.dailyLimit}
                    disabled={p.mode === 'paused'}
                    value={p.mode === 'paused' ? 0 : p.dailyCap}
                    onChange={(e) => updateProviderField(id, 'dailyCap', Number(e.target.value))}
                    className="w-full h-7.5 px-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B101B] text-xs font-mono tabular-nums disabled:opacity-50"
                  />
                </label>

                <label className="space-y-0.5">
                  <span className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                    Max / Batch
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={isIndividual ? 25 : 100}
                    disabled={p.mode === 'paused'}
                    value={p.maxPerBatch}
                    onChange={(e) => updateProviderField(id, 'maxPerBatch', Number(e.target.value))}
                    className="w-full h-7.5 px-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B101B] text-xs font-mono tabular-nums disabled:opacity-50"
                  />
                </label>

                <label className="space-y-0.5">
                  <span className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                    Pacing
                  </span>
                  <select
                    disabled={p.mode === 'paused'}
                    value={
                      PACING_OPTIONS.some((o) => o.value === p.pacingMs) ? p.pacingMs : 750
                    }
                    onChange={(e) => updateProviderField(id, 'pacingMs', Number(e.target.value))}
                    className="w-full h-7.5 px-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B101B] text-[11px] disabled:opacity-50"
                  >
                    {PACING_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>
          );
        })}
      </div>

      {/* Auto-Bench Toggle + Save Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-1">
        <label className="inline-flex items-start gap-2 cursor-pointer text-[11px] text-slate-700 dark:text-slate-300">
          <input
            type="checkbox"
            checked={draft.autoBenchOnError}
            onChange={(e) => {
              setDraft((prev) => ({ ...prev, autoBenchOnError: e.target.checked }));
              setDirty(true);
              setFeedback(null);
            }}
            className="mt-0.5 rounded border-slate-300 dark:border-slate-700"
          />
          <span>
            <strong className="text-slate-900 dark:text-slate-100 inline-flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              Auto-bench &amp; fail over on errors
            </strong>{' '}
            — if a mailer returns rate-limit or block errors, stop hitting it and shift remaining emails to healthy mailers.
          </span>
        </label>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isSaving || !dirty || d1QuotaExceeded}
            onClick={() => void handleSave()}
            className={`h-8.5 px-3.5 rounded-lg text-[11.5px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors ${
              dirty
                ? 'bg-[#0F2A44] hover:bg-[#173B5E] text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
            } disabled:opacity-55`}
          >
            <Save className="w-3.5 h-3.5" />
            <span>{isSaving ? 'Saving...' : dirty ? 'Save Mailer Controls' : 'Saved'}</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role={feedback.type === 'err' ? 'alert' : 'status'}
          className={`rounded-lg border px-3 py-2 text-[11px] flex items-center gap-1.5 ${
            feedback.type === 'ok'
              ? 'border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/80 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200'
              : 'border-red-200 dark:border-red-800/70 bg-red-50/80 dark:bg-red-950/30 text-red-900 dark:text-red-200'
          }`}
        >
          {feedback.type === 'ok' ? (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      <p className="text-[10.5px] text-slate-500 dark:text-slate-400">
        Uses <strong>1 database write</strong> only when you click Save (0 extra writes while sending or viewing).
      </p>
    </section>
  );
};
