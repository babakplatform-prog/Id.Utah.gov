import type { RejectedImportRow, SubscriberStatus } from '../types/portal';

export type ImportDelimiter = ',' | '\t' | ';' | '|';

export interface ColumnMappingConfig {
  emailCol: number;
  nameCol: number | null;
  lastNameCol?: number | null;
  tagsCol: number | null;
  hasHeader: boolean;
}

export type PreviewRowStatus =
  | 'ready'
  | 'duplicate_in_batch'
  | 'already_subscribed'
  | 'suppressed'
  | 'invalid';

export interface ParsedImportPreviewRow {
  rowNumber: number;
  rawEmail: string;
  email: string;
  name: string;
  tags: string[];
  status: PreviewRowStatus;
  reason: string;
}

export interface SubscriberImportPlan {
  validEntries: Array<{ email: string; name: string; tags: string[] }>;
  previewRows: ParsedImportPreviewRow[];
  rejectedRows: RejectedImportRow[];
  counts: {
    totalRows: number;
    ready: number;
    duplicateInBatch: number;
    alreadySubscribed: number;
    suppressed: number;
    invalid: number;
  };
}

export const SUPPRESSED_SUBSCRIBER_STATUSES = new Set<SubscriberStatus>([
  'unsubscribed',
  'bounced',
  'complained',
]);

const EMAIL_SYNTAX_REGEX =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function cleanEmailCandidate(raw: string): string {
  let val = String(raw ?? '').trim();
  const angleMatch = val.match(/<\s*([^<>\s]+@[^<>\s]+)\s*>/);
  if (angleMatch) {
    val = angleMatch[1];
  }
  val = val.replace(/^["'`<(\s]+|["'`>),\s]+$/g, '');
  return val.trim().toLowerCase();
}

export function isValidSubscriberEmail(email: string): boolean {
  if (!email || email.length > 160) return false;
  if (email.includes('..')) return false;
  const atIndex = email.indexOf('@');
  if (atIndex <= 0 || atIndex > 64) return false;
  const domain = email.slice(atIndex + 1);
  const tld = domain.split('.').pop() ?? '';
  if (tld.length < 2 || /^\d+$/.test(tld)) return false;
  return EMAIL_SYNTAX_REGEX.test(email);
}

export function normalizeTagList(input: string | string[] | undefined): string[] {
  const parts = Array.isArray(input)
    ? input
    : String(input ?? '')
        .split(/[,;|]+/)
        .map((t) => t.trim());
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of parts) {
    const clean = String(part ?? '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-')
      .slice(0, 32);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      result.push(clean);
    }
  }
  return result.slice(0, 10);
}

export function stripBomAndNormalizeLineEndings(raw: string): string {
  return raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function detectDelimiter(text: string): ImportDelimiter {
  const sampleLines = stripBomAndNormalizeLineEndings(text)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 8);

  const candidates: ImportDelimiter[] = [',', '\t', ';', '|'];
  let bestDelimiter: ImportDelimiter = ',';
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = sampleLines.map((line) => {
      let inQuotes = false;
      let count = 0;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === '"') inQuotes = !inQuotes;
        else if (ch === delim && !inQuotes) count += 1;
      }
      return count;
    });
    const nonZero = counts.filter((c) => c > 0).length;
    const total = counts.reduce((acc, c) => acc + c, 0);
    const score = nonZero * 10 + total;
    if (nonZero > 0 && score > bestScore) {
      bestScore = score;
      bestDelimiter = delim;
    }
  }

  return bestDelimiter;
}

/**
 * RFC-4180 aware parser handling quoted fields, embedded commas/delimiters, escaped quotes, BOM, and CRLF.
 */
export function parseDelimitedMatrix(
  rawText: string,
  forcedDelimiter?: ImportDelimiter
): { delimiter: ImportDelimiter; rows: string[][] } {
  const cleaned = stripBomAndNormalizeLineEndings(rawText);
  const delimiter = forcedDelimiter ?? detectDelimiter(cleaned);
  const rows: string[][] = [];

  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    const next = cleaned[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"' && currentField.length === 0) {
      inQuotes = true;
      continue;
    }

    if (ch === delimiter) {
      currentRow.push(currentField.trim());
      currentField = '';
      continue;
    }

    if (ch === '\n') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
      continue;
    }

    currentField += ch;
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((cell) => cell.length > 0)) {
      rows.push(currentRow);
    }
  }

  return { delimiter, rows };
}

export function detectColumnMapping(rows: string[][]): ColumnMappingConfig {
  if (rows.length === 0) {
    return { emailCol: 0, nameCol: null, lastNameCol: null, tagsCol: null, hasHeader: false };
  }

  const firstRow = rows[0].map((cell) => cell.trim().toLowerCase());
  const emailHeaderMatch = (h: string) =>
    /^(e-?mail(\s*address)?|mail|email_address|subscriber_email|address)$/i.test(h);
  const fullNameHeaderMatch = (h: string) =>
    /^(name|full[_\s]*name|subscriber[_\s]*name|contact[_\s]*name|contact)$/i.test(h);
  const firstNameHeaderMatch = (h: string) => /^(first[_\s]*name|fname|given[_\s]*name)$/i.test(h);
  const lastNameHeaderMatch = (h: string) => /^(last[_\s]*name|lname|surname|family[_\s]*name)$/i.test(h);
  const tagsHeaderMatch = (h: string) => /^(tags?|labels?|groups?|segments?)$/i.test(h);

  const emailHeaderIdx = firstRow.findIndex(emailHeaderMatch);
  const firstRowHasAnyEmail = firstRow.some((cell) => isValidSubscriberEmail(cleanEmailCandidate(cell)));

  let emailCol = emailHeaderIdx;
  let nameCol: number | null = null;
  let lastNameCol: number | null = null;
  let tagsCol: number | null = null;
  let hasHeader = emailHeaderIdx >= 0;

  if (!hasHeader && !firstRowHasAnyEmail) {
    hasHeader = firstRow.some(
      (h) => fullNameHeaderMatch(h) || firstNameHeaderMatch(h) || tagsHeaderMatch(h) || /^id|status$/i.test(h)
    );
  }

  if (hasHeader) {
    const fullNameIdx = firstRow.findIndex(fullNameHeaderMatch);
    const firstNameIdx = firstRow.findIndex(firstNameHeaderMatch);
    const lastNameIdx = firstRow.findIndex(lastNameHeaderMatch);
    const tagsIdx = firstRow.findIndex(tagsHeaderMatch);

    if (fullNameIdx >= 0) {
      nameCol = fullNameIdx;
    } else if (firstNameIdx >= 0) {
      nameCol = firstNameIdx;
      lastNameCol = lastNameIdx >= 0 ? lastNameIdx : null;
    }
    if (tagsIdx >= 0) {
      tagsCol = tagsIdx;
    }
  }

  if (emailCol < 0) {
    const startScan = hasHeader ? 1 : 0;
    const scanRows = rows.slice(startScan, startScan + 15);
    const maxCols = Math.max(...rows.slice(0, 15).map((r) => r.length), 1);
    let bestCol = 0;
    let bestHits = 0;

    for (let col = 0; col < maxCols; col += 1) {
      let hits = 0;
      for (const row of scanRows) {
        const candidate = cleanEmailCandidate(row[col] ?? '');
        if (isValidSubscriberEmail(candidate)) hits += 1;
      }
      if (hits > bestHits) {
        bestHits = hits;
        bestCol = col;
      }
    }
    emailCol = bestCol;
  }

  return {
    emailCol,
    nameCol,
    lastNameCol,
    tagsCol,
    hasHeader,
  };
}

/**
 * Converts pasted free-form email lists (comma/semicolon/whitespace/newline separated or "Name <email>")
 * OR tabular matrix rows into a unified 2D row matrix ready for shared preview and validation.
 */
export function normalizePastedListToMatrix(rawText: string): {
  rows: string[][];
  mapping: ColumnMappingConfig;
} {
  const cleaned = stripBomAndNormalizeLineEndings(rawText).trim();
  if (!cleaned) {
    return {
      rows: [],
      mapping: { emailCol: 0, nameCol: null, lastNameCol: null, tagsCol: null, hasHeader: false },
    };
  }

  const lines = cleaned.split('\n').map((l) => l.trim()).filter(Boolean);
  const looksStructuredCsv =
    lines.length > 0 &&
    (lines[0].includes('\t') ||
      (lines.some((l) => l.includes(',')) &&
        /e-?mail|first[_\s]*name|full[_\s]*name|tags?/i.test(lines[0])));

  if (looksStructuredCsv) {
    const { rows } = parseDelimitedMatrix(cleaned);
    return { rows, mapping: detectColumnMapping(rows) };
  }

  // Free-form paste: supports "Name <email>", "email, Name", or comma/semicolon/space/newline lists
  const matrix: string[][] = [];
  for (const line of lines) {
    const angleMatch = line.match(/^(.*?)<\s*([^<>\s]+)\s*>(.*)$/);
    if (angleMatch && !angleMatch[3].includes('@')) {
      const name = angleMatch[1].replace(/^["']|["']$/g, '').trim();
      const email = angleMatch[2].trim();
      matrix.push([email, name]);
      continue;
    }

    const tokens = line
      .split(/[\s,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);

    if (
      tokens.length === 2 &&
      isValidSubscriberEmail(cleanEmailCandidate(tokens[0])) &&
      !tokens[1].includes('@')
    ) {
      matrix.push([tokens[0], tokens[1].replace(/^["']|["']$/g, '')]);
      continue;
    }

    for (const token of tokens) {
      matrix.push([token]);
    }
  }

  return {
    rows: matrix,
    mapping: {
      emailCol: 0,
      nameCol: matrix.some((r) => (r[1] ?? '').length > 0) ? 1 : null,
      lastNameCol: null,
      tagsCol: null,
      hasHeader: false,
    },
  };
}

export function buildSubscriberImportPlan(options: {
  rows: string[][];
  mapping: ColumnMappingConfig;
  batchTags?: string[];
  existingStatusByEmail: Map<string, SubscriberStatus>;
}): SubscriberImportPlan {
  const { rows, mapping, existingStatusByEmail } = options;
  const globalTags = normalizeTagList(options.batchTags);
  const startIndex = mapping.hasHeader ? 1 : 0;

  const seenInBatch = new Set<string>();
  const validEntries: Array<{ email: string; name: string; tags: string[] }> = [];
  const previewRows: ParsedImportPreviewRow[] = [];
  const rejectedRows: RejectedImportRow[] = [];

  const counts = {
    totalRows: 0,
    ready: 0,
    duplicateInBatch: 0,
    alreadySubscribed: 0,
    suppressed: 0,
    invalid: 0,
  };

  for (let i = startIndex; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || row.every((c) => !String(c ?? '').trim())) continue;
    counts.totalRows += 1;

    const rawCell = String(row[mapping.emailCol] ?? '').trim();
    const email = cleanEmailCandidate(rawCell);

    let name = '';
    if (mapping.nameCol !== null && mapping.nameCol >= 0) {
      const firstPart = String(row[mapping.nameCol] ?? '').trim().slice(0, 80);
      const lastPart =
        mapping.lastNameCol !== null && mapping.lastNameCol !== undefined && mapping.lastNameCol >= 0
          ? String(row[mapping.lastNameCol] ?? '').trim().slice(0, 80)
          : '';
      name = [firstPart, lastPart].filter(Boolean).join(' ').trim().slice(0, 120);
    }

    // Extract display name if user supplied "Full Name <email@domain.com>" inside the email cell
    if (!name && rawCell.includes('<')) {
      const prefixName = rawCell.split('<')[0].replace(/^["']|["']$/g, '').trim();
      if (prefixName) name = prefixName.slice(0, 120);
    }

    const rowTags =
      mapping.tagsCol !== null && mapping.tagsCol >= 0
        ? normalizeTagList(String(row[mapping.tagsCol] ?? ''))
        : [];
    const mergedTags = normalizeTagList([...globalTags, ...rowTags]);

    const rowNumber = i + 1;

    if (!isValidSubscriberEmail(email)) {
      counts.invalid += 1;
      const reason = !rawCell ? 'Empty email field' : 'Invalid email address syntax';
      rejectedRows.push({ rowNumber, email: email || '', rawInput: rawCell, reason });
      previewRows.push({
        rowNumber,
        rawEmail: rawCell,
        email,
        name,
        tags: mergedTags,
        status: 'invalid',
        reason,
      });
      continue;
    }

    if (seenInBatch.has(email)) {
      counts.duplicateInBatch += 1;
      previewRows.push({
        rowNumber,
        rawEmail: rawCell,
        email,
        name,
        tags: mergedTags,
        status: 'duplicate_in_batch',
        reason: 'Duplicate inside this upload/paste batch',
      });
      continue;
    }
    seenInBatch.add(email);

    const existingStatus = existingStatusByEmail.get(email);
    if (existingStatus && SUPPRESSED_SUBSCRIBER_STATUSES.has(existingStatus)) {
      counts.suppressed += 1;
      previewRows.push({
        rowNumber,
        rawEmail: rawCell,
        email,
        name,
        tags: mergedTags,
        status: 'suppressed',
        reason: `Suppressed (${existingStatus}) — status preserved`,
      });
      continue;
    }

    if (existingStatus === 'subscribed' || existingStatus === 'pending') {
      counts.alreadySubscribed += 1;
      previewRows.push({
        rowNumber,
        rawEmail: rawCell,
        email,
        name,
        tags: mergedTags,
        status: 'already_subscribed',
        reason: `Already in database (${existingStatus})`,
      });
      continue;
    }

    counts.ready += 1;
    validEntries.push({ email, name, tags: mergedTags });
    previewRows.push({
      rowNumber,
      rawEmail: rawCell,
      email,
      name,
      tags: mergedTags,
      status: 'ready',
      reason: 'Ready to import',
    });
  }

  return {
    validEntries,
    previewRows,
    rejectedRows,
    counts,
  };
}

export function buildRejectedImportCsv(rejectedRows: RejectedImportRow[]): string {
  const esc = (val: string | number) => {
    const s = String(val ?? '');
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const headers = ['Row Number', 'Raw Input', 'Normalized Email', 'Rejection Reason'];
  const lines = rejectedRows.map((r) =>
    [r.rowNumber, r.rawInput, r.email, r.reason].map(esc).join(',')
  );
  return [headers.map(esc).join(','), ...lines].join('\r\n');
}
