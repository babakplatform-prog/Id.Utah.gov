import { useEffect, useState } from 'react';
import { AbundantApp } from './components/AbundantApp';
import { AdminDashboard, type AdminDashboardTab } from './components/AdminDashboard';
import { ClaimantPortal } from './components/ClaimantPortal';
import { LiveTrafficPopupBanner } from './components/LiveTrafficPopupBanner';
import type { AdminTokenUserClaim } from './utils/adminAuth';
import {
  useAdminPushNotifications,
  type LiveWorkspaceEvent,
} from './utils/adminNotifications';
import { useLiveWorkspaceMonitor } from './utils/useLiveWorkspaceMonitor';
import { useWorkspaceTheme } from './utils/workspaceTheme';

type AppRoute = 'portal' | 'admin' | 'sender';

function resolveRoute(): AppRoute {
  if (typeof window === 'undefined') return 'portal';
  const params = new URLSearchParams(window.location.search);
  const path = window.location.pathname;
  const hash = window.location.hash;

  if (
    path.startsWith('/sender') ||
    path.startsWith('/abundant') ||
    hash.startsWith('#/sender') ||
    hash.startsWith('#/abundant') ||
    hash === '#sender' ||
    hash === '#abundant' ||
    params.get('tab') === 'newsletter'
  ) {
    return 'sender';
  }
  if (
    path.startsWith('/admin') ||
    hash.startsWith('#/admin') ||
    hash === '#admin' ||
    params.get('admin') === '1'
  ) {
    return 'admin';
  }
  return 'portal';
}

export default function App() {
  const [route, setRoute] = useState<AppRoute>(resolveRoute);
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<AdminTokenUserClaim | null>(null);
  const [adminInitialTab, setAdminInitialTab] = useState<AdminDashboardTab>('submissions');
  const isWorkspaceRoute = route === 'admin' || route === 'sender';
  const { theme, toggleTheme } = useWorkspaceTheme(isWorkspaceRoute);

  const {
    permission: pushPermission,
    pushEnabled,
    soundEnabled,
    toggleSound,
    togglePushAlerts,
  } = useAdminPushNotifications();

  const {
    popupEvents,
    dismissPopup,
    dismissAllPopups,
    triggerTestPopup,
  } = useLiveWorkspaceMonitor({
    enabled: isWorkspaceRoute && Boolean(adminToken),
    adminToken,
    pushEnabled,
    soundEnabled,
  });

  useEffect(() => {
    const onPopState = () => setRoute(resolveRoute());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    document.title =
      route === 'sender'
        ? 'Abundant — Email Delivery & Campaign Studio'
        : route === 'admin'
        ? 'UTAH Admin Console — UtahID Portal'
        : 'UTAH Portal — UtahID Sign In';
  }, [route]);

  const navigateRoute = (next: AppRoute) => {
    const targetPath = next === 'sender' ? '/sender' : next === 'admin' ? '/admin' : '/';
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setRoute(next);
  };

  const handleSessionChange = (token: string | null, user?: AdminTokenUserClaim | null) => {
    setAdminToken(token);
    if (!token) {
      setCurrentUser(null);
    } else if (user !== undefined) {
      setCurrentUser(user);
    }
  };

  const handleInspectLiveEvent = (event: LiveWorkspaceEvent) => {
    dismissPopup(event.id);
    setAdminInitialTab(event.targetTab);
    if (route !== 'admin') {
      navigateRoute('admin');
    }
  };

  if (route === 'sender') {
    return (
      <>
        <AbundantApp
          theme={theme}
          onToggleTheme={toggleTheme}
          adminToken={adminToken}
          currentUser={currentUser}
          onSessionChange={handleSessionChange}
          onOpenAdmin={() => navigateRoute('admin')}
          pushEnabled={pushEnabled}
          onTogglePushAlerts={togglePushAlerts}
          onTestPushPopup={triggerTestPopup}
        />
        {adminToken && (
          <LiveTrafficPopupBanner
            events={popupEvents}
            pushEnabled={pushEnabled}
            soundEnabled={soundEnabled}
            onToggleSound={toggleSound}
            onDismiss={dismissPopup}
            onDismissAll={dismissAllPopups}
            onInspectEvent={handleInspectLiveEvent}
          />
        )}
      </>
    );
  }

  if (route === 'admin') {
    return (
      <>
        <AdminDashboard
          theme={theme}
          onToggleTheme={toggleTheme}
          adminToken={adminToken}
          currentUser={currentUser}
          onSessionChange={handleSessionChange}
          onBackToPortal={() => navigateRoute('portal')}
          onOpenAbundant={() => navigateRoute('sender')}
          initialTab={adminInitialTab}
          pushEnabled={pushEnabled}
          pushPermission={pushPermission}
          onTogglePushAlerts={togglePushAlerts}
          onTestPushPopup={triggerTestPopup}
        />
        {adminToken && (
          <LiveTrafficPopupBanner
            events={popupEvents}
            pushEnabled={pushEnabled}
            soundEnabled={soundEnabled}
            onToggleSound={toggleSound}
            onDismiss={dismissPopup}
            onDismissAll={dismissAllPopups}
            onInspectEvent={handleInspectLiveEvent}
          />
        )}
      </>
    );
  }

  return <ClaimantPortal onOpenAdmin={() => navigateRoute('admin')} />;
}
