import React, { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Database,
  Download,
  Server,
} from 'lucide-react';

interface HostAfricaMigrationCardProps {
  onExportSubscribersCsv: () => void | Promise<void>;
  isExporting?: boolean;
  totalSubscribers?: number;
}

const CPANEL_ENV_CHECKLIST = [
  'NODE_ENV=production',
  'ADMIN_ACCESS_CODE=<your-admin-access-code>',
  'ADMIN_SESSION_SECRET=<32-char-random-secret>',
  'UNSUBSCRIBE_SECRET=<32-char-random-secret>',
  'DATA_DIR=/home/<cpanel-user>/abudant-data',
  'RESEND_API_KEY=<your-resend-key>',
  'BREVO_API_KEY=<your-brevo-key>',
  'ELASTICEMAIL_API_KEY=<your-elasticemail-key>',
  'ELASTICEMAIL_FROM_EMAIL=hello@departmentofworkforceservices.com.ng',
  'MAILTRAP_API_KEY=<your-mailtrap-key>',
].join('\n');

export const HostAfricaMigrationCard: React.FC<HostAfricaMigrationCardProps> = ({
  onExportSubscribersCsv,
  isExporting = false,
  totalSubscribers = 0,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [copiedEnv, setCopiedEnv] = useState(false);

  const handleCopyEnvTemplate = async () => {
    try {
      await navigator.clipboard.writeText(CPANEL_ENV_CHECKLIST);
      setCopiedEnv(true);
      window.setTimeout(() => setCopiedEnv(false), 2000);
    } catch {
      // Clipboard blocked in iframe
    }
  };

  return (
    <section className="bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
      <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <Server className="w-4 h-4 text-[#0F2A44] dark:text-teal-400 shrink-0" />
            <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">
              Move Off Cloudflare → HostAfrica cPanel (No D1 / Worker Limits)
            </h3>
            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300">
              cPanel Node.js Ready
            </span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Run directly on your HostAfrica cPanel Node.js Selector with local SQLite storage (no 100k/day D1 cap, no 50-subrequest limit).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isExporting}
            onClick={() => void onExportSubscribersCsv()}
            className="inline-flex items-center gap-1.5 min-h-[36px] sm:min-h-0 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-800 dark:text-slate-200 disabled:opacity-50 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#2563EB] dark:text-sky-400" />
            <span>
              {isExporting
                ? 'Exporting CSV...'
                : `Export Contacts CSV${totalSubscribers > 0 ? ` (${totalSubscribers.toLocaleString()})` : ''}`}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 min-h-[36px] sm:min-h-0 px-3 py-1.5 rounded-lg bg-[#0F2A44] hover:bg-[#173B5E] text-white text-[11px] font-semibold cursor-pointer"
          >
            <span>{expanded ? 'Hide cPanel Steps' : 'View cPanel Steps'}</span>
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="px-4 pb-4 pt-2 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs text-slate-700 dark:text-slate-300">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-1">
              <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Database className="w-3.5 h-3.5 text-[#2563EB] dark:text-sky-400" />
                <span>1. Build &amp; Upload</span>
              </div>
              <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                Run <code className="px-1 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 font-mono text-[10.5px]">npm run build:cpanel</code>, then upload <code className="font-mono">app.cjs</code>, <code className="font-mono">server.cjs</code>, <code className="font-mono">dist/</code>, and <code className="font-mono">package.json</code> to your cPanel app folder (e.g. <code className="font-mono">abudant-app</code>).
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-1">
              <div className="font-bold text-slate-900 dark:text-white">2. Setup Node.js App</div>
              <ul className="text-[11px] space-y-0.5 text-slate-600 dark:text-slate-400">
                <li>• Node.js version: <strong className="text-slate-800 dark:text-slate-200">22.x</strong> (native SQLite)</li>
                <li>• Mode: <strong className="text-slate-800 dark:text-slate-200">Production</strong></li>
                <li>• Startup file: <code className="font-mono text-slate-900 dark:text-slate-100">app.cjs</code></li>
                <li>• Click <strong>Run NPM Install</strong> → <strong>Restart</strong></li>
              </ul>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-1">
              <div className="font-bold text-slate-900 dark:text-white">3. Keep DNS &amp; Import CSV</div>
              <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                Point only your web <code className="font-mono">A</code> record to HostAfrica (keep all SPF / DKIM / DMARC records untouched). Then import the CSV backup into your new HostAfrica URL and split into 50-contact groups.
              </p>
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-950 text-slate-200 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-300">
                Environment Variables to Add in cPanel &rarr; Setup Node.js App (full guide in <code>HOSTAFRICA_CPANEL_DEPLOY.md</code>)
              </span>
              <button
                type="button"
                onClick={() => void handleCopyEnvTemplate()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[10.5px] font-semibold text-white cursor-pointer"
              >
                {copiedEnv ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copiedEnv ? 'Copied' : 'Copy Template'}</span>
              </button>
            </div>
            <pre className="text-[10.5px] font-mono overflow-x-auto leading-relaxed text-slate-300 whitespace-pre">
              {CPANEL_ENV_CHECKLIST}
            </pre>
          </div>
        </div>
      )}
    </section>
  );
};
