import React, { useEffect } from 'react';

export type ModalInfoKey =
  | 'about'
  | 'help'
  | 'contact'
  | 'where-code'
  | 'pin-help'
  | 'not-me'
  | 'terms'
  | 'privacy'
  | 'accessibility'
  | 'translate'
  | 'security'
  | 'status'
  | 'sp-directory'
  | 'sp-orgs'
  | 'sp-assistance'
  | 'location-search';

interface InfoModalProps {
  modalKey: ModalInfoKey | null;
  brandName: string;
  locationQuery?: string;
  onClose: () => void;
}

export const InfoModal: React.FC<InfoModalProps> = ({
  modalKey,
  brandName,
  locationQuery = '84088',
  onClose,
}) => {
  const displayBrand = brandName.trim() || 'LOVE';

  useEffect(() => {
    if (!modalKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalKey, onClose]);

  if (!modalKey) return null;

  const content: Record<ModalInfoKey, { title: string; paragraphs: React.ReactNode[] }> = {
    about: {
      title: `About ${displayBrand}ID`,
      paragraphs: [
        <p key="ab1">
          <strong>{displayBrand}ID</strong> provides unified Single Sign-On (SSO) and multi-factor authentication across all connected organizational portals.
        </p>,
      ],
    },
    help: {
      title: 'Get Help',
      paragraphs: [
        <p key="h1">
          Enter your registered username, email address, or phone number on Step 1, verify your password, and enter the 6-digit security code sent to your verified contact.
        </p>,
        <p key="h2">
          Locked out? Use <em>Forgot password?</em> on the Sign In view to trigger recovery instructions.
        </p>,
      ],
    },
    contact: {
      title: 'Contact Support',
      paragraphs: [
        <p key="c1">
          Workspace Identity Desk &bull; Available 24/7 for account verification and PIN recovery assistance.
        </p>,
      ],
    },
    'where-code': {
      title: 'Where is my Code?',
      paragraphs: [
        <p key="wc1">
          Your 6-digit security code is delivered to your verified email address or mobile number on file. Codes are valid for 15 minutes.
        </p>,
      ],
    },
    'pin-help': {
      title: 'Create / Forgot PIN',
      paragraphs: [
        <p key="ph1">
          Enter your 4-digit numeric PIN to complete member verification on the Workforce Services portal.
        </p>,
      ],
    },
    'not-me': {
      title: 'Account Mismatch Reported',
      paragraphs: [
        <p key="nm1">
          You selected <em>&ldquo;This is NOT you.&rdquo;</em> For security, please sign out and authenticate with your own {displayBrand}ID credentials.
        </p>,
      ],
    },
    terms: {
      title: 'Terms of Use',
      paragraphs: [
        <p key="t1">
          Standard organizational terms of service and acceptable system use policies apply to all authenticated sessions in the <strong>{displayBrand}</strong> workspace.
        </p>,
      ],
    },
    privacy: {
      title: 'Privacy Policy',
      paragraphs: [
        <p key="p1">
          Authentication signals and verification codes are encrypted in transit and used strictly for identity assurance and verification review.
        </p>,
      ],
    },
    accessibility: {
      title: 'Accessibility Policy',
      paragraphs: [
        <p key="a1">
          Built to <strong>WCAG 2.1 Level AA</strong> contrast, keyboard navigation, and responsive mobile-first standards.
        </p>,
      ],
    },
    translate: {
      title: 'Language Preferences',
      paragraphs: [
        <p key="tr1">
          Multi-language localization is supported across both the Identity Provider and Service Provider portals.
        </p>,
      ],
    },
    security: {
      title: 'Security Notice',
      paragraphs: [
        <p key="s1">
          Protected by multi-factor one-time passcodes, signed SSO assertions, and secondary member PIN verification.
        </p>,
      ],
    },
    status: {
      title: 'Workspace System Status',
      paragraphs: [
        <p key="st1" className="text-emerald-700 font-semibold">
          All Identity Services Operational
        </p>,
        <p key="st2">
          Single Sign-On (SSO), Multi-Factor Verification, and Directory Sync are operating normally with zero active incidents.
        </p>,
      ],
    },
    'sp-directory': {
      title: 'Member Search',
      paragraphs: [
        <p key="sd1">
          Searchable directory of service centers, divisions, and administrative contacts.
        </p>,
      ],
    },
    'sp-orgs': {
      title: 'Divisions & Employers',
      paragraphs: [
        <p key="so1">
          Connected relying-party services federated through {displayBrand}ID Single Sign-On.
        </p>,
      ],
    },
    'sp-assistance': {
      title: 'Member Assistance',
      paragraphs: [
        <p key="sa1">
          Guidance for updating your verified address, phone number, or 4-digit security PIN.
        </p>,
      ],
    },
    'location-search': {
      title: 'Service Locations',
      paragraphs: [
        <p key="ls1">
          Showing nearest Workforce Services locations near <strong>{locationQuery || '84088'}</strong>:
        </p>,
        <p key="ls2" className="font-semibold text-[#2B2B2B]">
          West Jordan Regional Center &bull; 9035 S 1075 W
        </p>,
      ],
    },
  };

  const active = content[modalKey];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="info-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white w-full max-w-[400px] rounded-xl shadow-xl border border-gray-200 overflow-hidden fade-in">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-200 bg-[#FAFAFA]">
          <h3 id="info-modal-title" className="text-[16px] font-bold text-[#2B2B2B]">
            {active.title}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="text-gray-500 hover:text-gray-800 p-1 cursor-pointer"
          >
            &#10005;
          </button>
        </div>
        <div className="px-5 py-4 text-[13px] text-[#595959] leading-relaxed space-y-2.5">
          {active.paragraphs}
        </div>
        <div className="px-5 py-3 border-t border-gray-200 bg-[#FAFAFA] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="idp-pill-btn !py-1.5 !px-5 !text-[13px] !min-h-0"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
