import React, { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, Eye, EyeOff, KeyRound, Lock, Mail, RotateCcw, UserPlus, Unlock } from 'lucide-react';
import { AbundantBrandMark, ThemeToggleButton, UtahAdminMark } from './AbundantBrandMark';
import { OfflineIndicator, PWAInstallButton } from './PWAInstallButton';
import type { AdminTokenUserClaim } from '../utils/adminAuth';
import { apiUrl, readApiJson } from '../utils/apiClient';
import type { WorkspaceTheme } from '../utils/workspaceTheme';

export interface WorkspaceAuthStatus {
  checked: boolean;
  configured: boolean;
  source: 'env' | 'claimed' | 'unset';
  hasUserAccounts: boolean;
  userCount: number;
  d1QuotaExceeded?: boolean;
  minCodeLength: number;
  minPasswordLength: number;
}

export interface WorkspaceEmailAuthPayload {
  mode: 'login' | 'setup';
  email: string;
  password: string;
  confirmPassword?: string;
  fullName?: string;
  accessCode?: string;
}

interface WorkspaceAuthGateProps {
  variant: 'admin' | 'abundant';
  theme: WorkspaceTheme;
  onToggleTheme: () => void;
  authStatus: WorkspaceAuthStatus;
  authError: string | null;
  authSubmitting: boolean;
  onSubmitEmailAuth: (payload: WorkspaceEmailAuthPayload) => Promise<void>;
  onSubmitCode: (code: string, confirmCode: string) => Promise<void>;
  onPasswordResetSuccess?: (token: string, user: AdminTokenUserClaim | null) => void;
  onNavigateOtherApp: () => void;
  onBackToPortal?: () => void;
}

export const WorkspaceAuthGate: React.FC<WorkspaceAuthGateProps> = ({
  variant,
  theme,
  onToggleTheme,
  authStatus,
  authError,
  authSubmitting,
  onSubmitEmailAuth,
  onSubmitCode,
  onPasswordResetSuccess,
  onNavigateOtherApp,
  onBackToPortal,
}) => {
  const [authTab, setAuthTab] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [claimAccessCode, setClaimAccessCode] = useState('');
  const [authCode, setAuthCode] = useState('');
  const [authConfirmCode, setAuthConfirmCode] = useState('');
  const [showSecret, setShowSecret] = useState(false);

  // Admin Password Reset state
  const [resetMode, setResetMode] = useState(false);
  const [resetMethod, setResetMethod] = useState<'email_code' | 'access_code'>('email_code');
  const [resetEmail, setResetEmail] = useState('');
  const [resetCodeSent, setResetCodeSent] = useState(false);
  const [resetCode, setResetCode] = useState('');
  const [resetAccessCode, setResetAccessCode] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetNotice, setResetNotice] = useState<string | null>(null);

  const isAbundant = variant === 'abundant';
  const hasCodeConfigured = authStatus.source !== 'unset';
  const isOwnerSetup = authStatus.checked && !authStatus.hasUserAccounts;
  const isCodeInitialSetup = authStatus.checked && authStatus.source === 'unset';

  useEffect(() => {
    if (!authStatus.checked) return;
    if (authStatus.d1QuotaExceeded && hasCodeConfigured) {
      setAuthTab('code');
      return;
    }
    if (authStatus.hasUserAccounts) {
      setAuthTab('email');
    } else if (hasCodeConfigured) {
      // Allow either signing in with existing code or setting up Email + Password
      setAuthTab('email');
    } else {
      setAuthTab('email');
    }
  }, [authStatus.checked, authStatus.d1QuotaExceeded, authStatus.hasUserAccounts, hasCodeConfigured]);

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSubmitEmailAuth({
      mode: isOwnerSetup ? 'setup' : 'login',
      email,
      password,
      confirmPassword: isOwnerSetup ? confirmPassword : undefined,
      fullName: isOwnerSetup ? fullName : undefined,
      accessCode: isOwnerSetup && hasCodeConfigured ? claimAccessCode : undefined,
    });
  };

  const handleCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSubmitCode(authCode, authConfirmCode);
  };

  const openPasswordReset = () => {
    setResetEmail((prev) => prev || email);
    setResetError(null);
    setResetNotice(null);
    setResetCodeSent(false);
    setResetCode('');
    setResetAccessCode('');
    setResetNewPassword('');
    setResetConfirmPassword('');
    setResetMode(true);
  };

  const handleRequestResetCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetError(null);
    setResetNotice(null);
    const trimmedEmail = resetEmail.trim();
    if (!trimmedEmail) {
      setResetError('Enter your registered admin email address.');
      return;
    }
    setResetBusy(true);
    try {
      const res = await fetch(apiUrl('/api/admin/auth/reset-request'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        credentials: 'include',
        body: JSON.stringify({ email: trimmedEmail }),
      });
      const parsed = await readApiJson<{ ok?: boolean; message?: string; error?: string }>(res);
      if (!parsed.ok) {
        setResetError(parsed.data.error || 'Could not send reset code.');
        return;
      }
      setResetCodeSent(true);
      setResetNotice(
        parsed.data.message ||
          'If an admin account matches that email, a 6-digit reset code has been sent.'
      );
    } catch (err) {
      setResetError(err instanceof Error ? err.message : 'Unable to send reset code.');
    } finally {
      setResetBusy(false);
    }
  };

  const handleConfirmPasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetError(null);
    setResetNotice(null);
    const trimmedEmail = resetEmail.trim();
    if (!trimmedEmail) {
      setResetError('Enter your admin email address.');
      return;
    }
    if (resetNewPassword.trim().length < authStatus.minPasswordLength) {
      setResetError(`New password must be at least ${authStatus.minPasswordLength} characters.`);
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setResetError('New passwords do not match.');
      return;
    }
    if (resetMethod === 'email_code' && !/^\d{6}$/.test(resetCode.trim())) {
      setResetError('Enter the 6-digit reset code sent to your email.');
      return;
    }
    if (resetMethod === 'access_code' && !resetAccessCode.trim()) {
      setResetError('Enter your Workspace Access Code to verify ownership.');
      return;
    }

    setResetBusy(true);
    try {
      const res = await fetch(apiUrl('/api/admin/auth/reset-confirm'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        credentials: 'include',
        body: JSON.stringify({
          email: trimmedEmail,
          method: resetMethod,
          resetCode: resetMethod === 'email_code' ? resetCode.trim() : undefined,
          accessCode: resetMethod === 'access_code' ? resetAccessCode.trim() : undefined,
          newPassword: resetNewPassword,
        }),
      });
      const parsed = await readApiJson<{
        token?: string;
        user?: AdminTokenUserClaim | null;
        message?: string;
        error?: string;
      }>(res);
      if (!parsed.ok) {
        setResetError(parsed.data.error || 'Could not reset password.');
        return;
      }
      if (parsed.data.token && onPasswordResetSuccess) {
        onPasswordResetSuccess(parsed.data.token, parsed.data.user ?? null);
        return;
      }
      setEmail(trimmedEmail);
      setPassword('');
      setResetMode(false);
      setResetNotice(parsed.data.message || 'Password updated. Sign in with your new password.');
    } catch (err) {
      setResetError(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setResetBusy(false);
    }
  };

  return (
    <div className="min-h-screen overflow-x-hidden bg-[#F4F6FB] dark:bg-[#090D16] text-slate-900 dark:text-slate-100 font-admin-display flex flex-col transition-colors duration-200">
      <OfflineIndicator />
      <header className="bg-gradient-to-r from-[#0E44E3] to-[#0931AD] text-white shadow-xs">
        <div className="max-w-5xl mx-auto px-3.5 sm:px-6 h-14 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            {isAbundant ? <AbundantBrandMark size={28} /> : <UtahAdminMark size={28} />}
            <span className="text-sm font-bold tracking-tight text-white whitespace-nowrap shrink-0">
              {isAbundant ? 'Abudant' : 'UTAH Admin'}
            </span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {onBackToPortal && !isAbundant && (
              <button
                type="button"
                onClick={onBackToPortal}
                className="inline-flex items-center gap-1 sm:gap-1.5 h-9 px-2.5 sm:px-3 rounded-lg text-xs font-medium text-blue-100 hover:text-white hover:bg-white/10 transition-colors cursor-pointer whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Portal</span>
              </button>
            )}
            <button
              type="button"
              onClick={onNavigateOtherApp}
              className="inline-flex items-center h-9 px-2.5 sm:px-3 rounded-lg text-xs font-semibold text-white bg-white/15 hover:bg-white/25 transition-colors cursor-pointer whitespace-nowrap"
            >
              {isAbundant ? 'UTAH Admin' : 'Abudant'}
            </button>
            <PWAInstallButton variant="header" />
            <ThemeToggleButton theme={theme} onToggle={onToggleTheme} compact />
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-md bg-white dark:bg-[#0F1623] border border-slate-200/90 dark:border-slate-800 rounded-2xl shadow-lg p-5 sm:p-8 space-y-5">
          <div className="flex items-center gap-3">
            {isAbundant ? <AbundantBrandMark size={42} /> : <UtahAdminMark size={42} />}
            <div className="min-w-0">
              <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">
                {!authStatus.checked
                  ? 'Checking workspace authentication...'
                  : resetMode
                  ? 'Reset Admin Password'
                  : authTab === 'email' && isOwnerSetup
                  ? 'Create Owner Account'
                  : isAbundant
                  ? 'Sign in to Abudant'
                  : 'Sign in to UTAH Admin'}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isAbundant
                  ? 'Unified Account · Campaign & Audience Delivery Studio'
                  : 'Unified Account · Operations & Centralized Database'}
              </p>
            </div>
          </div>

          {authStatus.d1QuotaExceeded && (
            <div className="rounded-xl border border-amber-300/80 dark:border-amber-700/70 bg-amber-50/90 dark:bg-amber-950/35 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200 leading-relaxed space-y-1">
              <div className="font-semibold">D1-Lite Test Mode Available</div>
              <p>
                Cloudflare D1 reached its daily free-tier read limit (resets at midnight UTC). Sign in on the{' '}
                <strong>Access Code</strong> tab with your{' '}
                <code className="font-mono text-[11px] bg-amber-100/80 dark:bg-amber-900/50 px-1 py-0.5 rounded">
                  ADMIN_ACCESS_CODE
                </code>{' '}
                to enter immediately and run Resend inbox tests with zero database reads.
              </p>
            </div>
          )}

          {!authStatus.checked ? (
            <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              Verifying server authentication configuration...
            </div>
          ) : resetMode ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setResetMode(false);
                    setResetError(null);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Sign In</span>
                </button>
              </div>

              {/* Reset Method Switcher */}
              <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-800 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => {
                    setResetMethod('email_code');
                    setResetError(null);
                  }}
                  className={`inline-flex items-center justify-center gap-1.5 h-9 rounded-lg transition-colors cursor-pointer ${
                    resetMethod === 'email_code'
                      ? 'bg-white dark:bg-[#0F1623] text-slate-900 dark:text-white shadow-2xs border border-slate-200/70 dark:border-slate-700/80'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Mail className="w-3.5 h-3.5" />
                  <span>Email Code</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setResetMethod('access_code');
                    setResetError(null);
                  }}
                  className={`inline-flex items-center justify-center gap-1.5 h-9 rounded-lg transition-colors cursor-pointer ${
                    resetMethod === 'access_code'
                      ? 'bg-white dark:bg-[#0F1623] text-slate-900 dark:text-white shadow-2xs border border-slate-200/70 dark:border-slate-700/80'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Access Code</span>
                </button>
              </div>

              {resetError && (
                <div className="rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900/70 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-200">
                  {resetError}
                </div>
              )}

              {resetNotice && (
                <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900/70 px-3.5 py-2.5 text-xs text-emerald-900 dark:text-emerald-200 flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <span>{resetNotice}</span>
                </div>
              )}

              {resetMethod === 'email_code' && !resetCodeSent ? (
                <form onSubmit={handleRequestResetCode} className="space-y-3.5">
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    Enter your registered admin email to receive a one-time 6-digit reset code (valid for 15 minutes). Or switch to <strong>Access Code</strong> if you know your workspace secret.
                  </p>
                  <div>
                    <label
                      htmlFor="reset-email-request"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                    >
                      Admin Email Address
                    </label>
                    <input
                      id="reset-email-request"
                      type="email"
                      autoFocus
                      autoComplete="email"
                      value={resetEmail}
                      onChange={(e) => setResetEmail(e.target.value)}
                      placeholder="admin@yourdomain.com"
                      className="w-full h-11 sm:h-10 px-3 text-base sm:text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
                      required
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={resetBusy}
                    className={`w-full h-11 inline-flex items-center justify-center gap-2 rounded-lg text-white text-sm font-semibold disabled:opacity-60 transition-colors cursor-pointer ${
                      isAbundant
                        ? 'bg-teal-600 hover:bg-teal-700 dark:bg-teal-500 dark:hover:bg-teal-400 dark:text-slate-950'
                        : 'bg-[#0F2A44] hover:bg-[#173A5C] dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950'
                    }`}
                  >
                    <Mail className="w-4 h-4" />
                    <span>{resetBusy ? 'Sending Code...' : 'Send 6-Digit Reset Code'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setResetCodeSent(true)}
                    className="w-full text-center text-[11.5px] font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 underline cursor-pointer"
                  >
                    Already have a 6-digit code? Enter it now
                  </button>
                </form>
              ) : (
                <form onSubmit={handleConfirmPasswordReset} className="space-y-3.5">
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {resetMethod === 'email_code'
                      ? 'Enter the 6-digit code sent to your inbox and choose a new password. All older admin sessions will be signed out automatically.'
                      : 'Verify ownership with your configured Workspace Access Code (ADMIN_ACCESS_CODE) to immediately set a new password.'}
                  </p>

                  <div>
                    <label
                      htmlFor="reset-email-confirm"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                    >
                      Admin Email Address
                    </label>
                    <input
                      id="reset-email-confirm"
                      type="email"
                      autoComplete="email"
                      value={resetEmail}
                      onChange={(e) => setResetEmail(e.target.value)}
                      placeholder="admin@yourdomain.com"
                      className="w-full h-11 sm:h-10 px-3 text-base sm:text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
                      required
                    />
                  </div>

                  {resetMethod === 'email_code' ? (
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label
                          htmlFor="reset-six-digit-code"
                          className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
                        >
                          6-Digit Email Reset Code
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setResetCodeSent(false);
                            setResetError(null);
                          }}
                          className="text-[11px] font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                        >
                          Resend code
                        </button>
                      </div>
                      <input
                        id="reset-six-digit-code"
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        autoComplete="one-time-code"
                        value={resetCode}
                        onChange={(e) => setResetCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="000000"
                        className="w-full h-11 sm:h-10 px-3 text-base sm:text-sm font-mono tracking-widest bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
                        required
                      />
                    </div>
                  ) : (
                    <div>
                      <label
                        htmlFor="reset-access-code"
                        className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                      >
                        Workspace Access Code
                      </label>
                      <input
                        id="reset-access-code"
                        type={showSecret ? 'text' : 'password'}
                        autoComplete="off"
                        value={resetAccessCode}
                        onChange={(e) => setResetAccessCode(e.target.value)}
                        placeholder="Enter ADMIN_ACCESS_CODE"
                        className="w-full h-11 sm:h-10 px-3 text-base sm:text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
                        required
                      />
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="reset-new-password"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                    >
                      New Password (min {authStatus.minPasswordLength} characters)
                    </label>
                    <div className="relative">
                      <input
                        id="reset-new-password"
                        type={showSecret ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={resetNewPassword}
                        onChange={(e) => setResetNewPassword(e.target.value)}
                        placeholder={`At least ${authStatus.minPasswordLength} characters`}
                        className="w-full h-11 sm:h-10 pl-3 pr-10 text-base sm:text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowSecret((prev) => !prev)}
                        aria-label={showSecret ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 p-1 cursor-pointer"
                      >
                        {showSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="reset-confirm-password"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                    >
                      Confirm New Password
                    </label>
                    <input
                      id="reset-confirm-password"
                      type={showSecret ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={resetConfirmPassword}
                      onChange={(e) => setResetConfirmPassword(e.target.value)}
                      placeholder="Re-enter new password"
                      className="w-full h-11 sm:h-10 px-3 text-base sm:text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
                      required
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={resetBusy}
                    className={`w-full h-11 inline-flex items-center justify-center gap-2 rounded-lg text-white text-sm font-semibold disabled:opacity-60 transition-colors cursor-pointer ${
                      isAbundant
                        ? 'bg-teal-600 hover:bg-teal-700 dark:bg-teal-500 dark:hover:bg-teal-400 dark:text-slate-950'
                        : 'bg-[#0F2A44] hover:bg-[#173A5C] dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950'
                    }`}
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>{resetBusy ? 'Updating Password...' : 'Reset Password & Sign In'}</span>
                  </button>
                </form>
              )}
            </div>
          ) : (
            <>
              {/* Auth Method Switcher */}
              <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-800 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setAuthTab('email')}
                  className={`inline-flex items-center justify-center gap-1.5 h-9 rounded-lg transition-colors cursor-pointer ${
                    authTab === 'email'
                      ? 'bg-white dark:bg-[#0F1623] text-slate-900 dark:text-white shadow-2xs border border-slate-200/70 dark:border-slate-700/80'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Mail className="w-3.5 h-3.5" />
                  <span>{isOwnerSetup ? 'Create Email Login' : 'Email & Password'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAuthTab('code')}
                  className={`inline-flex items-center justify-center gap-1.5 h-9 rounded-lg transition-colors cursor-pointer ${
                    authTab === 'code'
                      ? 'bg-white dark:bg-[#0F1623] text-slate-900 dark:text-white shadow-2xs border border-slate-200/70 dark:border-slate-700/80'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Access Code</span>
                </button>
              </div>

              {resetNotice && (
                <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900/70 px-3.5 py-2.5 text-xs text-emerald-900 dark:text-emerald-200 flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <span>{resetNotice}</span>
                </div>
              )}

              {authError && (
                <div className="rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900/70 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-200">
                  {authError}
                </div>
              )}

              {authTab === 'email' ? (
                <form onSubmit={handleEmailSubmit} className="space-y-3.5">
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {isOwnerSetup
                      ? 'Set up your Owner email and password to unlock both UTAH Admin and Abundant from one scalable account. You can invite additional Admin or Sender team members inside Settings.'
                      : 'Sign in once with your email and password to switch freely between UTAH Admin and Abundant on the shared database.'}
                  </p>

                  {isOwnerSetup && (
                    <div>
                      <label
                        htmlFor="workspace-fullname"
                        className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                      >
                        Full Name
                      </label>
                      <input
                        id="workspace-fullname"
                        type="text"
                        autoComplete="name"
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="e.g. Workspace Administrator"
                        className="w-full h-11 sm:h-10 px-3 text-base sm:text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
                      />
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="workspace-email"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                    >
                      Email Address
                    </label>
                    <input
                      id="workspace-email"
                      type="email"
                      autoFocus
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="admin@yourdomain.com"
                      className="w-full h-11 sm:h-10 px-3 text-base sm:text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
                      required
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <label
                        htmlFor="workspace-password"
                        className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
                      >
                        {isOwnerSetup ? `Password (min ${authStatus.minPasswordLength} characters)` : 'Password'}
                      </label>
                      {!isOwnerSetup && (
                        <button
                          type="button"
                          onClick={openPasswordReset}
                          className="text-[11.5px] font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                        >
                          Forgot password?
                        </button>
                      )}
                    </div>
                    <div className="relative">
                      <input
                        id="workspace-password"
                        type={showSecret ? 'text' : 'password'}
                        autoComplete={isOwnerSetup ? 'new-password' : 'current-password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder={
                          isOwnerSetup
                            ? `At least ${authStatus.minPasswordLength} characters`
                            : 'Enter your password'
                        }
                        className="w-full h-11 sm:h-10 pl-3 pr-10 text-base sm:text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowSecret((prev) => !prev)}
                        aria-label={showSecret ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 p-1 cursor-pointer"
                      >
                        {showSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  {isOwnerSetup && (
                    <div>
                      <label
                        htmlFor="workspace-confirm-password"
                        className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                      >
                        Confirm Password
                      </label>
                      <input
                        id="workspace-confirm-password"
                        type={showSecret ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder="Re-enter password"
                        className="w-full h-11 sm:h-10 px-3 text-base sm:text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
                        required
                      />
                    </div>
                  )}

                  {isOwnerSetup && hasCodeConfigured && (
                    <div>
                      <label
                        htmlFor="workspace-claim-code"
                        className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                      >
                        Existing Workspace Access Code
                      </label>
                      <input
                        id="workspace-claim-code"
                        type={showSecret ? 'text' : 'password'}
                        autoComplete="off"
                        value={claimAccessCode}
                        onChange={(e) => setClaimAccessCode(e.target.value)}
                        placeholder="Required once to authorize owner account setup"
                        className="w-full h-11 sm:h-10 px-3 text-base sm:text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
                        required
                      />
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                        Verifies ownership against your configured <code className="font-mono">ADMIN_ACCESS_CODE</code>.
                      </p>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={authSubmitting}
                    className={`w-full h-11 inline-flex items-center justify-center gap-2 rounded-full text-sm font-bold disabled:opacity-60 transition-colors cursor-pointer shadow-xs ${
                      isAbundant
                        ? 'bg-[#F5A623] hover:bg-[#E59614] text-slate-950'
                        : 'bg-[#0E44E3] hover:bg-[#0931AD] text-white'
                    }`}
                  >
                    {isOwnerSetup ? <UserPlus className="w-4 h-4" /> : <Unlock className="w-4 h-4" />}
                    <span>
                      {authSubmitting
                        ? 'Verifying...'
                        : isOwnerSetup
                        ? 'Create Owner Account & Sign In'
                        : isAbundant
                        ? 'Sign In to Abudant'
                        : 'Sign In to Admin Console'}
                    </span>
                  </button>
                </form>
              ) : (
                <form onSubmit={handleCodeSubmit} className="space-y-4">
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {isCodeInitialSetup
                      ? `Create a shared workspace access code (minimum ${authStatus.minCodeLength} characters), or switch to the Email & Password tab to create a full account.`
                      : 'Sign in using your configured workspace access code.'}
                  </p>

                  <div>
                    <label
                      htmlFor="workspace-secret-code-input"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                    >
                      {isCodeInitialSetup ? 'Create Access Code' : 'Workspace Access Code'}
                    </label>
                    <div className="relative">
                      <input
                        id="workspace-secret-code-input"
                        type={showSecret ? 'text' : 'password'}
                        autoFocus
                        autoComplete={isCodeInitialSetup ? 'new-password' : 'current-password'}
                        value={authCode}
                        onChange={(e) => setAuthCode(e.target.value)}
                        placeholder={
                          isCodeInitialSetup
                            ? `At least ${authStatus.minCodeLength} characters`
                            : 'Enter workspace access code'
                        }
                        className="w-full h-11 sm:h-10 pl-3 pr-10 text-base sm:text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowSecret((prev) => !prev)}
                        aria-label={showSecret ? 'Hide access code' : 'Show access code'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 p-1 cursor-pointer"
                      >
                        {showSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  {isCodeInitialSetup && (
                    <div>
                      <label
                        htmlFor="workspace-secret-code-confirm"
                        className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                      >
                        Confirm Access Code
                      </label>
                      <input
                        id="workspace-secret-code-confirm"
                        type={showSecret ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={authConfirmCode}
                        onChange={(e) => setAuthConfirmCode(e.target.value)}
                        placeholder="Re-enter access code"
                        className="w-full h-11 sm:h-10 px-3 text-base sm:text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
                        required
                      />
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={authSubmitting}
                    className={`w-full h-11 inline-flex items-center justify-center gap-2 rounded-full text-sm font-bold disabled:opacity-60 transition-colors cursor-pointer shadow-xs ${
                      isAbundant
                        ? 'bg-[#F5A623] hover:bg-[#E59614] text-slate-950'
                        : 'bg-[#0E44E3] hover:bg-[#0931AD] text-white'
                    }`}
                  >
                    <Unlock className="w-4 h-4" />
                    <span>
                      {authSubmitting
                        ? 'Verifying...'
                        : isCodeInitialSetup
                        ? 'Save Code & Continue'
                        : 'Unlock Workspace'}
                    </span>
                  </button>
                </form>
              )}
            </>
          )}

          <div className="pt-4 border-t border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span>One account for Admin &amp; Abudant</span>
            </span>
            {!resetMode ? (
              <button
                type="button"
                onClick={openPasswordReset}
                className="text-[11px] font-semibold text-[#0E44E3] dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
              >
                Reset password
              </button>
            ) : (
              <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                PBKDF2 · Bearer
              </span>
            )}
          </div>
        </div>
      </main>
    </div>
  );
};
