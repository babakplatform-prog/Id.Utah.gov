import React, { useState } from 'react';
import { BellRing, Check, Download, Share, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../utils/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'header' | 'hero' | 'sidebar' | 'card';
  className?: string;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'header',
  className = '',
}) => {
  const { canNativeInstall, isInstalled, isIOS, promptInstall } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);

  if (isInstalled && variant === 'header') {
    return (
      <span
        title="Abudant App Installed"
        className={`hidden sm:inline-flex items-center gap-1 h-9 px-2.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 text-[11px] font-semibold whitespace-nowrap ${className}`}
      >
        <Check className="w-3.5 h-3.5" />
        <span>App</span>
      </span>
    );
  }

  const handleInstallClick = async () => {
    if (canNativeInstall) {
      const outcome = await promptInstall();
      if (outcome === 'accepted') return;
    }
    setShowGuideModal(true);
  };

  const buttonNode =
    variant === 'hero' ? (
      <button
        type="button"
        onClick={() => void handleInstallClick()}
        className={`inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-full bg-white/15 hover:bg-white/25 text-white border border-white/25 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${className}`}
      >
        <Download className="w-3.5 h-3.5" />
        <span>{isInstalled ? 'Abudant App Installed' : 'Get Abudant App'}</span>
      </button>
    ) : variant === 'sidebar' ? (
      <button
        type="button"
        onClick={() => void handleInstallClick()}
        className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-[#0E44E3] hover:bg-[#0931AD] text-white text-xs font-semibold transition-colors cursor-pointer shadow-xs ${className}`}
      >
        <span className="inline-flex items-center gap-2 truncate">
          <Smartphone className="w-3.5 h-3.5 text-[#F5A623] shrink-0" />
          <span className="truncate">{isInstalled ? 'Abudant App Installed' : 'Install Abudant App'}</span>
        </span>
        <Download className="w-3.5 h-3.5 text-white/80 shrink-0" />
      </button>
    ) : variant === 'card' ? (
      <button
        type="button"
        onClick={() => void handleInstallClick()}
        className={`inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full bg-[#0E44E3] hover:bg-[#0931AD] text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${className}`}
      >
        <Download className="w-3.5 h-3.5 text-[#F5A623]" />
        <span>{isInstalled ? 'Installed on Device' : 'Install Abudant App'}</span>
      </button>
    ) : (
      <button
        type="button"
        onClick={() => void handleInstallClick()}
        title="Install Abudant to your Phone or Laptop"
        className={`inline-flex items-center gap-1.5 h-9 px-2.5 sm:px-3 rounded-full bg-[#F5A623] hover:bg-[#E59614] text-slate-950 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shadow-xs ${className}`}
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span className="hidden sm:inline">Install App</span>
      </button>
    );

  return (
    <>
      {buttonNode}

      {showGuideModal && (
        <div
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/65 backdrop-blur-xs no-print"
          role="dialog"
          aria-modal="true"
          aria-label="Install Abudant app"
        >
          <div className="w-full sm:max-w-md bg-white dark:bg-[#0F1623] rounded-t-3xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
            <div className="bg-gradient-to-br from-[#134DF0] via-[#0E44E3] to-[#0931AD] px-5 py-4 text-white flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <img
                  src="/pwa-192x192.png"
                  alt="Abudant icon"
                  className="w-10 h-10 rounded-xl shadow-md border border-white/25 shrink-0"
                />
                <div className="min-w-0">
                  <div className="text-sm font-bold tracking-tight">Install Abudant App</div>
                  <div className="text-[11.5px] text-blue-100 truncate">
                    Phone &amp; Laptop App Shell · Push Alerts Ready
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                aria-label="Close install instructions"
                className="p-1.5 rounded-full bg-white/15 hover:bg-white/25 text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs sm:text-[13px] text-slate-700 dark:text-slate-200">
              {isIOS ? (
                <div className="space-y-3">
                  <div className="rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/60 p-3.5 text-slate-800 dark:text-slate-100 space-y-1.5">
                    <div className="font-bold text-[#0E44E3] dark:text-blue-300 flex items-center gap-1.5">
                      <BellRing className="w-4 h-4 shrink-0" />
                      <span>Why iPhone Push Alerts Require Installing First</span>
                    </div>
                    <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                      Apple iOS blocks browser push notifications in standard Safari tabs. Once you add{' '}
                      <strong>Abudant</strong> to your iPhone Home Screen and open it from the icon, native iPhone push alerts unlock automatically.
                    </p>
                  </div>

                  <ol className="space-y-2.5 text-xs leading-relaxed">
                    <li className="flex items-start gap-2.5">
                      <span className="w-5 h-5 rounded-full bg-[#0E44E3] text-white font-bold text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                        1
                      </span>
                      <span>
                        Open <strong>Abudant</strong> in <strong>Safari</strong> on your iPhone, then tap the{' '}
                        <span className="inline-flex items-center gap-1 font-semibold text-[#0E44E3] dark:text-blue-300">
                          <Share className="w-3.5 h-3.5" /> Share
                        </span>{' '}
                        button in Safari&apos;s toolbar.
                      </span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <span className="w-5 h-5 rounded-full bg-[#0E44E3] text-white font-bold text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                        2
                      </span>
                      <span>
                        Scroll down and tap <strong>&ldquo;Add to Home Screen&rdquo;</strong>, then confirm{' '}
                        <strong>Add</strong>.
                      </span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <span className="w-5 h-5 rounded-full bg-[#F5A623] text-slate-950 font-bold text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                        3
                      </span>
                      <span>
                        Launch <strong>Abudant</strong> from your Home Screen and tap{' '}
                        <strong>Push Alerts</strong> in the top bar to enable iOS alerts &amp; sound chimes.
                      </span>
                    </li>
                  </ol>
                </div>
              ) : (
                <div className="space-y-3 text-xs leading-relaxed">
                  <p className="text-slate-600 dark:text-slate-300">
                    Install <strong>Abudant</strong> directly on your Android phone, Windows PC, or Mac for instant full-screen launch and offline shell support:
                  </p>
                  <ul className="space-y-2">
                    <li className="flex items-start gap-2">
                      <span className="w-5 h-5 rounded-full bg-[#0E44E3] text-white font-bold text-[11px] flex items-center justify-center shrink-0">
                        1
                      </span>
                      <span>
                        <strong>Desktop Chrome / Edge:</strong> Click the install icon in the right side of your address bar, or open browser menu <strong>(&#8942;) &rarr; Save &amp; Share / Apps &rarr; Install Abudant</strong>.
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="w-5 h-5 rounded-full bg-[#0E44E3] text-white font-bold text-[11px] flex items-center justify-center shrink-0">
                        2
                      </span>
                      <span>
                        <strong>Android Chrome:</strong> Tap browser menu <strong>(&#8942;) &rarr; Add to Home screen &rarr; Install app</strong>.
                      </span>
                    </li>
                  </ul>
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowGuideModal(false)}
                  className="h-10 px-5 rounded-full bg-[#F5A623] hover:bg-[#E59614] text-slate-950 font-bold text-xs cursor-pointer"
                >
                  Got it
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="no-print bg-amber-500 text-slate-950 px-4 py-1.5 text-xs font-semibold flex items-center justify-center gap-2 shadow-sm"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline mode — Abudant app shell is cached; live traffic sync resumes automatically when back online.</span>
    </div>
  );
};
