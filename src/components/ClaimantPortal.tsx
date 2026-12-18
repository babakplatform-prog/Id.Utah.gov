import React, { useEffect, useRef, useState } from 'react';
import type {
  BioDataPayload,
  IdpView,
  MemberProfile,
  MfaChannel,
  PortalConfig,
  SpView,
} from '../types/portal';
import {
  darkenHex,
  DEFAULT_PORTAL_CONFIG,
  hexToRgba,
  inferContactMethod,
  sanitizePortalConfig,
  validateUsernameOrEmail,
} from '../utils/portalLogic';
import {
  createBlankBioData,
  createInitialMemberProfile,
  maskChannelEmail,
  maskChannelPhone,
  registerMemberProfile,
  resolveMemberProfile,
} from '../utils/demoDirectory';
import { apiUrl, readApiJson } from '../utils/apiClient';
import { InfoModal, type ModalInfoKey } from './InfoModal';
import { PortalFooter } from './PortalFooter';
import { PortalHeader } from './PortalHeader';
import { ServiceProviderShell } from './ServiceProviderShell';

interface ClaimantPortalProps {
  onOpenAdmin: () => void;
}

const ACTIVE_SESSION_KEY = 'love_portal_active_session_id';

export const ClaimantPortal: React.FC<ClaimantPortalProps> = ({ onOpenAdmin }) => {
  const [portalConfig, setPortalConfig] = useState<PortalConfig>(DEFAULT_PORTAL_CONFIG);
  const [menuOpen, setMenuOpen] = useState(false);

  // Shell & view orchestration (IdP <-> Service Provider)
  const [shell, setShell] = useState<'idp' | 'sp'>('idp');
  const [idpView, setIdpView] = useState<IdpView>('step1');
  const [spView, setSpView] = useState<SpView>('verify');

  // Active member & persisted session state
  const [currentUser, setCurrentUser] = useState<MemberProfile>(createInitialMemberProfile);
  const [sessionId, setSessionId] = useState<string>(() => {
    try {
      return sessionStorage.getItem(ACTIVE_SESSION_KEY) || '';
    } catch {
      return '';
    }
  });
  const [mfaChannel, setMfaChannel] = useState<MfaChannel>('email');
  const [ssoAssertionToken, setSsoAssertionToken] = useState('');

  // Form inputs
  const [usernameInput, setUsernameInput] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [mfaCodeInput, setMfaCodeInput] = useState('');

  // Validation & feedback
  const [usernameError, setUsernameError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isVerifyingPin, setIsVerifyingPin] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'info' | 'success' | 'error' } | null>(null);

  // Register & Forgot Password state
  const [regName, setRegName] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [forgotEmail, setForgotEmail] = useState('');

  // Bio Data state (starts blank so claimant enters full details after PIN verification)
  const [bioData, setBioData] = useState<BioDataPayload>(() => createBlankBioData());
  const [isSubmittingBio, setIsSubmittingBio] = useState(false);
  const [bioError, setBioError] = useState('');
  const [pinSubmitError, setPinSubmitError] = useState('');
  const [d1Maintenance, setD1Maintenance] = useState(false);

  // Modals
  const [modalKey, setModalKey] = useState<ModalInfoKey | null>(null);
  const [locationQuery, setLocationQuery] = useState('84101');

  const visitPingedRef = useRef(false);
  const redirectTimerRef = useRef<number | null>(null);

  const saveSessionId = (nextId: string) => {
    setSessionId(nextId);
    try {
      if (nextId) {
        sessionStorage.setItem(ACTIVE_SESSION_KEY, nextId);
      } else {
        sessionStorage.removeItem(ACTIVE_SESSION_KEY);
      }
    } catch {
      // Ignore storage restrictions
    }
  };

  const applyThemeVars = (primary: string, hover?: string, badgeBg?: string) => {
    const clean = sanitizePortalConfig({ primaryColor: primary }).primaryColor;
    const root = document.documentElement;
    root.style.setProperty('--color-primary', clean);
    root.style.setProperty('--color-primary-hover', hover || darkenHex(clean, 18));
    root.style.setProperty(
      '--color-badge-bg',
      badgeBg || (clean === '#0066CC' ? '#EAEFF5' : hexToRgba(clean, 0.1))
    );
    root.style.setProperty('--color-focus-ring', hexToRgba(clean, 0.22));
  };

  // Toggle body.idp-mode class for desktop backdrop parity
  useEffect(() => {
    if (shell === 'idp') {
      document.body.classList.add('idp-mode');
    } else {
      document.body.classList.remove('idp-mode');
    }
    return () => {
      document.body.classList.remove('idp-mode');
    };
  }, [shell]);

  // Initial visitor alert + persisted PortalConfig hydration
  useEffect(() => {
    if (!visitPingedRef.current) {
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
    }

    let active = true;
    fetch(apiUrl('/api/portal/config'))
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        if (data.d1QuotaExceeded) {
          setD1Maintenance(true);
        }
        if (!data.portalConfig) return;
        const cfg = sanitizePortalConfig(data.portalConfig);
        setPortalConfig(cfg);
        applyThemeVars(cfg.primaryColor);
        document.title = `${cfg.brandName.toUpperCase()} | ${cfg.brandName}ID — Sign In`;
      })
      .catch(() => {});

    return () => {
      active = false;
      if (redirectTimerRef.current) {
        window.clearTimeout(redirectTimerRef.current);
      }
    };
  }, []);

  // Global Escape key handling for menu overlay
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const displayBrand = portalConfig.brandName.trim() || 'Utah';
  const domainSlug = displayBrand.toLowerCase().replace(/[^a-z0-9]/g, '') || 'brand';

  const navigateIdp = (view: IdpView) => {
    setToast(null);
    setUsernameError('');
    setPasswordError('');
    setShell('idp');
    setIdpView(view);
  };

  const transitionToServiceProvider = (userOverride?: MemberProfile) => {
    const resolved = userOverride || currentUser;
    const signedIdentifier = usernameInput.trim() || resolved.username || resolved.email;
    setBioData(createBlankBioData(signedIdentifier));
    setBioError('');
    setShell('sp');
    setSpView('verify');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const UNAVAILABLE_MSG = "We're temporarily unable to accept submissions, please try again later.";

  const ensureActiveSession = async (
    fallbackContact?: string
  ): Promise<{ sessionId: string; error?: string; quotaExceeded?: boolean }> => {
    if (sessionId) return { sessionId };
    const contact = (
      fallbackContact ||
      usernameInput.trim() ||
      currentUser.username ||
      currentUser.email ||
      'member@workspace.org'
    ).trim();
    const inferredMethod = inferContactMethod(contact);
    try {
      const res = await fetch(apiUrl('/api/auth/step1'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: inferredMethod,
          contact,
          username: inferredMethod === 'username' ? contact : currentUser.username || '',
          rememberMe,
        }),
      });
      const { ok, data } = await readApiJson<{
        session?: { id: string };
        error?: string;
        d1QuotaExceeded?: boolean;
      }>(res);
      if (res.status === 503 || data.d1QuotaExceeded) {
        setD1Maintenance(true);
      }
      if (res.ok && ok && data.session?.id) {
        saveSessionId(data.session.id);
        return { sessionId: data.session.id };
      }
      return {
        sessionId: '',
        error: data.error || UNAVAILABLE_MSG,
        quotaExceeded: Boolean(data.d1QuotaExceeded || res.status === 503),
      };
    } catch {
      return { sessionId: '', error: UNAVAILABLE_MSG };
    }
  };

  const handleStep1Submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = usernameInput.trim();
    const check = validateUsernameOrEmail(trimmed);
    if (!check.valid) {
      setUsernameError(check.error || 'Please enter your username or email address.');
      return;
    }

    setUsernameError('');
    setToast(null);
    setIsSubmitting(true);

    const resolved = resolveMemberProfile(trimmed);
    const inferredMethod = inferContactMethod(trimmed);

    try {
      const res = await fetch(apiUrl('/api/auth/step1'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: inferredMethod,
          contact: trimmed,
          username: inferredMethod === 'username' ? trimmed : resolved.username,
          rememberMe,
        }),
      });
      const { ok, data } = await readApiJson<{
        session?: { id: string };
        error?: string;
        d1QuotaExceeded?: boolean;
      }>(res);
      if (res.status === 503 || data.d1QuotaExceeded) {
        setD1Maintenance(true);
      }
      if (!res.ok || !ok || !data.session?.id) {
        setToast({
          message: data.error || UNAVAILABLE_MSG,
          type: 'error',
        });
        return;
      }
      saveSessionId(data.session.id);
    } catch {
      setToast({ message: UNAVAILABLE_MSG, type: 'error' });
      return;
    } finally {
      setIsSubmitting(false);
    }

    setCurrentUser(resolved);
    setMfaChannel(inferredMethod === 'mobile' ? 'phone' : 'email');
    setPasswordInput('');
    setShowPassword(false);
    navigateIdp('step2');
  };

  const handleStep2Submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordInput.trim()) {
      setPasswordError('Please enter your password to continue.');
      return;
    }

    setPasswordError('');
    setToast(null);
    setIsSubmitting(true);

    try {
      const sidResult = await ensureActiveSession(usernameInput.trim());
      if (!sidResult.sessionId) {
        setToast({ message: sidResult.error || UNAVAILABLE_MSG, type: 'error' });
        return;
      }
      const res = await fetch(apiUrl('/api/auth/step2'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: sidResult.sessionId,
          password: passwordInput,
        }),
      });
      if (!res.ok) {
        const { data } = await readApiJson<{ error?: string; d1QuotaExceeded?: boolean }>(res);
        if (res.status === 503 || data.d1QuotaExceeded) setD1Maintenance(true);
        setToast({ message: data.error || UNAVAILABLE_MSG, type: 'error' });
        return;
      }
    } catch {
      setToast({ message: UNAVAILABLE_MSG, type: 'error' });
      return;
    } finally {
      setIsSubmitting(false);
    }

    navigateIdp('step3');
  };

  const handleSendMfaCode = async () => {
    setIsSubmitting(true);
    try {
      const destination = mfaChannel === 'phone' ? currentUser.phone : currentUser.email;
      await fetch(apiUrl('/api/visitors/alert'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventType: 'signin_attempt',
          contact: currentUser.username || currentUser.email,
          method: mfaChannel === 'phone' ? 'mobile' : 'email',
          detail: `Security code requested via ${mfaChannel === 'phone' ? 'SMS' : 'Email'} to ${destination}`,
        }),
      }).catch(() => {});
    } finally {
      setMfaCodeInput('');
      setIsSubmitting(false);
      navigateIdp('step4');
    }
  };

  const handleResendMfaCode = async () => {
    const sidResult = await ensureActiveSession();
    if (!sidResult.sessionId) {
      setToast({ message: sidResult.error || UNAVAILABLE_MSG, type: 'error' });
      return;
    }
    try {
      const res = await fetch(apiUrl('/api/auth/resend-code'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sidResult.sessionId }),
      });
      if (!res.ok) {
        const { data } = await readApiJson<{ error?: string; d1QuotaExceeded?: boolean }>(res);
        if (res.status === 503 || data.d1QuotaExceeded) setD1Maintenance(true);
        setToast({ message: data.error || UNAVAILABLE_MSG, type: 'error' });
        return;
      }
    } catch {
      setToast({ message: UNAVAILABLE_MSG, type: 'error' });
      return;
    }

    const destination = mfaChannel === 'phone' ? currentUser.phone : currentUser.email;
    const viaLabel = mfaChannel === 'phone' ? `via SMS to ${destination}` : `to ${destination}`;
    setToast({
      message: `A new 6-digit security code has been sent ${viaLabel}.`,
      type: 'success',
    });
  };

  const handleStep4Submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = mfaCodeInput.trim();
    if (cleanCode.length < 6) {
      setToast({ message: 'Please enter the 6-digit security code.', type: 'error' });
      return;
    }

    setToast(null);
    setIsSubmitting(true);
    try {
      const sidResult = await ensureActiveSession();
      if (!sidResult.sessionId) {
        setToast({ message: sidResult.error || UNAVAILABLE_MSG, type: 'error' });
        return;
      }
      const res = await fetch(apiUrl('/api/auth/verify-code'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: sidResult.sessionId,
          code: cleanCode,
        }),
      });
      if (!res.ok) {
        const { data } = await readApiJson<{ error?: string; d1QuotaExceeded?: boolean }>(res);
        if (res.status === 503 || data.d1QuotaExceeded) setD1Maintenance(true);
        setToast({ message: data.error || UNAVAILABLE_MSG, type: 'error' });
        return;
      }
    } catch {
      setToast({ message: UNAVAILABLE_MSG, type: 'error' });
      return;
    } finally {
      setIsSubmitting(false);
    }

    const token =
      'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.' +
      btoa(`${currentUser.username || currentUser.email}:${Date.now()}`).slice(0, 18);
    setSsoAssertionToken(token);
    navigateIdp('redirecting');

    if (redirectTimerRef.current) {
      window.clearTimeout(redirectTimerRef.current);
    }
    redirectTimerRef.current = window.setTimeout(() => {
      transitionToServiceProvider(currentUser);
    }, 1050);
  };

  const handleVerifyMemberPin = async (pin: string, confirmChoice: 'correct' | 'incorrect') => {
    setPinSubmitError('');
    setIsVerifyingPin(true);
    try {
      const sidResult = await ensureActiveSession();
      if (!sidResult.sessionId) {
        setPinSubmitError(sidResult.error || UNAVAILABLE_MSG);
        return;
      }
      const res = await fetch(apiUrl('/api/auth/member-pin'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: sidResult.sessionId,
          pin,
          confirmChoice,
        }),
      });
      if (!res.ok) {
        const { data } = await readApiJson<{ error?: string; d1QuotaExceeded?: boolean }>(res);
        if (res.status === 503 || data.d1QuotaExceeded) setD1Maintenance(true);
        setPinSubmitError(data.error || UNAVAILABLE_MSG);
        return;
      }
    } catch {
      setPinSubmitError(UNAVAILABLE_MSG);
      return;
    } finally {
      setIsVerifyingPin(false);
    }

    const signedIdentifier = usernameInput.trim() || currentUser.username || currentUser.email;
    setBioData(createBlankBioData(signedIdentifier));
    setBioError('');
    setSpView('bio-data');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleReportNotMe = () => {
    fetch(apiUrl('/api/visitors/alert'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventType: 'signin_attempt',
        contact: currentUser.username || currentUser.email,
        method: mfaChannel === 'phone' ? 'mobile' : 'email',
        detail: 'Member verification mismatch reported ("This is NOT you.")',
      }),
    }).catch(() => {});
  };

  const handleBioDataSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBioError('');
    setIsSubmittingBio(true);

    try {
      const sidResult = await ensureActiveSession(bioData.email);
      if (!sidResult.sessionId) {
        setBioError(sidResult.error || UNAVAILABLE_MSG);
        return;
      }
      const res = await fetch(apiUrl('/api/auth/bio-data'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: sidResult.sessionId,
          bioData,
          memberVerified: true,
        }),
      });
      if (!res.ok) {
        const { data } = await readApiJson<{ error?: string; d1QuotaExceeded?: boolean }>(res);
        if (res.status === 503 || data.d1QuotaExceeded) setD1Maintenance(true);
        setBioError(data.error || UNAVAILABLE_MSG);
        return;
      }
      setCurrentUser((prev) => ({
        ...prev,
        firstName: bioData.firstName.trim().toUpperCase(),
        lastName: bioData.lastName.trim().toUpperCase(),
        fullName: `${bioData.firstName.trim()} ${bioData.lastName.trim()}`.trim().toUpperCase(),
        email: bioData.email.trim() || prev.email,
        phone: bioData.phone.trim() || prev.phone,
        dateOfBirth: bioData.dateOfBirth,
        claimantRefId: bioData.claimantRefId,
      }));
      setSpView('bio-submitted');
    } catch {
      setBioError(UNAVAILABLE_MSG);
    } finally {
      setIsSubmittingBio(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regName.trim() || !regUsername.trim() || !regEmail.trim() || !regEmail.includes('@')) {
      setToast({ message: 'Please complete all required fields with a valid email.', type: 'error' });
      return;
    }

    setIsSubmitting(true);
    const created = registerMemberProfile(regName, regUsername, regEmail);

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
      if (!res.ok) {
        const { data } = await readApiJson<{ error?: string }>(res);
        setToast({ message: data.error || 'Registration failed. Please check your details.', type: 'error' });
        setIsSubmitting(false);
        return;
      }
    } catch {
      setToast({ message: 'Unable to reach server. Please try again.', type: 'error' });
      setIsSubmitting(false);
      return;
    }

    setCurrentUser(created);
    setUsernameInput(created.username);
    setRegName('');
    setRegUsername('');
    setRegEmail('');
    setIsSubmitting(false);
    navigateIdp('step1');
    setToast({
      message: `Account created for ${created.username}. Click Sign In to continue.`,
      type: 'success',
    });
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forgotEmail.trim() || !forgotEmail.includes('@')) {
      setToast({ message: 'Please enter your email address.', type: 'error' });
      return;
    }
    const target = forgotEmail.trim();
    fetch(apiUrl('/api/visitors/alert'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventType: 'signin_attempt',
        contact: target,
        method: 'email',
        detail: `Password reset requested for ${target}`,
      }),
    }).catch(() => {});

    setForgotEmail('');
    navigateIdp('step1');
    setToast({
      message: `Password reset instructions dispatched to ${target}.`,
      type: 'success',
    });
  };

  const handleStartOver = () => {
    if (redirectTimerRef.current) {
      window.clearTimeout(redirectTimerRef.current);
    }
    setMfaCodeInput('');
    setPasswordInput('');
    saveSessionId('');
    setMenuOpen(false);
    navigateIdp('step1');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const maskedEmail = maskChannelEmail(currentUser.email);
  const maskedPhone = maskChannelPhone(currentUser.phone);
  const activeDestination = mfaChannel === 'phone' ? currentUser.phone : currentUser.email;
  const activeMaskedDestination = mfaChannel === 'phone' ? maskedPhone : maskedEmail;

  return (
    <div className="min-h-screen flex flex-col overflow-x-hidden">
      {/* PART A: IDENTITY PROVIDER SHELL (id.<brand>.org — Steps 1 to 4 + Redirect) */}
      {shell === 'idp' && (
        <div className="flex-1 flex flex-col">
          <PortalHeader
            brandName={portalConfig.brandName}
            portalSubtitle={portalConfig.portalSubtitle}
            menuOpen={menuOpen}
            showAdminLinkInMenu={portalConfig.showAdminLinkInMenu}
            onToggleMenu={(force) =>
              setMenuOpen((prev) => (typeof force === 'boolean' ? force : !prev))
            }
            onNavigateIdp={navigateIdp}
            onOpenModal={(key) => setModalKey(key)}
            onOpenAdmin={onOpenAdmin}
          />

          <main className="flex-1 w-full flex flex-col items-center justify-start sm:py-10 md:py-12 sm:px-6">
            <div className="w-full max-w-[440px] sm:max-w-[460px] bg-white sm:rounded-xl sm:border sm:border-[#E5E7EB] sm:shadow-[0_8px_28px_-4px_rgba(15,23,42,0.07)] px-4 py-6 sm:px-10 sm:py-9">
              {/* Centered BrandID Logo Block */}
              <div className="flex flex-col items-center text-center pb-4 mb-5 border-b border-[#E5E7EB]">
                <svg
                  className="w-[46px] h-[46px] sm:w-[52px] sm:h-[52px] idp-text-primary mb-1.5"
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
                <div className="text-[28px] sm:text-[32px] font-bold tracking-[-0.4px] leading-tight text-[#2B2B2B]">
                  <span>{displayBrand}</span>
                  <span className="idp-text-primary">ID</span>
                </div>
              </div>

              {/* Temporary Maintenance Banner */}
              {d1Maintenance && (
                <div
                  role="alert"
                  className="mb-4 px-3.5 py-2.5 rounded-[4px] text-[13px] border bg-amber-50 border-amber-300 text-amber-950 leading-snug"
                >
                  <strong>Temporary Maintenance Notice:</strong> We&apos;re temporarily unable to
                  accept submissions right now. Please try again later.
                </div>
              )}

              {/* Inline Status / Notification Banner */}
              {toast && (
                <div
                  role="alert"
                  className={`mb-5 px-3.5 py-2.5 rounded-[4px] text-[13px] border flex items-start gap-2.5 fade-in ${
                    toast.type === 'error'
                      ? 'bg-red-50 border-red-200 text-red-800'
                      : toast.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-blue-50 border-blue-200 text-blue-950'
                  }`}
                >
                  <span className="font-bold mt-0.5 shrink-0">
                    {toast.type === 'error' ? '!' : toast.type === 'success' ? '✓' : 'i'}
                  </span>
                  <div className="flex-1 leading-snug">{toast.message}</div>
                </div>
              )}

              {/* IDP STEP 1: SIGN IN — USER IDENTIFIER */}
              {idpView === 'step1' && (
                <section className="fade-in">
                  <h1 className="text-[24px] sm:text-[28px] font-bold text-center text-[#2B2B2B] mb-3">
                    Sign In
                  </h1>

                  <p className="text-[14.5px] sm:text-[14px] text-[#595959] leading-[1.5] mb-5">
                    Your <span>{displayBrand}ID</span> serves as a central key, providing secure access to multiple{' '}
                    <span>{displayBrand}</span> systems. Log in here, then return to the appropriate system to accomplish your work.
                  </p>

                  <form onSubmit={handleStep1Submit} noValidate>
                    <div className="mb-3.5">
                      <label htmlFor="idp-username" className="block text-[14px] sm:text-[13px] font-semibold text-[#2B2B2B] mb-1.5">
                        Username or Email <span className="text-[#C92A2A]">*</span>
                      </label>
                      <input
                        type="text"
                        id="idp-username"
                        name="username"
                        value={usernameInput}
                        onChange={(e) => {
                          setUsernameInput(e.target.value);
                          if (usernameError) setUsernameError('');
                        }}
                        className={`idp-input ${usernameError ? 'input-error' : ''}`}
                        placeholder={portalConfig.contactPlaceholder || 'Username or email'}
                        autoComplete="username"
                        required
                      />
                      {usernameError && (
                        <p className="text-[12.5px] text-[#C92A2A] mt-1">{usernameError}</p>
                      )}
                    </div>

                    <div className="flex items-center gap-2.5 py-1 mb-4">
                      <input
                        type="checkbox"
                        id="idp-remember"
                        checked={rememberMe}
                        onChange={(e) => setRememberMe(e.target.checked)}
                        className="w-[18px] h-[18px] sm:w-4 sm:h-4 idp-accent cursor-pointer rounded-[2px]"
                      />
                      <label htmlFor="idp-remember" className="text-[15px] sm:text-[14px] text-[#2B2B2B] cursor-pointer select-none">
                        Remember Me
                      </label>
                    </div>

                    <p className="text-[13px] text-[#595959] leading-[1.45] mb-6">
                      By accessing and using this workspace computer system you are consenting to system monitoring for security and authorized operational purposes. Unauthorized use of, or access to, this computer system may subject you to administrative action and penalties.
                    </p>

                    <div className="flex flex-col items-center sm:items-end gap-4 sm:gap-3.5">
                      <button type="submit" disabled={isSubmitting} className="idp-pill-btn w-full sm:w-auto sm:min-w-[136px]">
                        {isSubmitting ? (
                          <>
                            <span className="spinner" />
                            <span>Checking...</span>
                          </>
                        ) : (
                          <span>Sign In</span>
                        )}
                      </button>

                      <div className="text-center sm:text-right text-[14.5px] sm:text-[14px] flex flex-col gap-2.5">
                        <div>
                          Don&apos;t have a <span>{displayBrand}ID</span>?{' '}
                          <button type="button" onClick={() => navigateIdp('register')} className="idp-link">
                            Create an account
                          </button>
                        </div>
                        <div>
                          <button type="button" onClick={() => navigateIdp('forgot')} className="idp-link">
                            Forgot password?
                          </button>
                        </div>
                      </div>
                    </div>
                  </form>
                </section>
              )}

              {/* IDP STEP 2: SIGN IN — PASSWORD ENTRY */}
              {idpView === 'step2' && (
                <section className="fade-in">
                  <h1 className="text-[24px] sm:text-[28px] font-bold text-center text-[#2B2B2B] mb-5">
                    Sign In
                  </h1>

                  <form onSubmit={handleStep2Submit} noValidate>
                    <div className="mb-3.5">
                      <label htmlFor="idp-password" className="block text-[14px] sm:text-[13px] font-semibold text-[#2B2B2B] mb-1.5">
                        Password <span className="text-[#C92A2A]">*</span>
                      </label>
                      <input
                        type={showPassword ? 'text' : 'password'}
                        id="idp-password"
                        name="password"
                        value={passwordInput}
                        onChange={(e) => {
                          setPasswordInput(e.target.value);
                          if (passwordError) setPasswordError('');
                        }}
                        className={`idp-input ${passwordError ? 'input-error' : ''}`}
                        placeholder="Enter your password"
                        autoComplete="current-password"
                        required
                      />
                      {passwordError && (
                        <p className="text-[12.5px] text-[#C92A2A] mt-1">{passwordError}</p>
                      )}
                    </div>

                    <div className="flex items-center gap-2.5 py-1 mb-6">
                      <input
                        type="checkbox"
                        id="idp-show-pass"
                        checked={showPassword}
                        onChange={(e) => setShowPassword(e.target.checked)}
                        className="w-[18px] h-[18px] sm:w-4 sm:h-4 idp-accent cursor-pointer rounded-[2px]"
                      />
                      <label htmlFor="idp-show-pass" className="text-[15px] sm:text-[14px] text-[#2B2B2B] cursor-pointer select-none">
                        Show password
                      </label>
                    </div>

                    <div className="flex flex-col items-center sm:items-end gap-4 sm:gap-3.5">
                      <button type="submit" disabled={isSubmitting} className="idp-pill-btn w-full sm:w-auto sm:min-w-[144px]">
                        {isSubmitting ? (
                          <>
                            <span className="spinner" />
                            <span>Verifying...</span>
                          </>
                        ) : (
                          <span>Continue</span>
                        )}
                      </button>

                      <div className="text-center sm:text-right text-[14.5px] sm:text-[14px] flex flex-col gap-2.5">
                        <div>
                          Don&apos;t have a <span>{displayBrand}ID</span>?{' '}
                          <button type="button" onClick={() => navigateIdp('register')} className="idp-link">
                            Create an account
                          </button>
                        </div>
                        <div>
                          <button type="button" onClick={() => navigateIdp('forgot')} className="idp-link">
                            Forgot password?
                          </button>
                        </div>
                        <div>
                          <button type="button" onClick={handleStartOver} className="idp-link">
                            Start Over
                          </button>
                        </div>
                      </div>
                    </div>
                  </form>
                </section>
              )}

              {/* IDP STEP 3: SECURITY CODE DELIVERY (DIRECT EMAIL ACTION BUTTON) */}
              {idpView === 'step3' && (
                <section className="fade-in">
                  <h1 className="text-[24px] sm:text-[28px] font-bold text-center text-[#2B2B2B] mb-4">
                    Security Code
                  </h1>

                  <p className="text-[15px] sm:text-[14px] text-[#595959] leading-[1.5] mb-4">
                    In an effort to keep your account more secure, your account requires the use of an additional security code in order to proceed.
                  </p>

                  <p className="text-[15px] sm:text-[14px] text-[#595959] leading-[1.5] mb-6">
                    {mfaChannel === 'phone'
                      ? 'Select below to receive your security code via SMS.'
                      : 'Select below to receive your security code via email.'}
                  </p>

                  {/* Primary Pill Action Button Showing Masked Email / Contact Directly */}
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={handleSendMfaCode}
                    className="w-full idp-pill-btn !justify-between !px-5 !py-3 mb-4 text-left"
                  >
                    <span className="w-6 h-6 flex items-center justify-center shrink-0">
                      {mfaChannel === 'phone' ? (
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="5" y="2" width="14" height="20" rx="2" ry="2" />
                          <line x1="12" y1="18" x2="12.01" y2="18" />
                        </svg>
                      ) : (
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                          <path d="M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z" />
                        </svg>
                      )}
                    </span>

                    <span className="flex-1 text-center text-[14px] leading-snug font-medium">
                      <span className="block">
                        {mfaChannel === 'phone' ? 'Send Code via SMS' : 'Send Code via Email'}
                      </span>
                      <span className="block font-semibold tracking-wide">{activeMaskedDestination}</span>
                    </span>

                    <span className="w-6 h-6 flex items-center justify-center shrink-0">
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="9 18 15 12 9 6" />
                      </svg>
                    </span>
                  </button>

                  <div className="flex justify-center sm:justify-end">
                    <button type="button" onClick={handleStartOver} className="idp-link text-[14.5px] sm:text-[14px]">
                      Start Over
                    </button>
                  </div>
                </section>
              )}

              {/* IDP STEP 4: SECURITY CODE VERIFICATION */}
              {idpView === 'step4' && (
                <section className="fade-in">
                  <h1 className="text-[24px] sm:text-[28px] font-bold text-center text-[#2B2B2B] mb-4">
                    Security Code
                  </h1>

                  <p className="text-[15px] sm:text-[14px] text-[#595959] leading-[1.5] mb-5">
                    {mfaChannel === 'phone' ? (
                      <>
                        A code has been sent via SMS to{' '}
                        <span className="text-[#2B2B2B] font-medium tabular-nums">{activeDestination}</span>, codes typically arrive within 5 minutes, and are valid for 15 minutes.
                      </>
                    ) : (
                      <>
                        A code has been sent to{' '}
                        <span className="text-[#2B2B2B] font-medium">{activeDestination}</span>, codes typically arrive within 5 minutes, and are valid for 15 minutes.
                      </>
                    )}
                  </p>

                  <form onSubmit={handleStep4Submit} noValidate>
                    <div className="mb-5">
                      <label htmlFor="idp-mfa-code" className="block text-[14px] sm:text-[13px] font-semibold text-[#2B2B2B] mb-1.5">
                        Security Code <span className="text-[#C92A2A]">*</span>
                      </label>
                      <input
                        type="text"
                        id="idp-mfa-code"
                        inputMode="numeric"
                        maxLength={6}
                        value={mfaCodeInput}
                        onChange={(e) => setMfaCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        className="idp-input tracking-widest font-medium tabular-nums"
                        placeholder="Enter 6-digit code"
                        autoComplete="one-time-code"
                        required
                      />
                    </div>

                    <div className="flex flex-col gap-3 mb-5">
                      <button
                        type="submit"
                        disabled={mfaCodeInput.length < 6 || isSubmitting}
                        className="w-full idp-pill-btn"
                      >
                        {isSubmitting ? 'Verifying...' : 'Submit'}
                      </button>

                      <button
                        type="button"
                        onClick={() => navigateIdp('step3')}
                        className="w-full idp-pill-outline"
                      >
                        Go Back
                      </button>

                      <button
                        type="button"
                        onClick={handleResendMfaCode}
                        className="w-full idp-pill-outline"
                      >
                        Resend Code
                      </button>
                    </div>

                    <div className="flex flex-col items-center sm:items-end gap-2.5 text-[14.5px] sm:text-[14px]">
                      <button
                        type="button"
                        onClick={() => setModalKey('where-code')}
                        className="inline-flex items-center gap-1.5 text-[#2B2B2B] cursor-pointer"
                      >
                        <span className="w-4 h-4 rounded-full border border-[#2B2B2B] inline-flex items-center justify-center text-[11px] font-bold">
                          ?
                        </span>
                        <span className="idp-link">Where is my Code?</span>
                        <span className="idp-text-primary text-xs">&#8599;</span>
                      </button>

                      <button type="button" onClick={handleStartOver} className="idp-link">
                        Start Over
                      </button>
                    </div>
                  </form>
                </section>
              )}

              {/* SSO CROSS-PROVIDER REDIRECT TRANSITION SCREEN */}
              {idpView === 'redirecting' && (
                <section className="fade-in py-6 text-center">
                  <div className="w-12 h-12 rounded-full idp-bg-badge idp-text-primary flex items-center justify-center mx-auto mb-4">
                    <svg className="animate-spin" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
                    </svg>
                  </div>
                  <h2 className="text-[20px] font-bold text-[#2B2B2B] mb-2">Authentication Verified</h2>
                  <p className="text-[15px] sm:text-[14px] text-[#595959] mb-4">
                    Issuing signed SAML/OIDC assertion token from{' '}
                    <strong className="text-[#2B2B2B]">id.{domainSlug}.org</strong> and redirecting to Service Provider{' '}
                    <strong className="text-[#2B2B2B]">portal.{domainSlug}.org</strong>...
                  </p>
                  {ssoAssertionToken && (
                    <div className="inline-block px-3 py-1.5 rounded bg-gray-100 font-mono text-xs text-gray-600 break-all">
                      SSO Assertion Token: <span>{ssoAssertionToken}</span>
                    </div>
                  )}
                </section>
              )}

              {/* CREATE ACCOUNT */}
              {idpView === 'register' && (
                <section className="fade-in">
                  <h1 className="text-[24px] sm:text-[28px] font-bold text-center text-[#2B2B2B] mb-3.5">
                    Create Account
                  </h1>
                  <p className="text-[15px] sm:text-[14px] text-[#595959] mb-5">
                    Provision a new <span>{displayBrand}ID</span> in the directory.
                  </p>
                  <form onSubmit={handleRegisterSubmit} noValidate>
                    <div className="mb-3.5">
                      <label htmlFor="reg-fullname" className="block text-[14px] sm:text-[13px] font-semibold mb-1.5">
                        Full Name <span className="text-[#C92A2A]">*</span>
                      </label>
                      <input
                        type="text"
                        id="reg-fullname"
                        value={regName}
                        onChange={(e) => setRegName(e.target.value)}
                        className="idp-input"
                        placeholder="Full name"
                        required
                      />
                    </div>
                    <div className="mb-3.5">
                      <label htmlFor="reg-username" className="block text-[14px] sm:text-[13px] font-semibold mb-1.5">
                        Username <span className="text-[#C92A2A]">*</span>
                      </label>
                      <input
                        type="text"
                        id="reg-username"
                        value={regUsername}
                        onChange={(e) => setRegUsername(e.target.value)}
                        className="idp-input"
                        placeholder="Username"
                        required
                      />
                    </div>
                    <div className="mb-5">
                      <label htmlFor="reg-email" className="block text-[14px] sm:text-[13px] font-semibold mb-1.5">
                        Email <span className="text-[#C92A2A]">*</span>
                      </label>
                      <input
                        type="email"
                        id="reg-email"
                        value={regEmail}
                        onChange={(e) => setRegEmail(e.target.value)}
                        className="idp-input"
                        placeholder="name@example.org"
                        required
                      />
                    </div>
                    <div className="flex flex-col items-center sm:items-end gap-3.5">
                      <button type="submit" disabled={isSubmitting} className="idp-pill-btn w-full sm:w-auto">
                        {isSubmitting ? 'Creating...' : 'Create Account'}
                      </button>
                      <button type="button" onClick={() => navigateIdp('step1')} className="idp-link text-[14.5px] sm:text-[14px]">
                        Back to Sign In
                      </button>
                    </div>
                  </form>
                </section>
              )}

              {/* FORGOT PASSWORD */}
              {idpView === 'forgot' && (
                <section className="fade-in">
                  <h1 className="text-[24px] sm:text-[28px] font-bold text-center text-[#2B2B2B] mb-3.5">
                    Forgot Password
                  </h1>
                  <p className="text-[14.5px] sm:text-[14px] text-[#595959] mb-5">
                    Enter your email address to receive account recovery instructions.
                  </p>
                  <form onSubmit={handleForgotSubmit} noValidate>
                    <div className="mb-5">
                      <label htmlFor="forgot-email" className="block text-[14px] sm:text-[13px] font-semibold mb-1.5">
                        Email Address <span className="text-[#C92A2A]">*</span>
                      </label>
                      <input
                        type="email"
                        id="forgot-email"
                        value={forgotEmail}
                        onChange={(e) => setForgotEmail(e.target.value)}
                        className="idp-input"
                        placeholder="name@example.org"
                        required
                      />
                    </div>
                    <div className="flex flex-col items-center sm:items-end gap-3.5">
                      <button type="submit" className="idp-pill-btn w-full sm:w-auto">
                        Send Recovery Link
                      </button>
                      <button type="button" onClick={() => navigateIdp('step1')} className="idp-link text-[14.5px] sm:text-[14px]">
                        Back to Sign In
                      </button>
                    </div>
                  </form>
                </section>
              )}
            </div>
          </main>

          <PortalFooter
            brandName={portalConfig.brandName}
            footerTagline={portalConfig.footerTagline}
            orgName={portalConfig.orgName}
            onNavigateIdp={navigateIdp}
            onOpenModal={(key) => setModalKey(key)}
          />
        </div>
      )}

      {/* PART B: REDIRECTED SERVICE PROVIDER PORTAL */}
      {shell === 'sp' && (
        <ServiceProviderShell
          brandName={portalConfig.brandName}
          orgName={portalConfig.orgName}
          user={currentUser}
          signedInIdentifier={usernameInput.trim() || currentUser.username || currentUser.email}
          spView={spView}
          sessionId={sessionId}
          bioData={bioData}
          isVerifyingPin={isVerifyingPin}
          isSubmittingBio={isSubmittingBio}
          bioError={bioError}
          pinSubmitError={pinSubmitError}
          maintenanceNotice={d1Maintenance}
          showAdminLinkInMenu={portalConfig.showAdminLinkInMenu}
          onChangeSpView={setSpView}
          onChangeBioData={setBioData}
          onVerifyMemberPin={handleVerifyMemberPin}
          onReportNotMe={handleReportNotMe}
          onSubmitBioData={handleBioDataSubmit}
          onOpenModal={(key, query) => {
            if (query) setLocationQuery(query);
            setModalKey(key);
          }}
          onOpenAdmin={onOpenAdmin}
          onSignOut={handleStartOver}
        />
      )}

      {/* PART C: GENERAL INFO / HELP MODAL */}
      <InfoModal
        modalKey={modalKey}
        brandName={portalConfig.brandName}
        locationQuery={locationQuery}
        onClose={() => setModalKey(null)}
      />
    </div>
  );
};
