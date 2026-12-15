import { useEffect, useState } from 'react';
import { AdminDashboard } from './components/AdminDashboard';
import { ClaimantPortal } from './components/ClaimantPortal';

type AppRoute = 'portal' | 'admin';

function resolveRoute(): AppRoute {
  if (typeof window === 'undefined') return 'portal';
  const params = new URLSearchParams(window.location.search);
  if (
    window.location.pathname.startsWith('/admin') ||
    window.location.hash.startsWith('#/admin') ||
    window.location.hash === '#admin' ||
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
      route === 'admin'
        ? 'LOVE Admin Console — LOVE Portal'
        : 'LOVE Portal — LoveID Sign In';
  }, [route]);

  const navigateRoute = (next: AppRoute) => {
    const targetPath = next === 'admin' ? '/admin' : '/';
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setRoute(next);
  };

  if (route === 'admin') {
    return <AdminDashboard onBackToPortal={() => navigateRoute('portal')} />;
  }

  return <ClaimantPortal onOpenAdmin={() => navigateRoute('admin')} />;
}
