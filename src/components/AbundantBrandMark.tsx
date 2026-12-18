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
    <defs>
      <linearGradient id="abudant-mark-grad" x1="0" y1="0" x2="36" y2="36" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#134DF0" />
        <stop offset="100%" stopColor="#0931AD" />
      </linearGradient>
    </defs>
    <rect width="36" height="36" rx="9" fill="url(#abudant-mark-grad)" />
    <path
      d="M18 8.5L9.5 26.5H13.4L15.1 22.7H20.9L22.6 26.5H26.5L18 8.5Z"
      fill="white"
      fillOpacity="0.97"
    />
    <path d="M16.4 19.6L18 15.8L19.6 19.6H16.4Z" fill="#0931AD" />
    <circle cx="25.8" cy="10.8" r="2.3" fill="#F5A623" />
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
    <rect width="36" height="36" rx="9" className="fill-[#0E44E3] dark:fill-blue-600" />
    <path
      d="M12 11.5V19.5C12 22.8 14.5 25.2 18 25.2C21.5 25.2 24 22.8 24 19.5V11.5"
      stroke="white"
      strokeWidth="3"
      strokeLinecap="round"
    />
    <circle cx="18" cy="12" r="2.3" fill="#F5A623" />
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
