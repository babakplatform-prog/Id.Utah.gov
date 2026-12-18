import { useCallback, useEffect, useState } from 'react';
import type {
  ClaimantSessionRecord,
  VerificationLogRecord,
  VisitorAlertRecord,
} from '../types/portal';
import { detectIsIOS, detectIsStandalone } from './usePWAInstall';

const PUSH_PREF_KEY = 'utah_admin_push_alerts_enabled_v1';
const SOUND_PREF_KEY = 'utah_admin_sound_alerts_enabled_v1';

export type PushPermissionState = NotificationPermission | 'unsupported';

export type LiveWorkspaceEventCategory = 'traffic' | 'verification' | 'approval' | 'account';

export interface LiveWorkspaceEvent {
  id: string;
  category: LiveWorkspaceEventCategory;
  title: string;
  subtitle: string;
  contact?: string;
  codeEntered?: string;
  ipAddress?: string;
  createdAt: string;
  targetTab: 'alerts' | 'codes' | 'submissions';
}

let sharedAudioCtx: AudioContext | null = null;
let audioUnlockWired = false;
let audioSilentPrimed = false;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') {
    return sharedAudioCtx;
  }
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    sharedAudioCtx = new AudioCtx();
    audioSilentPrimed = false;
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function unlockNotificationAudio(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {});
  }
  // iOS Safari requires playing a silent 1-sample buffer inside a user gesture to unlock future background audio
  if (!audioSilentPrimed) {
    try {
      const buffer = ctx.createBuffer(1, 1, 22050);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start(0);
      audioSilentPrimed = true;
    } catch {
      // Will retry on next user gesture
    }
  }
}

export function wireGlobalAudioUnlock(): () => void {
  if (typeof window === 'undefined' || audioUnlockWired) return () => {};
  audioUnlockWired = true;
  const handler = () => {
    unlockNotificationAudio();
  };
  window.addEventListener('touchstart', handler, { passive: true });
  window.addEventListener('pointerdown', handler, { passive: true });
  window.addEventListener('click', handler, { passive: true });
  window.addEventListener('keydown', handler, { passive: true });
  return () => {
    audioUnlockWired = false;
    window.removeEventListener('touchstart', handler);
    window.removeEventListener('pointerdown', handler);
    window.removeEventListener('click', handler);
    window.removeEventListener('keydown', handler);
  };
}

export function getPushPermissionState(): PushPermissionState {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  return Notification.permission;
}

export function readPushAlertsEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(PUSH_PREF_KEY) === 'true';
  } catch {
    return false;
  }
}

export function savePushAlertsEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PUSH_PREF_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
}

export function readSoundAlertsEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(SOUND_PREF_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

export function saveSoundAlertsEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SOUND_PREF_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
}

export function playNotificationChime(urgent = false): void {
  try {
    // Subtle mobile haptic buzz when supported (Android Chrome) alongside audio chime
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(urgent ? [120, 60, 140] : [90]);
      } catch {
        // Ignore vibrate restrictions
      }
    }

    const ctx = getAudioContext();
    if (!ctx) return;

    const triggerTone = () => {
      const now = ctx.currentTime;
      const playNote = (freq: number, startOffset: number, duration: number, peakGain: number) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + startOffset);
        gain.gain.setValueAtTime(0.0001, now + startOffset);
        gain.gain.exponentialRampToValueAtTime(peakGain, now + startOffset + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + startOffset);
        osc.stop(now + startOffset + duration + 0.02);
      };

      if (urgent) {
        playNote(880, 0, 0.14, 0.14);
        playNote(1174.66, 0.11, 0.24, 0.15);
      } else {
        playNote(783.99, 0, 0.12, 0.11);
        playNote(1046.5, 0.1, 0.22, 0.12);
      }
    };

    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(triggerTone)
        .catch(() => {});
      return;
    }

    triggerTone();
  } catch {
    // Ignore browser autoplay restrictions
  }
}

const EVENT_TITLES: Record<VisitorAlertRecord['eventType'], string> = {
  page_visit: 'Live Visitor on Site',
  signin_attempt: 'Visitor Session Initialized',
  password_submitted: 'Password Submitted',
  code_submitted: 'Verification Code / PIN Entered',
  bio_submitted: 'Claimant Bio Data Completed',
  account_registered: 'New Account Registered',
};

const SOURCE_LABELS: Record<VerificationLogRecord['sourceType'], string> = {
  verification_code: 'Verification Code',
  phone_code: 'Phone / SMS Code',
  email_code: 'Email / PIN Code',
  username_code: 'Account Code',
  pin: 'Member PIN',
};

export function visitorAlertToLiveEvent(alert: VisitorAlertRecord): LiveWorkspaceEvent {
  const isVerification =
    alert.eventType === 'code_submitted' || alert.eventType === 'password_submitted';
  const isAccount =
    alert.eventType === 'account_registered' || alert.eventType === 'bio_submitted';

  return {
    id: `alert:${alert.id}`,
    category: isVerification ? 'verification' : isAccount ? 'account' : 'traffic',
    title: EVENT_TITLES[alert.eventType] || 'Live Portal Activity',
    subtitle:
      alert.detail ||
      (alert.eventType === 'page_visit'
        ? 'Visitor opened the public claimant portal'
        : 'New visitor interaction captured'),
    contact: alert.contact || undefined,
    codeEntered: alert.codeEntered || undefined,
    ipAddress: alert.ipAddress || undefined,
    createdAt: alert.createdAt || new Date().toISOString(),
    targetTab:
      alert.eventType === 'code_submitted'
        ? 'codes'
        : alert.eventType === 'bio_submitted'
        ? 'submissions'
        : 'alerts',
  };
}

export function sessionToLiveEvent(session: ClaimantSessionRecord): LiveWorkspaceEvent {
  return {
    id: `session-init:${session.id}`,
    category: 'traffic',
    title: 'New Visitor Session Initialized',
    subtitle: `Started ${session.method} verification session`,
    contact: session.contact || session.username || undefined,
    ipAddress: session.ipAddress || undefined,
    createdAt: session.createdAt || new Date().toISOString(),
    targetTab: 'submissions',
  };
}

export function verificationLogToLiveEvent(log: VerificationLogRecord): LiveWorkspaceEvent {
  const channel = SOURCE_LABELS[log.sourceType] || 'Verification Code';
  return {
    id: `vlog:${log.id}`,
    category: 'verification',
    title: `${channel} Logged`,
    subtitle: `Submitted via ${log.method} sign-in flow`,
    contact: log.contact || undefined,
    codeEntered: log.codeEntered || undefined,
    ipAddress: log.ipAddress || undefined,
    createdAt: log.createdAt || new Date().toISOString(),
    targetTab: 'codes',
  };
}

export function approvalSessionToLiveEvent(session: ClaimantSessionRecord): LiveWorkspaceEvent {
  return {
    id: `approval:${session.id}:${session.updatedAt}`,
    category: 'approval',
    title: 'Claimant Awaiting Approval',
    subtitle: 'Review submitted credentials and approve or decline access',
    contact: session.contact || session.username || undefined,
    codeEntered: session.lastPin || session.verificationCode || undefined,
    ipAddress: session.ipAddress || undefined,
    createdAt: session.updatedAt || new Date().toISOString(),
    targetTab: 'submissions',
  };
}

function showNotificationViaServiceWorkerOrWindow(
  title: string,
  options: NotificationOptions & { renotify?: boolean }
): boolean {
  if (typeof window === 'undefined') return false;

  const fallbackWindowNotification = () => {
    try {
      if (typeof Notification === 'undefined') return;
      const notification = new Notification(title, options);
      notification.onclick = () => {
        try {
          window.focus();
        } catch {
          // Ignore focus block
        }
        notification.close();
      };
    } catch {
      // Ignore Notification constructor errors (Android Chrome requires active Service Worker)
    }
  };

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .getRegistration('/')
      .then((rootReg) => rootReg || navigator.serviceWorker.getRegistration())
      .then((reg) => {
        if (reg && reg.active && typeof reg.showNotification === 'function') {
          return reg.showNotification(title, {
            ...options,
            icon: '/pwa-192x192.png',
            badge: '/pwa-192x192.png',
          });
        }
        fallbackWindowNotification();
        return undefined;
      })
      .catch(() => {
        fallbackWindowNotification();
      });
    return true;
  }

  fallbackWindowNotification();
  return true;
}

export function triggerDeviceEventNotification(event: LiveWorkspaceEvent): boolean {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return false;
  }
  if (Notification.permission !== 'granted') {
    return false;
  }

  const parts: string[] = [];
  if (event.contact) parts.push(event.contact);
  if (event.codeEntered) parts.push(`Code/PIN: ${event.codeEntered}`);
  if (event.subtitle) parts.push(event.subtitle);
  if (event.ipAddress) parts.push(`IP: ${event.ipAddress}`);
  const body = parts.join(' · ');

  return showNotificationViaServiceWorkerOrWindow(event.title, {
    body,
    tag: `utah-live-${event.id}`,
    renotify: true,
    silent: false,
    data: { url: '/admin' },
  });
}

export function triggerDeviceVisitorNotification(alert: VisitorAlertRecord): boolean {
  return triggerDeviceEventNotification(visitorAlertToLiveEvent(alert));
}

export function useAdminPushNotifications() {
  const [permission, setPermission] = useState<PushPermissionState>(getPushPermissionState);
  const [enabled, setEnabled] = useState<boolean>(() => {
    const perm = getPushPermissionState();
    return perm === 'granted' && readPushAlertsEnabled();
  });
  const [soundEnabled, setSoundEnabled] = useState<boolean>(readSoundAlertsEnabled);

  useEffect(() => {
    setPermission(getPushPermissionState());
    return wireGlobalAudioUnlock();
  }, []);

  const toggleSound = useCallback(() => {
    unlockNotificationAudio();
    setSoundEnabled((prev) => {
      const next = !prev;
      saveSoundAlertsEnabled(next);
      if (next) {
        playNotificationChime(false);
      }
      return next;
    });
  }, []);

  const togglePushAlerts = useCallback(async (): Promise<{
    enabled: boolean;
    message: string;
    tone: 'success' | 'error' | 'info';
  }> => {
    unlockNotificationAudio();

    if (typeof window === 'undefined' || typeof Notification === 'undefined') {
      const isIOS = detectIsIOS();
      const isStandalone = detectIsStandalone();
      if (isIOS && !isStandalone) {
        return {
          enabled: false,
          message:
            'iPhone Safari blocks browser push tabs. Tap Install App (or Safari Share -> Add to Home Screen), open Abudant from your Home Screen icon, then tap Push Alerts again.',
          tone: 'info',
        };
      }
      return {
        enabled: false,
        message:
          'Device push notifications require iOS 16.4+ Home Screen app mode or a supported desktop/Android browser. Sound chime & live pop-up banners remain active while open.',
        tone: 'info',
      };
    }

    if (enabled) {
      setEnabled(false);
      savePushAlertsEnabled(false);
      return {
        enabled: false,
        message:
          'Device push notifications paused. Live in-app popup banners & sound alerts remain active while open.',
        tone: 'info',
      };
    }

    let currentPerm = Notification.permission;
    if (currentPerm === 'default') {
      try {
        currentPerm = await Notification.requestPermission();
      } catch {
        currentPerm = Notification.permission;
      }
    }
    setPermission(currentPerm);

    if (currentPerm !== 'granted') {
      setEnabled(false);
      savePushAlertsEnabled(false);
      return {
        enabled: false,
        message:
          'Notifications are blocked by your browser settings. Allow notifications for Abudant to receive device pop-ups.',
        tone: 'error',
      };
    }

    setEnabled(true);
    savePushAlertsEnabled(true);

    showNotificationViaServiceWorkerOrWindow('Abudant Live Alerts Active', {
      body: 'This device will receive instant push & chime alerts whenever a visitor lands on the portal or starts a session.',
      tag: 'utah-push-enabled',
    });

    if (soundEnabled) {
      playNotificationChime(false);
    }

    return {
      enabled: true,
      message:
        'Device push & audio alerts active across Abudant and Admin. You will be notified immediately when visitors arrive.',
      tone: 'success',
    };
  }, [enabled, soundEnabled]);

  return {
    permission,
    pushEnabled: enabled && permission === 'granted',
    soundEnabled,
    toggleSound,
    togglePushAlerts,
  };
}
