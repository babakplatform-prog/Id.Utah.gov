import React from 'react';
import type { PortalView } from '../types/portal';

export type ModalInfoKey = 'terms' | 'privacy' | 'accessibility' | 'security' | 'status' | 'help';

interface PortalHeaderProps {
  brandName: string;
  portalSubtitle: string;
  drawerOpen: boolean;
  showAdminLinkInMenu: boolean;
  onToggleDrawer: (forceState?: boolean) => void;
  onNavigate: (view: PortalView) => void;
  onOpenModal: (key: ModalInfoKey) => void;
  onOpenAdmin: () => void;
}

export const PortalHeader: React.FC<PortalHeaderProps> = ({
  brandName,
  portalSubtitle,
  drawerOpen,
  showAdminLinkInMenu,
  onToggleDrawer,
  onNavigate,
  onOpenModal,
  onOpenAdmin,
}) => {
  const displayBrand = brandName.trim() || 'LOVE';
  const displaySubtitle = portalSubtitle.trim() || 'Workspace Portal';

  return (
    <>
      <header className="flex items-center justify-between px-4 sm:px-5 py-2.5 border-b border-[#E5E7EB] bg-white z-20">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate('signin-step1')}
            className="flex flex-col text-left leading-[1.1] focus:outline-none group"
          >
            <span className="text-[15px] sm:text-[16px] font-extrabold tracking-[0.4px] theme-text-primary uppercase">
              {displayBrand.toUpperCase()}
            </span>
            <span className="text-[9px] font-medium theme-text-primary">
              {displaySubtitle}
            </span>
          </button>

          <div className="w-[1px] h-5 bg-[#CCCCCC]" />

          <button
            type="button"
            onClick={() => onNavigate('signin-step1')}
            className="inline-flex items-center gap-1.5 theme-bg-badge px-2 py-0.5 rounded-[5px] font-bold text-[12.5px] sm:text-[13px] text-[#333333] focus:outline-none"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="theme-text-primary shrink-0"
            >
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <circle cx="12" cy="13" r="3" />
              <path d="M7 20c0-2.5 2.2-4 5-4s5 1.5 5 4" />
            </svg>
            <div>
              <span>{displayBrand}</span>
              <span className="theme-text-primary">ID</span>
            </div>
          </button>
        </div>

        <button
          type="button"
          id="menu-toggle-btn"
          onClick={() => onToggleDrawer()}
          aria-expanded={drawerOpen}
          aria-label="Toggle workspace navigation menu"
          className="p-1.5 -mr-1.5 rounded-lg text-[#595959] hover:bg-gray-100 focus:outline-none transition-colors"
        >
          {drawerOpen ? (
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          ) : (
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
          )}
        </button>
      </header>

      <div
        id="nav-drawer"
        aria-hidden={!drawerOpen}
        className={`menu-drawer z-10 ${drawerOpen ? 'open visible' : 'invisible pointer-events-none'}`}
      >
        <div className="p-4 sm:p-5">
          <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#595959] mb-2">
            Portal Navigation
          </div>
          <div className="grid grid-cols-2 gap-2 text-[11.5px] sm:text-[12px]">
            <button
              type="button"
              onClick={() => onOpenModal('status')}
              className="flex items-center justify-between px-2.5 py-2 bg-white border border-gray-200 rounded-md hover:border-gray-300 text-left font-medium text-[#333333]"
            >
              <span>System Status</span>
              <span className="text-emerald-600 font-semibold text-[10.5px]">OK</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenModal('help')}
              className="flex items-center justify-between px-2.5 py-2 bg-white border border-gray-200 rounded-md hover:border-gray-300 text-left font-medium text-[#333333]"
            >
              <span>Help Center</span>
              <span className="text-gray-400 text-[10.5px]">&#8599;</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onNavigate('signin-step1');
                onToggleDrawer(false);
              }}
              className="flex items-center justify-between px-2.5 py-2 bg-white border border-gray-200 rounded-md hover:border-gray-300 text-left font-medium text-[#333333]"
            >
              <span>Sign In</span>
              <span className="text-gray-400 text-[10.5px]">&rarr;</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onNavigate('register');
                onToggleDrawer(false);
              }}
              className="flex items-center justify-between px-2.5 py-2 bg-white border border-gray-200 rounded-md hover:border-gray-300 text-left font-medium text-[#333333]"
            >
              <span>Create Account</span>
              <span className="text-gray-400 text-[10.5px]">&rarr;</span>
            </button>
            {showAdminLinkInMenu && (
              <button
                type="button"
                onClick={() => {
                  onToggleDrawer(false);
                  onOpenAdmin();
                }}
                className="col-span-2 flex items-center justify-between px-2.5 py-2 bg-white border border-gray-300 rounded-md hover:border-[#0066CC] text-left font-semibold theme-text-primary"
              >
                <span>Admin Panel &amp; Database</span>
                <span className="text-[10.5px]">&rarr;</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
};
