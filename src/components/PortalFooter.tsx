import React from 'react';
import type { PortalView } from '../types/portal';
import type { ModalInfoKey } from './PortalHeader';

interface PortalFooterProps {
  brandName: string;
  footerTagline: string;
  orgName: string;
  onNavigate: (view: PortalView) => void;
  onOpenModal: (key: ModalInfoKey) => void;
}

export const PortalFooter: React.FC<PortalFooterProps> = ({
  brandName,
  footerTagline,
  orgName,
  onNavigate,
  onOpenModal,
}) => {
  const displayBrand = brandName.trim() || 'LOVE';
  const displayTagline = footerTagline.trim() || 'An official workspace portal';
  const displayOrg = orgName.trim() || `${displayBrand} Organization`;

  return (
    <footer className="bg-[#4A4A4A] text-white mx-4 sm:mx-5 mb-4 sm:mb-5 px-4 sm:px-5 py-5 rounded-lg text-center">
      <div className="text-[17px] sm:text-[18px] font-extrabold tracking-[0.8px] leading-tight mb-0.5 uppercase">
        {displayBrand.toUpperCase()}
      </div>
      <div className="text-[11.5px] sm:text-[12px] font-semibold mb-0.5">{displayTagline}</div>
      <div className="text-[10.5px] sm:text-[11px] opacity-85 mb-3.5">
        &copy; 2026 {displayOrg}
      </div>

      <nav className="flex flex-wrap justify-center items-center gap-x-2.5 gap-y-1.5 text-[11px] sm:text-[11.5px]" aria-label="Footer links">
        <button
          type="button"
          onClick={() => onNavigate('signin-step1')}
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
          onClick={() => onOpenModal('security')}
          className="text-white hover:underline inline-flex items-center gap-1 bg-transparent border-0 p-0 cursor-pointer"
        >
          <span>Security</span>
          <span>&#8599;</span>
        </button>
      </nav>
    </footer>
  );
};
