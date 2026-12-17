import React, { useEffect, useState } from 'react';
import { ArrowLeft, Eye, EyeOff, KeyRound, Lock, Mail, UserPlus, Unlock } from 'lucide-react';
import { AbundantBrandMark, ThemeToggleButton, UtahAdminMark } from './AbundantBrandMark';
import type { WorkspaceTheme } from '../utils/workspaceTheme';

export interface WorkspaceAuthStatus {
  checked: boolean;
  configured: boolean;
  source: 'env' | 'claimed' | 'unset';
  hasUserAccounts: boolean;
  userCount: number;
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

  const isAbundant = variant === 'abundant';
  const hasCodeConfigured = authStatus.source !== 'unset';
  const isOwnerSetup = authStatus.checked && !authStatus.hasUserAccounts;
  const isCodeInitialSetup = authStatus.checked && authStatus.source === 'unset';

  useEffect(() => {
    if (!authStatus.checked) return;
    if (authStatus.hasUserAccounts) {
      setAuthTab('email');
    } else if (hasCodeConfigured) {
      // Allow either signing in with existing code or setting up Email + Password
      setAuthTab('email');
    } else {
      setAuthTab('email');
    }
  }, [authStatus.checked, authStatus.hasUserAccounts, hasCodeConfigured]);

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

  return (
    <div className="min-h-screen bg-[#F6F8FA] dark:bg-[#090D16] text-slate-900 dark:text-slate-100 font-admin-display flex flex-col transition-colors duration-200">
      <header className="bg-white/90 dark:bg-[#0D1320]/90 backdrop-blur-sm border-b border-slate-200/90 dark:border-slate-800/80">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            {isAbundant ? <AbundantBrandMark size={28} /> : <UtahAdminMark size={28} />}
            <span className="text-sm font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
              {isAbundant ? 'Abundant' : 'UTAH Admin'}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onBackToPortal && !isAbundant && (
              <button
                type="button"
                onClick={onBackToPortal}
                className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800/80 transition-colors cursor-pointer whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Portal</span>
              </button>
            )}
            <button
              type="button"
              onClick={onNavigateOtherApp}
              className="inline-flex items-center h-9 px-3 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800/80 transition-colors cursor-pointer whitespace-nowrap"
            >
              {isAbundant ? 'UTAH Admin' : 'Abundant Sender'}
            </button>
            <ThemeToggleButton theme={theme} onToggle={onToggleTheme} compact />
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-md bg-white dark:bg-[#0F1623] border border-slate-200/90 dark:border-slate-800 rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="flex items-center gap-3">
            {isAbundant ? <AbundantBrandMark size={40} /> : <UtahAdminMark size={40} />}
            <div className="min-w-0">
              <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">
                {!authStatus.checked
                  ? 'Checking workspace authentication...'
                  : authTab === 'email' && isOwnerSetup
                  ? 'Create Owner Account'
                  : isAbundant
                  ? 'Sign in to Abundant'
                  : 'Sign in to UTAH Admin'}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isAbundant
                  ? 'Unified Account · Campaign & Audience Delivery Studio'
                  : 'Unified Account · Operations & Centralized Database'}
              </p>
            </div>
          </div>

          {!authStatus.checked ? (
            <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              Verifying server authentication configuration...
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
                        className="w-full h-10 px-3 text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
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
                      className="w-full h-10 px-3 text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
                      required
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="workspace-password"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                    >
                      {isOwnerSetup ? `Password (min ${authStatus.minPasswordLength} characters)` : 'Password'}
                    </label>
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
                        className="w-full h-10 pl-3 pr-10 text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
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
                        className="w-full h-10 px-3 text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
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
                        className="w-full h-10 px-3 text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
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
                    className={`w-full h-11 inline-flex items-center justify-center gap-2 rounded-lg text-white text-sm font-semibold disabled:opacity-60 transition-colors cursor-pointer ${
                      isAbundant
                        ? 'bg-teal-600 hover:bg-teal-700 dark:bg-teal-500 dark:hover:bg-teal-400 dark:text-slate-950'
                        : 'bg-[#0F2A44] hover:bg-[#173A5C] dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950'
                    }`}
                  >
                    {isOwnerSetup ? <UserPlus className="w-4 h-4" /> : <Unlock className="w-4 h-4" />}
                    <span>
                      {authSubmitting
                        ? 'Verifying...'
                        : isOwnerSetup
                        ? 'Create Owner Account & Sign In'
                        : isAbundant
                        ? 'Sign In to Abundant'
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
                        className="w-full h-10 pl-3 pr-10 text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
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
                        className="w-full h-10 px-3 text-sm bg-white dark:bg-slate-900/90 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/25 focus:border-teal-600 dark:focus:border-teal-400"
                        required
                      />
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={authSubmitting}
                    className={`w-full h-11 inline-flex items-center justify-center gap-2 rounded-lg text-white text-sm font-semibold disabled:opacity-60 transition-colors cursor-pointer ${
                      isAbundant
                        ? 'bg-teal-600 hover:bg-teal-700 dark:bg-teal-500 dark:hover:bg-teal-400 dark:text-slate-950'
                        : 'bg-[#0F2A44] hover:bg-[#173A5C] dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950'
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
              <span>One account for Admin &amp; Abundant</span>
            </span>
            <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
              PBKDF2 · Bearer
            </span>
          </div>
        </div>
      </main>
    </div>
  );
};
