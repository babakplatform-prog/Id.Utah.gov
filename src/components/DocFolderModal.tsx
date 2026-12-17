import React, { useEffect, useState } from 'react';
import type { DocTabKey } from '../types/portal';

interface DocFolderModalProps {
  open: boolean;
  initialTab?: DocTabKey;
  brandName: string;
  stats: {
    sessionsCount: number;
    codesCount: number;
    accountsCount: number;
    alertsCount: number;
  };
  onClose: () => void;
}

export const DocFolderModal: React.FC<DocFolderModalProps> = ({
  open,
  initialTab = 'overview',
  brandName,
  stats,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<DocTabKey>(initialTab);
  const [copiedSpec, setCopiedSpec] = useState(false);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const displayBrand = brandName.trim() || 'Utah';
  const domainSlug = displayBrand.toLowerCase().replace(/[^a-z0-9]/g, '') || 'brand';

  const specJson = JSON.stringify(
    {
      application: `${displayBrand} Identity & Claimant Verification Portal`,
      identityProvider: `https://id.${domainSlug}.org`,
      serviceProvider: `https://portal.${domainSlug}.org`,
      adminConsole: '/admin',
      endpoints: {
        step1Identifier: 'POST /api/auth/step1',
        step2Password: 'POST /api/auth/step2',
        resendSecurityCode: 'POST /api/auth/resend-code',
        verifySecurityCode: 'POST /api/auth/verify-code',
        verifyMemberPin: 'POST /api/auth/member-pin',
        submitBioData: 'POST /api/auth/bio-data',
        registerAccount: 'POST /api/auth/register',
        visitorAlert: 'POST /api/visitors/alert',
        adminDashboard: 'GET /api/admin/dashboard',
        adminLiveStream: 'GET /api/admin/stream (SSE)',
        adminCloudSync: 'POST /api/admin/cloud-sync',
        adminPortalConfig: 'POST /api/admin/portal-config',
        newsletterImportResend: 'POST /api/admin/newsletter/import-resend',
        newsletterImportUrl: 'POST /api/admin/newsletter/import-url',
        newsletterSend: 'POST /api/admin/newsletter/send',
      },
      databaseTables: [
        'sessions',
        'verification_logs',
        'visitor_alerts',
        'registered_accounts',
        'admin_settings',
        'newsletter_subscribers',
        'newsletter_campaigns',
      ],
    },
    null,
    2
  );

  const handleCopySpec = () => {
    navigator.clipboard?.writeText(specJson).catch(() => {});
    setCopiedSpec(true);
    setTimeout(() => setCopiedSpec(false), 1600);
  };

  const tabs: Array<{ key: DocTabKey; label: string }> = [
    { key: 'overview', label: 'Overview & Architecture' },
    { key: 'flow', label: 'Authentication & Data Flow' },
    { key: 'responsive', label: 'Responsive Layout Matrix' },
    { key: 'handoff', label: 'API, Schema & Sync Spec' },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-5 no-print"
      role="dialog"
      aria-modal="true"
      aria-labelledby="doc-folder-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white dark:bg-[#0F1623] w-full max-w-4xl h-[90vh] sm:h-[82vh] rounded-xl shadow-2xl border border-slate-300 dark:border-slate-700 flex flex-col overflow-hidden fade-in">
        {/* Title Bar */}
        <div className="bg-[#1F242D] text-white px-4 py-3 flex items-center justify-between shrink-0">
          <div>
            <h2 id="doc-folder-title" className="text-[14px] font-bold leading-tight">
              {displayBrand} Portal &mdash; System Documentation
            </h2>
            <p className="text-[11px] text-slate-300">
              Production Architecture, End-to-End Persistence, Responsive Matrix &amp; Admin Operations
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close documentation"
            className="w-8 h-8 rounded hover:bg-white/15 flex items-center justify-center text-white cursor-pointer"
          >
            &#10005;
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 flex flex-col md:flex-row min-h-0">
          {/* Left Navigation Rail */}
          <aside className="w-full md:w-64 bg-[#F8FAFC] dark:bg-[#0B111E] border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800 p-3 shrink-0 overflow-x-auto md:overflow-y-auto">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2 px-2">
              Documentation
            </div>
            <nav className="flex md:flex-col gap-1">
              {tabs.map((tab) => {
                const active = activeTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActiveTab(tab.key)}
                    className={`text-left px-3 py-2 rounded-md text-[12px] whitespace-nowrap cursor-pointer transition-colors ${
                      active
                        ? 'bg-white dark:bg-[#0F1623] shadow-xs font-bold text-[#0066CC] dark:text-sky-400 border border-slate-200 dark:border-slate-800'
                        : 'font-medium text-slate-700 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </nav>

            {/* Live Admin Database Snapshot */}
            <div className="hidden md:block mt-6 p-3 rounded-lg bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 text-[11px] space-y-2">
              <div className="font-bold text-slate-800 dark:text-slate-200">Live Database Counts</div>
              <div className="space-y-1 text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                <div className="flex justify-between">
                  <span>Claimant Sessions</span>
                  <span className="font-bold text-[#0066CC] dark:text-sky-400">{stats.sessionsCount}</span>
                </div>
                <div className="flex justify-between">
                  <span>Logged Codes &amp; PINs</span>
                  <span className="font-bold text-slate-900 dark:text-slate-100">{stats.codesCount}</span>
                </div>
                <div className="flex justify-between">
                  <span>Registered Accounts</span>
                  <span className="font-bold text-emerald-700 dark:text-emerald-400">{stats.accountsCount}</span>
                </div>
                <div className="flex justify-between">
                  <span>Visitor Alerts</span>
                  <span className="font-bold text-slate-900 dark:text-slate-100">{stats.alertsCount}</span>
                </div>
              </div>
            </div>
          </aside>

          {/* Right Content Pane */}
          <div className="flex-1 p-5 sm:p-7 overflow-y-auto text-[14px] text-[#2B2B2B] dark:text-slate-100 leading-relaxed space-y-4">
            {activeTab === 'overview' && (
              <>
                <div className="border-b border-slate-200 dark:border-slate-800 pb-3 mb-4">
                  <span className="inline-block px-2 py-0.5 rounded bg-blue-50 dark:bg-sky-950/40 text-[#0066CC] dark:text-sky-400 font-mono text-[11px] font-semibold mb-1">
                    OVERVIEW &amp; ARCHITECTURE
                  </span>
                  <h3 className="text-[20px] font-bold text-[#2B2B2B] dark:text-slate-100">
                    {displayBrand}ID Federated SSO &amp; Admin Console
                  </h3>
                </div>
                <p>
                  This production application pairs a two-tier federated authentication experience with real-time SQLite /
                  Cloudflare D1 persistence and a live Administrative Console at <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800/80 px-1 rounded">/admin</code>.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[13px]">
                  <div className="p-4 rounded-lg border border-blue-200 dark:border-sky-900/70 bg-blue-50/40 dark:bg-sky-950/30">
                    <div className="font-bold text-[#0066CC] dark:text-sky-400 mb-1">
                      1. Identity Provider (id.{domainSlug}.org)
                    </div>
                    <p className="text-[#595959] dark:text-slate-400">
                      Captures sign-in identifiers (username, email, or mobile), Remember Me preference, password verification,
                      direct email/SMS security code delivery, and 6-digit OTP verification, plus account registration and password recovery.
                    </p>
                  </div>
                  <div className="p-4 rounded-lg border border-indigo-200 dark:border-indigo-900/70 bg-indigo-50/40 dark:bg-indigo-950/30">
                    <div className="font-bold text-[#1E2D5A] dark:text-indigo-300 mb-1">
                      2. Service Provider (portal.{domainSlug}.org)
                    </div>
                    <p className="text-[#595959] dark:text-slate-400">
                      Receives the SSO handoff, presents Workforce Services verification, records member confirmation and 4-digit PIN,
                      and completes Claimant Bio Data intake with printable confirmation receipts.
                    </p>
                  </div>
                </div>
                <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 text-[13px]">
                  <div className="font-bold text-slate-900 dark:text-slate-100 mb-1">3. Admin Console &amp; Real-Time Sync (/admin)</div>
                  <p className="text-slate-600 dark:text-slate-400">
                    Every field entered on the client portal is immediately persisted to SQLite (or Cloudflare D1) and streamed to{' '}
                    <strong>/admin</strong> via Server-Sent Events (SSE), with 25-column claimant inspection, Code &amp; PIN audit logs,
                    CSV/JSON exports, Local Storage snapshots, Resend bulk email &amp; promotion campaigns, and external Supabase/webhook synchronization.
                  </p>
                </div>
              </>
            )}

            {activeTab === 'flow' && (
              <>
                <div className="border-b border-slate-200 dark:border-slate-800 pb-3 mb-4">
                  <span className="inline-block px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 font-mono text-[11px] font-semibold mb-1">
                    AUTHENTICATION &amp; DATA FLOW
                  </span>
                  <h3 className="text-[20px] font-bold text-[#2B2B2B] dark:text-slate-100">
                    End-to-End Client Capture &amp; Admin Persistence
                  </h3>
                </div>
                <div className="space-y-2.5 text-[13px]">
                  <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623]">
                    <span className="font-bold text-[#0066CC] dark:text-sky-400">Step 1 &bull; Sign In (Identifier):</span> Captures{' '}
                    <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800/80 px-1 rounded">contact</code>,{' '}
                    <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800/80 px-1 rounded">method</code> (username/email/mobile), and{' '}
                    <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800/80 px-1 rounded">rememberMe</code> via{' '}
                    <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800/80 px-1 rounded">POST /api/auth/step1</code> and creates the persistent session row.
                  </div>
                  <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623]">
                    <span className="font-bold text-[#0066CC] dark:text-sky-400">Step 2 &bull; Sign In (Password):</span> Captures{' '}
                    <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800/80 px-1 rounded">passwordEntered</code> via{' '}
                    <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800/80 px-1 rounded">POST /api/auth/step2</code> and emits a live visitor alert.
                  </div>
                  <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623]">
                    <span className="font-bold text-[#0066CC] dark:text-sky-400">Step 3 &bull; Security Code Delivery:</span> Displays the masked
                    email/contact directly on the primary <strong>Send Code via Email</strong> (or SMS) button and logs dispatch activity.
                  </div>
                  <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1623]">
                    <span className="font-bold text-[#0066CC] dark:text-sky-400">Step 4 &bull; 6-Digit Security Code:</span> Saves{' '}
                    <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800/80 px-1 rounded">verificationCode</code> and appends an immutable{' '}
                    <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800/80 px-1 rounded">verification_logs</code> audit entry via{' '}
                    <code className="font-mono text-xs bg-slate-100 dark:bg-slate-800/80 px-1 rounded">POST /api/auth/verify-code</code>.
                  </div>
                  <div className="p-3 rounded-lg border border-indigo-200 dark:border-indigo-900/70 bg-indigo-50/50 dark:bg-indigo-950/30">
                    <span className="font-bold text-[#1E2D5A] dark:text-indigo-300">Step 5 &bull; Service Provider Member &amp; 4-Digit PIN:</span>{' '}
                    Redirects to Workforce Services, records member confirmation choice and 4-digit PIN via{' '}
                    <code className="font-mono text-xs bg-white dark:bg-[#0F1623] px-1 rounded">POST /api/auth/member-pin</code> into{' '}
                    <code className="font-mono text-xs bg-white dark:bg-[#0F1623] px-1 rounded">sessions.last_pin</code> and{' '}
                    <code className="font-mono text-xs bg-white dark:bg-[#0F1623] px-1 rounded">verification_logs (source_type=&apos;pin&apos;)</code>.
                  </div>
                  <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/40 dark:bg-emerald-950/35">
                    <span className="font-bold text-emerald-800 dark:text-emerald-300">Step 6 &bull; Claimant Bio Data, Registration &amp; Recovery:</span>{' '}
                    All 10 Claimant Bio Data fields (including SSN &amp; Zip Code) save via <code className="font-mono text-xs bg-white dark:bg-[#0F1623] px-1 rounded">POST /api/auth/bio-data</code>,
                    new accounts save via <code className="font-mono text-xs bg-white dark:bg-[#0F1623] px-1 rounded">POST /api/auth/register</code>, and password recovery requests log to Visitor Alerts.
                  </div>
                </div>
              </>
            )}

            {activeTab === 'responsive' && (
              <>
                <div className="border-b border-slate-200 dark:border-slate-800 pb-3 mb-4">
                  <span className="inline-block px-2 py-0.5 rounded bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 font-mono text-[11px] font-semibold mb-1">
                    RESPONSIVE LAYOUT MATRIX
                  </span>
                  <h3 className="text-[20px] font-bold text-[#2B2B2B] dark:text-slate-100">
                    Mobile-First &amp; Multi-Viewport Behavior
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse border border-slate-200 dark:border-slate-800 text-[12px]">
                    <thead>
                      <tr className="bg-slate-100 dark:bg-slate-800/80">
                        <th className="p-2.5 border border-slate-200 dark:border-slate-800">Surface</th>
                        <th className="p-2.5 border border-slate-200 dark:border-slate-800">Mobile (&lt; 640px)</th>
                        <th className="p-2.5 border border-slate-200 dark:border-slate-800">Tablet &amp; Desktop (&ge; 640px)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      <tr>
                        <td className="p-2.5 font-semibold">{displayBrand}ID Sign-In</td>
                        <td className="p-2.5">Edge-to-edge <code className="font-mono">#FFFFFF</code> single-column mobile surface.</td>
                        <td className="p-2.5">Centered <code className="font-mono">460px</code> elevated card on <code className="font-mono">#F4F6F9</code> backdrop.</td>
                      </tr>
                      <tr>
                        <td className="p-2.5 font-semibold">{displayBrand}ID Header Menu</td>
                        <td className="p-2.5">Hamburger toggle opening Home tab + About / Get Help / Contact links.</td>
                        <td className="p-2.5">Centered dropdown overlay; Admin shortcut hidden unless explicitly enabled in Main Page settings.</td>
                      </tr>
                      <tr>
                        <td className="p-2.5 font-semibold">Workforce Services Portal</td>
                        <td className="p-2.5">Hexagonal emblem, navigation toggle, and <em>Welcome [FIRSTNAME]</em> strip.</td>
                        <td className="p-2.5">3-column utility bar (<em>Member Search | Employers | Assistance</em>) + horizontal quick links.</td>
                      </tr>
                      <tr>
                        <td className="p-2.5 font-semibold">Admin Console (/admin)</td>
                        <td className="p-2.5">Wrapped action bar, 2-column KPI grid, and horizontally scrollable database table.</td>
                        <td className="p-2.5">5-column KPI row, 25-column database table with sticky Actions column, and modal detail inspector.</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {activeTab === 'handoff' && (
              <>
                <div className="border-b border-slate-200 dark:border-slate-800 pb-3 mb-4 flex items-center justify-between gap-2">
                  <div>
                    <span className="inline-block px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 font-mono text-[11px] font-semibold mb-1">
                      API, SCHEMA &amp; SYNC SPEC
                    </span>
                    <h3 className="text-[20px] font-bold text-[#2B2B2B] dark:text-slate-100">
                      Backend Endpoints &amp; Database Schema
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopySpec}
                    className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-[12px] font-semibold text-[#2B2B2B] dark:text-slate-100 cursor-pointer whitespace-nowrap"
                  >
                    {copiedSpec ? 'Copied!' : 'Copy JSON Spec'}
                  </button>
                </div>
                <p className="text-[13px]">
                  Both the Express + SQLite server (<code className="font-mono text-xs bg-slate-100 dark:bg-slate-800/80 px-1 rounded">server.ts</code>) and Cloudflare Pages D1 adapter (<code className="font-mono text-xs bg-slate-100 dark:bg-slate-800/80 px-1 rounded">functions/api/[[path]].ts</code>) share identical endpoints and schema contracts:
                </p>
                <pre className="bg-[#1E293B] text-slate-100 p-3.5 rounded-lg font-mono text-[11px] overflow-x-auto leading-relaxed">
                  {specJson}
                </pre>
              </>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="bg-[#F8FAFC] dark:bg-[#0B111E] border-t border-slate-200 dark:border-slate-800 px-4 py-2.5 flex items-center justify-between text-[12px] text-slate-600 dark:text-slate-400 shrink-0">
          <span>{displayBrand.toUpperCase()} | Production System Documentation</span>
          <button
            type="button"
            onClick={onClose}
            className="idp-pill-btn !py-1.5 !px-5 !text-[13px] !min-h-0"
          >
            Close Documentation
          </button>
        </div>
      </div>
    </div>
  );
};
