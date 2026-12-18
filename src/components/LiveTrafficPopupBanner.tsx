import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUpRight,
  BellRing,
  Globe,
  KeyRound,
  ShieldAlert,
  UserCheck,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { LiveWorkspaceEvent, LiveWorkspaceEventCategory } from '../utils/adminNotifications';

interface LiveTrafficPopupBannerProps {
  events: LiveWorkspaceEvent[];
  pushEnabled: boolean;
  soundEnabled: boolean;
  onToggleSound: () => void;
  onDismiss: (id: string) => void;
  onDismissAll: () => void;
  onInspectEvent: (event: LiveWorkspaceEvent) => void;
}

const CATEGORY_CONFIG: Record<
  LiveWorkspaceEventCategory,
  {
    label: string;
    icon: React.FC<{ className?: string }>;
    iconSurface: string;
    labelTone: string;
  }
> = {
  traffic: {
    label: 'Site Traffic',
    icon: Globe,
    iconSurface:
      'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border border-sky-200/80 dark:border-sky-800/80',
    labelTone: 'text-sky-700 dark:text-sky-400',
  },
  verification: {
    label: 'Verification Event',
    icon: KeyRound,
    iconSurface:
      'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200/80 dark:border-amber-800/80',
    labelTone: 'text-amber-700 dark:text-amber-400',
  },
  approval: {
    label: 'Approval Needed',
    icon: ShieldAlert,
    iconSurface:
      'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200/80 dark:border-rose-800/80',
    labelTone: 'text-rose-700 dark:text-rose-400',
  },
  account: {
    label: 'Claimant Update',
    icon: UserCheck,
    iconSurface:
      'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800/80',
    labelTone: 'text-emerald-700 dark:text-emerald-400',
  },
};

function formatEventClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Just now';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export const LiveTrafficPopupBanner: React.FC<LiveTrafficPopupBannerProps> = ({
  events,
  pushEnabled,
  soundEnabled,
  onToggleSound,
  onDismiss,
  onDismissAll,
  onInspectEvent,
}) => {
  const [paused, setPaused] = useState(false);

  // Auto-dismiss oldest visible popup after 11 seconds unless hovered/focused
  useEffect(() => {
    if (paused || events.length === 0) return;
    const oldest = events[events.length - 1];
    const timer = window.setTimeout(() => {
      onDismiss(oldest.id);
    }, 11000);
    return () => window.clearTimeout(timer);
  }, [events, paused, onDismiss]);

  if (events.length === 0) return null;

  const visibleDesktop = events.slice(0, 3);
  const latestMobile = events[0];
  const hiddenCount = Math.max(0, events.length - visibleDesktop.length);

  return (
    <div
      aria-live="polite"
      aria-label="Live visitor and verification notifications"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="fixed z-50 pointer-events-none no-print inset-x-3 bottom-20 lg:bottom-5 sm:inset-x-auto sm:right-5 sm:w-[400px] sm:max-w-[calc(100vw-2.5rem)]"
    >
      {/* Mobile compact single popup (respects 15% mobile sticky cap) */}
      <div className="sm:hidden">
        <AnimatePresence mode="popLayout">
          {latestMobile && (() => {
            const cfg = CATEGORY_CONFIG[latestMobile.category];
            const Icon = cfg.icon;
            return (
              <motion.div
                key={latestMobile.id}
                initial={{ opacity: 0, y: 18, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 12, scale: 0.98 }}
                transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                className="pointer-events-auto rounded-2xl bg-white/95 dark:bg-[#0F1623]/95 backdrop-blur-md border border-[#0E44E3]/25 dark:border-blue-800/70 shadow-xl px-3.5 py-2.5"
              >
                <div className="flex items-start gap-2.5">
                  <div
                    className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${cfg.iconSurface}`}
                  >
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[11px] font-semibold flex items-center gap-1.5 min-w-0">
                        <span className={cfg.labelTone}>{cfg.label}</span>
                        <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                          ·
                        </span>
                        <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {formatEventClock(latestMobile.createdAt)}
                        </span>
                        {events.length > 1 && (
                          <>
                            <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                              ·
                            </span>
                            <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                              +{events.length - 1}
                            </span>
                          </>
                        )}
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={onToggleSound}
                          aria-label={soundEnabled ? 'Mute alert chime' : 'Unmute alert chime'}
                          className="p-1 rounded-md text-slate-400 hover:text-[#0E44E3] dark:hover:text-blue-300 cursor-pointer"
                        >
                          {soundEnabled ? (
                            <Volume2 className="w-3.5 h-3.5" />
                          ) : (
                            <VolumeX className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => onDismiss(latestMobile.id)}
                          aria-label="Dismiss notification"
                          className="p-1 -mr-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      {latestMobile.title}
                      {latestMobile.contact ? ` · ${latestMobile.contact}` : ''}
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-2">
                      <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                        {latestMobile.codeEntered ? (
                          <span className="font-mono font-bold text-amber-700 dark:text-amber-300">
                            Code/PIN: {latestMobile.codeEntered}
                          </span>
                        ) : (
                          latestMobile.subtitle
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => onInspectEvent(latestMobile)}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0E44E3] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <span>Inspect</span>
                        <ArrowUpRight className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>
              </motion.div>
            );
          })()}
        </AnimatePresence>
      </div>

      {/* Desktop / Tablet floating stacked push popup banners */}
      <div className="hidden sm:flex flex-col gap-2.5">
        <div className="pointer-events-auto flex items-center justify-between px-1.5 text-[11px] text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <BellRing className="w-3.5 h-3.5 text-[#0E44E3] dark:text-blue-400" />
            <span className="tabular-nums">
              {events.length} live alert{events.length === 1 ? '' : 's'}
              {hiddenCount > 0 ? ` (+${hiddenCount} queued)` : ''}
            </span>
            {pushEnabled && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-emerald-700 dark:text-emerald-400">Device push on</span>
              </>
            )}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleSound}
              aria-label={soundEnabled ? 'Mute alert chime' : 'Unmute alert chime'}
              title={soundEnabled ? 'Alert sound on (click to mute)' : 'Alert sound muted (click to unmute)'}
              className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white cursor-pointer"
            >
              {soundEnabled ? (
                <Volume2 className="w-3.5 h-3.5 text-[#0E44E3] dark:text-blue-400" />
              ) : (
                <VolumeX className="w-3.5 h-3.5" />
              )}
              <span>{soundEnabled ? 'Chime On' : 'Muted'}</span>
            </button>
            <button
              type="button"
              onClick={onDismissAll}
              className="font-medium hover:text-slate-900 dark:hover:text-white hover:underline cursor-pointer"
            >
              Clear
            </button>
          </div>
        </div>

        <AnimatePresence initial={false}>
          {visibleDesktop.map((ev) => {
            const cfg = CATEGORY_CONFIG[ev.category];
            const Icon = cfg.icon;
            return (
              <motion.div
                key={ev.id}
                layout
                initial={{ opacity: 0, y: 20, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, x: 24, scale: 0.97 }}
                transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                className="pointer-events-auto rounded-xl bg-white/95 dark:bg-[#0F1623]/95 backdrop-blur-md border border-slate-200 dark:border-slate-700/90 shadow-lg p-3.5"
              >
                <div className="flex items-start gap-3">
                  <div
                    className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${cfg.iconSurface}`}
                  >
                    <Icon className="w-4 h-4" />
                  </div>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[11px] font-semibold flex items-center gap-1.5 min-w-0">
                        <span className={cfg.labelTone}>{cfg.label}</span>
                        <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                          ·
                        </span>
                        <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {formatEventClock(ev.createdAt)}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => onDismiss(ev.id)}
                        aria-label={`Dismiss ${ev.title}`}
                        className="p-1 -mr-1 -mt-0.5 rounded-md text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="text-[13px] font-bold text-slate-900 dark:text-white leading-snug">
                      {ev.title}
                    </div>

                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed break-words">
                      {ev.contact && (
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {ev.contact}
                          {' · '}
                        </span>
                      )}
                      {ev.subtitle}
                    </p>

                    {ev.codeEntered && (
                      <div className="pt-0.5 text-xs font-mono font-bold text-amber-800 dark:text-amber-300 tabular-nums">
                        Code / PIN: {ev.codeEntered}
                      </div>
                    )}

                    <div className="pt-1.5 flex items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800/80 text-[11px]">
                      <span className="font-mono text-slate-500 dark:text-slate-400 truncate tabular-nums">
                        {ev.ipAddress ? `IP ${ev.ipAddress}` : 'Live Portal Event'}
                      </span>
                      <button
                        type="button"
                        onClick={() => onInspectEvent(ev)}
                        className="inline-flex items-center gap-1 font-semibold text-sky-700 dark:text-sky-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <span>Inspect Event</span>
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </div>
  );
};
