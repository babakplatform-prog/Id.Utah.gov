import React, { useEffect, useMemo, useState } from 'react';
import { Bell, BellOff, CheckCircle2, Clock, Play, RotateCcw, Sparkles } from 'lucide-react';
import {
  computeNextSetReminderState,
  createDefaultReminderConfig,
  NEXT_SET_REMINDER_STORAGE_KEY,
  type NextSetReminderConfig,
} from '../utils/waveAnalytics';

interface SetPacingReminderCardProps {
  /** Triggered by parent when a wave dispatch completes with > 0 accepted emails */
  lastCompletedDispatchToken: { count: number; completedAtIso: string } | null;
  soundEnabled?: boolean;
  onStartNextSet: () => void;
  showStatusMessage: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

const COOLDOWN_HOUR_OPTIONS = [2, 3, 4] as const;

function readSavedReminder(): NextSetReminderConfig {
  try {
    const raw = window.localStorage.getItem(NEXT_SET_REMINDER_STORAGE_KEY);
    if (!raw) return createDefaultReminderConfig();
    const parsed = JSON.parse(raw) as Partial<NextSetReminderConfig>;
    return {
      nextReadyAtIso: typeof parsed.nextReadyAtIso === 'string' ? parsed.nextReadyAtIso : null,
      cooldownHours:
        typeof parsed.cooldownHours === 'number' && parsed.cooldownHours >= 1 && parsed.cooldownHours <= 12
          ? parsed.cooldownHours
          : 3,
      alertEnabled: typeof parsed.alertEnabled === 'boolean' ? parsed.alertEnabled : true,
      lastSetSentCount: typeof parsed.lastSetSentCount === 'number' ? parsed.lastSetSentCount : 0,
      lastSetCompletedAtIso:
        typeof parsed.lastSetCompletedAtIso === 'string' ? parsed.lastSetCompletedAtIso : null,
      firedForIso: typeof parsed.firedForIso === 'string' ? parsed.firedForIso : null,
    };
  } catch {
    return createDefaultReminderConfig();
  }
}

function playGentleReadyChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.12);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.09, now + idx * 0.12 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.12 + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.12);
      osc.stop(now + idx * 0.12 + 0.28);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 1000);
  } catch {
    // Ignore audio context autoplay restrictions
  }
}

export const SetPacingReminderCard: React.FC<SetPacingReminderCardProps> = ({
  lastCompletedDispatchToken,
  soundEnabled = true,
  onStartNextSet,
  showStatusMessage,
}) => {
  const [config, setConfig] = useState<NextSetReminderConfig>(readSavedReminder);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [notifPermission, setNotifPermission] = useState<NotificationPermission>(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return window.Notification.permission;
    }
    return 'default';
  });

  // Persist changes cleanly in localStorage
  useEffect(() => {
    try {
      window.localStorage.setItem(NEXT_SET_REMINDER_STORAGE_KEY, JSON.stringify(config));
    } catch {
      // Ignore storage quota errors
    }
  }, [config]);

  // Auto-arm cooldown timer whenever a live wave dispatch finishes
  useEffect(() => {
    if (!lastCompletedDispatchToken || lastCompletedDispatchToken.count <= 0) return;
    setConfig((prev) => {
      if (prev.lastSetCompletedAtIso === lastCompletedDispatchToken.completedAtIso) {
        return prev;
      }
      const baseMs = Date.parse(lastCompletedDispatchToken.completedAtIso) || Date.now();
      const readyIso = new Date(baseMs + prev.cooldownHours * 60 * 60 * 1000).toISOString();
      return {
        ...prev,
        nextReadyAtIso: readyIso,
        lastSetSentCount: lastCompletedDispatchToken.count,
        lastSetCompletedAtIso: lastCompletedDispatchToken.completedAtIso,
        firedForIso: null,
      };
    });
  }, [lastCompletedDispatchToken]);

  // Lightweight live countdown tick (1s when <2m left, 15s while cooling)
  const state = useMemo(() => computeNextSetReminderState(config, nowMs), [config, nowMs]);

  useEffect(() => {
    if (state.phase !== 'cooling') return;
    const intervalMs = state.remainingMs <= 120_000 ? 1000 : 15_000;
    const id = window.setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [state.phase, state.remainingMs]);

  // Fire browser notification + subtle chime once when the cooldown ends
  useEffect(() => {
    if (!state.shouldFireAlert || !config.nextReadyAtIso) return;
    const currentReadyIso = config.nextReadyAtIso;
    setConfig((prev) => ({ ...prev, firedForIso: currentReadyIso }));

    if (soundEnabled) {
      playGentleReadyChime();
    }

    if (
      typeof window !== 'undefined' &&
      'Notification' in window &&
      window.Notification.permission === 'granted'
    ) {
      try {
        new window.Notification('Next 150-Email Set Ready', {
          body: 'Your pacing cooldown finished. Tap to select your next 3 unsent waves.',
          tag: 'abudant-next-150-set',
        });
      } catch {
        // Ignore browser notification errors in restricted contexts
      }
    }

    showStatusMessage(
      'Next 150-email set is ready to launch. Click "Select Next 3 Unsent (150)" to continue.',
      'success'
    );
  }, [state.shouldFireAlert, config.nextReadyAtIso, soundEnabled, showStatusMessage]);

  const handleToggleAlert = async () => {
    const nextEnabled = !config.alertEnabled;
    if (nextEnabled && typeof window !== 'undefined' && 'Notification' in window) {
      if (window.Notification.permission === 'default') {
        try {
          const perm = await window.Notification.requestPermission();
          setNotifPermission(perm);
        } catch {
          // Ignore permission request failure
        }
      } else {
        setNotifPermission(window.Notification.permission);
      }
    }
    setConfig((prev) => ({ ...prev, alertEnabled: nextEnabled }));
    showStatusMessage(
      nextEnabled
        ? 'Reminder alert armed — you will be alerted when the next 150-email set is ready.'
        : 'Next-set reminder alert muted.',
      'info'
    );
  };

  const handleSetCooldownHours = (hours: number) => {
    setNowMs(Date.now());
    setConfig((prev) => {
      if (!prev.nextReadyAtIso) {
        return { ...prev, cooldownHours: hours };
      }
      const anchorMs = prev.lastSetCompletedAtIso
        ? Date.parse(prev.lastSetCompletedAtIso) || Date.now()
        : Date.now();
      return {
        ...prev,
        cooldownHours: hours,
        nextReadyAtIso: new Date(anchorMs + hours * 60 * 60 * 1000).toISOString(),
        firedForIso: null,
      };
    });
  };

  const handleStartManualTimer = () => {
    const now = Date.now();
    setNowMs(now);
    const readyIso = new Date(now + config.cooldownHours * 60 * 60 * 1000).toISOString();
    setConfig((prev) => ({
      ...prev,
      nextReadyAtIso: readyIso,
      lastSetCompletedAtIso: new Date(now).toISOString(),
      firedForIso: null,
    }));
    showStatusMessage(
      `Pacing timer started for ${config.cooldownHours}h. You’ll get an alert when the next 150-email set is ready.`,
      'info'
    );
  };

  const handleClearTimer = () => {
    setConfig((prev) => ({
      ...prev,
      nextReadyAtIso: null,
      firedForIso: null,
    }));
  };

  const isReady = state.phase === 'ready';
  const isCooling = state.phase === 'cooling';

  return (
    <section
      aria-label="150-email set pacing reminder"
      className={`rounded-2xl border p-4 sm:px-5 transition-colors ${
        isReady
          ? 'bg-[#EAFBF2] dark:bg-emerald-950/35 border-emerald-300 dark:border-emerald-800'
          : 'bg-white dark:bg-[#0F1623] border-[#E5E7EB] dark:border-slate-800'
      }`}
    >
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
              isReady
                ? 'bg-[#16A34A] text-white'
                : 'bg-[#FFF5E8] dark:bg-amber-950/60 text-[#D97706] dark:text-amber-400'
            }`}
          >
            {isReady ? <CheckCircle2 className="w-5 h-5" /> : <Clock className="w-4.5 h-4.5" />}
          </div>

          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="text-sm font-bold text-[#111827] dark:text-white">
                {isReady
                  ? 'Next 150-Email Set Ready to Launch'
                  : isCooling
                  ? `Next 150-Email Set Ready in ${state.countdownLabel}`
                  : '150-Email Set Pacing Timer'}
              </span>
              {isCooling && state.readyTimeLabel && (
                <span className="text-xs font-mono tabular-nums text-[#6B7280] dark:text-slate-400">
                  · Target {state.readyTimeLabel}
                </span>
              )}
            </div>

            <p className="text-xs text-[#4B5563] dark:text-slate-400">
              {isReady
                ? 'Cooldown complete — select your next 3 unsent waves (50 each) to keep sender reputation strong.'
                : isCooling
                ? `Auto-started after your ${
                    config.lastSetSentCount > 0
                      ? `${config.lastSetSentCount.toLocaleString()}-email`
                      : 'last'
                  } set · ${
                    config.alertEnabled
                      ? notifPermission === 'granted'
                        ? 'Browser + sound alert armed'
                        : 'In-app + sound alert armed'
                      : 'Alert muted'
                  }`
                : 'Automatically starts after each wave set so you space 150-email runs safely across the day.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Cooldown interval segmented toggle (2h / 3h / 4h) */}
          <div
            role="group"
            aria-label="Cooldown hours between sets"
            className="inline-flex items-center rounded-xl border border-[#E5E7EB] dark:border-slate-700 bg-[#F8FAFC] dark:bg-slate-900 p-0.5 text-xs font-mono tabular-nums"
          >
            {COOLDOWN_HOUR_OPTIONS.map((hrs) => (
              <button
                key={hrs}
                type="button"
                onClick={() => handleSetCooldownHours(hrs)}
                className={`px-2.5 py-1.5 rounded-lg font-semibold transition-colors cursor-pointer ${
                  config.cooldownHours === hrs
                    ? 'bg-white dark:bg-slate-800 text-[#2563EB] dark:text-blue-400 shadow-2xs'
                    : 'text-[#6B7280] dark:text-slate-400 hover:text-[#111827] dark:hover:text-white'
                }`}
              >
                {hrs}h
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void handleToggleAlert()}
            className={`inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-xl border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              config.alertEnabled
                ? 'border-[#2563EB]/30 dark:border-blue-800 bg-[#EBF4FF] dark:bg-blue-950/50 text-[#2563EB] dark:text-blue-300'
                : 'border-[#E5E7EB] dark:border-slate-700 bg-white dark:bg-slate-900 text-[#4B5563] dark:text-slate-300'
            }`}
          >
            {config.alertEnabled ? (
              <Bell className="w-3.5 h-3.5" />
            ) : (
              <BellOff className="w-3.5 h-3.5" />
            )}
            <span>{config.alertEnabled ? 'Alert On' : 'Alert Off'}</span>
          </button>

          {isReady ? (
            <button
              type="button"
              onClick={() => {
                handleClearTimer();
                onStartNextSet();
              }}
              className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-xl bg-[#16A34A] hover:bg-[#15803D] text-white text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Select Next 3 Unsent (150)</span>
            </button>
          ) : isCooling ? (
            <button
              type="button"
              onClick={handleClearTimer}
              className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-xl border border-[#E5E7EB] dark:border-slate-700 text-xs font-semibold text-[#6B7280] dark:text-slate-400 hover:text-[#111827] dark:hover:text-white cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleStartManualTimer}
              className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-xl border border-[#E5E7EB] dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-[#F8FAFC] dark:hover:bg-slate-800 text-xs font-semibold text-[#111827] dark:text-slate-200 cursor-pointer whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5 text-[#2563EB]" />
              <span>Start {config.cooldownHours}h Timer</span>
            </button>
          )}
        </div>
      </div>

      {/* Slim Cooldown Progress Track */}
      {isCooling && (
        <div className="mt-3 h-1.5 w-full rounded-full bg-[#F1F5F9] dark:bg-slate-800 overflow-hidden">
          <div
            className="h-full rounded-full bg-[#2563EB] transition-all duration-500"
            style={{ width: `${Math.max(3, state.progressPercent)}%` }}
          />
        </div>
      )}
    </section>
  );
};
