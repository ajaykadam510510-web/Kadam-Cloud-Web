import mammoth from 'mammoth';
import DOMPurify from 'dompurify';
import JSZip from 'jszip';
import { getFileExtension } from './textCodePreview';

export type OfficeKind = 'word' | 'excel' | 'powerpoint';

export interface OfficeSheetData {
  name: string;
  rows: string[][];
  truncatedRows: boolean;
}

export interface OfficeSlideData {
  slideNumber: number;
  title: string;
  paragraphs: string[];
  notes: string[];
}

export type OfficePreviewPayload =
  | {
      kind: 'word';
      sanitizedHtml: string;
      warnings: string[];
    }
  | {
      kind: 'excel';
      sheets: OfficeSheetData[];
    }
  | {
      kind: 'powerpoint';
      slides: OfficeSlideData[];
    }
  | {
      kind: 'unsupported';
      reason: string;
    };

const OFFICE_EXTENSIONS = new Set(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx']);

export function isOfficeDocumentFile(fileName: string, mimeType = ''): boolean {
  const ext = getFileExtension(fileName);
  if (OFFICE_EXTENSIONS.has(ext)) return true;
  const mime = (mimeType || '').toLowerCase();
  return (
    mime.includes('wordprocessingml') ||
    mime.includes('spreadsheetml') ||
    mime.includes('presentationml') ||
    mime === 'application/msword' ||
    mime === 'application/vnd.ms-excel' ||
    mime === 'application/vnd.ms-powerpoint'
  );
}

export function detectOfficeKind(fileName: string, mimeType = ''): OfficeKind | null {
  const ext = getFileExtension(fileName);
  const mime = (mimeType || '').toLowerCase();
  if (ext === 'doc' || ext === 'docx' || mime.includes('word')) return 'word';
  if (ext === 'xls' || ext === 'xlsx' || mime.includes('excel') || mime.includes('spreadsheet')) {
    return 'excel';
  }
  if (
    ext === 'ppt' ||
    ext === 'pptx' ||
    mime.includes('powerpoint') ||
    mime.includes('presentation')
  ) {
    return 'powerpoint';
  }
  return null;
}

function hasZipSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06)
  );
}

function hasOle2Signature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  );
}

function parseXmlDocument(xmlString: string): Document | null {
  if (typeof DOMParser === 'undefined') return null;
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlString, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) return null;
  return doc;
}

function columnLettersToIndex(ref: string): number {
  const letters = ref.replace(/[^A-Za-z]/g, '').toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, col - 1);
}

function sanitizeDocxHtml(rawHtml: string): string {
  return DOMPurify.sanitize(rawHtml, {
    ALLOWED_TAGS: [
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
      'p', 'br', 'hr',
      'strong', 'b', 'em', 'i', 'u', 's', 'del', 'sub', 'sup', 'code', 'pre', 'blockquote',
      'ul', 'ol', 'li',
      'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
      'a',
    ],
    ALLOWED_ATTR: ['href', 'colspan', 'rowspan'],
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'form', 'input', 'img'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'style'],
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:)/i,
  });
}

async function parseXlsxWorkbook(buffer: ArrayBuffer): Promise<OfficePreviewPayload> {
  const zip = await JSZip.loadAsync(buffer);
  const workbookFile = zip.file('xl/workbook.xml');
  if (!workbookFile) {
    return { kind: 'unsupported', reason: 'Invalid or encrypted Excel workbook.' };
  }

  // Parse shared strings
  const sharedStrings: string[] = [];
  const sharedStringsFile = zip.file('xl/sharedStrings.xml');
  if (sharedStringsFile) {
    const ssXml = parseXmlDocument(await sharedStringsFile.async('string'));
    if (ssXml) {
      const siNodes = Array.from(ssXml.getElementsByTagName('si'));
      for (const si of siNodes) {
        const tNodes = Array.from(si.getElementsByTagName('t'));
        sharedStrings.push(tNodes.map((n) => n.textContent || '').join(''));
      }
    }
  }

  // Parse relationships from xl/_rels/workbook.xml.rels
  const relTargetMap = new Map<string, string>();
  const relsFile = zip.file('xl/_rels/workbook.xml.rels');
  if (relsFile) {
    const relsDoc = parseXmlDocument(await relsFile.async('string'));
    if (relsDoc) {
      for (const rel of Array.from(relsDoc.getElementsByTagName('Relationship'))) {
        const id = rel.getAttribute('Id');
        const target = rel.getAttribute('Target');
        if (id && target) {
          const normalized = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
          relTargetMap.set(id, normalized);
        }
      }
    }
  }

  const wbDoc = parseXmlDocument(await workbookFile.async('string'));
  if (!wbDoc) {
    return { kind: 'unsupported', reason: 'Unable to read Excel workbook structure.' };
  }

  const sheetNodes = Array.from(wbDoc.getElementsByTagName('sheet'));
  const sheets: OfficeSheetData[] = [];
  const MAX_ROWS = 400;
  const MAX_COLS = 40;

  for (let idx = 0; idx < sheetNodes.length; idx += 1) {
    const sheetEl = sheetNodes[idx];
    const name = sheetEl.getAttribute('name') || `Sheet ${idx + 1}`;
    const rId =
      sheetEl.getAttribute('r:id') ||
      sheetEl.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ||
      '';
    const targetPath = relTargetMap.get(rId) || `xl/worksheets/sheet${idx + 1}.xml`;
    const wsFile = zip.file(targetPath);
    if (!wsFile) continue;

    const wsDoc = parseXmlDocument(await wsFile.async('string'));
    if (!wsDoc) continue;

    const rowNodes = Array.from(wsDoc.getElementsByTagName('row'));
    const truncatedRows = rowNodes.length > MAX_ROWS;
    const limitedRows = rowNodes.slice(0, MAX_ROWS);

    const gridRows: string[][] = [];
    let maxColCount = 0;

    for (const rowNode of limitedRows) {
      const cellNodes = Array.from(rowNode.getElementsByTagName('c'));
      const rowValues: string[] = [];
      let fallbackCol = 0;

      for (const cell of cellNodes) {
        const ref = cell.getAttribute('r') || '';
        const colIdx = ref ? columnLettersToIndex(ref) : fallbackCol;
        fallbackCol = colIdx + 1;
        if (colIdx >= MAX_COLS) continue;

        while (rowValues.length <= colIdx) rowValues.push('');

        const cellType = cell.getAttribute('t') || '';
        const vNode = cell.getElementsByTagName('v')[0];
        const isNode = cell.getElementsByTagName('is')[0];

        let val = '';
        if (cellType === 's' && vNode?.textContent) {
          const sIdx = Number(vNode.textContent);
          val = Number.isFinite(sIdx) && sharedStrings[sIdx] !== undefined ? sharedStrings[sIdx] : '';
        } else if (cellType === 'inlineStr' && isNode) {
          const tNodes = Array.from(isNode.getElementsByTagName('t'));
          val = tNodes.map((n) => n.textContent || '').join('');
        } else if (cellType === 'b' && vNode?.textContent) {
          val = vNode.textContent === '1' ? 'TRUE' : 'FALSE';
        } else if (vNode?.textContent !== undefined && vNode?.textContent !== null) {
          val = vNode.textContent;
        }

        rowValues[colIdx] = val;
      }

      maxColCount = Math.max(maxColCount, rowValues.length);
      gridRows.push(rowValues);
    }

    const colWidth = Math.max(1, maxColCount);
    const normalizedRows = gridRows.map((r) => {
      const padded = [...r];
      while (padded.length < colWidth) padded.push('');
      return padded;
    });

    sheets.push({
      name,
      rows: normalizedRows,
      truncatedRows,
    });
  }

  if (sheets.length === 0) {
    return { kind: 'unsupported', reason: 'No readable worksheets found in this workbook.' };
  }
  return { kind: 'excel', sheets };
}

async function parsePptxDeck(buffer: ArrayBuffer): Promise<OfficePreviewPayload> {
  const zip = await JSZip.loadAsync(buffer);
  const slidePaths = Object.keys(zip.files)
    .filter((p) => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
    .sort((a, b) => {
      const numA = Number(/slide(\d+)\.xml$/i.exec(a)?.[1] || 0);
      const numB = Number(/slide(\d+)\.xml$/i.exec(b)?.[1] || 0);
      return numA - numB;
    });

  if (slidePaths.length === 0) {
    return { kind: 'unsupported', reason: 'No slides could be extracted from this presentation.' };
  }

  const slides: OfficeSlideData[] = [];

  for (let i = 0; i < slidePaths.length; i += 1) {
    const path = slidePaths[i];
    const slideNum = Number(/slide(\d+)\.xml$/i.exec(path)?.[1] || i + 1);
    const slideFile = zip.file(path);
    if (!slideFile) continue;

    const slideDoc = parseXmlDocument(await slideFile.async('string'));
    const paragraphs: string[] = [];
    if (slideDoc) {
      const pNodes = Array.from(slideDoc.getElementsByTagName('a:p'));
      for (const pNode of pNodes) {
        const tNodes = Array.from(pNode.getElementsByTagName('a:t'));
        const text = tNodes.map((n) => n.textContent || '').join('').trim();
        if (text) paragraphs.push(text);
      }
    }

    const notes: string[] = [];
    const noteFile = zip.file(`ppt/notesSlides/notesSlide${slideNum}.xml`);
    if (noteFile) {
      const noteDoc = parseXmlDocument(await noteFile.async('string'));
      if (noteDoc) {
        for (const pNode of Array.from(noteDoc.getElementsByTagName('a:p'))) {
          const text = Array.from(pNode.getElementsByTagName('a:t'))
            .map((n) => n.textContent || '')
            .join('')
            .trim();
          if (text && text !== String(slideNum)) notes.push(text);
        }
      }
    }

    slides.push({
      slideNumber: slideNum,
      title: paragraphs[0] || `Slide ${slideNum}`,
      paragraphs: paragraphs.length > 1 ? paragraphs.slice(1) : [],
      notes,
    });
  }

  return { kind: 'powerpoint', slides };
}

/**
 * Parses Office documents securely in-browser from an authenticated ArrayBuffer.
 * Never transmits file URLs or document contents to external viewer services.
 */
export async function parseOfficeDocumentBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  mimeType = ''
): Promise<OfficePreviewPayload> {
  const bytes = new Uint8Array(buffer);
  const ext = getFileExtension(fileName);
  const kind = detectOfficeKind(fileName, mimeType);

  if (hasOle2Signature(bytes) || (!hasZipSignature(bytes) && (ext === 'doc' || ext === 'xls' || ext === 'ppt'))) {
    return {
      kind: 'unsupported',
      reason: `Legacy binary .${ext || 'office'} format cannot be safely rendered inline. Download the file to open it locally.`,
    };
  }

  if (!hasZipSignature(bytes)) {
    return {
      kind: 'unsupported',
      reason: 'This document is encrypted, corrupted, or not a valid OpenXML Office archive.',
    };
  }

  try {
    if (kind === 'word' || ext === 'docx') {
      const result = await mammoth.convertToHtml({ arrayBuffer: buffer });
      const sanitizedHtml = sanitizeDocxHtml(result.value || '');
      if (!sanitizedHtml.trim()) {
        return {
          kind: 'unsupported',
          reason: 'This Word document has no readable text content to display inline.',
        };
      }
      return {
        kind: 'word',
        sanitizedHtml,
        warnings: (result.messages || []).map((m) => m.message).filter(Boolean),
      };
    }

    if (kind === 'excel' || ext === 'xlsx') {
      return await parseXlsxWorkbook(buffer);
    }

    if (kind === 'powerpoint' || ext === 'pptx') {
      return await parsePptxDeck(buffer);
    }
  } catch {
    return {
      kind: 'unsupported',
      reason: 'Unable to parse this Office document for inline preview. Download the file to open it.',
    };
  }

  return {
    kind: 'unsupported',
    reason: 'Inline preview is not available for this document format.',
  };
}
