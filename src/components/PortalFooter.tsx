import React from 'react';
import type { IdpView } from '../types/portal';
import type { ModalInfoKey } from './InfoModal';

interface PortalFooterProps {
  brandName: string;
  footerTagline: string;
  orgName: string;
  onNavigateIdp: (view: IdpView) => void;
  onOpenModal: (key: ModalInfoKey) => void;
}

export const PortalFooter: React.FC<PortalFooterProps> = ({
  brandName,
  footerTagline,
  orgName,
  onNavigateIdp,
  onOpenModal,
}) => {
  const displayBrand = brandName.trim() || 'LOVE';
  const displayTagline = footerTagline.trim() || 'An official workspace portal';
  const displayOrg = orgName.trim() || `${displayBrand} Organization`;

  return (
    <footer className="bg-[#4A4A4A] text-white mx-5 mb-6 sm:mx-0 sm:mb-0 px-5 py-7 sm:py-8 text-center mt-auto no-print">
      <div className="max-w-5xl mx-auto">
        <div className="text-[26px] sm:text-[28px] font-extrabold tracking-[1px] leading-tight mb-1 uppercase">
          {displayBrand.toUpperCase()}
        </div>
        <div className="text-[13px] font-semibold mb-1">{displayTagline}</div>
        <div className="text-[11px] opacity-90 mb-5">&copy; 2026 {displayOrg}</div>

        <nav className="flex flex-wrap justify-center items-center gap-x-3 gap-y-2 text-[12px]" aria-label="Footer links">
          <button
            type="button"
            onClick={() => onNavigateIdp('step1')}
            className="text-white hover:underline inline-flex items-center gap-1 bg-transparent border-0 p-0 cursor-pointer"
          >
            <span>Home</span>
            <span>&#8599;</span>
          </button>
          <span className="opacity-50">|</span>
          <button
            type="button"
            onClick={() => onOpenModal('terms')}
            className="text-white hover:underline inline-flex items-center gap-1 bg-transparent border-0 p-0 cursor-pointer"
          >
            <span>Terms of Use</span>
            <span>&#8599;</span>
          </button>
          <span className="opacity-50">|</span>
          <button
            type="button"
            onClick={() => onOpenModal('privacy')}
            className="text-white hover:underline inline-flex items-center gap-1 bg-transparent border-0 p-0 cursor-pointer"
          >
            <span>Privacy Policy</span>
            <span>&#8599;</span>
          </button>
          <span className="opacity-50">|</span>
          <button
            type="button"
            onClick={() => onOpenModal('accessibility')}
            className="text-white hover:underline inline-flex items-center gap-1 bg-transparent border-0 p-0 cursor-pointer"
          >
            <span>Accessibility</span>
            <span>&#8599;</span>
          </button>
          <span className="opacity-50">|</span>
          <button
            type="button"
            onClick={() => onOpenModal('translate')}
            className="text-white hover:underline inline-flex items-center gap-1 bg-transparent border-0 p-0 cursor-pointer"
          >
            <span>Translate</span>
          </button>
          <span className="opacity-50">|</span>
          <button
            type="button"
            onClick={() => onOpenModal('security')}
            className="text-white hover:underline inline-flex items-center gap-1 bg-transparent border-0 p-0 cursor-pointer"
          >
            <span>Security</span>
            <span>&#8599;</span>
          </button>
        </nav>
      </div>
    </footer>
  );
};
