import { strFromU8, unzipSync } from 'fflate';

const MAX_ZIP_ENTRIES = 128;
const MAX_XML_BYTES = 16 * 1024 * 1024; // 16 MB uncompressed safeguard

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/g, '&');
}

function columnLettersToIndex(letters: string): number {
  let index = 0;
  for (let i = 0; i < letters.length; i += 1) {
    const code = letters.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      index = index * 26 + (code - 64);
    }
  }
  return Math.max(0, index - 1);
}

function extractTagTexts(fragment: string, tagName: string): string[] {
  const results: string[] = [];
  const openPrefix = `<${tagName}`;
  const closeTag = `</${tagName}>`;
  let cursor = 0;
  while (cursor < fragment.length) {
    const start = fragment.indexOf(openPrefix, cursor);
    if (start < 0) break;
    const afterOpen = fragment.charAt(start + openPrefix.length);
    if (afterOpen !== '>' && afterOpen !== ' ' && afterOpen !== '\t' && afterOpen !== '\n') {
      cursor = start + openPrefix.length;
      continue;
    }
    const gt = fragment.indexOf('>', start + openPrefix.length);
    if (gt < 0) break;
    if (fragment.charAt(gt - 1) === '/') {
      results.push('');
      cursor = gt + 1;
      continue;
    }
    const end = fragment.indexOf(closeTag, gt + 1);
    if (end < 0) break;
    results.push(decodeXmlEntities(fragment.slice(gt + 1, end)));
    cursor = end + closeTag.length;
  }
  return results;
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  let cursor = 0;
  while (cursor < xml.length) {
    const siStart = xml.indexOf('<si', cursor);
    if (siStart < 0) break;
    const gt = xml.indexOf('>', siStart + 3);
    if (gt < 0) break;
    const siEnd = xml.indexOf('</si>', gt + 1);
    if (siEnd < 0) break;
    const block = xml.slice(gt + 1, siEnd);
    const tParts = extractTagTexts(block, 't');
    strings.push(tParts.join(''));
    cursor = siEnd + 5;
  }
  return strings;
}

function getAttr(attrString: string, attrName: string): string {
  const pattern = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*"([^"]*)"`, 'i');
  const m = attrString.match(pattern);
  return m ? m[1] : '';
}

function resolveFirstSheetPath(files: Record<string, Uint8Array>): string | null {
  const wbBytes = files['xl/workbook.xml'];
  const relsBytes = files['xl/_rels/workbook.xml.rels'];
  if (wbBytes && relsBytes && wbBytes.byteLength <= MAX_XML_BYTES && relsBytes.byteLength <= MAX_XML_BYTES) {
    const wbXml = strFromU8(wbBytes);
    const relsXml = strFromU8(relsBytes);
    const sheetMatch = wbXml.match(/<sheet\b([^>]*)\/?>/i);
    if (sheetMatch) {
      const rid = getAttr(sheetMatch[1], 'r:id') || getAttr(sheetMatch[1], 'id');
      if (rid) {
        const relRegex = /<Relationship\b([^>]*)\/?>/gi;
        let relMatch: RegExpExecArray | null;
        while ((relMatch = relRegex.exec(relsXml)) !== null) {
          if (getAttr(relMatch[1], 'Id') === rid) {
            const target = getAttr(relMatch[1], 'Target').replace(/^\/+/, '');
            const normalized = target.startsWith('xl/') ? target : `xl/${target}`;
            if (files[normalized]) return normalized;
          }
        }
      }
    }
  }

  if (files['xl/worksheets/sheet1.xml']) return 'xl/worksheets/sheet1.xml';
  const fallbackKey = Object.keys(files).find((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k));
  return fallbackKey ?? null;
}

function parseWorksheetXml(sheetXml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = [];
  let rowCursor = 0;

  while (rowCursor < sheetXml.length) {
    const rowStart = sheetXml.indexOf('<row', rowCursor);
    if (rowStart < 0) break;
    const rowGt = sheetXml.indexOf('>', rowStart + 4);
    if (rowGt < 0) break;
    if (sheetXml.charAt(rowGt - 1) === '/') {
      rowCursor = rowGt + 1;
      continue;
    }
    const rowEnd = sheetXml.indexOf('</row>', rowGt + 1);
    if (rowEnd < 0) break;

    const rowContent = sheetXml.slice(rowGt + 1, rowEnd);
    const rowCells: string[] = [];
    let cellCursor = 0;
    let sequentialIdx = 0;

    while (cellCursor < rowContent.length) {
      const cStart = rowContent.indexOf('<c', cellCursor);
      if (cStart < 0) break;
      const nextCh = rowContent.charAt(cStart + 2);
      if (nextCh !== ' ' && nextCh !== '>' && nextCh !== '/') {
        cellCursor = cStart + 2;
        continue;
      }
      const cGt = rowContent.indexOf('>', cStart + 2);
      if (cGt < 0) break;
      const attrs = rowContent.slice(cStart + 2, cGt);
      let cellInner = '';
      if (rowContent.charAt(cGt - 1) === '/') {
        cellCursor = cGt + 1;
      } else {
        const cEnd = rowContent.indexOf('</c>', cGt + 1);
        if (cEnd < 0) break;
        cellInner = rowContent.slice(cGt + 1, cEnd);
        cellCursor = cEnd + 4;
      }

      const ref = getAttr(attrs, 'r');
      const refLetters = ref.replace(/\d+$/, '').toUpperCase();
      const colIdx = refLetters ? columnLettersToIndex(refLetters) : sequentialIdx;
      sequentialIdx = colIdx + 1;

      const cellType = getAttr(attrs, 't');
      let value = '';
      if (cellType === 'inlineStr') {
        value = extractTagTexts(cellInner, 't').join('').trim();
      } else {
        const vTexts = extractTagTexts(cellInner, 'v');
        const rawVal = (vTexts[0] ?? '').trim();
        if (cellType === 's') {
          const idx = parseInt(rawVal, 10);
          value = Number.isFinite(idx) && idx >= 0 && idx < sharedStrings.length
            ? sharedStrings[idx].trim()
            : '';
        } else if (cellType === 'b') {
          value = rawVal === '1' ? 'TRUE' : 'FALSE';
        } else {
          value = rawVal;
        }
      }

      while (rowCells.length <= colIdx) {
        rowCells.push('');
      }
      rowCells[colIdx] = value;
    }

    if (rowCells.some((cell) => cell.length > 0)) {
      rows.push(rowCells);
    }
    rowCursor = rowEnd + 6;
  }

  return rows;
}

/**
 * Parses an .xlsx ArrayBuffer client-side using fflate ZIP extraction + OpenXML worksheet decoding.
 */
export function parseXlsxBufferToRows(buffer: ArrayBuffer): string[][] {
  let entryCount = 0;
  let totalSize = 0;

  const unzipped = unzipSync(new Uint8Array(buffer), {
    filter(file) {
      entryCount += 1;
      totalSize += file.originalSize;
      if (entryCount > MAX_ZIP_ENTRIES || totalSize > MAX_XML_BYTES * 2) {
        return false;
      }
      return /^xl\/(sharedStrings\.xml|workbook\.xml|_rels\/workbook\.xml\.rels|worksheets\/sheet\d+\.xml)$/i.test(
        file.name
      );
    },
  });

  const sheetPath = resolveFirstSheetPath(unzipped);
  if (!sheetPath) {
    throw new Error('No worksheet found inside .xlsx archive.');
  }

  const sharedBytes = unzipped['xl/sharedStrings.xml'];
  const sharedStrings =
    sharedBytes && sharedBytes.byteLength <= MAX_XML_BYTES
      ? parseSharedStrings(strFromU8(sharedBytes))
      : [];

  const sheetBytes = unzipped[sheetPath];
  if (!sheetBytes || sheetBytes.byteLength > MAX_XML_BYTES) {
    throw new Error('Worksheet XML is missing or exceeds the 16 MB safety limit.');
  }

  return parseWorksheetXml(strFromU8(sheetBytes), sharedStrings);
}
