import React, { useEffect } from 'react';
import type { ModalInfoKey } from './PortalHeader';

interface InfoModalProps {
  modalKey: ModalInfoKey | null;
  brandName: string;
  onClose: () => void;
}

export const InfoModal: React.FC<InfoModalProps> = ({ modalKey, brandName, onClose }) => {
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
    terms: {
      title: 'Terms of Use',
      paragraphs: [
        <p key="t1">
          Welcome to the <strong>{displayBrand}</strong> Workspace Portal. By signing in, you agree to use organizational systems responsibly and in accordance with authorized access roles.
        </p>,
        <p key="t2">
          Credentials are personal and must not be shared across team members or third-party applications without explicit administrative approval.
        </p>,
      ],
    },
    privacy: {
      title: 'Privacy Policy',
      paragraphs: [
        <p key="p1">
          Your authentication session logs (timestamp, IP address, and browser metadata) are collected strictly for security auditing and verification review.
        </p>,
        <p key="p2">
          Personal profile and bio data details are stored securely and never sold or distributed to external marketing entities.
        </p>,
      ],
    },
    accessibility: {
      title: 'Accessibility Statement',
      paragraphs: [
        <p key="a1">
          This interface is engineered to meet <strong>WCAG 2.1 Level AA</strong> standards, featuring high-contrast typography, semantic form labels, visible focus indicators, and full keyboard navigation support.
        </p>,
      ],
    },
    security: {
      title: 'Security & Compliance',
      paragraphs: [
        <p key="s1">
          All authentication traffic is protected using encrypted transport. Inactive workspace sessions automatically time out to safeguard sensitive organizational records.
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
    help: {
      title: 'Help & Support Center',
      paragraphs: [
        <p key="h1">
          <strong>Locked out of your account?</strong> Use the <em>Forgot password?</em> link on the Sign In screen to trigger an automated email recovery link.
        </p>,
        <p key="h2">
          For claimant verification status or role permissions, contact your organization administrator.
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
      aria-labelledby="modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white w-full max-w-[380px] sm:max-w-[400px] rounded-xl shadow-xl border border-gray-200 overflow-hidden view-panel">
        <div className="flex items-center justify-between px-4 sm:px-5 py-3 border-b border-gray-200 bg-[#FAFAFA]">
          <h2 id="modal-title" className="text-[14px] sm:text-[15px] font-bold text-[#333333]">
            {active.title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="text-gray-500 hover:text-gray-800 p-1 rounded"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
        <div className="px-4 sm:px-5 py-3.5 text-[12.5px] text-[#595959] leading-relaxed space-y-2 max-h-[60vh] overflow-y-auto">
          {active.paragraphs}
        </div>
        <div className="px-4 sm:px-5 py-2.5 border-t border-gray-200 bg-[#FAFAFA] flex justify-end">
          <button type="button" onClick={onClose} className="proto-pill-btn !py-1.5 !px-4 !text-[12px]">
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
