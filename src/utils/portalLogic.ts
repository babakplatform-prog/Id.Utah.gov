import type {
  BioDataPayload,
  ClaimantSessionRecord,
  NewsletterSendLogRecord,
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
    return { valid: false, error: 'Complete mailing address (street, city, state, zip code) is required.' };
  }
  if (!payload.claimantRefId.trim()) {
    return { valid: false, error: 'SSN is required.' };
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
    'SSN',
    'Bio Email',
    'Bio Phone',
    'Street Address',
    'City',
    'State',
    'Zip Code',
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
 * Parses pasted email lists or CSV/TXT exports (newline, semicolon, or comma separated, including
 * "Name <email@domain.com>", "email@domain.com, Name", "Name, email@domain.com", and multi-column CSV rows)
 * into deduplicated valid entries.
 */
export function parseSubscriberBulkInput(rawText: string): ParsedSubscriberBulkResult {
  const seen = new Map<string, ParsedSubscriberEntry>();
  const invalid: string[] = [];
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const headerCellRegex = /^(e-?mail|email\s*address|full\s*name|name|first\s*name|last\s*name|status|subscribed|consent(\s*source)?|source|id|created(\s*at)?|updated(\s*at)?)$/i;

  const stripQuotes = (val: string) => val.trim().replace(/^["']|["']$/g, '').trim();

  const lines = rawText.split(/[\r\n;]+/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Pattern 1: "Full Name <email@domain.com>"
    const bracketMatch = line.match(/^(.*?)<\s*([^<>\s]+@[^<>\s]+\.[^<>\s]+)\s*>$/);
    if (bracketMatch) {
      const name = stripQuotes(bracketMatch[1]);
      const email = bracketMatch[2].trim().toLowerCase();
      if (emailRegex.test(email)) {
        if (!seen.has(email)) seen.set(email, { email, name });
      } else {
        invalid.push(line);
      }
      continue;
    }

    // Comma-separated tokens on the same line:
    // supports "email, Name", "Name, email", multiple emails, or multi-column CSV rows
    const parts = line
      .split(',')
      .map(stripQuotes)
      .filter(Boolean);

    if (parts.length > 1 && parts.every((p) => headerCellRegex.test(p))) {
      continue;
    }

    const emailIndices = parts
      .map((p, idx) => (emailRegex.test(p.toLowerCase()) ? idx : -1))
      .filter((idx) => idx >= 0);

    if (emailIndices.length === 1 && parts.length >= 2) {
      const emailIdx = emailIndices[0];
      const email = parts[emailIdx].toLowerCase();
      const nameCandidate =
        parts.find(
          (p, idx) =>
            idx !== emailIdx &&
            !p.includes('@') &&
            !/^(subscribed|unsubscribed|bounced|active|inactive|sub_[a-z0-9]+)$/i.test(p) &&
            !/^\d{4}-\d{2}-\d{2}/.test(p)
        ) ?? '';
      if (!seen.has(email)) seen.set(email, { email, name: nameCandidate });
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

function isPrivateOrBlockedHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  // IPv4 private, loopback, link-local, carrier-grade NAT
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  // IPv6 unique local / link-local
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
    return true;
  }

  return false;
}

/**
 * Validates external subscriber import URLs (HTTPS only, blocks loopback/private/metadata IPs)
 * and automatically converts Google Sheets & Google Drive share URLs into direct CSV/download URLs.
 */
export function validatePublicImportUrl(rawUrl: string): {
  ok: boolean;
  normalizedUrl?: string;
  error?: string;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'Please paste a public HTTPS URL (Google Drive, Google Sheets CSV, or export link).' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format. Include https:// at the beginning.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTPS URLs are permitted for external subscriber imports.' };
  }

  if (isPrivateOrBlockedHost(parsed.hostname)) {
    return { ok: false, error: 'Private or local network URLs are not permitted.' };
  }

  const host = parsed.hostname.toLowerCase();

  // Convert Google Sheets share link -> direct CSV export URL
  if (host === 'docs.google.com') {
    const sheetMatch = parsed.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
    if (sheetMatch) {
      const gid = parsed.searchParams.get('gid') || '0';
      return {
        ok: true,
        normalizedUrl: `https://docs.google.com/spreadsheets/d/${sheetMatch[1]}/export?format=csv&gid=${encodeURIComponent(gid)}`,
      };
    }
  }

  // Convert Google Drive file view link -> direct file download URL
  if (host === 'drive.google.com') {
    const driveFileMatch = parsed.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
    if (driveFileMatch) {
      return {
        ok: true,
        normalizedUrl: `https://drive.google.com/uc?export=download&id=${encodeURIComponent(driveFileMatch[1])}`,
      };
    }
  }

  return { ok: true, normalizedUrl: parsed.toString() };
}

/**
 * Extracts valid subscriber entries from either JSON API payloads or raw CSV/TXT content.
 */
export function extractSubscriberEntriesFromText(rawBody: string): {
  valid: ParsedSubscriberEntry[];
  invalidCount: number;
  unsubscribedSkipped: number;
} {
  const trimmed = rawBody.trim();
  if (!trimmed) {
    return { valid: [], invalidCount: 0, unsubscribedSkipped: 0 };
  }

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const json = JSON.parse(trimmed) as unknown;
      const list = Array.isArray(json)
        ? json
        : json && typeof json === 'object'
        ? ((json as Record<string, unknown>).subscribers ??
            (json as Record<string, unknown>).contacts ??
            (json as Record<string, unknown>).data ??
            (json as Record<string, unknown>).emails ??
            [])
        : [];

      if (Array.isArray(list)) {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        const seen = new Map<string, ParsedSubscriberEntry>();
        let invalidCount = 0;
        let unsubscribedSkipped = 0;

        for (const item of list) {
          if (typeof item === 'string') {
            const email = item.trim().toLowerCase();
            if (emailRegex.test(email)) {
              if (!seen.has(email)) seen.set(email, { email, name: '' });
            } else {
              invalidCount += 1;
            }
            continue;
          }
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>;
            if (rec.unsubscribed === true || String(rec.status ?? '').toLowerCase() === 'unsubscribed') {
              unsubscribedSkipped += 1;
              continue;
            }
            const email = String(rec.email ?? rec.address ?? '').trim().toLowerCase();
            const fullName =
              String(rec.name ?? rec.fullName ?? '').trim() ||
              [rec.first_name ?? rec.firstName, rec.last_name ?? rec.lastName]
                .map((v) => String(v ?? '').trim())
                .filter(Boolean)
                .join(' ');
            if (emailRegex.test(email)) {
              if (!seen.has(email)) seen.set(email, { email, name: fullName });
            } else if (email) {
              invalidCount += 1;
            }
          }
        }
        return {
          valid: Array.from(seen.values()),
          invalidCount,
          unsubscribedSkipped,
        };
      }
    } catch {
      // Fall back to plain CSV/TXT parsing below
    }
  }

  const parsed = parseSubscriberBulkInput(trimmed);
  return {
    valid: parsed.valid,
    invalidCount: parsed.invalid.length,
    unsubscribedSkipped: 0,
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
  waveTag?: string;
  currentDateLabel?: string;
  subject: string;
  previewText?: string;
  bodyText: string;
  physicalAddress: string;
  unsubscribeUrl: string;
  preferencesUrl?: string;
  campaignType?: 'newsletter' | 'promotion';
  ctaLabel?: string;
  ctaUrl?: string;
}

export interface EmailTemplateVariableDefinition {
  key: string;
  token: string;
  label: string;
  fallback: string;
  description: string;
}

export const EMAIL_TEMPLATE_VARIABLES: EmailTemplateVariableDefinition[] = [
  {
    key: 'first_name',
    token: '{{first_name}}',
    label: 'First Name',
    fallback: 'Subscriber',
    description: 'Recipient first name (falls back to "Subscriber" if blank)',
  },
  {
    key: 'name',
    token: '{{name}}',
    label: 'Full Name',
    fallback: 'Subscriber',
    description: 'Recipient full name (falls back to "Subscriber" if blank)',
  },
  {
    key: 'email',
    token: '{{email}}',
    label: 'Email Address',
    fallback: 'subscriber@example.com',
    description: 'Recipient email address',
  },
  {
    key: 'wave',
    token: '{{wave}}',
    label: 'Wave Cohort',
    fallback: 'General',
    description: 'Assigned wave tag (e.g. wave-1, wave-2)',
  },
  {
    key: 'organization',
    token: '{{organization}}',
    label: 'Sender Org',
    fallback: 'Department of Workforce Services',
    description: 'Configured From Name / organization',
  },
  {
    key: 'portal_url',
    token: '{{portal_url}}',
    label: 'Portal URL',
    fallback: 'https://departmentofworkforceservices.com.ng',
    description: 'Primary CTA or canonical portal link',
  },
  {
    key: 'unsubscribe_url',
    token: '{{unsubscribe_url}}',
    label: 'Unsubscribe URL',
    fallback: 'https://departmentofworkforceservices.com.ng/unsubscribe',
    description: 'Signed per-recipient RFC-8058 unsubscribe link',
  },
  {
    key: 'date',
    token: '{{date}}',
    label: 'Send Date',
    fallback: 'Today',
    description: 'Formatted dispatch date',
  },
];

export interface EmailVariableContext {
  recipientName?: string;
  toEmail: string;
  waveTag?: string;
  organization: string;
  portalUrl: string;
  unsubscribeUrl: string;
  dateLabel?: string;
}

export function buildEmailVariableValues(ctx: EmailVariableContext): Record<string, string> {
  const cleanName = (ctx.recipientName ?? '').trim();
  const firstName = cleanName ? cleanName.split(/\s+/)[0] : 'Subscriber';
  const fullName = cleanName || 'Subscriber';
  const cleanEmail = (ctx.toEmail ?? '').trim();
  const cleanWave = (ctx.waveTag ?? '').trim() || 'General';
  const cleanOrg = (ctx.organization ?? '').trim() || REQUIRED_FROM_NAME;
  const cleanPortalUrl = (ctx.portalUrl ?? '').trim() || CANONICAL_SITE_URL;
  const cleanUnsub = (ctx.unsubscribeUrl ?? '').trim() || `${CANONICAL_SITE_URL}/unsubscribe`;
  const cleanDate =
    (ctx.dateLabel ?? '').trim() ||
    new Date().toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });

  return {
    first_name: firstName,
    firstname: firstName,
    name: fullName,
    full_name: fullName,
    fullname: fullName,
    email: cleanEmail,
    wave: cleanWave,
    wave_name: cleanWave,
    organization: cleanOrg,
    org: cleanOrg,
    portal_url: cleanPortalUrl,
    unsubscribe_url: cleanUnsub,
    date: cleanDate,
  };
}

export function substituteEmailVariables(raw: string, values: Record<string, string>): string {
  if (!raw || !raw.includes('{{')) return raw;
  return raw.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, rawKey: string) => {
    const key = rawKey.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(values, key)) {
      return values[key];
    }
    return match;
  });
}

export interface InspectedVariableEntry {
  token: string;
  key: string;
  known: boolean;
  resolvedValue: string;
  usedFallback: boolean;
  locations: Array<'subject' | 'preheader' | 'body' | 'ctaLabel'>;
}

export function inspectEmailTemplateVariables(
  fields: {
    subject: string;
    preheader: string;
    body: string;
    ctaLabel: string;
  },
  ctx: EmailVariableContext
): InspectedVariableEntry[] {
  const values = buildEmailVariableValues(ctx);
  const hasRealName = Boolean((ctx.recipientName ?? '').trim());
  const hasRealWave = Boolean((ctx.waveTag ?? '').trim());

  const found = new Map<string, InspectedVariableEntry>();
  const scanField = (
    fieldName: 'subject' | 'preheader' | 'body' | 'ctaLabel',
    text: string
  ) => {
    const regex = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
    let m: RegExpExecArray | null = null;
    while ((m = regex.exec(text)) !== null) {
      const rawKey = m[1];
      const key = rawKey.toLowerCase();
      const known = Object.prototype.hasOwnProperty.call(values, key);
      const existing = found.get(key);
      if (existing) {
        if (!existing.locations.includes(fieldName)) {
          existing.locations.push(fieldName);
        }
      } else {
        const usedFallback =
          (known &&
            (key === 'first_name' ||
              key === 'firstname' ||
              key === 'name' ||
              key === 'full_name' ||
              key === 'fullname') &&
            !hasRealName) ||
          (known && (key === 'wave' || key === 'wave_name') && !hasRealWave);
        found.set(key, {
          token: `{{${rawKey}}}`,
          key,
          known,
          resolvedValue: known ? values[key] : '(unresolved — unknown variable)',
          usedFallback,
          locations: [fieldName],
        });
      }
    }
  };

  scanField('subject', fields.subject);
  scanField('preheader', fields.preheader);
  scanField('body', fields.body);
  scanField('ctaLabel', fields.ctaLabel);

  return Array.from(found.values());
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

export const REQUIRED_FROM_NAME = 'Department of Workforce Services';
export const REQUIRED_FROM_EMAIL = 'news@mail.departmentofworkforceservices.com.ng';
export const REQUIRED_REPLY_TO_EMAIL = 'hello@departmentofworkforceservices.com.ng';
export const CANONICAL_SITE_URL = 'https://departmentofworkforceservices.com.ng';

/**
 * Enforces sending strictly from a dedicated mail.* subdomain (never bare root domain).
 */
export function validateSendingSubdomainEmail(fromEmail: string): {
  ok: boolean;
  email?: string;
  error?: string;
} {
  const clean = fromEmail.trim().toLowerCase();
  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  if (!emailPattern.test(clean)) {
    return { ok: false, error: 'Please provide a valid custom domain From email address.' };
  }
  const domainPart = clean.slice(clean.lastIndexOf('@') + 1);
  if (!domainPart.startsWith('mail.')) {
    return {
      ok: false,
      error:
        'Bulk campaigns may only be sent from the dedicated mail. subdomain (news@mail.departmentofworkforceservices.com.ng), never the bare root domain.',
    };
  }
  return { ok: true, email: clean };
}

/**
 * Builds a dark-mode compatible, table-based HTML + plain-text email payload with inline CSS,
 * hidden preheader, variable substitution, #0F2A44 navy / #C8A24A warm gold palette,
 * legible unsubscribe + preferences footer, and RFC-8058 one-click unsubscribe headers.
 */
export function buildResendEmailPayload(input: ResendCampaignMessageInput): ResendEmailRequestPayload {
  const safeFromName =
    input.fromName.replace(/[\r\n"<>]/g, '').trim() || REQUIRED_FROM_NAME;
  const safeFromEmail = input.fromEmail.trim().toLowerCase() || REQUIRED_FROM_EMAIL;
  const subdomainCheck = validateSendingSubdomainEmail(safeFromEmail);
  if (!subdomainCheck.ok || !subdomainCheck.email) {
    throw new Error(
      subdomainCheck.error ||
        `Invalid From address "${safeFromEmail}". Emails must be sent from the mail. subdomain.`
    );
  }
  const safeReplyTo = (input.replyTo ?? REQUIRED_REPLY_TO_EMAIL).trim() || REQUIRED_REPLY_TO_EMAIL;
  const safeUnsubscribeUrl = input.unsubscribeUrl.trim();
  if (!safeUnsubscribeUrl) {
    throw new Error('Unsubscribe URL is required for List-Unsubscribe compliance headers.');
  }
  const safeAddress =
    input.physicalAddress.trim() ||
    'Department of Workforce Services, Claimant Communications Office, P.O. Box 1400';
  const greetingName = input.recipientName?.trim();
  const isPromo = input.campaignType === 'promotion';
  const rawCtaUrl = (input.ctaUrl ?? '').trim();
  const safeCtaUrl = /^https?:\/\/[^\s]+$/i.test(rawCtaUrl) ? rawCtaUrl : '';
  const preferencesUrl = (input.preferencesUrl ?? input.unsubscribeUrl).trim();

  const varValues = buildEmailVariableValues({
    recipientName: greetingName,
    toEmail: input.toEmail,
    waveTag: input.waveTag,
    organization: safeFromName,
    portalUrl: safeCtaUrl || CANONICAL_SITE_URL,
    unsubscribeUrl: input.unsubscribeUrl,
    dateLabel: input.currentDateLabel,
  });

  const safeSubject = substituteEmailVariables(input.subject, varValues)
    .replace(/[\r\n]/g, ' ')
    .trim();
  const safePreview = substituteEmailVariables(input.previewText ?? '', varValues).trim();
  const safeCtaLabel = substituteEmailVariables(input.ctaLabel ?? '', varValues)
    .trim()
    .slice(0, 60);

  const rawBodyTrimmed = input.bodyText.trim();
  const usesExplicitNameToken = /\{\{\s*(?:first_name|firstname|name|full_name|fullname)\s*\}\}/i.test(
    rawBodyTrimmed
  );
  const substitutedBody = substituteEmailVariables(rawBodyTrimmed, varValues);

  const bodyWithGreeting =
    greetingName && !usesExplicitNameToken
      ? `Hello ${greetingName},\n\n${substitutedBody}`
      : substitutedBody;

  const htmlParagraphs = bodyWithGreeting
    .split(/\n{2,}/)
    .map(
      (block) =>
        `<p style="margin:0 0 16px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.65;color:#1e293b;">${escapeHtml(block).replace(/\n/g, '<br />')}</p>`
    )
    .join('');

  const ctaHtml =
    safeCtaLabel && safeCtaUrl
      ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:24px 0 8px 0;">
          <tr>
            <td align="center" bgcolor="#0F2A44" style="border-radius:6px;background-color:#0F2A44;border-bottom:3px solid #C8A24A;">
              <a href="${escapeHtml(safeCtaUrl)}" style="display:inline-block;padding:12px 24px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:6px;">${escapeHtml(safeCtaLabel)}</a>
            </td>
          </tr>
        </table>`
      : '';

  const promoBadgeHtml = isPromo
    ? `<div style="display:inline-block;margin-bottom:10px;padding:4px 10px;border-radius:4px;background-color:#FEF7E6;border:1px solid #C8A24A;color:#0F2A44;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:11px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;">Announcement</div>`
    : '';

  const previewHiddenSpan = safePreview
    ? `<div style="display:none;font-size:1px;line-height:1px;max-height:0px;max-width:0px;opacity:0;overflow:hidden;mso-hide:all;color:transparent;">${escapeHtml(safePreview)}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>`
    : '';

  const html = `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1.0" />
    <meta name="color-scheme" content="light dark" />
    <meta name="supported-color-schemes" content="light dark" />
    <title>${escapeHtml(safeSubject)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
    ${previewHiddenSpan}
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#f1f5f9" style="background-color:#f1f5f9;width:100%;">
      <tr>
        <td align="center" style="padding:20px 10px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#ffffff" style="max-width:600px;width:100%;background-color:#ffffff;border:1px solid #cbd5e1;border-radius:6px;overflow:hidden;">
            <tr>
              <td bgcolor="#0F2A44" style="background-color:#0F2A44;padding:22px 24px;border-bottom:4px solid #C8A24A;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;font-weight:700;letter-spacing:0.01em;color:#f8fafc;">
                      ${escapeHtml(safeFromName)}
                    </td>
                  </tr>
                  <tr>
                    <td style="padding-top:4px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;color:#E2C98A;">
                      Official Claimant &amp; Subscriber Updates
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td bgcolor="#ffffff" style="background-color:#ffffff;padding:26px 24px 12px 24px;">
                ${promoBadgeHtml}
                <h1 style="margin:0 0 18px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:21px;line-height:1.3;font-weight:700;color:#0F2A44;">
                  ${escapeHtml(safeSubject)}
                </h1>
                ${htmlParagraphs}
                ${ctaHtml}
              </td>
            </tr>
            <tr>
              <td bgcolor="#f8fafc" style="background-color:#f8fafc;padding:20px 24px;border-top:2px solid #e2e8f0;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:13px;line-height:1.6;color:#334155;">
                      <strong style="color:#0F2A44;">${escapeHtml(safeFromName)}</strong><br />
                      ${escapeHtml(safeAddress)}
                    </td>
                  </tr>
                  <tr>
                    <td style="padding-top:10px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12.5px;line-height:1.6;color:#475569;">
                      You are receiving this email because you subscribed or opted in to notifications from ${escapeHtml(safeFromName)}.
                    </td>
                  </tr>
                  <tr>
                    <td style="padding-top:12px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:13.5px;line-height:1.6;">
                      <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:#0F2A44;font-weight:700;text-decoration:underline;">Unsubscribe</a>
                      <span style="color:#94a3b8;padding:0 8px;">|</span>
                      <a href="${escapeHtml(preferencesUrl)}" style="color:#0F2A44;font-weight:600;text-decoration:underline;">Manage Preferences</a>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const ctaText = safeCtaLabel && safeCtaUrl ? `\n\n${safeCtaLabel}: ${safeCtaUrl}` : '';
  const text = [
    `${safeFromName}`,
    `${safeSubject}`,
    '',
    bodyWithGreeting,
    ctaText ? ctaText.trim() : '',
    '',
    '---',
    safeFromName,
    safeAddress,
    `Why you received this: You subscribed or opted in to notifications from ${safeFromName}.`,
    `Manage Preferences: ${preferencesUrl}`,
    `Unsubscribe: ${input.unsubscribeUrl}`,
  ]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n');

  return {
    from: `${safeFromName} <${safeFromEmail}>`,
    to: [input.toEmail.trim()],
    reply_to: safeReplyTo,
    subject: safeSubject,
    html,
    text,
    headers: {
      'List-Unsubscribe': `<${input.unsubscribeUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}

/**
 * Serializes newsletter subscribers into RFC-4180 CSV text.
 */
export function buildSubscribersCsv(subscribers: NewsletterSubscriberRecord[]): string {
  const headers = [
    'Subscriber ID',
    'Email',
    'Name',
    'Status',
    'Tags',
    'Source',
    'Subscribed At',
    'Unsubscribed At',
    'Unsubscribe Reason',
    'Last Sent At',
    'Send Count',
    'Updated At',
  ];
  const rows = subscribers.map((s) =>
    [
      s.id,
      s.email,
      s.name,
      s.status,
      (s.tags ?? []).join('; '),
      s.source || s.consentSource,
      s.subscribedAt || s.createdAt,
      s.unsubscribedAt || '',
      s.unsubscribeReason || '',
      s.lastSentAt || '',
      s.sendCount ?? 0,
      s.updatedAt,
    ]
      .map(escapeCsvCell)
      .join(',')
  );
  return [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');
}

export const DEFAULT_PORTAL_CONFIG: PortalConfig = {
  brandName: 'Utah',
  portalSubtitle: 'Workspace Portal',
  footerTagline: 'An official workspace portal',
  orgName: 'Utah Organization',
  primaryColor: '#0066CC',
  contactPlaceholder: 'Username or name@utah.gov',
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

const MULTI_LABEL_PUBLIC_SUFFIX_SECOND = new Set([
  'co',
  'com',
  'org',
  'net',
  'gov',
  'edu',
  'ac',
]);

const FREE_WEBMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'ymail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'aol.com',
  'icloud.com',
  'proton.me',
  'protonmail.com',
]);

/**
 * Validates and normalizes an email address or hostname into a safe public FQDN for DNS deliverability checks.
 */
export function validateEmailDomainName(rawInput: string): {
  ok: boolean;
  domain?: string;
  rootDomain?: string;
  isSubdomain?: boolean;
  error?: string;
} {
  let candidate = rawInput.trim().toLowerCase();
  if (!candidate) {
    return { ok: false, error: 'Please enter a domain or sender email address.' };
  }

  if (candidate.includes('@')) {
    candidate = candidate.slice(candidate.lastIndexOf('@') + 1).trim();
  }

  candidate = candidate.replace(/^https?:\/\//, '').split('/')[0].split('?')[0].split(':')[0];
  candidate = candidate.replace(/\.+$/, '');

  if (!candidate || candidate.length > 253) {
    return { ok: false, error: 'Domain name is empty or exceeds 253 characters.' };
  }

  const labels = candidate.split('.');
  if (labels.length < 2) {
    return { ok: false, error: 'Enter a full domain name such as mail.departmentofworkforceservices.com.ng.' };
  }

  const labelRegex = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (!labels.every((l) => labelRegex.test(l))) {
    return { ok: false, error: 'Domain contains invalid characters or malformed labels.' };
  }

  const tld = labels[labels.length - 1];
  if (/^\d+$/.test(tld)) {
    return { ok: false, error: 'IP addresses are not supported; enter a domain name.' };
  }
  if (tld === 'localhost' || tld === 'local' || tld === 'internal' || tld === 'arpa') {
    return { ok: false, error: 'Local or internal hostnames cannot be verified via public DNS.' };
  }

  let rootLabelCount = 2;
  if (
    labels.length >= 3 &&
    tld.length === 2 &&
    MULTI_LABEL_PUBLIC_SUFFIX_SECOND.has(labels[labels.length - 2])
  ) {
    rootLabelCount = 3;
  }

  const rootDomain = labels.slice(-rootLabelCount).join('.');
  const isSubdomain = candidate !== rootDomain;

  return {
    ok: true,
    domain: candidate,
    rootDomain,
    isSubdomain,
  };
}

/**
 * Parses up to 5 comma/newline/semicolon-separated test seed inbox addresses.
 */
export function parseTestSeedEmails(raw: string | string[]): {
  valid: string[];
  invalid: string[];
} {
  const tokens = Array.isArray(raw)
    ? raw.map((item) => String(item ?? ''))
    : String(raw ?? '').split(/[\s,;]+/);

  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();

  for (const token of tokens) {
    const cleaned = token.trim().toLowerCase();
    if (!cleaned) continue;
    if (!emailPattern.test(cleaned)) {
      invalid.push(cleaned);
      continue;
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      valid.push(cleaned);
    }
  }

  return {
    valid: valid.slice(0, 5),
    invalid,
  };
}

export interface DeliverabilityDnsInput {
  domainTxt: string[];
  sendSubdomainTxt: string[];
  sendSubdomainMx: string[];
  domainMx: string[];
  dmarcDomainTxt: string[];
  dmarcRootTxt: string[];
  dkimTxt: string[];
  rootTxt?: string[];
  dnsLookupError?: string;
}

export interface DeliverabilityEvaluationInput {
  domain: string;
  rootDomain: string;
  isSubdomain: boolean;
  fromEmail?: string;
  replyTo?: string;
  subject?: string;
  bodyText?: string;
  physicalAddress?: string;
  dns: DeliverabilityDnsInput;
  resendDomain?: {
    configured: boolean;
    found: boolean;
    status?: string;
    name?: string;
    region?: string;
    error?: string;
  };
}

/**
 * Evaluates SPF, DMARC, DKIM, Resend/subdomain isolation, and email content hygiene into a weighted 0-100 deliverability report.
 */
export function evaluateDeliverabilityRecords(
  input: DeliverabilityEvaluationInput
): import('../types/portal').DeliverabilityReport {
  const { domain, rootDomain, isSubdomain, dns, resendDomain } = input;
  const subPrefix = isSubdomain ? domain.slice(0, domain.length - rootDomain.length - 1) : '';
  const dmarcSubHost = subPrefix ? `_dmarc.${subPrefix}` : '_dmarc';
  const dkimHost = subPrefix ? `resend._domainkey.${subPrefix}` : 'resend._domainkey';
  const sendHost = subPrefix ? `send.${subPrefix}` : 'send';

  const normalizeSpf = (records: string[]) =>
    records.filter((r) => /^\s*v=spf1(?:\s|$)/i.test(r));
  const normalizeDmarc = (records: string[]) =>
    records.filter((r) => /^\s*v=DMARC1(?:\s|;|$)/i.test(r));
  const normalizeDkim = (records: string[]) =>
    records.filter((r) => /\bp=[A-Za-z0-9+/=]{16,}/i.test(r) || /\bv=DKIM1\b/i.test(r));

  const sendSpf = normalizeSpf(dns.sendSubdomainTxt);
  const domainSpf = normalizeSpf(dns.domainTxt);
  const rootSpf = normalizeSpf(dns.rootTxt ?? []);

  const dmarcDirect = normalizeDmarc(dns.dmarcDomainTxt);
  const dmarcInherited = isSubdomain ? normalizeDmarc(dns.dmarcRootTxt) : [];
  const dmarcActive = dmarcDirect.length > 0 ? dmarcDirect : dmarcInherited;

  const dkimMatches = normalizeDkim(dns.dkimTxt);

  const checks: import('../types/portal').DeliverabilityCheckItem[] = [];
  let score = 0;

  // 1. SPF check (max 25 pts)
  const hasDuplicateSendSpf = sendSpf.length > 1;
  const hasDuplicateDomainSpf = domainSpf.length > 1;
  const hasDuplicateRootSpf = !isSubdomain && rootSpf.length > 1;
  const sendSpfMatchesProvider = sendSpf.some((r) =>
    /_spf\.forge\.rmta\.net|amazonses\.com|resend\.com/i.test(r)
  );
  const domainSpfMatchesProvider = domainSpf.some((r) =>
    /_spf\.forge\.rmta\.net|amazonses\.com|resend\.com/i.test(r)
  );

  if (hasDuplicateSendSpf || hasDuplicateDomainSpf || hasDuplicateRootSpf) {
    checks.push({
      id: 'spf',
      label: 'SPF Authentication',
      status: 'fail',
      summary:
        'Multiple v=spf1 TXT records detected on the same DNS host. Receiving servers treat duplicate SPF records as a PermError and route mail to spam.',
      recordsFound: [...sendSpf, ...domainSpf],
      recommendation:
        'Keep only one v=spf1 TXT record per hostname. Merge authorized senders with include: mechanisms or isolate Resend on mail.' +
        rootDomain +
        '.',
    });
  } else if (sendSpf.length === 1 && sendSpfMatchesProvider && dns.sendSubdomainMx.length > 0) {
    score += 25;
    checks.push({
      id: 'spf',
      label: 'SPF Authentication',
      status: 'pass',
      summary: `Valid Return-Path SPF & MX found on send.${domain} for Resend bounce handling.`,
      recordsFound: [...sendSpf, ...dns.sendSubdomainMx.map((m) => `MX: ${m}`)],
    });
  } else if (domainSpf.length === 1 && domainSpfMatchesProvider) {
    score += 22;
    checks.push({
      id: 'spf',
      label: 'SPF Authentication',
      status: 'pass',
      summary: `Single valid SPF record found on ${domain} authorizing Resend.`,
      recordsFound: domainSpf,
    });
  } else if (sendSpf.length === 1 || domainSpf.length === 1) {
    const foundList = [...sendSpf, ...domainSpf];
    const hasPermissiveAll = foundList.some((r) => /\+all\b|\?all\b/i.test(r));
    score += hasPermissiveAll ? 10 : 15;
    checks.push({
      id: 'spf',
      label: 'SPF Authentication',
      status: 'warn',
      summary: hasPermissiveAll
        ? 'SPF record uses a permissive +all/?all qualifier instead of ~all or -all.'
        : `SPF exists on ${domain}, but Resend Return-Path records on send.${domain} (TXT + MX) were not both detected yet.`,
      recordsFound: foundList,
      recommendation: `Add both the TXT SPF record and MX record for "${sendHost}" from your Resend Domains page (Cloudflare Proxy OFF / DNS only).`,
      recommendedDnsRecord: {
        type: 'TXT',
        host: sendHost,
        value: 'v=spf1 include:amazonses.com ~all',
      },
    });
  } else {
    checks.push({
      id: 'spf',
      label: 'SPF Authentication',
      status: dns.dnsLookupError ? 'warn' : 'fail',
      summary: dns.dnsLookupError
        ? `Could not query live SPF DNS records (${dns.dnsLookupError}).`
        : `No SPF record found on send.${domain} or ${domain}. Major inboxes may flag or reject unauthenticated bulk mail.`,
      recordsFound: [],
      recommendation: `Publish the Resend Return-Path SPF TXT and MX records on "${sendHost}" in your DNS provider.`,
      recommendedDnsRecord: {
        type: 'TXT',
        host: sendHost,
        value: 'v=spf1 include:amazonses.com ~all',
      },
    });
    if (dns.dnsLookupError) score += 10;
  }

  // 2. DMARC check (max 25 pts)
  if (dmarcActive.length > 1) {
    checks.push({
      id: 'dmarc',
      label: 'DMARC Alignment & Policy',
      status: 'fail',
      summary: `Multiple v=DMARC1 TXT records found on _dmarc.${dmarcDirect.length > 0 ? domain : rootDomain}. Duplicate DMARC records invalidate policy enforcement.`,
      recordsFound: dmarcActive,
      recommendation: 'Remove duplicate _dmarc TXT entries so exactly one v=DMARC1 record remains.',
    });
  } else if (dmarcActive.length === 1) {
    const rec = dmarcActive[0];
    const policyMatch = rec.match(/\bp\s*=\s*(none|quarantine|reject)\b/i);
    const policy = policyMatch ? policyMatch[1].toLowerCase() : 'none';
    const inheritedNote =
      dmarcDirect.length === 0 && dmarcInherited.length > 0
        ? ` (inherited from _dmarc.${rootDomain})`
        : '';

    if (policy === 'quarantine' || policy === 'reject') {
      score += 25;
      checks.push({
        id: 'dmarc',
        label: 'DMARC Alignment & Policy',
        status: 'pass',
        summary: `DMARC is active with enforcing policy p=${policy}${inheritedNote}.`,
        recordsFound: dmarcActive,
      });
    } else {
      score += 17;
      checks.push({
        id: 'dmarc',
        label: 'DMARC Alignment & Policy',
        status: 'warn',
        summary: `DMARC is present with monitoring policy p=none${inheritedNote}.`,
        recordsFound: dmarcActive,
        recommendation:
          'After confirming SPF & DKIM pass on test emails, upgrade p=none to p=quarantine (or p=reject) for strongest Gmail/Yahoo bulk inbox trust.',
        recommendedDnsRecord: {
          type: 'TXT',
          host: dmarcSubHost,
          value: `v=DMARC1; p=quarantine; pct=100; adkim=r; aspf=r;`,
        },
      });
    }
  } else {
    checks.push({
      id: 'dmarc',
      label: 'DMARC Alignment & Policy',
      status: dns.dnsLookupError ? 'warn' : 'fail',
      summary: dns.dnsLookupError
        ? `Could not query live DMARC record (${dns.dnsLookupError}).`
        : `No DMARC record found at _dmarc.${domain}${isSubdomain ? ` or _dmarc.${rootDomain}` : ''}. Gmail and Yahoo require DMARC for bulk senders.`,
      recordsFound: [],
      recommendation: `Add a TXT record at "${dmarcDirect.length === 0 && isSubdomain ? '_dmarc' : dmarcSubHost}" so inbox providers verify domain alignment.`,
      recommendedDnsRecord: {
        type: 'TXT',
        host: '_dmarc',
        value: `v=DMARC1; p=quarantine; pct=100; rua=mailto:dmarc@${rootDomain};`,
      },
    });
    if (dns.dnsLookupError) score += 10;
  }

  // 3. DKIM check (max 25 pts)
  if (dkimMatches.length > 0) {
    const emptyKey = dkimMatches.some((r) => /(?:^|;)\s*p=\s*(?:;|$)/i.test(r));
    if (emptyKey) {
      checks.push({
        id: 'dkim',
        label: 'DKIM Signature (Resend)',
        status: 'fail',
        summary: `DKIM record on resend._domainkey.${domain} has an empty revoked public key (p=).`,
        recordsFound: dkimMatches,
        recommendation: 'Copy the active DKIM TXT key from Resend -> Domains and republish it with Cloudflare Proxy OFF.',
      });
    } else {
      score += 25;
      checks.push({
        id: 'dkim',
        label: 'DKIM Signature (Resend)',
        status: 'pass',
        summary: `Active DKIM signing key found at resend._domainkey.${domain}.`,
        recordsFound: dkimMatches,
      });
    }
  } else {
    checks.push({
      id: 'dkim',
      label: 'DKIM Signature (Resend)',
      status: dns.dnsLookupError ? 'warn' : 'fail',
      summary: dns.dnsLookupError
        ? `Could not query live DKIM record (${dns.dnsLookupError}).`
        : `No DKIM key detected at resend._domainkey.${domain}. Bulk messages will fail DKIM verification.`,
      recordsFound: [],
      recommendation: `Copy the TXT record value shown for "${dkimHost}" in Resend -> Domains -> ${domain} and add it as DNS Only (Grey Cloud).`,
      recommendedDnsRecord: {
        type: 'TXT',
        host: dkimHost,
        value: 'p=<paste-exact-DKIM-key-from-Resend-dashboard>',
      },
    });
    if (dns.dnsLookupError) score += 10;
  }

  // 4. Resend Domain Verification & Subdomain Isolation (max 15 pts)
  const rawFrom = (input.fromEmail || '').trim().toLowerCase();
  const fromDomain = rawFrom.includes('@') ? rawFrom.slice(rawFrom.lastIndexOf('@') + 1) : '';
  const isFreeFrom = Boolean(fromDomain && FREE_WEBMAIL_DOMAINS.has(fromDomain));
  const fromMismatch = Boolean(fromDomain && fromDomain !== domain);

  let resendDomainStatus: import('../types/portal').DeliverabilityReport['resendDomainStatus'] =
    'unconfigured';
  if (resendDomain?.configured) {
    if (resendDomain.error === 'restricted_api_key') resendDomainStatus = 'verified';
    else if (resendDomain.error) resendDomainStatus = 'error';
    else if (!resendDomain.found) resendDomainStatus = 'not_found';
    else if (resendDomain.status === 'verified') resendDomainStatus = 'verified';
    else resendDomainStatus = 'pending';
  }

  if (isFreeFrom) {
    checks.push({
      id: 'isolation',
      label: 'Resend & Domain Isolation',
      status: 'fail',
      summary: `From address (${rawFrom}) uses a free webmail provider. Sending bulk campaigns from free webmail fails DMARC and lands in spam.`,
      recordsFound: [`From: ${rawFrom}`],
      recommendation: `Set From Email to an address on your dedicated sending subdomain, such as updates@mail.${rootDomain}.`,
    });
  } else if (fromMismatch) {
    score += 6;
    checks.push({
      id: 'isolation',
      label: 'Resend & Domain Isolation',
      status: 'warn',
      summary: `Checked domain (${domain}) differs from your composer From address domain (${fromDomain}).`,
      recordsFound: [`Checked: ${domain}`, `From: ${rawFrom}`],
      recommendation: `Test the exact domain used in your "Verified Custom Domain Email" field (${fromDomain}).`,
    });
  } else if (resendDomain?.error === 'restricted_api_key' && isSubdomain) {
    score += 14;
    checks.push({
      id: 'isolation',
      label: 'Resend & Domain Isolation',
      status: 'pass',
      summary: `Dedicated subdomain ${domain} is isolated for sending. Your RESEND_API_KEY is active with Sending-only access (domain-list API lookup requires Full access, while email sending works normally).`,
      recordsFound: [`Resend Key: Sending Access Active`, `Subdomain: ${domain}`],
    });
  } else if (resendDomainStatus === 'verified' && isSubdomain) {
    score += 15;
    checks.push({
      id: 'isolation',
      label: 'Resend & Domain Isolation',
      status: 'pass',
      summary: `Dedicated sending subdomain (${domain}) is verified in Resend and isolated from root-domain mailboxes.`,
      recordsFound: [`Resend Status: verified`, `Subdomain: ${domain}`],
    });
  } else if (!isSubdomain) {
    score += resendDomainStatus === 'verified' ? 10 : 7;
    checks.push({
      id: 'isolation',
      label: 'Resend & Domain Isolation',
      status: 'warn',
      summary: `${domain} is a root domain${
        resendDomainStatus === 'verified' ? ' (verified in Resend)' : ''
      }. Sending bulk updates from a subdomain (mail.${rootDomain}) protects your 2 professional mailboxes.`,
      recordsFound: [
        `Domain Type: Root domain`,
        ...(dns.domainMx.length > 0 ? [`Root MX: ${dns.domainMx[0]}`] : []),
        ...(resendDomain?.configured ? [`Resend Status: ${resendDomainStatus}`] : []),
      ],
      recommendation: `Add mail.${rootDomain} in Resend -> Domains, publish its DNS records, and keep your professional mailboxes as Reply-To.`,
    });
  } else if (resendDomainStatus === 'pending' || resendDomainStatus === 'not_found') {
    score += 9;
    checks.push({
      id: 'isolation',
      label: 'Resend & Domain Isolation',
      status: 'warn',
      summary:
        resendDomainStatus === 'pending'
          ? `Subdomain ${domain} is in Resend with status "pending" verification.`
          : `Subdomain ${domain} was not found in your Resend Domains list yet.`,
      recordsFound: [`Resend Status: ${resendDomainStatus}`],
      recommendation: `Open Resend -> Domains -> ${domain} and click "Verify DNS Records" after publishing SPF, DKIM, and MX.`,
    });
  } else {
    score += 12;
    checks.push({
      id: 'isolation',
      label: 'Resend & Domain Isolation',
      status: 'pass',
      summary: `Dedicated subdomain ${domain} is isolated for bulk notifications${
        resendDomainStatus === 'unconfigured'
          ? ' (add RESEND_API_KEY in server Secrets to query live Resend verification status).'
          : '.'
      }`,
      recordsFound: [`Subdomain: ${domain}`],
    });
  }

  // 5. Content & Header Hygiene (max 10 pts)
  const subject = (input.subject || '').trim();
  const bodyText = (input.bodyText || '').trim();
  const physicalAddress = (input.physicalAddress || '').trim();
  const contentWarnings: string[] = [];

  if (subject && subject.length >= 6 && subject === subject.toUpperCase() && /[A-Z]/.test(subject)) {
    contentWarnings.push('Subject line is all uppercase');
  }
  if (/!{2,}/.test(subject) || /!{3,}/.test(bodyText)) {
    contentWarnings.push('Repeated exclamation marks (!! / !!!)');
  }
  const spamPhraseMatch = `${subject} ${bodyText}`.match(
    /\b(100% free|act now|winner|claim your prize|urgent wire|click here immediately|risk[- ]free)\b/i
  );
  if (spamPhraseMatch) {
    contentWarnings.push(`Spam-filter trigger phrase detected ("${spamPhraseMatch[0]}")`);
  }
  if (/https?:\/\/(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl)\//i.test(bodyText)) {
    contentWarnings.push('Public link shortener URL in message body (use your own domain URL instead)');
  }
  if (!physicalAddress || physicalAddress.length < 8) {
    contentWarnings.push('Physical mailing address footer is empty');
  }

  if (contentWarnings.length === 0) {
    score += 10;
    checks.push({
      id: 'content',
      label: 'Content & Unsubscribe Headers',
      status: 'pass',
      summary:
        'Clean content profile. RFC-8058 List-Unsubscribe headers, multipart HTML + plain text, and physical address footer are ready.',
      recordsFound: [
        'List-Unsubscribe: One-Click RFC-8058',
        ...(physicalAddress ? [`Footer: ${physicalAddress}`] : []),
      ],
    });
  } else {
    score += 5;
    checks.push({
      id: 'content',
      label: 'Content & Unsubscribe Headers',
      status: 'warn',
      summary: `${contentWarnings.length} content deliverability notice${
        contentWarnings.length === 1 ? '' : 's'
      }: ${contentWarnings.join('; ')}.`,
      recordsFound: ['List-Unsubscribe: One-Click RFC-8058'],
      recommendation:
        'Use clear conversational subject lines, full custom-domain links (never link shorteners), and keep a physical mailing address in the footer.',
    });
  }

  const clampedScore = Math.max(0, Math.min(100, score));
  const hasAnyFail = checks.some((c) => c.status === 'fail');
  const verdict: import('../types/portal').DeliverabilityReport['verdict'] =
    !hasAnyFail && clampedScore >= 80
      ? 'ready'
      : !hasAnyFail || clampedScore >= 55
      ? 'warning'
      : 'action_required';

  return {
    domain,
    rootDomain,
    isSubdomain,
    checkedAt: new Date().toISOString(),
    score: clampedScore,
    verdict,
    resendDomainStatus,
    resendDomainRegion: resendDomain?.region,
    checks,
  };
}

export interface EmailSpamRiskWarning {
  code: string;
  level: 'warn' | 'fail';
  message: string;
  fix: string;
}

export interface EmailSpamRiskReport {
  status: 'pass' | 'warn' | 'fail';
  score: number;
  warnings: EmailSpamRiskWarning[];
  checksPassed: string[];
}

export const CLAIM_NOTIFICATION_PRESET = {
  campaignType: 'newsletter' as const,
  subject: 'Claimant Portal Update: Review Your Benefit Status',
  previewText: 'Sign in to your portal account to view your current status and next steps',
  bodyText: [
    'We are writing to let you know that your claimant profile update is ready for review inside the Department of Workforce Services portal.',
    'To view your status or complete any pending steps, sign in directly through the official portal button below. For your security, please use the portal rather than replying with personal details.',
    'If you have general questions about this notice, reply to this email and our support desk will assist you.',
  ].join('\n\n'),
  ctaLabel: 'Review Benefit Status',
  ctaUrl: CANONICAL_SITE_URL,
};

export interface EmailComposerTemplate {
  id: string;
  label: string;
  category: 'verification' | 'alert';
  description: string;
  campaignType: 'newsletter' | 'promotion';
  subject: string;
  previewText: string;
  bodyText: string;
  ctaLabel: string;
  ctaUrl: string;
}

export const EMAIL_COMPOSER_TEMPLATES: EmailComposerTemplate[] = [
  {
    id: 'benefit_status_update',
    label: 'Benefit Status & Portal Update',
    category: 'alert',
    description: 'Standard claimant profile and benefit review notice.',
    ...CLAIM_NOTIFICATION_PRESET,
  },
  {
    id: 'identity_verification_request',
    label: 'Identity Verification Request',
    category: 'verification',
    description: 'Guides claimants to complete profile verification on the portal.',
    campaignType: 'newsletter',
    subject: 'Identity Verification Required for Your Claimant Account',
    previewText: 'Complete your identity check through the official Workforce Services portal',
    bodyText: [
      'Hello {{first_name}},',
      'As part of our routine account review, your claimant profile requires a quick identity verification step before we can finalize your portal records.',
      'Please sign in through the official portal button below to confirm your details. Do not send personal identification numbers or verification codes by email reply.',
      'If you have already completed this step or need assistance, reply to this notice and our support team will help.',
    ].join('\n\n'),
    ctaLabel: 'Complete Verification',
    ctaUrl: CANONICAL_SITE_URL,
  },
  {
    id: 'verification_code_reminder',
    label: 'Verification & Code Follow-Up',
    category: 'verification',
    description: 'Follow-up notice for claimants with a pending verification step.',
    campaignType: 'newsletter',
    subject: 'Follow-Up: Finish Your Portal Verification Step',
    previewText: 'Your claimant sign-in verification is still pending review',
    bodyText: [
      'Hello {{first_name}},',
      'Our records show an open verification step on your Workforce Services portal profile. Finishing this confirmation helps prevent delays in accessing your account updates.',
      'Use the secure portal link below to resume where you left off and confirm your contact information.',
      'For questions about your account status, reply directly to this message to reach our claimant support desk.',
    ].join('\n\n'),
    ctaLabel: 'Resume Verification',
    ctaUrl: CANONICAL_SITE_URL,
  },
  {
    id: 'account_security_alert',
    label: 'Account Security & Sign-In Alert',
    category: 'alert',
    description: 'Notifies members to review recent portal activity and confirm account settings.',
    campaignType: 'promotion',
    subject: 'Account Security Alert: Review Your Portal Activity',
    previewText: 'Confirm recent sign-in details and keep your claimant account protected',
    bodyText: [
      'Hello {{first_name}},',
      'This is an automated security notice from the Department of Workforce Services communications desk regarding recent activity on your portal profile.',
      'Please open your claimant portal using the button below to review your contact preferences and confirm your account information is accurate.',
      'If you did not expect this notice, reply to this email so our team can assist you promptly.',
    ].join('\n\n'),
    ctaLabel: 'Review Account Activity',
    ctaUrl: CANONICAL_SITE_URL,
  },
  {
    id: 'portal_service_alert',
    label: 'Portal Service & Schedule Alert',
    category: 'alert',
    description: 'General service announcement for portal updates or scheduled maintenance.',
    campaignType: 'promotion',
    subject: 'Portal Service Alert: Important Claimant Schedule Update',
    previewText: 'Review updated portal access hours and claimant communication details',
    bodyText: [
      'Hello {{first_name}},',
      'We are sharing an important service update regarding the Department of Workforce Services online claimant portal and scheduled review hours.',
      'You can sign in at any time using the button below to view your current notices, update your contact preferences, or check for new messages.',
      'Thank you for staying connected with our communications office.',
    ].join('\n\n'),
    ctaLabel: 'Open Claimant Portal',
    ctaUrl: CANONICAL_SITE_URL,
  },
];

/**
 * Inspects draft campaign headers, subject, body copy, and links before sending
 * to flag common spam-filter triggers and compliance gaps.
 */
export function inspectEmailSpamRisk(input: {
  subject: string;
  previewText?: string;
  bodyText: string;
  ctaLabel?: string;
  ctaUrl?: string;
  physicalAddress?: string;
  fromEmail?: string;
  replyTo?: string;
}): EmailSpamRiskReport {
  const warnings: EmailSpamRiskWarning[] = [];
  const checksPassed: string[] = [];
  let score = 100;

  const subject = (input.subject || '').trim();
  const preview = (input.previewText || '').trim();
  const body = (input.bodyText || '').trim();
  const ctaLabel = (input.ctaLabel || '').trim();
  const ctaUrl = (input.ctaUrl || '').trim();
  const address = (input.physicalAddress || '').trim();
  const fromEmail = (input.fromEmail || '').trim().toLowerCase();
  const replyTo = (input.replyTo || '').trim().toLowerCase();

  // 1. Subdomain & Reply-To isolation
  const fromCheck = validateSendingSubdomainEmail(fromEmail || REQUIRED_FROM_EMAIL);
  if (!fromCheck.ok) {
    score -= 30;
    warnings.push({
      code: 'from_domain',
      level: 'fail',
      message: fromCheck.error || 'Sending address must use your dedicated mail. subdomain.',
      fix: `Set From Email to ${REQUIRED_FROM_EMAIL}.`,
    });
  } else {
    checksPassed.push('Dedicated sending subdomain (mail.) verified');
  }

  if (replyTo && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(replyTo)) {
    score -= 10;
    warnings.push({
      code: 'reply_to',
      level: 'warn',
      message: 'Reply-To address format looks invalid.',
      fix: `Use your active mailbox such as ${REQUIRED_REPLY_TO_EMAIL}.`,
    });
  } else if (replyTo) {
    checksPassed.push('Active Reply-To mailbox configured for organic replies');
  }

  // 2. Subject & hype formatting
  if (!subject) {
    score -= 20;
    warnings.push({
      code: 'missing_subject',
      level: 'fail',
      message: 'Subject line is empty.',
      fix: 'Write a clear, conversational subject under 65 characters.',
    });
  } else {
    if (subject.length >= 6 && subject === subject.toUpperCase() && /[A-Z]/.test(subject)) {
      score -= 15;
      warnings.push({
        code: 'all_caps_subject',
        level: 'warn',
        message: 'Subject line is in ALL CAPS, which triggers spam filters.',
        fix: 'Use normal sentence or title capitalization.',
      });
    } else if (subject.length > 78) {
      score -= 5;
      warnings.push({
        code: 'long_subject',
        level: 'warn',
        message: `Subject is ${subject.length} characters and may truncate on mobile.`,
        fix: 'Keep subjects concise (around 35–65 characters).',
      });
    } else {
      checksPassed.push('Clean subject casing and mobile length');
    }
  }

  if (/!{2,}/.test(subject) || /!{3,}/.test(body) || /\${2,}/.test(`${subject} ${body}`)) {
    score -= 12;
    warnings.push({
      code: 'punctuation_hype',
      level: 'warn',
      message: 'Repeated exclamation marks (!! / !!!) or multiple "$" symbols detected.',
      fix: 'Use single periods or at most one calm exclamation mark.',
    });
  }

  // 3. Spam-filter trigger words
  const triggerRegex =
    /\b(100% free|act now|winner|claim your prize|urgent wire|click here immediately|risk[- ]free|congratulations you won|no obligation|cash bonus|limited time only)\b/gi;
  const triggerMatches = Array.from(new Set(`${subject} ${preview} ${body}`.match(triggerRegex) ?? []));
  if (triggerMatches.length > 0) {
    score -= Math.min(25, triggerMatches.length * 12);
    warnings.push({
      code: 'spam_phrases',
      level: 'warn',
      message: `High-risk spam trigger phrase(s): ${triggerMatches.map((m) => `"${m}"`).join(', ')}.`,
      fix: 'Replace promotional hype with plain, direct informational wording.',
    });
  } else {
    checksPassed.push('No high-risk promotional spam phrases detected');
  }

  // 4. URL shorteners & link sanity
  if (/https?:\/\/(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|rb\.gy|ow\.ly)\//i.test(`${body} ${ctaUrl}`)) {
    score -= 25;
    warnings.push({
      code: 'url_shortener',
      level: 'fail',
      message: 'Public URL shortener detected (bit.ly, tinyurl, etc.).',
      fix: `Use full HTTPS links on your own domain (${CANONICAL_SITE_URL}).`,
    });
  } else {
    checksPassed.push('No public link shorteners detected');
  }

  if (ctaLabel && ctaUrl) {
    if (!/^https:\/\//i.test(ctaUrl)) {
      score -= 12;
      warnings.push({
        code: 'cta_https',
        level: 'warn',
        message: 'Primary CTA URL should start with https:// for inbox trust.',
        fix: `Use ${CANONICAL_SITE_URL} or an HTTPS path on your custom domain.`,
      });
    } else if (
      fromCheck.email &&
      fromCheck.email.includes('@mail.') &&
      !ctaUrl.toLowerCase().includes(fromCheck.email.split('@mail.')[1])
    ) {
      score -= 8;
      warnings.push({
        code: 'cta_domain_mismatch',
        level: 'warn',
        message: 'CTA destination domain differs from your sending domain.',
        fix: `Point links to ${CANONICAL_SITE_URL} so domain alignment stays consistent.`,
      });
    } else {
      checksPassed.push('CTA link uses HTTPS aligned with your custom domain');
    }
  }

  const inlineUrls = body.match(/https?:\/\/[^\s]+/gi) ?? [];
  if (inlineUrls.length > 4) {
    score -= 8;
    warnings.push({
      code: 'too_many_links',
      level: 'warn',
      message: `${inlineUrls.length} links found inside the body text.`,
      fix: 'Keep emails focused with 1 primary CTA button and minimal extra links.',
    });
  }

  // 5. Body length & physical address compliance
  if (body.length < 40) {
    score -= 10;
    warnings.push({
      code: 'short_body',
      level: 'warn',
      message: 'Message body is very short; image-only or one-line emails often hit Promotions/Spam.',
      fix: 'Write at least 2 short clear paragraphs explaining why the recipient is receiving this update.',
    });
  }

  if (!address || address.length < 8) {
    score -= 12;
    warnings.push({
      code: 'physical_address',
      level: 'warn',
      message: 'Physical mailing address footer is empty.',
      fix: 'Include an organization name and mailing address in the footer for CAN-SPAM compliance.',
    });
  } else {
    checksPassed.push('Physical mailing address + RFC-8058 one-click unsubscribe ready');
  }

  const clampedScore = Math.max(0, Math.min(100, score));
  const hasFail = warnings.some((w) => w.level === 'fail');
  const status: EmailSpamRiskReport['status'] = hasFail
    ? 'fail'
    : warnings.length > 0
    ? 'warn'
    : 'pass';

  return {
    status,
    score: clampedScore,
    warnings,
    checksPassed,
  };
}

export interface DripScheduleSummary {
  totalRecipients: number;
  effectiveWaveSize: number;
  intervalMinutes: number;
  startDelayMinutes: number;
  waveCount: number;
  totalDurationMinutes: number;
  estimatedCompletionIso: string;
  dailyRateEstimate: number;
}

export function computeDripScheduleSummary(
  totalRecipients: number,
  waveSize: number,
  intervalMinutes: number,
  startDelayMinutes = 0,
  nowMs = Date.now()
): DripScheduleSummary {
  const safeTotal = Math.max(0, Math.floor(Number(totalRecipients) || 0));
  const effectiveWaveSize = Math.min(1000, Math.max(1, Math.floor(Number(waveSize) || 50)));
  const safeInterval = Math.min(10080, Math.max(1, Math.floor(Number(intervalMinutes) || 60)));
  const safeDelay = Math.min(10080, Math.max(0, Math.floor(Number(startDelayMinutes) || 0)));

  if (safeTotal === 0) {
    return {
      totalRecipients: 0,
      effectiveWaveSize,
      intervalMinutes: safeInterval,
      startDelayMinutes: safeDelay,
      waveCount: 0,
      totalDurationMinutes: 0,
      estimatedCompletionIso: new Date(nowMs).toISOString(),
      dailyRateEstimate: Math.round((1440 / safeInterval) * effectiveWaveSize),
    };
  }

  const waveCount = Math.ceil(safeTotal / effectiveWaveSize);
  const totalDurationMinutes = safeDelay + Math.max(0, waveCount - 1) * safeInterval;
  const estimatedCompletionIso = new Date(nowMs + totalDurationMinutes * 60_000).toISOString();
  const dailyRateEstimate = Math.min(
    safeTotal,
    Math.max(effectiveWaveSize, Math.round((1440 / safeInterval) * effectiveWaveSize))
  );

  return {
    totalRecipients: safeTotal,
    effectiveWaveSize,
    intervalMinutes: safeInterval,
    startDelayMinutes: safeDelay,
    waveCount,
    totalDurationMinutes,
    estimatedCompletionIso,
    dailyRateEstimate,
  };
}

export interface BatchAutomationPreset {
  id: 'free_daily' | 'multi_daily' | 'warmup' | 'balanced' | 'growth' | 'daily';
  label: string;
  badge: string;
  waveSize: number;
  intervalMinutes: number;
  dailyMaxEstimate: number;
  bestFor: string;
  rationale: string;
}

/**
 * Deliverability-calibrated batch automation intervals for custom sending subdomains.
 */
export const BATCH_AUTOMATION_PRESETS: BatchAutomationPreset[] = [
  {
    id: 'multi_daily',
    label: 'Multi-Engine 500/Day',
    badge: '600/d Stack',
    waveSize: 500,
    intervalMinutes: 1440,
    dailyMaxEstimate: 500,
    bestFor: 'Resend (100) + Brevo (300) + Mailjet (200) — dispatches up to 500/day',
    rationale: 'Auto-overflows across Resend (100), Brevo (300), and Mailjet (200) every 24h while keeping 100/day headroom for alerts and inbox tests.',
  },
  {
    id: 'free_daily',
    label: 'Single-Engine Safe (Resend)',
    badge: 'Daily Safe',
    waveSize: 45,
    intervalMinutes: 1440,
    dailyMaxEstimate: 45,
    bestFor: 'Resend only (100 emails/24h limit) — leaves headroom for inbox tests',
    rationale: 'Dispatches 45 emails every 24 hours so you stay safely under Resend’s 100/day daily limit without triggering quota blocks.',
  },
  {
    id: 'warmup',
    label: 'Domain Warm-Up',
    badge: 'Days 1–7',
    waveSize: 25,
    intervalMinutes: 60,
    dailyMaxEstimate: 600,
    bestFor: 'Brand-new mail. subdomain or first send to a cold list',
    rationale: '25 emails every 60 minutes prevents ISP burst throttling while Gmail/Outlook establish sender trust.',
  },
  {
    id: 'balanced',
    label: 'Optimal Balanced Pace',
    badge: 'Recommended',
    waveSize: 50,
    intervalMinutes: 45,
    dailyMaxEstimate: 1600,
    bestFor: 'Best all-around cadence for inbox placement + steady speed',
    rationale: '50 emails every 45 minutes keeps hourly volume gentle (~67/hr), bounce feedback fast, and stays well under rate limits.',
  },
  {
    id: 'growth',
    label: 'Established Sender',
    badge: 'Warmed Domain',
    waveSize: 100,
    intervalMinutes: 30,
    dailyMaxEstimate: 4800,
    bestFor: 'Warmed domains with <1% hard bounce and clean DMARC',
    rationale: '100 emails every 30 minutes clears 1,000 contacts in ~5 hours without triggering bulk-burst spam filters.',
  },
  {
    id: 'daily',
    label: 'Daily Cohort Drip',
    badge: 'Ultra-Safe',
    waveSize: 100,
    intervalMinutes: 1440,
    dailyMaxEstimate: 100,
    bestFor: 'Strict daily wave rollouts (1 wave per 24 hours)',
    rationale: 'Dispatches one structured 100-email wave every 24 hours so you can monitor replies and bounces between waves.',
  },
];

export type WavePartitionStrategy = 'progressive_warmup' | 'fixed_size';

export interface PlannedWaveBucket {
  waveOrder: number;
  waveKey: string;
  label: string;
  targetSize: number;
  assignedCount: number;
  recommendedIntervalMinutes: number;
}

export function normalizeWaveKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

/**
 * Plans permanent wave cohorts for a given number of subscribers using either
 * progressive warm-up sizing (50 -> 100 -> 200 -> 400 -> 500) or uniform fixed batch sizes.
 */
export function computeWavePartitionPlan(
  totalSubscribers: number,
  strategy: WavePartitionStrategy,
  fixedBatchSize = 50
): PlannedWaveBucket[] {
  const safeTotal = Math.max(0, Math.floor(Number(totalSubscribers) || 0));
  if (safeTotal === 0) return [];

  const buckets: PlannedWaveBucket[] = [];
  const warmupLadder = [50, 100, 200, 400, 500];
  const safeFixed = Math.min(1000, Math.max(10, Math.floor(Number(fixedBatchSize) || 50)));

  let remaining = safeTotal;
  let order = 1;

  while (remaining > 0 && order <= 500) {
    const targetSize =
      strategy === 'progressive_warmup'
        ? warmupLadder[Math.min(order - 1, warmupLadder.length - 1)]
        : safeFixed;
    const assignedCount = Math.min(remaining, targetSize);
    const recommendedIntervalMinutes =
      strategy === 'progressive_warmup'
        ? order === 1
          ? 60
          : order === 2
          ? 45
          : 30
        : safeFixed <= 25
        ? 60
        : safeFixed <= 60
        ? 45
        : 30;

    buckets.push({
      waveOrder: order,
      waveKey: `wave-${order}`,
      label:
        strategy === 'progressive_warmup'
          ? order === 1
            ? 'Wave 1 — Initial Warm-Up'
            : order === 2
            ? 'Wave 2 — Reputation Ramp'
            : order === 3
            ? 'Wave 3 — Steady Expansion'
            : `Wave ${order} — Scale Batch`
          : `Wave ${order} (${safeFixed}/batch)`,
      targetSize,
      assignedCount,
      recommendedIntervalMinutes,
    });

    remaining -= assignedCount;
    order += 1;
  }

  return buckets;
}

export function formatCountdownMs(targetIso: string, nowMs = Date.now()): string {
  if (!targetIso) return '';
  const targetMs = Date.parse(targetIso);
  if (Number.isNaN(targetMs)) return '';
  const diffSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  if (diffSec === 0) return 'Dispatching now...';
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function buildSendLogsCsv(logs: NewsletterSendLogRecord[]): string {
  const headers = [
    'Log ID',
    'Campaign ID',
    'Subscriber ID',
    'Recipient Email',
    'Wave Tag',
    'Status',
    'Resend Message ID',
    'Sent At',
  ];
  const rows = logs.map((l) =>
    [
      l.id,
      l.campaignId,
      l.subscriberId,
      l.recipientEmail,
      l.waveTag ?? '',
      l.status,
      l.resendMessageId,
      l.sentAt,
    ]
      .map(escapeCsvCell)
      .join(',')
  );
  return [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');
}





