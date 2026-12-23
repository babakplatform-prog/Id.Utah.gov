export const D1_DAILY_WRITE_LIMIT = 100_000;
export const D1_WRITE_GUARD_STORAGE_KEY = 'abudant_d1_write_guard_v1';
export const D1_WRITE_GUARD_EVENT = 'abudant:write-guard-updated';

export type WriteGuardActionKind = 'import' | 'split' | 'reset' | 'send' | 'sync';
export type WriteGuardSeverity = 'healthy' | 'warning' | 'critical' | 'exhausted';

export interface WriteGuardEventEntry {
  kind: WriteGuardActionKind;
  label: string;
  rows: number;
  at: string;
}

export interface DailyWriteGuardState {
  utcDate: string;
  estimatedRowsWritten: number;
  events: WriteGuardEventEntry[];
}

export interface WriteGuardSummary {
  utcDate: string;
  usedRows: number;
  limitRows: number;
  remainingRows: number;
  percentUsed: number;
  severity: WriteGuardSeverity;
  resetCountdown: string;
  nextResetIso: string;
  headline: string;
  guidance: string;
  events: WriteGuardEventEntry[];
}

export function getUtcDateKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function getUtcResetInfo(now: Date = new Date()): {
  nextResetIso: string;
  msRemaining: number;
  resetCountdown: string;
} {
  const nextReset = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0)
  );
  const msRemaining = Math.max(0, nextReset.getTime() - now.getTime());
  const totalMinutes = Math.ceil(msRemaining / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const resetCountdown = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
  return {
    nextResetIso: nextReset.toISOString(),
    msRemaining,
    resetCountdown,
  };
}

export function estimateSplitWrites(contactCount: number): number {
  return Math.max(0, Math.round(contactCount)) * 3;
}

export function estimateImportWrites(contactCount: number): number {
  return Math.max(0, Math.round(contactCount)) * 4;
}

export function estimateResetWrites(subscriberCount: number, sendLogCount = 0): number {
  return Math.max(0, Math.round(subscriberCount)) * 3 + Math.max(0, Math.round(sendLogCount)) * 2;
}

export function estimateSendWrites(recipientCount: number): number {
  return Math.max(0, Math.round(recipientCount)) * 3;
}

export function createEmptyWriteGuardState(now: Date = new Date()): DailyWriteGuardState {
  return {
    utcDate: getUtcDateKey(now),
    estimatedRowsWritten: 0,
    events: [],
  };
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors in restricted browsing contexts.
  }
  return null;
}

function emitWriteGuardUpdate(): void {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent(D1_WRITE_GUARD_EVENT));
    }
  } catch {
    // Ignore event dispatch failures.
  }
}

export function readDailyWriteGuardState(now: Date = new Date()): DailyWriteGuardState {
  const today = getUtcDateKey(now);
  const storage = getSafeLocalStorage();
  if (!storage) return createEmptyWriteGuardState(now);
  try {
    const raw = storage.getItem(D1_WRITE_GUARD_STORAGE_KEY);
    if (!raw) return createEmptyWriteGuardState(now);
    const parsed = JSON.parse(raw) as Partial<DailyWriteGuardState>;
    if (parsed.utcDate !== today) {
      const fresh = createEmptyWriteGuardState(now);
      storage.setItem(D1_WRITE_GUARD_STORAGE_KEY, JSON.stringify(fresh));
      return fresh;
    }
    const estimatedRowsWritten = Number.isFinite(Number(parsed.estimatedRowsWritten))
      ? Math.max(0, Math.round(Number(parsed.estimatedRowsWritten)))
      : 0;
    const events = Array.isArray(parsed.events)
      ? parsed.events
          .filter(
            (e): e is WriteGuardEventEntry =>
              Boolean(e) &&
              typeof e.label === 'string' &&
              Number.isFinite(Number(e.rows)) &&
              typeof e.at === 'string'
          )
          .slice(0, 12)
      : [];
    return {
      utcDate: today,
      estimatedRowsWritten,
      events,
    };
  } catch {
    return createEmptyWriteGuardState(now);
  }
}

export function recordDailyWriteGuardEvent(
  kind: WriteGuardActionKind,
  label: string,
  rows: number,
  now: Date = new Date()
): DailyWriteGuardState {
  const current = readDailyWriteGuardState(now);
  const safeRows = Math.max(0, Math.round(rows));
  if (safeRows === 0) return current;
  const next: DailyWriteGuardState = {
    utcDate: getUtcDateKey(now),
    estimatedRowsWritten: current.estimatedRowsWritten + safeRows,
    events: [
      { kind, label, rows: safeRows, at: now.toISOString() },
      ...current.events,
    ].slice(0, 12),
  };
  const storage = getSafeLocalStorage();
  if (storage) {
    try {
      storage.setItem(D1_WRITE_GUARD_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors.
    }
  }
  emitWriteGuardUpdate();
  return next;
}

export function setDailyWriteGuardPercentOverride(
  percent: number,
  now: Date = new Date()
): DailyWriteGuardState {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  const rows = Math.round((clamped / 100) * D1_DAILY_WRITE_LIMIT);
  const current = readDailyWriteGuardState(now);
  const next: DailyWriteGuardState = {
    utcDate: getUtcDateKey(now),
    estimatedRowsWritten: rows,
    events: [
      {
        kind: 'sync' as const,
        label: `Synced from alert (${Math.round(clamped)}%)`,
        rows,
        at: now.toISOString(),
      },
      ...current.events,
    ].slice(0, 12),
  };
  const storage = getSafeLocalStorage();
  if (storage) {
    try {
      storage.setItem(D1_WRITE_GUARD_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors.
    }
  }
  emitWriteGuardUpdate();
  return next;
}

export function clearDailyWriteGuardState(now: Date = new Date()): DailyWriteGuardState {
  const fresh = createEmptyWriteGuardState(now);
  const storage = getSafeLocalStorage();
  if (storage) {
    try {
      storage.setItem(D1_WRITE_GUARD_STORAGE_KEY, JSON.stringify(fresh));
    } catch {
      // Ignore storage errors.
    }
  }
  emitWriteGuardUpdate();
  return fresh;
}

export function evaluateWriteGuardSummary(
  state: DailyWriteGuardState,
  d1QuotaExceeded = false,
  now: Date = new Date()
): WriteGuardSummary {
  const usedRows = Math.max(0, Math.round(state.estimatedRowsWritten));
  const percentUsed = Math.min(100, Math.round((usedRows / D1_DAILY_WRITE_LIMIT) * 100));
  const remainingRows = Math.max(0, D1_DAILY_WRITE_LIMIT - usedRows);
  const { nextResetIso, resetCountdown } = getUtcResetInfo(now);

  let severity: WriteGuardSeverity = 'healthy';
  let headline = 'Safe to run normal daily sends';
  let guidance =
    'Everyday sending and viewing stay well within your free daily limit. Save big list imports, re-splits, or resets for fresh days.';

  if (d1QuotaExceeded || percentUsed >= 100) {
    severity = 'exhausted';
    headline = 'Daily write limit reached — pause bulk actions';
    guidance = `Hold off on importing, re-splitting, or resetting until ${resetCountdown} (00:00 UTC). Viewing your list and sending quick test emails still work.`;
  } else if (percentUsed >= 85) {
    severity = 'critical';
    headline = 'Close to today’s free daily write limit';
    guidance = `Only send small 50-contact batches right now. Do NOT re-import, re-split, or run Start Fresh until reset in ${resetCountdown} (00:00 UTC).`;
  } else if (percentUsed >= 60) {
    severity = 'warning';
    headline = 'Moderate write usage today — skip unnecessary re-splits';
    guidance = `Normal daily sending is safe. Wait until reset in ${resetCountdown} (00:00 UTC) before doing another large CSV upload or full list re-split.`;
  }

  return {
    utcDate: state.utcDate,
    usedRows,
    limitRows: D1_DAILY_WRITE_LIMIT,
    remainingRows,
    percentUsed,
    severity,
    resetCountdown,
    nextResetIso,
    headline,
    guidance,
    events: state.events,
  };
}

export function shouldRequireHeavyWriteConfirm(
  estimatedActionRows: number,
  currentUsedRows: number,
  d1QuotaExceeded = false
): boolean {
  if (d1QuotaExceeded) return true;
  if (estimatedActionRows >= 1_500) return true;
  const projectedPct = ((currentUsedRows + estimatedActionRows) / D1_DAILY_WRITE_LIMIT) * 100;
  return projectedPct >= 75;
}
