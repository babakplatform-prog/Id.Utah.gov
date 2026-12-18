import React, { useState } from 'react';
import type {
  BioDataPayload,
  MemberProfile,
  SpView,
} from '../types/portal';
import { validateBioData } from '../utils/portalLogic';
import type { ModalInfoKey } from './InfoModal';

interface ServiceProviderShellProps {
  brandName: string;
  orgName: string;
  user: MemberProfile;
  signedInIdentifier: string;
  spView: SpView;
  sessionId: string;
  bioData: BioDataPayload;
  isVerifyingPin: boolean;
  isSubmittingBio: boolean;
  bioError: string;
  pinSubmitError?: string;
  maintenanceNotice?: boolean;
  showAdminLinkInMenu: boolean;
  onChangeSpView: (view: SpView) => void;
  onChangeBioData: (next: BioDataPayload) => void;
  onVerifyMemberPin: (pin: string, confirmChoice: 'correct' | 'incorrect') => Promise<void> | void;
  onReportNotMe: () => void;
  onSubmitBioData: (e: React.FormEvent) => void;
  onOpenModal: (key: ModalInfoKey, locationQuery?: string) => void;
  onOpenAdmin: () => void;
  onSignOut: () => void;
}

export const ServiceProviderShell: React.FC<ServiceProviderShellProps> = ({
  brandName,
  orgName,
  user,
  signedInIdentifier,
  spView,
  sessionId,
  bioData,
  isVerifyingPin,
  isSubmittingBio,
  bioError,
  pinSubmitError,
  maintenanceNotice,
  showAdminLinkInMenu,
  onChangeSpView,
  onChangeBioData,
  onVerifyMemberPin,
  onReportNotMe,
  onSubmitBioData,
  onOpenModal,
  onOpenAdmin,
  onSignOut,
}) => {
  const [spMenuOpen, setSpMenuOpen] = useState(false);
  const [confirmChoice, setConfirmChoice] = useState<'correct' | 'incorrect' | 'not_me'>('correct');
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [zipSearch, setZipSearch] = useState('');
  const [localBioValidation, setLocalBioValidation] = useState('');

  const displayBrand = brandName.trim() || 'Utah';
  const domainSlug = displayBrand.toLowerCase().replace(/[^a-z0-9]/g, '') || 'brand';
  const displayOrg = orgName.trim() || `${displayBrand} Organization`;
  const cleanIdentifier = signedInIdentifier.trim() || user.username || user.email;
  const identifierIsEmail = cleanIdentifier.includes('@') && cleanIdentifier.includes('.');
  const identifierLabel = identifierIsEmail ? 'Email' : 'Username';
  const welcomeDisplay = bioData.firstName.trim() || cleanIdentifier;

  const handleVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (confirmChoice === 'not_me') {
      onReportNotMe();
      onOpenModal('not-me');
      return;
    }
    if (pinInput.trim().length < 4) {
      setPinError('Please enter your 4-digit PIN.');
      return;
    }
    setPinError('');
    await onVerifyMemberPin(pinInput.trim(), confirmChoice);
  };

  const handleBioFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateBioData(bioData);
    if (!check.valid) {
      setLocalBioValidation(check.error || 'Please complete all required bio data fields.');
      return;
    }
    setLocalBioValidation('');
    onSubmitBioData(e);
  };

  const handleLocationSearch = (e: React.FormEvent) => {
    e.preventDefault();
    onOpenModal('location-search', zipSearch.trim() || '84101');
  };

  return (
    <div className="flex-1 flex flex-col bg-white fade-in min-h-screen overflow-x-hidden">
      {/* Tablet / Desktop Top 3-Column Utility Bar */}
      <div className="hidden sm:block bg-[#767676] text-white text-[12px] font-medium no-print">
        <div className="max-w-4xl mx-auto grid grid-cols-3 divide-x divide-white/30 text-center">
          <button
            type="button"
            onClick={() => onOpenModal('sp-directory')}
            className="py-2 hover:bg-black/10 transition-colors cursor-pointer"
          >
            Member Search
          </button>
          <button
            type="button"
            onClick={() => onOpenModal('sp-orgs')}
            className="py-2 hover:bg-black/10 transition-colors cursor-pointer"
          >
            Employers
          </button>
          <button
            type="button"
            onClick={() => onOpenModal('sp-assistance')}
            className="py-2 hover:bg-black/10 transition-colors cursor-pointer"
          >
            Assistance
          </button>
        </div>
      </div>

      {/* Tablet / Desktop Secondary Right-Aligned Links */}
      <div className="hidden sm:block bg-white no-print">
        <div className="max-w-4xl mx-auto px-6 pt-2 pb-1 flex justify-end items-center gap-5 text-[12px] text-[#595959]">
          <button
            type="button"
            onClick={() => onChangeSpView('verify')}
            className="hover:underline cursor-pointer"
          >
            Home
          </button>
          <button type="button" onClick={() => onOpenModal('about')} className="hover:underline cursor-pointer">
            About
          </button>
          <button type="button" onClick={() => onOpenModal('sp-orgs')} className="hover:underline cursor-pointer">
            Divisions
          </button>
          <button type="button" onClick={() => onOpenModal('sp-assistance')} className="hover:underline cursor-pointer">
            Partners
          </button>
          <button
            type="button"
            onClick={onSignOut}
            className="font-semibold text-[#2B2B2B] hover:underline cursor-pointer"
          >
            Sign Out
          </button>
        </div>
      </div>

      {/* Service Provider Main Header */}
      <header className="w-full bg-white border-b border-gray-200 no-print">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-3.5 flex items-center justify-between">
          {/* Left: Hexagonal Emblem + Two-Line Division Title */}
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-lg bg-[#1E2D5A] text-white flex items-center justify-center shrink-0 shadow-xs">
              <svg
                width="26"
                height="26"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2" />
                <path d="M8 14h8M9 11h6M10 8h4M7 17h10" />
              </svg>
            </div>
            <div className="leading-tight">
              <div className="text-[17px] sm:text-[19px] font-bold text-[#1E2D5A] tracking-tight">
                Workforce Services
              </div>
              <div className="text-[12px] sm:text-[13px] text-[#2B2B2B]">Verification Division</div>
            </div>
          </div>

          {/* Right: Red-Bordered Hamburger Button */}
          <button
            type="button"
            onClick={() => setSpMenuOpen((prev) => !prev)}
            aria-expanded={spMenuOpen}
            aria-label="Toggle Service Provider navigation"
            className="w-11 h-10 rounded-[4px] border border-[#C53030] bg-white hover:bg-red-50 flex items-center justify-center text-[#C53030] transition-colors cursor-pointer"
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
            >
              <line x1="4" y1="7" x2="20" y2="7" />
              <line x1="4" y1="12" x2="20" y2="12" />
              <line x1="4" y1="17" x2="20" y2="17" />
            </svg>
          </button>
        </div>

        {/* Mobile / Quick Dropdown for SP Menu */}
        {spMenuOpen && (
          <div className="border-t border-gray-200 bg-[#F9FAFB] px-4 py-3 fade-in">
            <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-3 text-[13px]">
              <div className="flex flex-wrap gap-4 text-[#2B2B2B] font-medium">
                <button
                  type="button"
                  onClick={() => {
                    onChangeSpView('verify');
                    setSpMenuOpen(false);
                  }}
                  className="hover:underline cursor-pointer"
                >
                  Verify Member
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onChangeSpView('bio-data');
                    setSpMenuOpen(false);
                  }}
                  className="hover:underline cursor-pointer"
                >
                  Claimant Bio Data
                </button>
                {showAdminLinkInMenu && (
                  <button
                    type="button"
                    onClick={() => {
                      setSpMenuOpen(false);
                      onOpenAdmin();
                    }}
                    className="text-[#1E2D5A] font-semibold hover:underline cursor-pointer"
                  >
                    Admin Console
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={onSignOut}
                className="text-[#C53030] font-semibold hover:underline cursor-pointer"
              >
                Sign Out &amp; Back to {displayBrand}ID
              </button>
            </div>
          </div>
        )}

        {/* Right-Aligned Welcome Strip */}
        <div className="border-t border-gray-200 bg-white">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 py-1.5 flex justify-end">
            <span className="text-[13px] font-bold text-[#595959]">
              Welcome <span>{welcomeDisplay}</span>
            </span>
          </div>
        </div>
      </header>

      {/* Service Provider Main Content Container */}
      <main className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-8 pt-5 sm:pt-6 pb-10 sm:pb-12">
        {maintenanceNotice && (
          <div
            role="alert"
            className="mb-5 px-4 py-3 rounded-[4px] bg-amber-50 border border-amber-300 text-amber-950 text-[13px] leading-snug"
          >
            <strong>Temporary Maintenance Notice:</strong> We&apos;re temporarily unable to accept
            submissions right now. Please try again later.
          </div>
        )}
        {/* SP VIEW 1: VERIFY MEMBER & 4-DIGIT PIN */}
        {spView === 'verify' && (
          <section className="max-w-[540px] fade-in">
            <h1 className="text-[24px] sm:text-[26px] font-normal text-[#2B2B2B] pb-2 mb-5 border-b border-gray-300">
              Claim Verify
            </h1>

            {/* Signed-In Identifier Only (Name & Phone are updated on Bio Data page after PIN verification) */}
            <div className="space-y-3 text-[14px] text-[#2B2B2B] mb-6 pl-2">
              <div>
                <div className="font-bold">{identifierLabel}</div>
                <div className="break-all">{cleanIdentifier}</div>
              </div>
            </div>

            <form onSubmit={handleVerifySubmit} noValidate>
              <fieldset className="mb-5">
                <legend className="text-[16px] sm:text-[17px] font-bold text-[#2B2B2B] mb-3">
                  Please select an option:
                </legend>

                <div className="space-y-2.5 text-[14px] text-[#2B2B2B]">
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="radio"
                      name="sp_confirm"
                      value="correct"
                      checked={confirmChoice === 'correct'}
                      onChange={() => setConfirmChoice('correct')}
                      className="mt-1 w-4 h-4 accent-[#0066CC] cursor-pointer"
                    />
                    <span>This is you and the above information is correct.</span>
                  </label>

                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="radio"
                      name="sp_confirm"
                      value="incorrect"
                      checked={confirmChoice === 'incorrect'}
                      onChange={() => setConfirmChoice('incorrect')}
                      className="mt-1 w-4 h-4 accent-[#0066CC] cursor-pointer"
                    />
                    <span>This is you and the above information is NOT correct.</span>
                  </label>

                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="radio"
                      name="sp_confirm"
                      value="not_me"
                      checked={confirmChoice === 'not_me'}
                      onChange={() => setConfirmChoice('not_me')}
                      className="mt-1 w-4 h-4 accent-[#0066CC] cursor-pointer"
                    />
                    <span>This is NOT you.</span>
                  </label>
                </div>
              </fieldset>

              {/* Compact 4-Digit PIN Field */}
              <div className="mb-6">
                <label htmlFor="sp-pin-input" className="block text-[14px] font-bold text-[#2B2B2B] mb-1.5">
                  Enter your four-digit PIN:
                </label>
                <input
                  type="password"
                  id="sp-pin-input"
                  inputMode="numeric"
                  maxLength={4}
                  value={pinInput}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, '').slice(0, 4);
                    setPinInput(digits);
                    if (pinError) setPinError('');
                  }}
                  className="w-[112px] h-[44px] sm:w-[96px] sm:h-[40px] px-2.5 text-center text-[18px] tracking-[0.25em] font-bold border border-gray-400 rounded-[4px] focus:outline-none focus:border-[#2B6CB0] focus:ring-2 focus:ring-[#2B6CB0]/25 tabular-nums"
                  required
                />
                <div className="mt-1.5">
                  <button
                    type="button"
                    onClick={() => onOpenModal('pin-help')}
                    className="text-[14px] sm:text-[13px] text-[#2B6CB0] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                  >
                    Create/Forgot PIN?
                  </button>
                </div>
                {(pinError || pinSubmitError) && (
                  <p role="alert" className="text-[13px] sm:text-[12px] text-[#C92A2A] mt-1">
                    {pinError || pinSubmitError}
                  </p>
                )}
              </div>

              <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={onSignOut}
                  className="text-[13.5px] sm:text-[13px] text-[#595959] hover:underline cursor-pointer py-2 text-center sm:text-left"
                >
                  &larr; Sign Out / Back to {displayBrand}ID
                </button>
                <button type="submit" disabled={isVerifyingPin} className="sp-btn w-full sm:w-auto">
                  <span>{isVerifyingPin ? 'Verifying...' : 'Continue'}</span>
                  <span aria-hidden="true">&rsaquo;</span>
                </button>
              </div>
            </form>
          </section>
        )}

        {/* SP VIEW 2: VERIFIED SERVICE PROVIDER PORTAL LANDING */}
        {spView === 'complete' && (
          <section className="max-w-[580px] fade-in">
            <div className="p-4 sm:p-5 rounded-md border border-emerald-200 bg-emerald-50/70 mb-5 sm:mb-6">
              <div className="flex items-center gap-2.5 text-emerald-800 font-bold text-[16px] mb-1.5">
                <span>&#10003;</span>
                <span>SSO Session &amp; Member PIN Verified</span>
              </div>
              <p className="text-[13px] text-emerald-900 leading-relaxed">
                You signed in via <strong>{displayBrand}ID</strong> (
                <code className="font-mono text-xs">id.{domainSlug}.org</code>) and completed secondary verification on{' '}
                <strong>Workforce Services</strong> (<code className="font-mono text-xs">portal.{domainSlug}.org</code>).
              </p>
            </div>

            <div className="border border-gray-200 rounded-md p-4 sm:p-5 mb-5 sm:mb-6 space-y-3 text-[14px]">
              <div className="font-bold text-[#1E2D5A] border-b border-gray-200 pb-2">
                Active Cross-Provider Session Summary
              </div>
              <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4">
                <span className="text-[#595959]">Authenticated User:</span>
                <span className="font-semibold text-[#2B2B2B] break-all">{user.username}</span>
              </div>
              <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4">
                <span className="text-[#595959]">Verified Member:</span>
                <span className="font-semibold text-[#2B2B2B] break-all">{user.fullName}</span>
              </div>
              <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4">
                <span className="text-[#595959]">Identity Provider:</span>
                <span className="font-mono text-[12px] text-[#0066CC] break-all">id.{domainSlug}.org (MFA Verified)</span>
              </div>
              <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4">
                <span className="text-[#595959]">Service Provider:</span>
                <span className="font-mono text-[12px] text-[#2B6CB0] break-all">portal.{domainSlug}.org (PIN Verified)</span>
              </div>
              {sessionId && (
                <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4">
                  <span className="text-[#595959]">Session Reference:</span>
                  <span className="font-mono text-[12px] text-[#2B2B2B] tabular-nums break-all">{sessionId}</span>
                </div>
              )}
            </div>

            <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => onChangeSpView('bio-data')}
                className="sp-btn w-full sm:w-auto"
              >
                <span>Complete Claimant Bio Data</span>
                <span aria-hidden="true">&rsaquo;</span>
              </button>
              <button
                type="button"
                onClick={onSignOut}
                className="text-[13.5px] sm:text-[13px] font-semibold text-[#595959] hover:underline cursor-pointer py-2 text-center"
              >
                Sign Out / Back to {displayBrand}ID
              </button>
            </div>
          </section>
        )}

        {/* SP VIEW 3: CLAIMANT BIO DATA FORM */}
        {spView === 'bio-data' && (
          <section className="max-w-[600px] fade-in">
            <div className="flex items-center justify-between border-b border-gray-300 pb-2 mb-5">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 mb-0.5">
                  SSO &amp; Member PIN Verified
                </div>
                <h1 className="text-[22px] sm:text-[24px] font-normal text-[#2B2B2B]">
                  Claimant Bio Data
                </h1>
              </div>
              <button
                type="button"
                onClick={() => onChangeSpView('complete')}
                className="text-[13px] text-[#2B6CB0] hover:underline cursor-pointer"
              >
                &larr; Session Summary
              </button>
            </div>

            <p className="text-[13.5px] text-[#595959] leading-relaxed mb-5">
              Confirm or update your claimant bio data below to save your verified record in the {displayBrand}ID portal directory.
            </p>

            {(localBioValidation || bioError) && (
              <div className="mb-4 px-3.5 py-2.5 rounded-[4px] bg-red-50 border border-red-200 text-red-800 text-[13px]">
                {localBioValidation || bioError}
              </div>
            )}

            <form onSubmit={handleBioFormSubmit} className="space-y-3.5" noValidate>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="bio-first-name" className="block text-[13px] sm:text-[12px] font-semibold text-[#2B2B2B] mb-1">
                    First Name <span className="text-[#C92A2A]">*</span>
                  </label>
                  <input
                    type="text"
                    id="bio-first-name"
                    value={bioData.firstName}
                    onChange={(e) => onChangeBioData({ ...bioData, firstName: e.target.value })}
                    className="idp-input sm:!h-[40px] sm:!text-[14px]"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="bio-last-name" className="block text-[13px] sm:text-[12px] font-semibold text-[#2B2B2B] mb-1">
                    Last Name <span className="text-[#C92A2A]">*</span>
                  </label>
                  <input
                    type="text"
                    id="bio-last-name"
                    value={bioData.lastName}
                    onChange={(e) => onChangeBioData({ ...bioData, lastName: e.target.value })}
                    className="idp-input sm:!h-[40px] sm:!text-[14px]"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="bio-dob" className="block text-[13px] sm:text-[12px] font-semibold text-[#2B2B2B] mb-1">
                    Date of Birth <span className="text-[#C92A2A]">*</span>
                  </label>
                  <input
                    type="date"
                    id="bio-dob"
                    value={bioData.dateOfBirth}
                    onChange={(e) => onChangeBioData({ ...bioData, dateOfBirth: e.target.value })}
                    className="idp-input sm:!h-[40px] sm:!text-[14px]"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="bio-ref" className="block text-[13px] sm:text-[12px] font-semibold text-[#2B2B2B] mb-1">
                    SSN <span className="text-[#C92A2A]">*</span>
                  </label>
                  <input
                    type="text"
                    id="bio-ref"
                    inputMode="numeric"
                    maxLength={11}
                    placeholder="XXX-XX-XXXX"
                    autoComplete="off"
                    value={bioData.claimantRefId}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/\D/g, '').slice(0, 9);
                      const formatted =
                        digits.length <= 3
                          ? digits
                          : digits.length <= 5
                          ? `${digits.slice(0, 3)}-${digits.slice(3)}`
                          : `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
                      onChangeBioData({ ...bioData, claimantRefId: formatted });
                    }}
                    className="idp-input sm:!h-[40px] sm:!text-[14px] tabular-nums"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="bio-email" className="block text-[13px] sm:text-[12px] font-semibold text-[#2B2B2B] mb-1">
                    Email Address <span className="text-[#C92A2A]">*</span>
                  </label>
                  <input
                    type="email"
                    id="bio-email"
                    value={bioData.email}
                    onChange={(e) => onChangeBioData({ ...bioData, email: e.target.value })}
                    className="idp-input sm:!h-[40px] sm:!text-[14px]"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="bio-phone" className="block text-[13px] sm:text-[12px] font-semibold text-[#2B2B2B] mb-1">
                    Mobile Phone <span className="text-[#C92A2A]">*</span>
                  </label>
                  <input
                    type="tel"
                    id="bio-phone"
                    value={bioData.phone}
                    onChange={(e) => onChangeBioData({ ...bioData, phone: e.target.value })}
                    className="idp-input sm:!h-[40px] sm:!text-[14px]"
                    required
                  />
                </div>
              </div>

              <div>
                <label htmlFor="bio-street" className="block text-[13px] sm:text-[12px] font-semibold text-[#2B2B2B] mb-1">
                  Street Address <span className="text-[#C92A2A]">*</span>
                </label>
                <input
                  type="text"
                  id="bio-street"
                  value={bioData.streetAddress}
                  onChange={(e) => onChangeBioData({ ...bioData, streetAddress: e.target.value })}
                  className="idp-input sm:!h-[40px] sm:!text-[14px]"
                  required
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="col-span-2">
                  <label htmlFor="bio-city" className="block text-[13px] sm:text-[12px] font-semibold text-[#2B2B2B] mb-1">
                    City <span className="text-[#C92A2A]">*</span>
                  </label>
                  <input
                    type="text"
                    id="bio-city"
                    value={bioData.city}
                    onChange={(e) => onChangeBioData({ ...bioData, city: e.target.value })}
                    className="idp-input sm:!h-[40px] sm:!text-[14px]"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="bio-state" className="block text-[13px] sm:text-[12px] font-semibold text-[#2B2B2B] mb-1">
                    State <span className="text-[#C92A2A]">*</span>
                  </label>
                  <input
                    type="text"
                    id="bio-state"
                    value={bioData.stateRegion}
                    onChange={(e) => onChangeBioData({ ...bioData, stateRegion: e.target.value })}
                    className="idp-input sm:!h-[40px] sm:!text-[14px]"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="bio-zip" className="block text-[13px] sm:text-[12px] font-semibold text-[#2B2B2B] mb-1">
                    Zip Code <span className="text-[#C92A2A]">*</span>
                  </label>
                  <input
                    type="text"
                    id="bio-zip"
                    inputMode="numeric"
                    maxLength={10}
                    placeholder="Zip Code"
                    value={bioData.postalCode}
                    onChange={(e) => onChangeBioData({ ...bioData, postalCode: e.target.value })}
                    className="idp-input sm:!h-[40px] sm:!text-[14px] tabular-nums"
                    required
                  />
                </div>
              </div>

              <div className="pt-3 flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={onSignOut}
                  className="text-[13.5px] sm:text-[13px] text-[#595959] hover:underline cursor-pointer py-2 text-center sm:text-left"
                >
                  Sign Out
                </button>
                <button type="submit" disabled={isSubmittingBio} className="sp-btn w-full sm:w-auto">
                  <span>{isSubmittingBio ? 'Saving...' : 'Submit Bio Data'}</span>
                  <span aria-hidden="true">&rsaquo;</span>
                </button>
              </div>
            </form>
          </section>
        )}

        {/* SP VIEW 4: BIO DATA SUBMISSION RECEIPT */}
        {spView === 'bio-submitted' && (
          <section className="max-w-[580px] fade-in">
            <div className="bg-[#F8FAFC] border border-[#E5E7EB] rounded-lg p-5 mb-5">
              <div className="flex items-center gap-3 mb-2.5">
                <div className="w-9 h-9 rounded-full bg-emerald-600 text-white flex items-center justify-center shrink-0">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                </div>
                <div className="min-w-0">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                    Bio Data Recorded
                  </div>
                  <h1 className="text-[18px] sm:text-[20px] font-bold text-[#2B2B2B] tracking-tight truncate">
                    Thank You, {bioData.firstName} {bioData.lastName}
                  </h1>
                </div>
              </div>
              <p className="text-[13px] text-[#595959] leading-relaxed">
                Your claimant bio data has been saved to the {displayBrand}ID database and synchronized with the Workforce Services portal.
              </p>
            </div>

            <div className="border border-gray-200 rounded-md p-4 space-y-2.5 text-[13.5px] mb-6 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[#595959]">SSN</span>
                <span className="font-mono font-semibold text-[#2B2B2B] tabular-nums">{bioData.claimantRefId}</span>
              </div>
              {sessionId && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[#595959]">Session Reference</span>
                  <span className="font-mono text-[#2B2B2B] break-all">{sessionId}</span>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[#595959]">Email</span>
                <span className="text-[#2B2B2B] break-all">{bioData.email}</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[#595959]">Phone</span>
                <span className="text-[#2B2B2B] tabular-nums">{bioData.phone}</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[#595959]">Mailing Address</span>
                <span className="text-[#2B2B2B]">
                  {bioData.streetAddress}, {bioData.city}, {bioData.stateRegion} {bioData.postalCode}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 no-print">
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="text-[13px] font-semibold text-[#2B6CB0] hover:underline cursor-pointer"
                >
                  Print Receipt
                </button>
                <button
                  type="button"
                  onClick={() => onChangeSpView('complete')}
                  className="text-[13px] text-[#595959] hover:underline cursor-pointer"
                >
                  Back to Session Summary
                </button>
              </div>
              <button type="button" onClick={onSignOut} className="sp-btn">
                Sign Out / Back to {displayBrand}ID
              </button>
            </div>
          </section>
        )}
      </main>

      {/* Multi-Tier Service Provider Footer */}
      <footer className="bg-[#4A4A4A] text-white w-full sm:max-w-4xl sm:mx-auto sm:mb-8 text-center mt-auto no-print">
        <div className="px-5 py-7">
          {/* Find a Service Location */}
          <div className="mb-6">
            <label htmlFor="sp-zip-search" className="block text-[14px] font-semibold mb-2.5">
              Find a Service Location
            </label>
            <form onSubmit={handleLocationSearch} className="inline-flex items-stretch max-w-[300px] w-full mx-auto">
              <input
                type="text"
                id="sp-zip-search"
                value={zipSearch}
                onChange={(e) => setZipSearch(e.target.value)}
                placeholder="Zip Code or City"
                className="flex-1 h-9 px-3 text-[13px] text-[#2B2B2B] bg-white rounded-l-[3px] focus:outline-none"
              />
              <button
                type="submit"
                className="h-9 px-4 bg-[#F3F4F6] hover:bg-white text-[#2B2B2B] text-[13px] font-medium rounded-r-[3px] border-l border-gray-300 cursor-pointer"
              >
                Find
              </button>
            </form>
          </div>

          {/* Translate this Page */}
          <div className="mb-6">
            <label htmlFor="sp-translate-select" className="block text-[14px] font-semibold mb-2">
              Translate this Page
            </label>
            <select
              id="sp-translate-select"
              defaultValue=""
              onChange={(e) => {
                if (e.target.value) onOpenModal('translate');
              }}
              className="h-9 px-3 text-[13px] text-[#2B2B2B] bg-white rounded-[4px] border border-gray-300 min-w-[210px] focus:outline-none"
            >
              <option value="">Select Language</option>
              <option value="es">Espa&ntilde;ol (Spanish)</option>
              <option value="fr">Fran&ccedil;ais (French)</option>
              <option value="de">Deutsch (German)</option>
              <option value="zh">中文 (Chinese)</option>
            </select>
            <div className="text-[10px] text-white/75 mt-1">Multi-language accessibility enabled</div>
          </div>

          {/* Follow Us Social Icons */}
          <div className="mb-6">
            <div className="text-[14px] font-semibold mb-3">Follow Us</div>
            <div className="flex justify-center items-center gap-2.5">
              <span className="w-8 h-8 rounded-full border border-white/60 inline-flex items-center justify-center text-xs font-bold">
                B
              </span>
              <span className="w-8 h-8 rounded-full border border-white/60 inline-flex items-center justify-center text-xs font-bold">
                &#9654;
              </span>
              <span className="w-8 h-8 rounded-full border border-white/60 inline-flex items-center justify-center text-xs font-bold">
                in
              </span>
              <span className="w-8 h-8 rounded-full border border-white/60 inline-flex items-center justify-center text-xs font-bold">
                &#120143;
              </span>
              <span className="w-8 h-8 rounded-full border border-white/60 inline-flex items-center justify-center text-xs font-bold">
                f
              </span>
              <span className="w-8 h-8 rounded-full border border-white/60 inline-flex items-center justify-center text-xs font-bold">
                &#9673;
              </span>
            </div>
          </div>

          {/* Service Provider Policy Links */}
          <div className="text-[11px] sm:text-[12px] text-white/90 space-y-1.5 mb-4">
            <div className="flex flex-wrap justify-center gap-x-2 gap-y-1">
              <button type="button" onClick={() => onOpenModal('contact')} className="hover:underline cursor-pointer">
                Feedback
              </button>
              <span>|</span>
              <button type="button" onClick={() => onOpenModal('accessibility')} className="hover:underline cursor-pointer">
                Equal Opportunity
              </button>
              <span>|</span>
              <button type="button" onClick={() => onOpenModal('contact')} className="hover:underline cursor-pointer">
                Contact Us
              </button>
              <span>|</span>
              <button type="button" onClick={onSignOut} className="hover:underline cursor-pointer">
                {displayBrand}.org Home
              </button>
              <span>|</span>
              <button type="button" onClick={() => onOpenModal('terms')} className="hover:underline cursor-pointer">
                Terms of Use
              </button>
              <span>|</span>
              <button type="button" onClick={() => onOpenModal('privacy')} className="hover:underline cursor-pointer">
                Privacy Policy
              </button>
            </div>
            <div>
              <button type="button" onClick={() => onOpenModal('accessibility')} className="hover:underline cursor-pointer">
                Accessibility Policy
              </button>
            </div>
            <div className="pt-1 opacity-85">&copy; {displayOrg}</div>
          </div>

          <div className="text-[11px] text-white/85 pt-2">
            A connected service partner of the <strong className="tracking-wide">workspacehub</strong> network
          </div>
        </div>

        {/* Bottom Official Brand Sub-Footer */}
        <div className="border-t border-white/25 px-5 py-6">
          <div className="flex flex-col sm:flex-row items-center justify-center gap-2 sm:gap-3 mb-4">
            <div className="flex items-center gap-2">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2" />
              </svg>
              <span className="text-[22px] font-extrabold tracking-wider uppercase">{displayBrand.toUpperCase()}</span>
            </div>
            <div className="text-center sm:text-left text-[11px] leading-tight">
              <div className="font-semibold">An official workspace of {displayOrg}</div>
              <div className="opacity-80">&copy; {displayOrg}</div>
            </div>
          </div>

          <div className="flex flex-wrap justify-center gap-x-3 gap-y-1.5 text-[11px] sm:text-[12px]">
            <button
              type="button"
              onClick={onSignOut}
              className="hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <span>{displayBrand}.org Home</span>
              <span>&#8599;</span>
            </button>
            <span className="opacity-50">|</span>
            <button
              type="button"
              onClick={() => onOpenModal('terms')}
              className="hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <span>Terms of Use</span>
              <span>&#8599;</span>
            </button>
            <span className="opacity-50">|</span>
            <button
              type="button"
              onClick={() => onOpenModal('privacy')}
              className="hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <span>Privacy Policy</span>
              <span>&#8599;</span>
            </button>
            <span className="opacity-50">|</span>
            <button
              type="button"
              onClick={() => onOpenModal('accessibility')}
              className="hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <span>Accessibility</span>
              <span>&#8599;</span>
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
};
