import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  Eye,
  FileText,
  Mail,
  Monitor,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import type { NewsletterSubscriberRecord } from '../types/portal';
import {
  buildEmailVariableValues,
  buildResendEmailPayload,
  CANONICAL_SITE_URL,
  EMAIL_TEMPLATE_VARIABLES,
  inspectEmailTemplateVariables,
  substituteEmailVariables,
} from '../utils/portalLogic';

interface EmailPreviewModalProps {
  open: boolean;
  onClose: () => void;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  subject: string;
  previewText: string;
  bodyText: string;
  physicalAddress: string;
  campaignType: 'newsletter' | 'promotion';
  ctaLabel: string;
  ctaUrl: string;
  audienceTag: string;
  subscribers: NewsletterSubscriberRecord[];
  resendConfigured: boolean;
  canDispatch: boolean;
  dispatchLabel: string;
  onSendTest?: () => void;
  onConfirmDispatch?: () => void;
}

type PreviewViewMode = 'desktop' | 'mobile' | 'text' | 'html';

export const EmailPreviewModal: React.FC<EmailPreviewModalProps> = ({
  open,
  onClose,
  fromName,
  fromEmail,
  replyTo,
  subject,
  previewText,
  bodyText,
  physicalAddress,
  campaignType,
  ctaLabel,
  ctaUrl,
  audienceTag,
  subscribers,
  resendConfigured,
  canDispatch,
  dispatchLabel,
  onSendTest,
  onConfirmDispatch,
}) => {
  const [viewMode, setViewMode] = useState<PreviewViewMode>('desktop');
  const [recipientSource, setRecipientSource] = useState<'subscriber' | 'custom'>('subscriber');
  const [selectedSubIndex, setSelectedSubIndex] = useState(0);
  const [customName, setCustomName] = useState('Jordan Rivera');
  const [customEmail, setCustomEmail] = useState('jordan.rivera@example.com');
  const [customWave, setCustomWave] = useState(audienceTag || 'wave-1');
  const [copiedHtml, setCopiedHtml] = useState(false);

  const eligibleSubscribers = useMemo(() => {
    const active = subscribers.filter((s) => s.status === 'subscribed');
    if (audienceTag) {
      const tagged = active.filter((s) => s.tags.includes(audienceTag));
      if (tagged.length > 0) return tagged;
    }
    return active;
  }, [subscribers, audienceTag]);

  useEffect(() => {
    if (!open) return;
    if (eligibleSubscribers.length === 0) {
      setRecipientSource('custom');
    } else if (selectedSubIndex >= eligibleSubscribers.length) {
      setSelectedSubIndex(0);
    }
  }, [open, eligibleSubscribers.length, selectedSubIndex]);

  useEffect(() => {
    if (audienceTag) {
      setCustomWave(audienceTag);
    }
  }, [audienceTag]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const activeSample = useMemo(() => {
    if (recipientSource === 'subscriber' && eligibleSubscribers.length > 0) {
      const sub = eligibleSubscribers[Math.min(selectedSubIndex, eligibleSubscribers.length - 1)];
      const waveTag =
        audienceTag || sub.tags.find((t) => t.startsWith('wave-')) || sub.tags[0] || '';
      return {
        name: sub.name,
        email: sub.email,
        waveTag,
        label: sub.name ? `${sub.name} <${sub.email}>` : sub.email,
      };
    }
    return {
      name: customName,
      email: customEmail.trim() || 'subscriber@example.com',
      waveTag: customWave.trim(),
      label: customName.trim()
        ? `${customName.trim()} <${customEmail.trim() || 'subscriber@example.com'}>`
        : customEmail.trim() || 'subscriber@example.com',
    };
  }, [recipientSource, eligibleSubscribers, selectedSubIndex, audienceTag, customName, customEmail, customWave]);

  const sampleUnsubUrl = `${CANONICAL_SITE_URL}/unsubscribe?token=preview-sample-token`;

  const payload = useMemo(
    () =>
      buildResendEmailPayload({
        fromName: fromName || 'Department of Workforce Services',
        fromEmail: fromEmail || 'updates@notify.dws.support',
        replyTo: replyTo || 'support@dws.support',
        toEmail: activeSample.email,
        recipientName: activeSample.name,
        subject: subject || '(No subject entered yet)',
        previewText,
        bodyText: bodyText || '(No message body entered yet)',
        physicalAddress,
        unsubscribeUrl: sampleUnsubUrl,
        preferencesUrl: sampleUnsubUrl,
        campaignType,
        ctaLabel,
        ctaUrl,
        waveTag: activeSample.waveTag,
      }),
    [
      fromName,
      fromEmail,
      replyTo,
      activeSample.email,
      activeSample.name,
      activeSample.waveTag,
      subject,
      previewText,
      bodyText,
      physicalAddress,
      sampleUnsubUrl,
      campaignType,
      ctaLabel,
      ctaUrl,
    ]
  );

  const varContext = useMemo(
    () => ({
      recipientName: activeSample.name,
      toEmail: activeSample.email,
      waveTag: activeSample.waveTag,
      organization: fromName || 'Department of Workforce Services',
      portalUrl: ctaUrl || CANONICAL_SITE_URL,
      unsubscribeUrl: sampleUnsubUrl,
    }),
    [activeSample.name, activeSample.email, activeSample.waveTag, fromName, ctaUrl, sampleUnsubUrl]
  );

  const inspectedVariables = useMemo(
    () =>
      inspectEmailTemplateVariables(
        {
          subject,
          preheader: previewText,
          body: bodyText,
          ctaLabel,
        },
        varContext
      ),
    [subject, previewText, bodyText, ctaLabel, varContext]
  );

  const unknownVariables = useMemo(
    () => inspectedVariables.filter((v) => !v.known),
    [inspectedVariables]
  );

  const resolvedPreheader = useMemo(
    () => substituteEmailVariables(previewText, buildEmailVariableValues(varContext)),
    [previewText, varContext]
  );

  const htmlSizeKb = useMemo(() => {
    const bytes = new TextEncoder().encode(payload.html).length;
    return (bytes / 1024).toFixed(1);
  }, [payload.html]);

  const handleCopyHtml = async () => {
    try {
      await navigator.clipboard.writeText(payload.html);
      setCopiedHtml(true);
      window.setTimeout(() => setCopiedHtml(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-[2px] p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="email-preview-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white dark:bg-[#0F1623] rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Top Modal Header */}
        <div className="px-5 py-4 bg-[#0F2A44] text-white flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-white/10 border border-white/15 flex items-center justify-center shrink-0">
              <Eye className="w-4.5 h-4.5 text-[#E8C97A]" />
            </div>
            <div className="min-w-0">
              <h2 id="email-preview-modal-title" className="text-base font-bold tracking-tight truncate">
                Pre-Dispatch Email Preview &amp; Variable Inspector
              </h2>
              <p className="text-[11.5px] text-slate-300 truncate">
                Inspect exact sandboxed HTML output, resolved personalization tokens, and RFC-8058 compliance headers before sending.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-md bg-white/10 text-slate-100 border border-white/15">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-300" />
              HTML {htmlSizeKb} KB
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close email preview modal"
              className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Modal Body — Split Layout */}
        <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-12 min-h-0">
          {/* Left Rail: Recipient Switcher + Variable Substitution Inspector */}
          <aside className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/70 p-4 space-y-4 overflow-y-auto">
            {/* Recipient Selector Card */}
            <div className="bg-white dark:bg-[#0F1623] rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-3 shadow-2xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider">
                  <User className="w-3.5 h-3.5 text-[#0066CC] dark:text-sky-400" />
                  Preview As Recipient
                </div>
                <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-800/80 p-0.5 text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={() => setRecipientSource('subscriber')}
                    disabled={eligibleSubscribers.length === 0}
                    className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer disabled:opacity-40 ${
                      recipientSource === 'subscriber'
                        ? 'bg-white dark:bg-[#0F1623] text-slate-900 dark:text-slate-100 shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    Subscriber ({eligibleSubscribers.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setRecipientSource('custom')}
                    className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                      recipientSource === 'custom'
                        ? 'bg-white dark:bg-[#0F1623] text-slate-900 dark:text-slate-100 shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    Custom
                  </button>
                </div>
              </div>

              {recipientSource === 'subscriber' && eligibleSubscribers.length > 0 ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedSubIndex((prev) =>
                          prev <= 0 ? eligibleSubscribers.length - 1 : prev - 1
                        )
                      }
                      title="Previous subscriber"
                      className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] hover:bg-slate-50 dark:hover:bg-slate-800/60 text-slate-700 dark:text-slate-300 cursor-pointer"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <select
                      value={Math.min(selectedSubIndex, eligibleSubscribers.length - 1)}
                      onChange={(e) => setSelectedSubIndex(Number(e.target.value))}
                      className="flex-1 min-w-0 text-xs px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-800 dark:text-slate-200 font-medium"
                    >
                      {eligibleSubscribers.slice(0, 150).map((sub, idx) => (
                        <option key={sub.id} value={idx}>
                          {sub.name ? `${sub.name} (${sub.email})` : sub.email}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedSubIndex((prev) => (prev + 1) % eligibleSubscribers.length)
                      }
                      title="Next subscriber"
                      className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] hover:bg-slate-50 dark:hover:bg-slate-800/60 text-slate-700 dark:text-slate-300 cursor-pointer"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                    <span>
                      Record {Math.min(selectedSubIndex, eligibleSubscribers.length - 1) + 1} of{' '}
                      {eligibleSubscribers.length}
                    </span>
                    {activeSample.waveTag && (
                      <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-mono font-semibold border border-indigo-200 dark:border-indigo-900/70">
                        #{activeSample.waveTag}
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                      Sample Name
                    </label>
                    <input
                      type="text"
                      value={customName}
                      onChange={(e) => setCustomName(e.target.value)}
                      placeholder="Leave blank to test fallback"
                      className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-800 dark:text-slate-200"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                        Sample Email
                      </label>
                      <input
                        type="email"
                        value={customEmail}
                        onChange={(e) => setCustomEmail(e.target.value)}
                        className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-800 dark:text-slate-200"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-0.5">
                        Wave Tag
                      </label>
                      <input
                        type="text"
                        value={customWave}
                        onChange={(e) => setCustomWave(e.target.value)}
                        placeholder="wave-1"
                        className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] text-slate-800 dark:text-slate-200 font-mono"
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setCustomName('');
                      setCustomWave('');
                    }}
                    className="w-full text-[11px] font-semibold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/60 border border-amber-200 dark:border-amber-900/70 rounded-lg py-1.5 px-2.5 transition-colors cursor-pointer"
                  >
                    Test Blank Name &amp; Wave Fallbacks
                  </button>
                </div>
              )}
            </div>

            {/* Variable Substitution Inspector */}
            <div className="bg-white dark:bg-[#0F1623] rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-3 shadow-2xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider">
                  <Sparkles className="w-3.5 h-3.5 text-[#C8A24A]" />
                  Variable Substitution
                </div>
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300">
                  {inspectedVariables.length} token{inspectedVariables.length === 1 ? '' : 's'}
                </span>
              </div>

              {unknownVariables.length > 0 && (
                <div className="rounded-lg border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/40 p-2.5 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">Unrecognized merge token detected</div>
                    <div className="text-[11px] mt-0.5">
                      Unknown tokens stay literal in sent emails:{' '}
                      <span className="font-mono font-semibold">
                        {unknownVariables.map((v) => v.token).join(', ')}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {inspectedVariables.length > 0 ? (
                <div className="space-y-2">
                  {inspectedVariables.map((entry) => (
                    <div
                      key={entry.key}
                      className={`rounded-lg border p-2.5 text-xs ${
                        entry.known
                          ? entry.usedFallback
                            ? 'border-amber-200 dark:border-amber-900/70 bg-amber-50/40 dark:bg-amber-950/30'
                            : 'border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/40 dark:bg-emerald-950/35'
                          : 'border-rose-200 bg-rose-50/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <code className="font-mono text-[11.5px] font-bold text-slate-900 dark:text-slate-100">
                          {entry.token}
                        </code>
                        <span
                          className={`text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded ${
                            !entry.known
                              ? 'bg-rose-100 text-rose-800'
                              : entry.usedFallback
                              ? 'bg-amber-100 text-amber-800 dark:text-amber-300'
                              : 'bg-emerald-100 text-emerald-800 dark:text-emerald-300'
                          }`}
                        >
                          {!entry.known
                            ? 'Unknown'
                            : entry.usedFallback
                            ? 'Fallback'
                            : 'Resolved'}
                        </span>
                      </div>
                      <div className="mt-1 text-[11.5px] text-slate-700 dark:text-slate-300 break-words">
                        <span className="text-slate-400 font-semibold mr-1">&rarr;</span>
                        <span className="font-semibold text-slate-900 dark:text-slate-100">{entry.resolvedValue}</span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {entry.locations.map((field) => (
                          <span
                            key={field}
                            className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-white/90 dark:bg-[#0F1623]/90 border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400"
                          >
                            {field}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 p-3 text-xs text-slate-600 dark:text-slate-400 space-y-2">
                  <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    No explicit merge tokens in draft
                  </div>
                  <p className="text-[11px] leading-relaxed">
                    The template automatically greets{' '}
                    <strong className="text-slate-800 dark:text-slate-200">
                      {activeSample.name.trim() || 'Subscriber'}
                    </strong>{' '}
                    in the email header. You can also place supported tokens anywhere in your subject or body:
                  </p>
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {EMAIL_TEMPLATE_VARIABLES.map((v) => (
                      <code
                        key={v.key}
                        title={v.description}
                        className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-white dark:bg-[#0F1623] border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300"
                      >
                        {v.token}
                      </code>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Envelope & Headers Card */}
            <div className="bg-white dark:bg-[#0F1623] rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-2 shadow-2xs text-xs">
              <div className="flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider">
                <Mail className="w-3.5 h-3.5 text-[#0F2A44] dark:text-teal-400" />
                Resolved Envelope Headers
              </div>
              <dl className="space-y-1.5 text-[11.5px]">
                <div className="grid grid-cols-3 gap-1">
                  <dt className="text-slate-500 dark:text-slate-400 font-medium">From</dt>
                  <dd className="col-span-2 text-slate-900 dark:text-slate-100 font-medium break-all">{payload.from}</dd>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  <dt className="text-slate-500 dark:text-slate-400 font-medium">To</dt>
                  <dd className="col-span-2 text-slate-900 dark:text-slate-100 font-mono text-[11px] break-all">
                    {payload.to[0]}
                  </dd>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  <dt className="text-slate-500 dark:text-slate-400 font-medium">Reply-To</dt>
                  <dd className="col-span-2 text-slate-800 dark:text-slate-200 font-mono text-[11px] break-all">
                    {payload.reply_to}
                  </dd>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  <dt className="text-slate-500 dark:text-slate-400 font-medium">Subject</dt>
                  <dd className="col-span-2 text-slate-900 dark:text-slate-100 font-bold break-words">
                    {payload.subject}
                  </dd>
                </div>
                {previewText.trim() && (
                  <div className="grid grid-cols-3 gap-1">
                    <dt className="text-slate-500 dark:text-slate-400 font-medium">Preheader</dt>
                    <dd className="col-span-2 text-slate-600 dark:text-slate-400 break-words">
                      {resolvedPreheader}
                    </dd>
                  </div>
                )}
                <div className="grid grid-cols-3 gap-1 pt-1 border-t border-slate-100 dark:border-slate-800/70">
                  <dt className="text-slate-500 dark:text-slate-400 font-medium">RFC-8058</dt>
                  <dd className="col-span-2 text-emerald-700 dark:text-emerald-400 font-semibold">
                    List-Unsubscribe + One-Click POST attached
                  </dd>
                </div>
              </dl>
            </div>
          </aside>

          {/* Right Pane: Sandboxed HTML / Mobile / Plain Text / Raw Source */}
          <div className="lg:col-span-8 flex flex-col bg-slate-100/80 dark:bg-slate-800/70 min-h-[460px]">
            {/* View Mode Toolbar */}
            <div className="px-4 py-2.5 bg-white dark:bg-[#0F1623] border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-800/80 p-0.5 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setViewMode('desktop')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                    viewMode === 'desktop'
                      ? 'bg-[#0F2A44] text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Monitor className="w-3.5 h-3.5" />
                  Desktop HTML
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('mobile')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                    viewMode === 'mobile'
                      ? 'bg-[#0F2A44] text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  Mobile (320px)
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('text')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                    viewMode === 'text'
                      ? 'bg-[#0F2A44] text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  Plain Text
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('html')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                    viewMode === 'html'
                      ? 'bg-[#0F2A44] text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Code2 className="w-3.5 h-3.5" />
                  HTML Source
                </button>
              </div>

              <button
                type="button"
                onClick={handleCopyHtml}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] hover:bg-slate-50 dark:hover:bg-slate-800/60 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                {copiedHtml ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    Copied HTML
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy HTML
                  </>
                )}
              </button>
            </div>

            {/* Rendered Preview Canvas */}
            <div className="flex-1 p-4 overflow-auto flex justify-center items-start">
              {viewMode === 'desktop' && (
                <div className="w-full max-w-[660px] bg-white dark:bg-[#0F1623] rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
                  <iframe
                    title="Desktop Email HTML Preview"
                    sandbox=""
                    srcDoc={payload.html}
                    className="w-full h-[560px] border-0 bg-[#F3F5F8]"
                  />
                </div>
              )}

              {viewMode === 'mobile' && (
                <div className="w-[344px] bg-slate-900 rounded-[28px] p-3 shadow-lg border-4 border-slate-800">
                  <div className="w-20 h-1.5 bg-slate-700 rounded-full mx-auto mb-2.5" />
                  <div className="rounded-2xl overflow-hidden bg-white dark:bg-[#0F1623]">
                    <iframe
                      title="Mobile Email HTML Preview"
                      sandbox=""
                      srcDoc={payload.html}
                      className="w-[320px] h-[540px] border-0 bg-[#F3F5F8]"
                    />
                  </div>
                </div>
              )}

              {viewMode === 'text' && (
                <div className="w-full max-w-[660px] bg-white dark:bg-[#0F1623] rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm p-5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-3 pb-2 border-b border-slate-200 dark:border-slate-800">
                    Multipart Plain-Text Fallback (text/plain)
                  </div>
                  <pre className="whitespace-pre-wrap break-words font-mono text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
                    {payload.text}
                  </pre>
                </div>
              )}

              {viewMode === 'html' && (
                <div className="w-full bg-slate-950 rounded-xl border border-slate-800 shadow-sm p-4 overflow-x-auto">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                    Exact HTML Payload Dispatched to Resend ({htmlSizeKb} KB)
                  </div>
                  <pre className="whitespace-pre-wrap break-all font-mono text-[11px] text-emerald-200 leading-relaxed">
                    {payload.html}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Bottom Action Footer */}
        <div className="px-5 py-3.5 bg-white dark:bg-[#0F1623] border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            Previewing as <strong className="text-slate-800 dark:text-slate-200">{activeSample.label}</strong>
            {unknownVariables.length > 0 && (
              <span className="ml-2 text-amber-700 dark:text-amber-300 font-semibold">
                &bull; Fix unknown variable tokens before dispatching
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F1623] hover:bg-slate-50 dark:hover:bg-slate-800/60 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
            >
              Back to Editor
            </button>
            {onSendTest && (
              <button
                type="button"
                disabled={!resendConfigured}
                onClick={() => {
                  onClose();
                  onSendTest();
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-[#0066CC] text-[#0066CC] dark:text-sky-400 hover:bg-blue-50 text-xs font-semibold disabled:opacity-40 cursor-pointer"
              >
                <Mail className="w-3.5 h-3.5" />
                Send Seed Test
              </button>
            )}
            {onConfirmDispatch && (
              <button
                type="button"
                disabled={!resendConfigured || !canDispatch}
                onClick={() => {
                  onClose();
                  onConfirmDispatch();
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F2A44] hover:bg-[#173B5E] text-white text-xs font-semibold disabled:opacity-40 cursor-pointer shadow-xs"
              >
                <Send className="w-3.5 h-3.5" />
                {dispatchLabel}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
