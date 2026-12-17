import React from 'react';
import { Moon, Sun } from 'lucide-react';
import type { WorkspaceTheme } from '../utils/workspaceTheme';

interface AbundantLogoProps {
  size?: number;
  className?: string;
}

/**
 * Custom geometric emblem for Abundant — radiating delivery arcs forming an "A"
 * motif, designed to scale cleanly from favicon/sidebar to global SaaS header.
 */
export const AbundantBrandMark: React.FC<AbundantLogoProps> = ({ size = 32, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 36 36"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    className={`shrink-0 ${className}`}
  >
    <rect width="36" height="36" rx="9" className="fill-teal-600 dark:fill-teal-500" />
    <path
      d="M18 8.5L9.5 26.5H13.4L15.1 22.7H20.9L22.6 26.5H26.5L18 8.5Z"
      fill="white"
      fillOpacity="0.96"
    />
    <path d="M16.4 19.6L18 15.8L19.6 19.6H16.4Z" className="fill-teal-700 dark:fill-teal-600" />
    <path
      d="M24.2 10.2C26.4 11.7 27.9 14.2 28.2 17"
      stroke="white"
      strokeOpacity="0.55"
      strokeWidth="1.9"
      strokeLinecap="round"
    />
  </svg>
);

export const UtahAdminMark: React.FC<AbundantLogoProps> = ({ size = 32, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 36 36"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    className={`shrink-0 ${className}`}
  >
    <rect width="36" height="36" rx="9" className="fill-[#0F2A44] dark:fill-sky-600" />
    <path
      d="M12 11.5V19.5C12 22.8 14.5 25.2 18 25.2C21.5 25.2 24 22.8 24 19.5V11.5"
      stroke="white"
      strokeWidth="3"
      strokeLinecap="round"
    />
    <circle cx="18" cy="12" r="2.2" className="fill-amber-400 dark:fill-white" />
  </svg>
);

interface ThemeToggleButtonProps {
  theme: WorkspaceTheme;
  onToggle: () => void;
  compact?: boolean;
}

export const ThemeToggleButton: React.FC<ThemeToggleButtonProps> = ({
  theme,
  onToggle,
  compact = false,
}) => {
  const isDark = theme === 'dark';
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      className="inline-flex items-center justify-center gap-1.5 h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/80 transition-colors cursor-pointer whitespace-nowrap shrink-0"
    >
      {isDark ? (
        <Sun className="w-4 h-4 text-amber-400" />
      ) : (
        <Moon className="w-4 h-4 text-slate-600" />
      )}
      {!compact && (
        <span className="text-xs font-medium hidden sm:inline">
          {isDark ? 'Light' : 'Dark'}
        </span>
      )}
    </button>
  );
};
