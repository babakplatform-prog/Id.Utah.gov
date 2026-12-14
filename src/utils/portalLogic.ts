import type {
  BioDataPayload,
  ClaimantSessionRecord,
  NewsletterSubscriberRecord,
  PortalConfig,
  SignInMethod,
  VerificationLogRecord,
} from '../types/portal';

export interface ValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Validates email or mobile number based on the selected sign-in method.
 */
export function validateContactInput(method: SignInMethod, rawValue: string): ValidationResult {
  const value = rawValue.trim();
  if (!value) {
    return {
      valid: false,
      error: method === 'email'
        ? 'Please enter your email address.'
        : 'Please enter your mobile number.',
    };
  }

  if (method === 'email') {
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailPattern.test(value)) {
      return { valid: false, error: 'Please enter a valid email address (e.g. name@domain.com).' };
    }
    return { valid: true };
  }

  const digitsOnly = value.replace(/\D/g, '');
  if (digitsOnly.length < 7 || digitsOnly.length > 15) {
    return { valid: false, error: 'Please enter a valid mobile number (7 to 15 digits).' };
  }
  return { valid: true };
}

/**
 * Validates a unified Username or Email field (also accepts mobile numbers).
 */
export function validateUsernameOrEmail(rawValue: string): ValidationResult {
  const value = rawValue.trim();
  if (!value) {
    return { valid: false, error: 'Please enter your username or email address.' };
  }
  if (/\s/.test(value)) {
    return { valid: false, error: 'Username or email cannot contain spaces.' };
  }
  if (value.length < 2) {
    return { valid: false, error: 'Username must be at least 2 characters.' };
  }
  if (value.includes('@') && value.includes('.')) {
    return validateContactInput('email', value);
  }
  return { valid: true };
}

/**
 * Infers contact method ('email', 'mobile', or 'username') from a unified identifier.
 */
export function inferContactMethod(rawValue: string): SignInMethod {
  const value = rawValue.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    return 'email';
  }
  if (/^[+\d\s().-]+$/.test(value)) {
    const digits = value.replace(/\D/g, '');
    if (digits.length >= 7 && digits.length <= 15) {
      return 'mobile';
    }
  }
  return 'username';
}

/**
 * Validates the verification code sent to email or mobile number.
 */
export function validateVerificationCode(rawCode: string): ValidationResult {
  const clean = rawCode.trim();
  if (!clean) {
    return { valid: false, error: 'Please enter the verification code sent to your device.' };
  }
  if (!/^[A-Za-z0-9]{4,8}$/.test(clean)) {
    return { valid: false, error: 'Verification code must be 4 to 8 letters or digits.' };
  }
  return { valid: true };
}

/**
 * Validates required fields of the claimant bio data form.
 */
export function validateBioData(payload: BioDataPayload): ValidationResult {
  if (!payload.firstName.trim() || !payload.lastName.trim()) {
    return { valid: false, error: 'First name and last name are required.' };
  }
  if (!payload.dateOfBirth.trim()) {
    return { valid: false, error: 'Date of birth is required.' };
  }
  const emailCheck = validateContactInput('email', payload.email);
  if (!emailCheck.valid) {
    return { valid: false, error: 'Please provide a valid email address.' };
  }
  const phoneCheck = validateContactInput('mobile', payload.phone);
  if (!phoneCheck.valid) {
    return { valid: false, error: 'Please provide a valid phone number.' };
  }
  if (!payload.streetAddress.trim() || !payload.city.trim() || !payload.stateRegion.trim() || !payload.postalCode.trim()) {
    return { valid: false, error: 'Complete mailing address (street, city, state, postal code) is required.' };
  }
  if (!payload.claimantRefId.trim()) {
    return { valid: false, error: 'Claimant reference / ID number is required.' };
  }
  return { valid: true };
}

/**
 * Masks an email or phone number for display in verification prompts.
 */
export function maskContact(method: SignInMethod, rawValue: string): string {
  const value = rawValue.trim();
  if (!value) return '';

  if (method === 'email') {
    if (value.includes('@')) {
      const [local, domain] = value.split('@');
      const visibleLocal = local.slice(0, 2);
      const maskedLocal = `${visibleLocal}${'*'.repeat(Math.max(2, local.length - 2))}`;
      const lastDot = domain.lastIndexOf('.');
      if (lastDot > 0) {
        const host = domain.slice(0, lastDot);
        const tld = domain.slice(lastDot + 1);
        const maskedHost = `${host.slice(0, 2)}${'*'.repeat(Math.max(2, host.length - 2))}`;
        const maskedTld = '*'.repeat(Math.max(2, tld.length));
        return `${maskedLocal}@${maskedHost}.${maskedTld}`;
      }
      return `${maskedLocal}@${domain.slice(0, 2)}${'*'.repeat(Math.max(2, domain.length - 2))}`;
    }
    const visible = value.slice(0, 2);
    return `${visible}${'*'.repeat(Math.max(2, value.length - 2))}`;
  }

  if (method === 'username') {
    const visible = value.slice(0, 2);
    return `${visible}${'*'.repeat(Math.max(2, value.length - 2))}`;
  }

  const digits = value.replace(/\D/g, '');
  if (digits.length <= 4) return value;
  return `***-***-${digits.slice(-4)}`;
}

function escapeCsvCell(raw: string | number | boolean | null | undefined): string {
  const str = raw === null || raw === undefined ? '' : String(raw);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Serializes claimant session & bio data records into RFC-4180 CSV text
 * with an exact column for every single data input field.
 */
export function buildClaimantsCsv(records: ClaimantSessionRecord[]): string {
  const headers = [
    'Session ID',
    'Status',
    'Sign-In Method',
    'Username',
    'Username or Email',
    'Remember Me',
    'Password',
    'Last PIN / Verification Code',
    'All Logged Codes',
    'Expected Code',
    'First Name',
    'Last Name',
    'Date of Birth',
    'Claimant ID / Ref',
    'Bio Email',
    'Bio Phone',
    'Street Address',
    'City',
    'State',
    'Postal Code',
    'Occupation',
    'Emergency Contact',
    'Emergency Phone',
    'IP Address',
    'External DB Sync',
    'Created At',
    'Updated At',
  ];

  const rows = records.map((r) => {
    const bio = r.bioData;
    const allCodes = (r.verificationLogs ?? [])
      .map((l) => l.codeEntered)
      .filter(Boolean)
      .join(' | ') || r.verificationCode || r.lastPin || '';
    const resolvedUsername = r.username || (r.method === 'username' ? r.contact : '');

    return [
      r.id,
      r.status,
      r.method,
      resolvedUsername,
      r.contact,
      r.rememberMe ? 'Yes' : 'No',
      r.passwordEntered,
      r.lastPin || r.verificationCode,
      allCodes,
      r.expectedCode,
      bio?.firstName ?? '',
      bio?.lastName ?? '',
      bio?.dateOfBirth ?? '',
      bio?.claimantRefId ?? '',
      bio?.email ?? '',
      bio?.phone ?? '',
      bio?.streetAddress ?? '',
      bio?.city ?? '',
      bio?.stateRegion ?? '',
      bio?.postalCode ?? '',
      bio?.occupation ?? '',
      bio?.emergencyContactName ?? '',
      bio?.emergencyContactPhone ?? '',
      r.ipAddress,
      r.externalSyncStatus ?? 'local_only',
      r.createdAt,
      r.updatedAt,
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  return [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');
}

/**
 * Serializes verification code / PIN / phone code logs into RFC-4180 CSV text.
 */
export function buildVerificationLogsCsv(logs: VerificationLogRecord[]): string {
  const headers = [
    'Log ID',
    'Session ID',
    'Username or Email / Phone',
    'Method',
    'Channel',
    'Code / PIN Entered',
    'Expected Code',
    'IP Address',
    'External DB Sync',
    'Logged At',
  ];

  const rows = logs.map((l) =>
    [
      l.id,
      l.sessionId,
      l.contact,
      l.method,
      l.sourceType,
      l.codeEntered,
      l.expectedCode,
      l.ipAddress,
      l.externalSyncStatus,
      l.createdAt,
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');
}

export function hexToRgba(hex: string, alpha: number): string {
  const cleanHex = hex.replace('#', '');
  const r = parseInt(cleanHex.substring(0, 2), 16);
  const g = parseInt(cleanHex.substring(2, 4), 16);
  const b = parseInt(cleanHex.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function darkenHex(hex: string, percent: number): string {
  const cleanHex = hex.replace('#', '');
  let r = parseInt(cleanHex.substring(0, 2), 16);
  let g = parseInt(cleanHex.substring(2, 4), 16);
  let b = parseInt(cleanHex.substring(4, 6), 16);

  r = Math.max(0, Math.floor((r * (100 - percent)) / 100));
  g = Math.max(0, Math.floor((g * (100 - percent)) / 100));
  b = Math.max(0, Math.floor((b * (100 - percent)) / 100));

  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

export interface ParsedSubscriberEntry {
  email: string;
  name: string;
}

export interface ParsedSubscriberBulkResult {
  valid: ParsedSubscriberEntry[];
  invalid: string[];
}

/**
 * Parses pasted email lists (newline, semicolon, or comma separated, including
 * "Name <email@domain.com>" and "email@domain.com, Name") into deduplicated valid entries.
 */
export function parseSubscriberBulkInput(rawText: string): ParsedSubscriberBulkResult {
  const seen = new Map<string, ParsedSubscriberEntry>();
  const invalid: string[] = [];
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  const lines = rawText.split(/[\r\n;]+/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Pattern 1: "Full Name <email@domain.com>"
    const bracketMatch = line.match(/^(.*?)<\s*([^<>\s]+@[^<>\s]+\.[^<>\s]+)\s*>$/);
    if (bracketMatch) {
      const name = bracketMatch[1].replace(/^["']|["']$/g, '').trim();
      const email = bracketMatch[2].trim().toLowerCase();
      if (emailRegex.test(email)) {
        if (!seen.has(email)) seen.set(email, { email, name });
      } else {
        invalid.push(line);
      }
      continue;
    }

    // Comma-separated tokens on the same line: either multiple emails or "email, Name"
    const parts = line
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);

    if (parts.length === 2 && emailRegex.test(parts[0]) && !parts[1].includes('@')) {
      const email = parts[0].toLowerCase();
      if (!seen.has(email)) seen.set(email, { email, name: parts[1] });
      continue;
    }

    for (const part of parts) {
      const candidate = part.toLowerCase();
      if (emailRegex.test(candidate)) {
        if (!seen.has(candidate)) seen.set(candidate, { email: candidate, name: '' });
      } else {
        invalid.push(part);
      }
    }
  }

  return {
    valid: Array.from(seen.values()),
    invalid,
  };
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface ResendCampaignMessageInput {
  fromName: string;
  fromEmail: string;
  replyTo?: string;
  toEmail: string;
  recipientName?: string;
  subject: string;
  previewText?: string;
  bodyText: string;
  physicalAddress: string;
  unsubscribeUrl: string;
}

export interface ResendEmailRequestPayload {
  from: string;
  to: string[];
  reply_to?: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
}

/**
 * Builds an authenticated, Gmail bulk-sender compliant Resend API email payload
 * with plain-text fallback, physical mailing address footer, and RFC-8058 one-click unsubscribe headers.
 */
export function buildResendEmailPayload(input: ResendCampaignMessageInput): ResendEmailRequestPayload {
  const safeFromName = input.fromName.replace(/[\r\n"<>]/g, '').trim() || 'LOVE Updates';
  const safeFromEmail = input.fromEmail.trim();
  const safeSubject = input.subject.replace(/[\r\n]/g, ' ').trim();
  const safePreview = (input.previewText ?? '').trim();
  const safeAddress = input.physicalAddress.trim();
  const greetingName = input.recipientName?.trim();

  const bodyWithGreeting = greetingName
    ? `Hello ${greetingName},\n\n${input.bodyText.trim()}`
    : input.bodyText.trim();

  const htmlParagraphs = bodyWithGreeting
    .split(/\n{2,}/)
    .map(
      (block) =>
        `<p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;color:#1e293b;">${escapeHtml(block).replace(/\n/g, '<br />')}</p>`
    )
    .join('');

  const previewHiddenSpan = safePreview
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(safePreview)}</div>`
    : '';

  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:0;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    ${previewHiddenSpan}
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f8fafc;padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;">
            <tr>
              <td style="padding:24px 28px 16px 28px;border-bottom:1px solid #e2e8f0;">
                <div style="font-size:18px;font-weight:700;color:#0f172a;">${escapeHtml(safeFromName)}</div>
              </td>
            </tr>
            <tr>
              <td style="padding:24px 28px;">
                ${htmlParagraphs}
              </td>
            </tr>
            <tr>
              <td style="padding:18px 28px;background-color:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;line-height:1.5;color:#64748b;">
                ${safeAddress ? `<div>${escapeHtml(safeAddress)}</div>` : ''}
                <div style="margin-top:6px;">
                  You received this message because you subscribed to updates from ${escapeHtml(safeFromName)}.
                  <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:#0066cc;text-decoration:underline;">Unsubscribe</a>
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const textFooterParts = [
    safeAddress ? `\n\n---\n${safeAddress}` : '\n\n---',
    `Unsubscribe: ${input.unsubscribeUrl}`,
  ];
  const text = `${bodyWithGreeting}${textFooterParts.join('\n')}`;

  const payload: ResendEmailRequestPayload = {
    from: `${safeFromName} <${safeFromEmail}>`,
    to: [input.toEmail.trim()],
    subject: safeSubject,
    html,
    text,
    headers: {
      'List-Unsubscribe': `<${input.unsubscribeUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };

  if (input.replyTo && input.replyTo.trim()) {
    payload.reply_to = input.replyTo.trim();
  }

  return payload;
}

/**
 * Serializes newsletter subscribers into RFC-4180 CSV text.
 */
export function buildSubscribersCsv(subscribers: NewsletterSubscriberRecord[]): string {
  const headers = ['Subscriber ID', 'Email', 'Name', 'Status', 'Consent Source', 'Added At', 'Updated At'];
  const rows = subscribers.map((s) =>
    [s.id, s.email, s.name, s.status, s.consentSource, s.createdAt, s.updatedAt]
      .map(escapeCsvCell)
      .join(',')
  );
  return [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');
}

export const DEFAULT_PORTAL_CONFIG: PortalConfig = {
  brandName: 'LOVE',
  portalSubtitle: 'Workspace Portal',
  footerTagline: 'An official workspace portal',
  orgName: 'LOVE Organization',
  primaryColor: '#0066CC',
  contactPlaceholder: 'Username or name@loveportal.org',
  showDemoCodeHint: false,
  showAdminLinkInMenu: false,
};

/**
 * Normalizes and validates client-facing main page branding & display configuration.
 */
export function sanitizePortalConfig(
  input: Partial<PortalConfig> | null | undefined,
  fallback: PortalConfig = DEFAULT_PORTAL_CONFIG
): PortalConfig {
  const rawColor = (input?.primaryColor ?? fallback.primaryColor).trim();
  const validHex = /^#[0-9A-Fa-f]{6}$/.test(rawColor) ? rawColor.toUpperCase() : fallback.primaryColor;

  return {
    brandName: (input?.brandName ?? fallback.brandName).trim().slice(0, 24) || fallback.brandName,
    portalSubtitle:
      (input?.portalSubtitle ?? fallback.portalSubtitle).trim().slice(0, 60) || fallback.portalSubtitle,
    footerTagline:
      (input?.footerTagline ?? fallback.footerTagline).trim().slice(0, 80) || fallback.footerTagline,
    orgName: (input?.orgName ?? fallback.orgName).trim().slice(0, 80) || fallback.orgName,
    primaryColor: validHex,
    contactPlaceholder:
      (input?.contactPlaceholder ?? fallback.contactPlaceholder).trim().slice(0, 80) ||
      fallback.contactPlaceholder,
    showDemoCodeHint:
      typeof input?.showDemoCodeHint === 'boolean'
        ? input.showDemoCodeHint
        : fallback.showDemoCodeHint,
    showAdminLinkInMenu:
      typeof input?.showAdminLinkInMenu === 'boolean'
        ? input.showAdminLinkInMenu
        : fallback.showAdminLinkInMenu,
  };
}

