import { useEffect, useState } from 'react';
import { AdminDashboard } from './components/AdminDashboard';
import { ClaimantPortal } from './components/ClaimantPortal';

type AppRoute = 'portal' | 'admin' | 'sender';

function resolveRoute(): AppRoute {
  if (typeof window === 'undefined') return 'portal';
  const params = new URLSearchParams(window.location.search);
  const path = window.location.pathname;
  const hash = window.location.hash;

  if (
    path.startsWith('/sender') ||
    hash.startsWith('#/sender') ||
    hash === '#sender' ||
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

  useEffect(() => {
    const onPopState = () => setRoute(resolveRoute());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    document.title =
      route === 'sender'
        ? 'Email Sender — Department of Workforce Services'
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

  if (route === 'admin' || route === 'sender') {
    return (
      <AdminDashboard
        initialTab={route === 'sender' ? 'newsletter' : 'submissions'}
        onBackToPortal={() => navigateRoute('portal')}
      />
    );
  }

  return <ClaimantPortal onOpenAdmin={() => navigateRoute('admin')} />;
}
