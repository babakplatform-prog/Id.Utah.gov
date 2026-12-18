import React from 'react';
import type { IdpView } from '../types/portal';
import type { ModalInfoKey } from './InfoModal';

interface PortalHeaderProps {
  brandName: string;
  portalSubtitle: string;
  menuOpen: boolean;
  showAdminLinkInMenu: boolean;
  onToggleMenu: (forceState?: boolean) => void;
  onNavigateIdp: (view: IdpView) => void;
  onOpenModal: (key: ModalInfoKey) => void;
  onOpenAdmin: () => void;
}

export const PortalHeader: React.FC<PortalHeaderProps> = ({
  brandName,
  portalSubtitle,
  menuOpen,
  showAdminLinkInMenu,
  onToggleMenu,
  onNavigateIdp,
  onOpenModal,
  onOpenAdmin,
}) => {
  const displayBrand = brandName.trim() || 'Utah';
  const displaySubtitle = portalSubtitle.trim() || 'An official website';

  return (
    <header className="w-full bg-white border-b border-[#E5E7EB] relative z-40 no-print">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-2">
        {/* Left: BRAND | BrandID Lockup */}
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={() => onNavigateIdp('step1')}
            className="flex flex-col text-left leading-[1.1] focus:outline-none cursor-pointer min-w-0"
          >
            <span className="text-[19px] sm:text-[22px] font-extrabold tracking-[0.4px] idp-text-primary uppercase truncate">
              {displayBrand.toUpperCase()}
            </span>
            <span className="text-[11px] sm:text-[11.5px] font-medium idp-text-primary truncate">
              {displaySubtitle}
            </span>
          </button>

          <div className="w-[1px] h-7 bg-[#CCCCCC] shrink-0" />

          <button
            type="button"
            onClick={() => onNavigateIdp('step1')}
            className="inline-flex items-center gap-1.5 idp-bg-badge px-2.5 sm:px-3 py-1 rounded-full font-bold text-[14px] sm:text-[16px] text-[#2B2B2B] focus:outline-none cursor-pointer shrink-0 whitespace-nowrap"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="idp-text-primary shrink-0"
            >
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <circle cx="12" cy="13" r="3" />
              <path d="M7 20c0-2.5 2.2-4 5-4s5 1.5 5 4" />
            </svg>
            <div>
              <span>{displayBrand}</span>
              <span className="idp-text-primary">ID</span>
            </div>
          </button>
        </div>

        {/* Right: Hamburger / Close Toggle Button (44x44px touch target) */}
        <button
          type="button"
          id="idp-menu-btn"
          onClick={() => onToggleMenu()}
          aria-expanded={menuOpen}
          aria-label="Toggle main menu"
          className="w-11 h-11 rounded-md border border-transparent hover:border-gray-200 flex items-center justify-center text-[#2B2B2B] focus:outline-none transition-colors cursor-pointer shrink-0"
        >
          {menuOpen ? (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          ) : (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
          )}
        </button>
      </div>

      {/* Dropdown Main Menu Overlay */}
      {menuOpen && (
        <div
          id="idp-menu-overlay"
          className="fixed inset-x-0 top-16 bottom-0 z-40 bg-black/55 backdrop-blur-[2px] px-3 sm:px-6 pt-3 overflow-y-auto"
          onClick={(e) => {
            if (e.target === e.currentTarget) onToggleMenu(false);
          }}
        >
          <div className="max-w-[440px] mx-auto bg-white rounded-xl shadow-2xl overflow-hidden fade-in border border-gray-200 mb-6">
            {/* Top Home Icon Tab with Active Blue Underline */}
            <div className="bg-[#F3F4F6] border-b border-gray-200 flex justify-center pt-3">
              <button
                type="button"
                onClick={() => {
                  onToggleMenu(false);
                  onNavigateIdp('step1');
                }}
                className="pb-2.5 px-6 border-b-[3px] idp-border-primary text-[#2B2B2B] focus:outline-none cursor-pointer"
                aria-label="Home"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                  <polyline points="9 22 9 12 15 12 15 22" />
                </svg>
              </button>
            </div>

            {/* Menu Body */}
            <div className="p-5">
              <div className="text-[14px] font-medium text-[#2B2B2B] mb-3">Main Menu</div>
              <ul className="border-l border-gray-200 pl-4 space-y-3.5 text-[14px] text-[#2B2B2B]">
                <li>
                  <button
                    type="button"
                    onClick={() => {
                      onToggleMenu(false);
                      onOpenModal('about');
                    }}
                    className="hover:underline text-left cursor-pointer"
                  >
                    About
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => {
                      onToggleMenu(false);
                      onOpenModal('help');
                    }}
                    className="inline-flex items-center gap-1.5 hover:underline text-left cursor-pointer"
                  >
                    <span>Get Help</span>
                    <span className="idp-text-primary text-xs">&#8599;</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => {
                      onToggleMenu(false);
                      onOpenModal('contact');
                    }}
                    className="inline-flex items-center gap-1.5 hover:underline text-left cursor-pointer"
                  >
                    <span>Contact</span>
                    <span className="idp-text-primary text-xs">&#8599;</span>
                  </button>
                </li>
                {showAdminLinkInMenu && (
                  <li>
                    <button
                      type="button"
                      onClick={() => {
                        onToggleMenu(false);
                        onOpenAdmin();
                      }}
                      className="inline-flex items-center gap-1.5 font-semibold text-[#1E2D5A] hover:underline text-left cursor-pointer"
                    >
                      <span>Admin Panel &amp; Database</span>
                      <span className="text-xs">&rarr;</span>
                    </button>
                  </li>
                )}
              </ul>
            </div>
          </div>
        </div>
      )}
    </header>
  );
};
