import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ClaimantSessionRecord,
  VerificationLogRecord,
  VisitorAlertRecord,
} from '../types/portal';
import { apiUrl, readApiJson } from './apiClient';
import {
  approvalSessionToLiveEvent,
  playNotificationChime,
  sessionToLiveEvent,
  triggerDeviceEventNotification,
  unlockNotificationAudio,
  verificationLogToLiveEvent,
  visitorAlertToLiveEvent,
  type LiveWorkspaceEvent,
} from './adminNotifications';

interface UseLiveWorkspaceMonitorOptions {
  enabled: boolean;
  adminToken: string | null;
  pushEnabled: boolean;
  soundEnabled: boolean;
}

export function useLiveWorkspaceMonitor({
  enabled,
  adminToken,
  pushEnabled,
  soundEnabled,
}: UseLiveWorkspaceMonitorOptions) {
  const [popupEvents, setPopupEvents] = useState<LiveWorkspaceEvent[]>([]);
  const [activeVisitorsCount, setActiveVisitorsCount] = useState(0);

  const seenIdsRef = useRef<Set<string>>(new Set());
  const recentCodeFingerprintsRef = useRef<Map<string, number>>(new Map());
  const recentTrafficContactRef = useRef<Map<string, number>>(new Map());
  const hydratedRef = useRef(false);
  const pushEnabledRef = useRef(pushEnabled);
  const soundEnabledRef = useRef(soundEnabled);

  useEffect(() => {
    pushEnabledRef.current = pushEnabled;
  }, [pushEnabled]);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  const emitLiveEvent = useCallback((event: LiveWorkspaceEvent) => {
    if (seenIdsRef.current.has(event.id)) return;
    seenIdsRef.current.add(event.id);

    const now = Date.now();

    // Avoid duplicate popups when both visitor_alert(code_submitted) and verification_logged fire for the same code within 4s
    if (event.codeEntered) {
      const fp = `${(event.contact || '').toLowerCase()}|${event.codeEntered}`;
      const prevTs = recentCodeFingerprintsRef.current.get(fp);
      if (prevTs && now - prevTs < 4000) {
        return;
      }
      recentCodeFingerprintsRef.current.set(fp, now);
    }

    // Deduplicate overlapping signin_attempt visitor_alert and session_created for the same contact within 4s
    if (event.category === 'traffic' && event.contact) {
      const contactKey = event.contact.toLowerCase();
      const prevContactTs = recentTrafficContactRef.current.get(contactKey);
      if (prevContactTs && now - prevContactTs < 4000) {
        return;
      }
      recentTrafficContactRef.current.set(contactKey, now);
    }

    setPopupEvents((prev) => [event, ...prev.filter((e) => e.id !== event.id)].slice(0, 6));

    if (pushEnabledRef.current) {
      triggerDeviceEventNotification(event);
    }
    if (soundEnabledRef.current) {
      playNotificationChime(
        event.category === 'verification' ||
          event.category === 'approval' ||
          event.id.startsWith('session-init:')
      );
    }
  }, []);

  const dismissPopup = useCallback((id: string) => {
    setPopupEvents((prev) => prev.filter((e) => e.id !== id));
  }, []);

  const dismissAllPopups = useCallback(() => {
    setPopupEvents([]);
  }, []);

  const triggerTestPopup = useCallback(() => {
    unlockNotificationAudio();
    const testEvent: LiveWorkspaceEvent = {
      id: `test:${Date.now()}`,
      category: 'traffic',
      title: 'New Visitor Session Initialized (Test)',
      subtitle: 'Abudant & Admin will show this banner + chime whenever a visitor launches or starts a session',
      contact: 'visitor@example.com',
      codeEntered: '849201',
      ipAddress: '127.0.0.1',
      createdAt: new Date().toISOString(),
      targetTab: 'alerts',
    };
    emitLiveEvent(testEvent);
  }, [emitLiveEvent]);

  useEffect(() => {
    if (!enabled || !adminToken) {
      hydratedRef.current = false;
      seenIdsRef.current.clear();
      recentCodeFingerprintsRef.current.clear();
      recentTrafficContactRef.current.clear();
      setPopupEvents([]);
      setActiveVisitorsCount(0);
      return;
    }

    let active = true;
    const sseController = new AbortController();
    let reconnectTimer: number | undefined;
    let isCloudflareRuntime = false;

    const computeActiveCount = (alerts: VisitorAlertRecord[]) => {
      const cutoff = Date.now() - 3 * 60 * 1000;
      const ips = new Set<string>();
      for (const al of alerts) {
        const ts = new Date(al.createdAt).getTime();
        if (!Number.isNaN(ts) && ts >= cutoff) {
          ips.add(al.ipAddress || al.id);
        }
      }
      setActiveVisitorsCount(ips.size);
    };

    const quotaPausedRef = { current: false };

    const pollDashboardEvents = async (scope: 'monitor' | 'pulse' = 'pulse') => {
      if (quotaPausedRef.current) return;
      try {
        const res = await fetch(apiUrl(`/api/admin/dashboard?scope=${scope}`), {
          headers: { Authorization: `Bearer ${adminToken}` },
          credentials: 'include',
        });
        if (!active) return;
        if (res.status === 503) {
          quotaPausedRef.current = true;
          return;
        }
        if (!res.ok) return;
        const parsed = await readApiJson<{
          alerts?: VisitorAlertRecord[];
          verificationLogs?: VerificationLogRecord[];
          sessions?: ClaimantSessionRecord[];
          d1QuotaExceeded?: boolean;
        }>(res);
        if (!active || !parsed.ok) return;
        if (parsed.data.d1QuotaExceeded) {
          quotaPausedRef.current = true;
          return;
        }

        const alerts = parsed.data.alerts || [];
        const logs = parsed.data.verificationLogs || [];
        const sessions = parsed.data.sessions || [];
        computeActiveCount(alerts);

        if (!hydratedRef.current) {
          for (const a of alerts) seenIdsRef.current.add(`alert:${a.id}`);
          for (const l of logs) seenIdsRef.current.add(`vlog:${l.id}`);
          for (const s of sessions) {
            seenIdsRef.current.add(`session-init:${s.id}`);
            if (s.status === 'awaiting_approval') {
              seenIdsRef.current.add(`approval:${s.id}:${s.updatedAt}`);
            }
          }
          hydratedRef.current = true;
          return;
        }

        // Emit unseen alerts (newest up to 3 in chronological order)
        const freshAlerts = alerts
          .map(visitorAlertToLiveEvent)
          .filter((ev) => !seenIdsRef.current.has(ev.id))
          .slice(0, 3)
          .reverse();
        for (const ev of freshAlerts) {
          emitLiveEvent(ev);
        }

        // Emit newly initialized visitor sessions (status === 'initiated')
        const freshInitiated = sessions
          .filter((s) => s.status === 'initiated')
          .map(sessionToLiveEvent)
          .filter((ev) => !seenIdsRef.current.has(ev.id))
          .slice(0, 2)
          .reverse();
        for (const ev of freshInitiated) {
          emitLiveEvent(ev);
        }

        // Emit unseen verification logs
        const freshLogs = logs
          .map(verificationLogToLiveEvent)
          .filter((ev) => !seenIdsRef.current.has(ev.id))
          .slice(0, 2)
          .reverse();
        for (const ev of freshLogs) {
          emitLiveEvent(ev);
        }

        // Emit newly awaiting-approval sessions
        const freshApprovals = sessions
          .filter((s) => s.status === 'awaiting_approval')
          .map(approvalSessionToLiveEvent)
          .filter((ev) => !seenIdsRef.current.has(ev.id))
          .slice(0, 2)
          .reverse();
        for (const ev of freshApprovals) {
          emitLiveEvent(ev);
        }
      } catch {
        // Silent retry on next poll tick
      }
    };

    const handleSseFrame = (eventName: string, rawData: string) => {
      if (!rawData || !hydratedRef.current) return;
      try {
        if (eventName === 'visitor_alert') {
          const alert = JSON.parse(rawData) as VisitorAlertRecord;
          emitLiveEvent(visitorAlertToLiveEvent(alert));
          setActiveVisitorsCount((prev) => Math.max(prev, 1));
        } else if (eventName === 'verification_logged') {
          const log = JSON.parse(rawData) as VerificationLogRecord;
          emitLiveEvent(verificationLogToLiveEvent(log));
        } else if (eventName === 'session_created') {
          const session = JSON.parse(rawData) as ClaimantSessionRecord;
          if (session.status === 'awaiting_approval') {
            emitLiveEvent(approvalSessionToLiveEvent(session));
          } else {
            emitLiveEvent(sessionToLiveEvent(session));
          }
          setActiveVisitorsCount((prev) => Math.max(prev, 1));
        } else if (eventName === 'session_updated') {
          const session = JSON.parse(rawData) as ClaimantSessionRecord;
          if (session.status === 'awaiting_approval') {
            emitLiveEvent(approvalSessionToLiveEvent(session));
          }
        }
      } catch {
        // Ignore malformed SSE payloads
      }
    };

    const connectSse = async () => {
      let isCloudflareMode = false;
      try {
        const res = await fetch(apiUrl('/api/admin/stream'), {
          headers: { Authorization: `Bearer ${adminToken}` },
          credentials: 'include',
          signal: sseController.signal,
        });
        if (!res.ok || !res.body) throw new Error('Stream unavailable');
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (active) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
          let boundary = buffer.indexOf('\n\n');
          while (boundary !== -1) {
            const rawFrame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            let eventName = 'message';
            const dataLines: string[] = [];
            for (const line of rawFrame.split('\n')) {
              if (line.startsWith('event:')) {
                eventName = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trimStart());
              }
            }
            if (dataLines.length > 0) {
              const payloadStr = dataLines.join('\n');
              if (eventName === 'connected') {
                try {
                  const meta = JSON.parse(payloadStr) as { mode?: string };
                  if (meta.mode === 'cloudflare') {
                    isCloudflareMode = true;
                    isCloudflareRuntime = true;
                  }
                } catch {
                  // Ignore malformed connected event
                }
              } else {
                handleSseFrame(eventName, payloadStr);
              }
            }
            boundary = buffer.indexOf('\n\n');
          }
        }
      } catch {
        // Polling fallback handles Cloudflare Pages & temporary disconnects
      }
      // On Cloudflare Pages, /api/admin/stream sends one connected event and closes intentionally; do not reconnect in a loop.
      if (active && !sseController.signal.aborted && !isCloudflareMode) {
        reconnectTimer = window.setTimeout(() => {
          if (active) void connectSse();
        }, 15000);
      }
    };

    void pollDashboardEvents('monitor').then(() => {
      if (active) void connectSse();
    });

    // Ultra-lightweight ?scope=pulse check (12 rows max) every 45s while tab is visible
    const pollInterval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (quotaPausedRef.current) return;
      void pollDashboardEvents(isCloudflareRuntime ? 'pulse' : 'pulse');
    }, 45000);

    return () => {
      active = false;
      sseController.abort();
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      window.clearInterval(pollInterval);
    };
  }, [enabled, adminToken, emitLiveEvent]);

  return {
    popupEvents,
    activeVisitorsCount,
    dismissPopup,
    dismissAllPopups,
    triggerTestPopup,
  };
}
