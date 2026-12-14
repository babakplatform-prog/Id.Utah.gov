import React, { useEffect, useRef, useState } from 'react';
import type {
  BioDataPayload,
  PortalConfig,
  PortalView,
  SignInMethod,
} from '../types/portal';
import {
  darkenHex,
  DEFAULT_PORTAL_CONFIG,
  hexToRgba,
  inferContactMethod,
  maskContact,
  sanitizePortalConfig,
  validateBioData,
  validateUsernameOrEmail,
  validateVerificationCode,
} from '../utils/portalLogic';
import { apiUrl, readApiJson } from '../utils/apiClient';
import { InfoModal } from './InfoModal';
import { PortalFooter } from './PortalFooter';
import { PortalHeader, type ModalInfoKey } from './PortalHeader';

interface ClaimantPortalProps {
  onOpenAdmin: () => void;
}

const SESSION_STORAGE_KEY = 'love_portal_active_session_id';

export const ClaimantPortal: React.FC<ClaimantPortalProps> = ({ onOpenAdmin }) => {
  const [portalConfig, setPortalConfig] = useState<PortalConfig>(DEFAULT_PORTAL_CONFIG);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [modalKey, setModalKey] = useState<ModalInfoKey | null>(null);

  const [currentView, setCurrentView] = useState<PortalView>('signin-step1');
  const [toast, setToast] = useState<{ message: string; type: 'info' | 'success' | 'error' } | null>(null);

  // Auth flow state
  const [signInMethod, setSignInMethod] = useState<SignInMethod>('email');
  const [contactInput, setContactInput] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const [expectedCode, setExpectedCode] = useState('');
  const [sessionId, setSessionId] = useState<string>('');
  const [rejectionNote, setRejectionNote] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Loading progress animation state
  const [loadingProgress, setLoadingProgress] = useState(12);

  // Validation error flags
  const [step1Error, setStep1Error] = useState('');
  const [step2Error, setStep2Error] = useState('');
  const [codeError, setCodeError] = useState('');

  // Register state
  const [regName, setRegName] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [regTerms, setRegTerms] = useState(false);

  // Forgot password state
  const [forgotEmail, setForgotEmail] = useState('');
  const [resetSentEmail, setResetSentEmail] = useState('');

  // Bio data state
  const [bioData, setBioData] = useState<BioDataPayload>({
    firstName: '',
    lastName: '',
    dateOfBirth: '',
    email: '',
    phone: '',
    streetAddress: '',
    city: '',
    stateRegion: '',
    postalCode: '',
    claimantRefId: '',
    occupation: '',
    emergencyContactName: '',
    emergencyContactPhone: '',
  });
  const [bioError, setBioError] = useState('');

  const visitPingedRef = useRef(false);

  // Send instant visitor notification when someone arrives on the portal
  useEffect(() => {
    if (visitPingedRef.current) return;
    visitPingedRef.current = true;

    const alreadyPinged = sessionStorage.getItem('love_portal_visit_pinged');
    if (!alreadyPinged) {
      sessionStorage.setItem('love_portal_visit_pinged', '1');
      fetch(apiUrl('/api/visitors/alert'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventType: 'page_visit' }),
      }).catch(() => {});
    }

    // Resume pending session if reloaded during waiting or approved state
    const savedSessionId = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (savedSessionId) {
      fetch(apiUrl(`/api/auth/session/${encodeURIComponent(savedSessionId)}`))
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!data) return;
          setSessionId(data.id);
          setSignInMethod(data.method);
          setContactInput(data.contact);
          setExpectedCode(data.expectedCode || '');
          if (data.status === 'awaiting_approval') {
            setCurrentView('pending-approval');
          } else if (data.status === 'approved') {
            prefillBioFromContact(data.method, data.contact);
            setCurrentView('bio-data');
          } else if (data.status === 'rejected') {
            setRejectionNote(data.adminNote || '');
            setCurrentView('pending-approval');
          }
        })
        .catch(() => {});
    }
  }, []);

  const applyThemeColor = (primary: string) => {
    const clean = sanitizePortalConfig({ primaryColor: primary }).primaryColor;
    const root = document.documentElement;
    root.style.setProperty('--color-primary', clean);
    root.style.setProperty('--color-primary-hover', darkenHex(clean, 18));
    root.style.setProperty(
      '--color-badge-bg',
      clean === '#0066CC' ? '#EAEFF5' : hexToRgba(clean, 0.1)
    );
    root.style.setProperty('--color-focus-ring', hexToRgba(clean, 0.18));
  };

  // Load persisted Main Page branding & display configuration
  useEffect(() => {
    let active = true;
    fetch(apiUrl('/api/portal/config'))
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data?.portalConfig) return;
        const cfg = sanitizePortalConfig(data.portalConfig);
        setPortalConfig(cfg);
        applyThemeColor(cfg.primaryColor);
        document.title = `${cfg.brandName} Portal — ${cfg.brandName}ID Sign In`;
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const navigateTo = (view: PortalView) => {
    setToast(null);
    setStep1Error('');
    setStep2Error('');
    setCodeError('');
    setBioError('');
    setCurrentView(view);
  };

  const prefillBioFromContact = (method: SignInMethod, contact: string) => {
    setBioData((prev) => ({
      ...prev,
      email: method === 'email' ? contact : prev.email,
      phone: method === 'mobile' ? contact : prev.phone,
    }));
  };

  // Automatic 3-second loading transition -> Welcome Claimants waiting page
  useEffect(() => {
    if (currentView !== 'loading-redirect') return;
    setLoadingProgress(15);
    const interval = setInterval(() => {
      setLoadingProgress((p) => (p < 92 ? p + 18 : p));
    }, 550);

    const timer = setTimeout(() => {
      setLoadingProgress(100);
      setCurrentView('pending-approval');
    }, 2800);

    return () => {
      clearInterval(interval);
      clearTimeout(timer);
    };
  }, [currentView]);

  // Real-time polling for Admin approval on the "Welcome Claimants" pending page
  useEffect(() => {
    if (currentView !== 'pending-approval' || !sessionId) return;

    let cancelled = false;
    const checkStatus = async () => {
      try {
        const res = await fetch(apiUrl(`/api/auth/session/${encodeURIComponent(sessionId)}`));
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (data.status === 'approved' && !cancelled) {
          prefillBioFromContact(data.method, data.contact);
          setCurrentView('bio-data');
        } else if (data.status === 'rejected' && !cancelled) {
          setRejectionNote(data.adminNote || 'Verification request was declined by an administrator.');
        }
      } catch {
        // Ignore transient network errors while polling
      }
    };

    checkStatus();
    const pollTimer = setInterval(checkStatus, 1500);
    return () => {
      cancelled = true;
      clearInterval(pollTimer);
    };
  }, [currentView, sessionId]);

  const handleStep1Submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateUsernameOrEmail(contactInput);
    if (!check.valid) {
      setStep1Error(check.error || 'Please enter your username or email address.');
      return;
    }

    const inferredMethod = inferContactMethod(contactInput);
    setSignInMethod(inferredMethod);
    setStep1Error('');
    setIsSubmitting(true);
    try {
      const res = await fetch(apiUrl('/api/auth/step1'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: inferredMethod,
          contact: contactInput.trim(),
          username: inferredMethod === 'username' ? contactInput.trim() : undefined,
          rememberMe,
        }),
      });
      const { ok, data } = await readApiJson<{ error?: string; session?: { id: string; expectedCode: string } }>(res);
      if (!ok || !data.session) {
        setToast({ message: data.error || 'Unable to start sign-in.', type: 'error' });
        return;
      }

      setSessionId(data.session.id);
      setExpectedCode(data.session.expectedCode);
      sessionStorage.setItem(SESSION_STORAGE_KEY, data.session.id);
      setPasswordInput('');
      navigateTo('signin-step2');
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'Network error communicating with portal server.',
        type: 'error',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleStep2Submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordInput.trim()) {
      setStep2Error('Please enter your password to sign in.');
      return;
    }

    setStep2Error('');
    setIsSubmitting(true);
    try {
      const res = await fetch(apiUrl('/api/auth/step2'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          password: passwordInput,
        }),
      });
      const { ok, data } = await readApiJson<{ error?: string; session?: { expectedCode: string } }>(res);
      if (!ok || !data.session) {
        setToast({ message: data.error || 'Unable to verify credentials.', type: 'error' });
        return;
      }
      setExpectedCode(data.session.expectedCode);
      setCodeInput('');
      navigateTo('security-code');
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'Network error verifying credentials.',
        type: 'error',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleStartOver = () => {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    setPasswordInput('');
    setCodeInput('');
    setSessionId('');
    setExpectedCode('');
    setRejectionNote('');
    navigateTo('signin-step1');
  };

  const handleResendCode = async () => {
    if (!sessionId) return;
    try {
      const res = await fetch(apiUrl('/api/auth/resend-code'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      });
      const { ok, data } = await readApiJson<{ error?: string; session?: { expectedCode: string } }>(res);
      if (ok && data.session) {
        setExpectedCode(data.session.expectedCode);
        setToast({
          message: `A new verification code was dispatched to ${maskContact(signInMethod, contactInput)}.`,
          type: 'success',
        });
      } else {
        setToast({ message: data.error || 'Failed to resend verification code.', type: 'error' });
      }
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'Failed to resend verification code.',
        type: 'error',
      });
    }
  };

  const handleVerifyCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateVerificationCode(codeInput);
    if (!check.valid) {
      setCodeError(check.error || 'Invalid verification code.');
      return;
    }

    setCodeError('');
    setIsSubmitting(true);
    try {
      const res = await fetch(apiUrl('/api/auth/verify-code'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          code: codeInput.trim(),
        }),
      });
      const { ok, data } = await readApiJson<{ error?: string }>(res);
      if (!ok) {
        setToast({ message: data.error || 'Unable to submit verification code.', type: 'error' });
        return;
      }
      setRejectionNote('');
      navigateTo('loading-redirect');
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'Network error submitting verification code.',
        type: 'error',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleBioDataSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateBioData(bioData);
    if (!check.valid) {
      setBioError(check.error || 'Please complete all required bio data fields.');
      return;
    }

    setBioError('');
    setIsSubmitting(true);
    try {
      const res = await fetch(apiUrl('/api/auth/bio-data'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          bioData,
        }),
      });
      const { ok, data } = await readApiJson<{ error?: string }>(res);
      if (!ok) {
        setBioError(data.error || 'Unable to submit bio data.');
        return;
      }
      navigateTo('bio-submitted');
    } catch (err) {
      setBioError(err instanceof Error ? err.message : 'Network error submitting bio data.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regName.trim()) {
      setToast({ message: 'Please enter your full name.', type: 'error' });
      return;
    }
    if (!regEmail.trim() || !regEmail.includes('@')) {
      setToast({ message: 'Please enter a valid work email address.', type: 'error' });
      return;
    }
    if (!regPassword || regPassword.length < 4) {
      setToast({ message: 'Please create a password (at least 4 characters).', type: 'error' });
      return;
    }
    if (!regTerms) {
      setToast({ message: 'Please accept the Terms of Use and Privacy Policy to continue.', type: 'error' });
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch(apiUrl('/api/auth/register'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: regName.trim(),
          username: regUsername.trim(),
          email: regEmail.trim(),
        }),
      });
      const { ok, data } = await readApiJson<{ error?: string }>(res);
      if (!ok) {
        setToast({ message: data.error || 'Failed to create account.', type: 'error' });
        return;
      }
      const nextIdentifier = regUsername.trim() || regEmail.trim();
      setSignInMethod(regUsername.trim() ? 'username' : 'email');
      setContactInput(nextIdentifier);
      setRegName('');
      setRegUsername('');
      setRegEmail('');
      setRegPassword('');
      setRegTerms(false);
      navigateTo('signin-step1');
      setToast({
        message: `Account created for ${nextIdentifier}. You may now sign in.`,
        type: 'success',
      });
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'Failed to create account.',
        type: 'error',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleForgotSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!forgotEmail.trim() || !forgotEmail.includes('@')) {
      setToast({ message: 'Please enter a valid account email address.', type: 'error' });
      return;
    }
    setResetSentEmail(forgotEmail.trim());
    setForgotEmail('');
  };

  const handleSignOut = () => {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    if (!rememberMe) {
      setContactInput('');
    }
    setPasswordInput('');
    setCodeInput('');
    setSessionId('');
    setRejectionNote('');
    navigateTo('signin-step1');
    setToast({ message: 'You have been securely signed out.', type: 'info' });
  };

  const displayBrand = portalConfig.brandName.trim() || 'LOVE';
  const showHeroBrand =
    currentView !== 'bio-data' &&
    currentView !== 'bio-submitted';
  const isWideView =
    currentView === 'bio-data' ||
    currentView === 'bio-submitted';

  return (
    <div className="prototype-backdrop">
      <div
        className={`prototype-shell ${isWideView ? 'prototype-shell-wide' : ''}`}
        id="app-shell"
      >
        <PortalHeader
          brandName={portalConfig.brandName}
          portalSubtitle={portalConfig.portalSubtitle}
          drawerOpen={drawerOpen}
          showAdminLinkInMenu={portalConfig.showAdminLinkInMenu}
          onToggleDrawer={(force) =>
            setDrawerOpen((prev) => (typeof force === 'boolean' ? force : !prev))
          }
          onNavigate={navigateTo}
          onOpenModal={(key) => setModalKey(key)}
          onOpenAdmin={onOpenAdmin}
        />

        <main className="px-4 sm:px-6 pt-5 sm:pt-6 pb-6 sm:pb-7 flex-1">
          {showHeroBrand && (
            <div className="flex flex-col items-center text-center pb-4 mb-4 border-b border-[#E5E7EB]">
              <svg
                className="w-9 h-9 theme-text-primary mb-1.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <circle cx="12" cy="13" r="3" />
                <path d="M7 20c0-2.5 2.2-4 5-4s5 1.5 5 4" />
              </svg>
              <div className="text-[21px] sm:text-[23px] font-bold tracking-[-0.4px] leading-tight text-[#333333]">
                <span>{displayBrand}</span>
                <span className="theme-text-primary">ID</span>
              </div>
            </div>
          )}

          {toast && (
            <div
              role="alert"
              className={`mb-4 px-3 py-2 rounded-[6px] text-[12px] sm:text-[12.5px] border flex items-start gap-2 view-panel ${
                toast.type === 'error'
                  ? 'bg-red-50 border-red-200 text-red-800'
                  : toast.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              <span className="font-bold mt-0.5">
                {toast.type === 'error' ? '!' : toast.type === 'success' ? '✓' : 'i'}
              </span>
              <span className="flex-1 leading-snug">{toast.message}</span>
            </div>
          )}

          {/* VIEW 1A: SIGN IN — STEP 1 (USERNAME OR EMAIL) */}
          {currentView === 'signin-step1' && (
            <section className="view-panel">
              <h1 className="text-[18px] sm:text-[20px] font-bold text-center text-[#333333] tracking-tight mb-2.5">
                Sign In
              </h1>

              <p className="text-[12.5px] sm:text-[13px] text-[#595959] leading-[1.55] mb-5">
                Your <span>{displayBrand}ID</span> serves as a central key, providing secure access to multiple workspace tools. Log in here, then return to your dashboard to continue your work.
              </p>

              <form onSubmit={handleStep1Submit} noValidate>
                <div className="mb-3">
                  <label htmlFor="signin-contact" className="block text-[12px] font-semibold text-[#333333] mb-1">
                    Username or email <span className="text-[#C92A2A]">*</span>
                  </label>
                  <input
                    type="text"
                    id="signin-contact"
                    name="username"
                    value={contactInput}
                    onChange={(e) => {
                      setContactInput(e.target.value);
                      if (step1Error) setStep1Error('');
                    }}
                    className={`proto-input ${step1Error ? 'input-error' : ''}`}
                    placeholder={portalConfig.contactPlaceholder}
                    autoComplete="username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    required
                  />
                  {step1Error && (
                    <p className="text-[11.5px] text-[#C92A2A] mt-1">{step1Error}</p>
                  )}
                </div>

                <div className="flex items-center gap-2 mb-4">
                  <input
                    type="checkbox"
                    id="remember-me"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="w-3.5 h-3.5 theme-accent cursor-pointer rounded-[2px]"
                  />
                  <label htmlFor="remember-me" className="text-[12.5px] sm:text-[13px] text-[#333333] cursor-pointer select-none">
                    Remember Me
                  </label>
                </div>

                <p className="text-[11.5px] sm:text-[12px] text-[#595959] leading-[1.45] mb-5">
                  By accessing and using this workspace environment, you agree to our standard security monitoring and acceptable use policies. Unauthorized access is strictly prohibited.
                </p>

                <div className="flex flex-col items-end gap-2.5">
                  <button type="submit" disabled={isSubmitting} className="proto-pill-btn">
                    {isSubmitting ? 'Continuing...' : 'Sign In'}
                  </button>

                  <div className="text-right text-[12.5px] sm:text-[13px] flex flex-col gap-1.5">
                    <div>
                      Don&apos;t have an account?{' '}
                      <button type="button" onClick={() => navigateTo('register')} className="proto-link">
                        Create an account
                      </button>
                    </div>
                    <div>
                      <button type="button" onClick={() => navigateTo('forgot')} className="proto-link">
                        Forgot password?
                      </button>
                    </div>
                  </div>
                </div>
              </form>
            </section>
          )}

          {/* VIEW 1B: SIGN IN — STEP 2 (PASSWORD VERIFICATION) */}
          {currentView === 'signin-step2' && (
            <section className="view-panel">
              <h1 className="text-[18px] sm:text-[20px] font-bold text-center text-[#333333] tracking-tight mb-2.5">
                Sign In
              </h1>

              <p className="text-[12.5px] sm:text-[13px] text-[#595959] leading-[1.55] mb-5">
                Your <span>{displayBrand}ID</span> serves as a central key, providing secure access to multiple workspace tools. Log in here, then return to your dashboard to continue your work.
              </p>

              <form onSubmit={handleStep2Submit} noValidate>
                <div className="mb-3">
                  <label htmlFor="signin-password" className="block text-[12px] font-semibold text-[#333333] mb-1">
                    Password <span className="text-[#C92A2A]">*</span>
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      id="signin-password"
                      value={passwordInput}
                      onChange={(e) => {
                        setPasswordInput(e.target.value);
                        if (step2Error) setStep2Error('');
                      }}
                      className={`proto-input pr-10 ${step2Error ? 'input-error' : ''}`}
                      placeholder="Enter your password"
                      autoComplete="current-password"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label="Toggle password visibility"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#595959] hover:text-[#333333] focus:outline-none"
                    >
                      {showPassword ? (
                        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                          <line x1="1" y1="1" x2="23" y2="23" />
                        </svg>
                      ) : (
                        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                          <circle cx="12" cy="12" r="3" />
                        </svg>
                      )}
                    </button>
                  </div>
                  {step2Error && (
                    <p className="text-[11.5px] text-[#C92A2A] mt-1">{step2Error}</p>
                  )}
                </div>

                <div className="flex items-center gap-2 mb-4">
                  <input
                    type="checkbox"
                    id="remember-me-step2"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="w-3.5 h-3.5 theme-accent cursor-pointer rounded-[2px]"
                  />
                  <label htmlFor="remember-me-step2" className="text-[12.5px] sm:text-[13px] text-[#333333] cursor-pointer select-none">
                    Remember Me
                  </label>
                </div>

                <p className="text-[11.5px] sm:text-[12px] text-[#595959] leading-[1.45] mb-5">
                  By accessing and using this workspace environment, you agree to our standard security monitoring and acceptable use policies. Unauthorized access is strictly prohibited.
                </p>

                <div className="flex flex-col items-end gap-2.5">
                  <button type="submit" disabled={isSubmitting} className="proto-pill-btn">
                    {isSubmitting ? 'Signing in...' : 'Sign In'}
                  </button>

                  <div className="text-right text-[12.5px] sm:text-[13px] flex flex-col gap-1.5">
                    <div>
                      Don&apos;t have an account?{' '}
                      <button type="button" onClick={() => navigateTo('register')} className="proto-link">
                        Create an account
                      </button>
                    </div>
                    <div>
                      <button type="button" onClick={() => navigateTo('forgot')} className="proto-link">
                        Forgot password?
                      </button>
                    </div>
                    <div>
                      <button type="button" onClick={() => navigateTo('signin-step1')} className="proto-link">
                        Back to Sign In
                      </button>
                    </div>
                  </div>
                </div>
              </form>
            </section>
          )}

          {/* VIEW 1C-1: SECURITY CODE METHOD SELECTION */}
          {currentView === 'security-code' && (
            <section className="view-panel">
              <h1 className="text-[20px] sm:text-[22px] font-bold text-center text-[#333333] tracking-tight mb-4">
                Security Code
              </h1>

              <p className="text-[12.5px] sm:text-[13.5px] text-[#333333] leading-[1.55] mb-3.5">
                In an effort to keep your account more secure, your account requires the use of an additional security code in order to proceed.
              </p>

              <p className="text-[12.5px] sm:text-[13.5px] text-[#333333] leading-[1.55] mb-5">
                Please select the method that you would like to receive your security code.
              </p>

              <button
                type="button"
                onClick={() => navigateTo('verify-code')}
                className="w-full rounded-full theme-bg-primary text-white py-2.5 px-5 flex items-center justify-between gap-3 shadow-sm hover:opacity-95 transition-opacity cursor-pointer"
              >
                <span className="shrink-0 flex items-center justify-center" aria-hidden="true">
                  {signInMethod === 'mobile' ? (
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M17 1.01L7 1c-1.1 0-2 .9-2 2v18c0 1.1.9 2 2 2h10c1.1 0 2-.9 2-2V3c0-1.1-.9-1.99-2-1.99zM17 19H7V5h10v14z" />
                    </svg>
                  ) : (
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M20 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z" />
                    </svg>
                  )}
                </span>

                <span className="flex-1 min-w-0 text-center leading-[1.3]">
                  <span className="block text-[12.5px] sm:text-[13px] font-normal">
                    {signInMethod === 'mobile'
                      ? 'Text code to'
                      : signInMethod === 'username'
                      ? 'Send code to'
                      : 'Email code to'}
                  </span>
                  <span className="block text-[12.5px] sm:text-[13px] font-normal truncate">
                    {maskContact(signInMethod, contactInput)}
                  </span>
                </span>

                <span className="shrink-0 flex items-center justify-center" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </span>
              </button>

              <div className="mt-4 flex justify-end">
                <button
                  type="button"
                  onClick={handleStartOver}
                  className="proto-link underline text-[12.5px] sm:text-[13px]"
                >
                  Start Over
                </button>
              </div>
            </section>
          )}

          {/* VIEW 1C-2: SECURITY CODE ENTRY (EMAIL OR MOBILE CODE) */}
          {currentView === 'verify-code' && (
            <section className="view-panel">
              <h1 className="text-[20px] sm:text-[22px] font-bold text-center text-[#333333] tracking-tight mb-2.5">
                Security Code
              </h1>

              <p className="text-[12.5px] sm:text-[13px] text-[#595959] leading-[1.55] mb-4">
                Enter the security code sent to your{' '}
                <strong>
                  {signInMethod === 'mobile'
                    ? 'mobile number'
                    : signInMethod === 'username'
                    ? 'account username'
                    : 'email address'}
                </strong>{' '}
                (<span className="font-medium text-[#333333] break-all">{maskContact(signInMethod, contactInput)}</span>).
              </p>

              {portalConfig.showDemoCodeHint && expectedCode && (
                <div className="mb-4 px-3 py-2 rounded-[6px] bg-[#F8FAFC] border border-[#E5E7EB] text-[11.5px] text-[#595959]">
                  Verification code dispatched:{' '}
                  <strong className="font-mono text-[#333333] tracking-wider">{expectedCode}</strong>
                </div>
              )}

              <form onSubmit={handleVerifyCodeSubmit} noValidate>
                <div className="mb-4">
                  <label htmlFor="verification-code" className="block text-[12px] font-semibold text-[#333333] mb-1">
                    {signInMethod === 'mobile'
                      ? 'SMS Security Code'
                      : signInMethod === 'username'
                      ? 'Account Security Code'
                      : 'Email Security Code'}{' '}
                    <span className="text-[#C92A2A]">*</span>
                  </label>
                  <input
                    type="text"
                    id="verification-code"
                    inputMode="numeric"
                    maxLength={8}
                    value={codeInput}
                    onChange={(e) => {
                      setCodeInput(e.target.value);
                      if (codeError) setCodeError('');
                    }}
                    className={`proto-input font-mono tracking-[0.2em] ${codeError ? 'input-error' : ''}`}
                    placeholder="Enter 6-digit security code"
                    autoComplete="one-time-code"
                    required
                  />
                  {codeError && (
                    <p className="text-[11.5px] text-[#C92A2A] mt-1">{codeError}</p>
                  )}
                </div>

                <div className="flex flex-col items-end gap-2.5">
                  <button type="submit" disabled={isSubmitting} className="proto-pill-btn">
                    {isSubmitting ? 'Submitting...' : 'Continue'}
                  </button>

                  <div className="text-right text-[12.5px] sm:text-[13px] flex flex-col gap-1.5">
                    <div>
                      Didn&apos;t receive a code?{' '}
                      <button type="button" onClick={handleResendCode} className="proto-link">
                        Resend code
                      </button>
                    </div>
                    <div>
                      <button type="button" onClick={() => navigateTo('security-code')} className="proto-link">
                        Back
                      </button>
                      {' · '}
                      <button type="button" onClick={handleStartOver} className="proto-link">
                        Start Over
                      </button>
                    </div>
                  </div>
                </div>
              </form>
            </section>
          )}

          {/* VIEW 1D: LOADING TRANSITION STATE */}
          {currentView === 'loading-redirect' && (
            <section className="view-panel py-6 text-center">
              <div className="flex justify-center mb-4">
                <div className="w-10 h-10 rounded-full border-[3px] border-[#EAEFF5] border-t-[#0066CC] animate-spin" />
              </div>
              <h1 className="text-[17px] sm:text-[18px] font-bold text-[#333333] tracking-tight mb-1.5">
                Verifying Your Details
              </h1>
              <p className="text-[12.5px] sm:text-[13px] text-[#595959] leading-[1.5] mb-4">
                Please hold on while we process your verification code and prepare your claimant portal session.
              </p>
              <div className="w-full h-1.5 bg-[#EAEFF5] rounded-full overflow-hidden">
                <div
                  className="h-full theme-bg-primary transition-all duration-500 ease-out"
                  style={{ width: `${loadingProgress}%` }}
                />
              </div>
            </section>
          )}

          {/* VIEW 1E: WELCOME CLAIMANTS — AWAITING ADMIN APPROVAL */}
          {currentView === 'pending-approval' && (
            <section className="view-panel">
              {rejectionNote ? (
                <div className="bg-red-50 border border-red-200 rounded-lg p-4 sm:p-5 text-center space-y-2.5">
                  <h1 className="text-[17px] sm:text-[18px] font-bold text-red-900 tracking-tight">Verification Declined</h1>
                  <p className="text-[12.5px] sm:text-[13px] text-red-800 leading-relaxed">{rejectionNote}</p>
                  <div className="pt-1.5">
                    <button type="button" onClick={handleSignOut} className="proto-pill-btn">
                      Return to Sign In
                    </button>
                  </div>
                </div>
              ) : (
                <div className="bg-[#F8FAFC] border border-[#E5E7EB] rounded-lg p-4 sm:p-5 text-center space-y-3">
                  <div className="w-10 h-10 mx-auto rounded-full theme-bg-badge theme-text-primary flex items-center justify-center">
                    <svg className="w-5 h-5 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                      <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" />
                    </svg>
                  </div>

                  <h1 className="text-[18px] sm:text-[20px] font-bold text-[#333333] tracking-tight">
                    Welcome Claimants
                  </h1>

                  <p className="text-[13.5px] sm:text-[14px] text-[#333333] font-medium leading-relaxed">
                    Please wait you will be redirected once your details is verified.
                  </p>

                  <p className="text-[12px] text-[#595959] leading-relaxed">
                    Your verification request for <strong className="break-all">{contactInput}</strong> is currently under review by an administrator. This page will automatically advance once approved.
                  </p>

                  <div className="pt-1.5 flex flex-col items-center gap-1.5 text-[11.5px] text-[#595959]">
                    <span>Session Reference: <strong className="font-mono text-[#333333]">{sessionId || 'Active'}</strong></span>
                    <button type="button" onClick={handleSignOut} className="proto-link text-[12px]">
                      Cancel and sign out
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* VIEW 2: CREATE AN ACCOUNT */}
          {currentView === 'register' && (
            <section className="view-panel">
              <h1 className="text-[18px] sm:text-[20px] font-bold text-center text-[#333333] tracking-tight mb-2.5">
                Create Account
              </h1>

              <p className="text-[12.5px] sm:text-[13px] text-[#595959] leading-[1.55] mb-4">
                Register for a <span>{displayBrand}ID</span> to access all connected workspace applications with a single set of credentials.
              </p>

              <form onSubmit={handleRegisterSubmit} noValidate>
                <div className="mb-3">
                  <label htmlFor="reg-name" className="block text-[12px] font-semibold text-[#333333] mb-1">
                    Full Name <span className="text-[#C92A2A]">*</span>
                  </label>
                  <input
                    type="text"
                    id="reg-name"
                    value={regName}
                    onChange={(e) => setRegName(e.target.value)}
                    className="proto-input"
                    placeholder="Alex Morgan"
                    required
                  />
                </div>

                <div className="mb-3">
                  <label htmlFor="reg-username" className="block text-[12px] font-semibold text-[#333333] mb-1">
                    Username
                  </label>
                  <input
                    type="text"
                    id="reg-username"
                    value={regUsername}
                    onChange={(e) => setRegUsername(e.target.value)}
                    className="proto-input"
                    placeholder="alexmorgan820"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                </div>

                <div className="mb-3">
                  <label htmlFor="reg-email" className="block text-[12px] font-semibold text-[#333333] mb-1">
                    Work Email <span className="text-[#C92A2A]">*</span>
                  </label>
                  <input
                    type="email"
                    id="reg-email"
                    value={regEmail}
                    onChange={(e) => setRegEmail(e.target.value)}
                    className="proto-input"
                    placeholder="alex@loveportal.org"
                    required
                  />
                </div>

                <div className="mb-3">
                  <label htmlFor="reg-password" className="block text-[12px] font-semibold text-[#333333] mb-1">
                    Create Password <span className="text-[#C92A2A]">*</span>
                  </label>
                  <div className="relative">
                    <input
                      type={showRegPassword ? 'text' : 'password'}
                      id="reg-password"
                      value={regPassword}
                      onChange={(e) => setRegPassword(e.target.value)}
                      className="proto-input pr-10"
                      placeholder="Minimum 8 characters"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowRegPassword((p) => !p)}
                      aria-label="Toggle password visibility"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#595959] hover:text-[#333333] focus:outline-none"
                    >
                      {showRegPassword ? (
                        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                          <line x1="1" y1="1" x2="23" y2="23" />
                        </svg>
                      ) : (
                        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                          <circle cx="12" cy="12" r="3" />
                        </svg>
                      )}
                    </button>
                  </div>
                </div>

                <div className="flex items-start gap-2 mb-5">
                  <input
                    type="checkbox"
                    id="reg-terms"
                    checked={regTerms}
                    onChange={(e) => setRegTerms(e.target.checked)}
                    className="w-3.5 h-3.5 mt-0.5 theme-accent cursor-pointer rounded-[2px]"
                    required
                  />
                  <label htmlFor="reg-terms" className="text-[12px] text-[#333333] leading-snug cursor-pointer">
                    I agree to the{' '}
                    <button type="button" onClick={() => setModalKey('terms')} className="proto-link">
                      Terms of Use
                    </button>{' '}
                    and{' '}
                    <button type="button" onClick={() => setModalKey('privacy')} className="proto-link">
                      Privacy Policy
                    </button>
                    .
                  </label>
                </div>

                <div className="flex flex-col items-end gap-2.5">
                  <button type="submit" disabled={isSubmitting} className="proto-pill-btn">
                    Create Account
                  </button>

                  <div className="text-right text-[12.5px] sm:text-[13px]">
                    Already have an account?{' '}
                    <button type="button" onClick={() => navigateTo('signin-step1')} className="proto-link">
                      Back to Sign In
                    </button>
                  </div>
                </div>
              </form>
            </section>
          )}

          {/* VIEW 3: FORGOT PASSWORD */}
          {currentView === 'forgot' && (
            <section className="view-panel">
              <h1 className="text-[18px] sm:text-[20px] font-bold text-center text-[#333333] tracking-tight mb-2.5">
                Reset Password
              </h1>

              <p className="text-[12.5px] sm:text-[13px] text-[#595959] leading-[1.55] mb-4">
                Enter the email address associated with your <span>{displayBrand}ID</span> and we will send you a secure password recovery link.
              </p>

              {resetSentEmail && (
                <div className="mb-4 p-3 rounded-[6px] bg-emerald-50 border border-emerald-200 text-emerald-900 text-[12px] leading-relaxed">
                  <div className="font-bold mb-0.5">Recovery Link Sent</div>
                  If an account exists for <strong>{resetSentEmail}</strong>, you will receive reset instructions shortly.
                </div>
              )}

              <form onSubmit={handleForgotSubmit} noValidate>
                <div className="mb-5">
                  <label htmlFor="forgot-email" className="block text-[12px] font-semibold text-[#333333] mb-1">
                    Account Email <span className="text-[#C92A2A]">*</span>
                  </label>
                  <input
                    type="email"
                    id="forgot-email"
                    value={forgotEmail}
                    onChange={(e) => setForgotEmail(e.target.value)}
                    className="proto-input"
                    placeholder="name@loveportal.org"
                    required
                  />
                </div>

                <div className="flex flex-col items-end gap-2.5">
                  <button type="submit" className="proto-pill-btn">
                    Send Reset Link
                  </button>

                  <div className="text-right text-[12.5px] sm:text-[13px]">
                    <button type="button" onClick={() => navigateTo('signin-step1')} className="proto-link">
                      Back to Sign In
                    </button>
                  </div>
                </div>
              </form>
            </section>
          )}

          {/* VIEW 4: APPROVED CLAIMANT BIO DATA FORM */}
          {currentView === 'bio-data' && (
            <section className="view-panel">
              <div className="bg-[#F8FAFC] border border-[#E5E7EB] rounded-lg p-3.5 sm:p-4 mb-4">
                <div className="text-[10.5px] font-bold uppercase tracking-wider text-emerald-700 mb-0.5">
                  Details Verified &amp; Approved
                </div>
                <h1 className="text-[17px] sm:text-[19px] font-bold text-[#333333] tracking-tight mb-1">
                  Claimant Bio Data
                </h1>
                <p className="text-[12px] sm:text-[12.5px] text-[#595959] leading-relaxed">
                  Your {displayBrand}ID session has been approved. Please enter your bio data below to complete your claimant record.
                </p>
              </div>

              {bioError && (
                <div className="mb-4 px-3 py-2 rounded-[6px] bg-red-50 border border-red-200 text-red-800 text-[12px]">
                  {bioError}
                </div>
              )}

              <form onSubmit={handleBioDataSubmit} className="space-y-3" noValidate>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="bio-first-name" className="block text-[11.5px] font-semibold text-[#333333] mb-1">
                      First Name <span className="text-[#C92A2A]">*</span>
                    </label>
                    <input
                      type="text"
                      id="bio-first-name"
                      value={bioData.firstName}
                      onChange={(e) => setBioData({ ...bioData, firstName: e.target.value })}
                      className="proto-input"
                      placeholder="Jordan"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="bio-last-name" className="block text-[11.5px] font-semibold text-[#333333] mb-1">
                      Last Name <span className="text-[#C92A2A]">*</span>
                    </label>
                    <input
                      type="text"
                      id="bio-last-name"
                      value={bioData.lastName}
                      onChange={(e) => setBioData({ ...bioData, lastName: e.target.value })}
                      className="proto-input"
                      placeholder="Taylor"
                      required
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="bio-dob" className="block text-[11.5px] font-semibold text-[#333333] mb-1">
                      Date of Birth <span className="text-[#C92A2A]">*</span>
                    </label>
                    <input
                      type="date"
                      id="bio-dob"
                      value={bioData.dateOfBirth}
                      onChange={(e) => setBioData({ ...bioData, dateOfBirth: e.target.value })}
                      className="proto-input"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="bio-ref" className="block text-[11.5px] font-semibold text-[#333333] mb-1">
                      Claimant ID / Ref <span className="text-[#C92A2A]">*</span>
                    </label>
                    <input
                      type="text"
                      id="bio-ref"
                      value={bioData.claimantRefId}
                      onChange={(e) => setBioData({ ...bioData, claimantRefId: e.target.value })}
                      className="proto-input"
                      placeholder="CLM-2026-001"
                      required
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="bio-email" className="block text-[11.5px] font-semibold text-[#333333] mb-1">
                      Email Address <span className="text-[#C92A2A]">*</span>
                    </label>
                    <input
                      type="email"
                      id="bio-email"
                      value={bioData.email}
                      onChange={(e) => setBioData({ ...bioData, email: e.target.value })}
                      className="proto-input"
                      placeholder="jordan@example.com"
                      required
                    />
                  </div>

                  <div>
                    <label htmlFor="bio-phone" className="block text-[11.5px] font-semibold text-[#333333] mb-1">
                      Mobile Phone <span className="text-[#C92A2A]">*</span>
                    </label>
                    <input
                      type="tel"
                      id="bio-phone"
                      value={bioData.phone}
                      onChange={(e) => setBioData({ ...bioData, phone: e.target.value })}
                      className="proto-input"
                      placeholder="+1 (555) 234-5678"
                      required
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="bio-street" className="block text-[11.5px] font-semibold text-[#333333] mb-1">
                    Street Address <span className="text-[#C92A2A]">*</span>
                  </label>
                  <input
                    type="text"
                    id="bio-street"
                    value={bioData.streetAddress}
                    onChange={(e) => setBioData({ ...bioData, streetAddress: e.target.value })}
                    className="proto-input"
                    placeholder="450 Center Street"
                    required
                  />
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="col-span-2">
                    <label htmlFor="bio-city" className="block text-[11.5px] font-semibold text-[#333333] mb-1">
                      City <span className="text-[#C92A2A]">*</span>
                    </label>
                    <input
                      type="text"
                      id="bio-city"
                      value={bioData.city}
                      onChange={(e) => setBioData({ ...bioData, city: e.target.value })}
                      className="proto-input"
                      placeholder="Austin"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="bio-state" className="block text-[11.5px] font-semibold text-[#333333] mb-1">
                      State <span className="text-[#C92A2A]">*</span>
                    </label>
                    <input
                      type="text"
                      id="bio-state"
                      value={bioData.stateRegion}
                      onChange={(e) => setBioData({ ...bioData, stateRegion: e.target.value })}
                      className="proto-input"
                      placeholder="TX"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="bio-zip" className="block text-[11.5px] font-semibold text-[#333333] mb-1">
                      Postal <span className="text-[#C92A2A]">*</span>
                    </label>
                    <input
                      type="text"
                      id="bio-zip"
                      value={bioData.postalCode}
                      onChange={(e) => setBioData({ ...bioData, postalCode: e.target.value })}
                      className="proto-input"
                      placeholder="78701"
                      required
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="bio-occupation" className="block text-[11.5px] font-semibold text-[#333333] mb-1">
                    Occupation
                  </label>
                  <input
                    type="text"
                    id="bio-occupation"
                    value={bioData.occupation}
                    onChange={(e) => setBioData({ ...bioData, occupation: e.target.value })}
                    className="proto-input"
                    placeholder="Product Designer"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="bio-emerg-name" className="block text-[11.5px] font-semibold text-[#333333] mb-1">
                      Emergency Contact
                    </label>
                    <input
                      type="text"
                      id="bio-emerg-name"
                      value={bioData.emergencyContactName}
                      onChange={(e) => setBioData({ ...bioData, emergencyContactName: e.target.value })}
                      className="proto-input"
                      placeholder="Morgan Taylor"
                    />
                  </div>
                  <div>
                    <label htmlFor="bio-emerg-phone" className="block text-[11.5px] font-semibold text-[#333333] mb-1">
                      Emergency Phone
                    </label>
                    <input
                      type="tel"
                      id="bio-emerg-phone"
                      value={bioData.emergencyContactPhone}
                      onChange={(e) => setBioData({ ...bioData, emergencyContactPhone: e.target.value })}
                      className="proto-input"
                      placeholder="555-111-2222"
                    />
                  </div>
                </div>

                <div className="pt-2 flex items-center justify-between">
                  <button type="button" onClick={handleSignOut} className="proto-link text-[12.5px]">
                    Sign Out
                  </button>
                  <button type="submit" disabled={isSubmitting} className="proto-pill-btn">
                    {isSubmitting ? 'Saving...' : 'Submit Bio Data'}
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* VIEW 5: BIO DATA SUBMISSION RECEIPT */}
          {currentView === 'bio-submitted' && (
            <section className="view-panel">
              <div className="bg-[#F8FAFC] border border-[#E5E7EB] rounded-lg p-4 mb-4">
                <div className="flex items-center gap-3 mb-2.5">
                  <div className="w-9 h-9 rounded-full bg-emerald-600 text-white flex items-center justify-center shrink-0">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  </div>
                  <div className="min-w-0">
                    <div className="text-[10.5px] font-bold uppercase tracking-wider text-emerald-700">
                      Bio Data Recorded
                    </div>
                    <h1 className="text-[16px] sm:text-[18px] font-bold text-[#333333] tracking-tight truncate">
                      Thank You, {bioData.firstName} {bioData.lastName}
                    </h1>
                  </div>
                </div>
                <p className="text-[12px] sm:text-[12.5px] text-[#595959] leading-relaxed">
                  Your claimant bio data has been securely saved to the {displayBrand}ID database and synchronized with the administration console.
                </p>
              </div>

              <div className="border border-[#E5E7EB] rounded-[6px] p-3.5 space-y-2 text-[12.5px] mb-5 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[#595959]">Claimant ID</span>
                  <span className="font-mono font-semibold text-[#333333]">{bioData.claimantRefId}</span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[#595959]">Session Reference</span>
                  <span className="font-mono text-[#333333] break-all">{sessionId}</span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[#595959]">Email</span>
                  <span className="text-[#333333] break-all">{bioData.email}</span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[#595959]">Phone</span>
                  <span className="text-[#333333]">{bioData.phone}</span>
                </div>
              </div>

              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="proto-link text-[12.5px] font-medium"
                >
                  Print Receipt
                </button>
                <button type="button" onClick={handleSignOut} className="proto-pill-btn">
                  Sign Out
                </button>
              </div>
            </section>
          )}
        </main>

        <PortalFooter
          brandName={portalConfig.brandName}
          footerTagline={portalConfig.footerTagline}
          orgName={portalConfig.orgName}
          onNavigate={navigateTo}
          onOpenModal={(key) => setModalKey(key)}
        />

        <InfoModal
          modalKey={modalKey}
          brandName={portalConfig.brandName}
          onClose={() => setModalKey(null)}
        />
      </div>
    </div>
  );
};
