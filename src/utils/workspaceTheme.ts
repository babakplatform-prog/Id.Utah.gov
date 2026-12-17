import { useCallback, useEffect, useState } from 'react';

export type WorkspaceTheme = 'light' | 'dark';

const THEME_STORAGE_KEY = 'abundant_admin_workspace_theme_v1';

export function getInitialWorkspaceTheme(): WorkspaceTheme {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
  } catch {
    // Ignore storage access errors
  }
  return 'light';
}

export function useWorkspaceTheme(active: boolean) {
  const [theme, setTheme] = useState<WorkspaceTheme>(getInitialWorkspaceTheme);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (active && theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    return () => {
      if (!active) {
        root.classList.remove('dark');
      }
    };
  }, [active, theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: WorkspaceTheme = prev === 'dark' ? 'light' : 'dark';
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  const setExplicitTheme = useCallback((next: WorkspaceTheme) => {
    setTheme(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }, []);

  return { theme, toggleTheme, setTheme: setExplicitTheme };
}

