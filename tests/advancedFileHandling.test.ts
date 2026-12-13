import assert from 'node:assert/strict';
import test from 'node:test';
import { detectFileCategory, formatMediaDuration } from '../src/lib/format.ts';
import {
  formatExposureTime,
  normalizeExifDateValue,
  resolvePhotoCaptureDate,
  type ImageExifMetadata,
} from '../src/lib/exifMetadata.ts';
import {
  detectCodeLanguage,
  isTextOrCodeFile,
  parseCsvRows,
  sanitizePreviewText,
  tokenizeCodeLine,
} from '../src/lib/textCodePreview.ts';
import {
  detectOfficeKind,
  isOfficeDocumentFile,
  parseOfficeDocumentBuffer,
} from '../src/lib/officePreview.ts';

test('detectFileCategory classifies code, office, media, pdf, and preserves DB-safe categories', () => {
  assert.equal(detectFileCategory('image/jpeg', 'IMG_2026.JPG'), 'image');
  assert.equal(detectFileCategory('video/mp4', 'clip.mp4'), 'video');
  assert.equal(detectFileCategory('audio/mpeg', 'track.mp3'), 'audio');
  assert.equal(detectFileCategory('application/pdf', 'report.pdf'), 'pdf');
  assert.equal(detectFileCategory('text/x-kotlin', 'MainActivity.kt'), 'document');
  assert.equal(detectFileCategory('application/json', 'config.json'), 'document');
  assert.equal(
    detectFileCategory(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'contract.docx'
    ),
    'document'
  );
  assert.equal(detectFileCategory('application/zip', 'bundle.zip'), 'archive');
  assert.equal(detectFileCategory('application/octet-stream', 'firmware.bin'), 'other');
});

test('formatMediaDuration formats seconds, minutes, and hours consistently', () => {
  assert.equal(formatMediaDuration(null), '0:00');
  assert.equal(formatMediaDuration(9), '0:09');
  assert.equal(formatMediaDuration(125), '2:05');
  assert.equal(formatMediaDuration(3661), '1:01:01');
});

test('normalizeExifDateValue parses EXIF timestamps with timezone offsets and rejects invalid dates', () => {
  assert.equal(
    normalizeExifDateValue('2025:11:14 18:30:05', '+05:30'),
    '2025-11-14T13:00:05.000Z'
  );
  assert.equal(
    normalizeExifDateValue('2025:01:02 09:15:00Z'),
    '2025-01-02T09:15:00.000Z'
  );
  assert.equal(normalizeExifDateValue('not-a-date'), null);
  assert.equal(normalizeExifDateValue('1890:01:01 00:00:00'), null);
  assert.equal(formatExposureTime(0.004), '1/250s');
  assert.equal(formatExposureTime(2.5), '2.5s');
});

test('resolvePhotoCaptureDate prioritizes EXIF DateTimeOriginal, then file lastModified, then upload date', () => {
  const baseFile = {
    id: 'file-1',
    storagePath: 'user-1/photo.jpg',
    createdAt: '2026-06-01T10:00:00.000Z',
    updatedAt: '2026-06-01T10:00:00.000Z',
  };

  const withExif: ImageExifMetadata = {
    dateTimeOriginal: '2024-08-19T14:22:00.000Z',
    fileLastModified: '2025-02-01T09:00:00.000Z',
    cameraMake: 'Google',
    cameraModel: 'Pixel 8',
    lensModel: null,
    fNumber: 1.7,
    exposureTime: 0.01,
    iso: 100,
    focalLength: 6.9,
    width: 4080,
    height: 3072,
    checkedAt: Date.now(),
  };

  assert.deepEqual(resolvePhotoCaptureDate(baseFile, withExif), {
    iso: '2024-08-19T14:22:00.000Z',
    source: 'exif',
  });

  assert.deepEqual(
    resolvePhotoCaptureDate(baseFile, { ...withExif, dateTimeOriginal: null }),
    {
      iso: '2025-02-01T09:00:00.000Z',
      source: 'file',
    }
  );

  assert.deepEqual(resolvePhotoCaptureDate(baseFile, null), {
    iso: '2026-06-01T10:00:00.000Z',
    source: 'upload',
  });
});

test('textCodePreview identifies code languages, strips unsafe control chars, and tokenizes safely without execution', () => {
  assert.equal(isTextOrCodeFile('MainActivity.kt'), true);
  assert.equal(isTextOrCodeFile('index.html', 'text/html'), true);
  assert.equal(isTextOrCodeFile('.env'), true);
  assert.equal(isTextOrCodeFile('photo.jpg', 'image/jpeg'), false);

  assert.equal(detectCodeLanguage('app.tsx'), 'typescript');
  assert.equal(detectCodeLanguage('MainActivity.kt'), 'kotlin');
  assert.equal(detectCodeLanguage('Server.java'), 'java');
  assert.equal(detectCodeLanguage('train.py'), 'python');
  assert.equal(detectCodeLanguage('data.csv'), 'csv');
  assert.equal(detectCodeLanguage('index.html'), 'html');

  const dirty = 'const x = "<script>alert(1)</script>";\u0000\u0007\nconst y = 2;';
  const clean = sanitizePreviewText(dirty);
  assert.equal(clean.includes('\u0000'), false);
  assert.equal(clean.includes('\u0007'), false);
  assert.equal(clean.includes('\n'), true);

  const tokens = tokenizeCodeLine('<script>alert("xss")</script>', 'html');
  assert.equal(tokens.map((t) => t.text).join(''), '<script>alert("xss")</script>');
  assert.ok(tokens.some((t) => t.kind === 'tag' && t.text === '<script>'));

  const csv = parseCsvRows('name,role,note\n"Ajay, K.",admin,"He said ""hi"""');
  assert.deepEqual(csv, [
    ['name', 'role', 'note'],
    ['Ajay, K.', 'admin', 'He said "hi"'],
  ]);
});

test('officePreview detects formats and gracefully handles legacy OLE2 binary or corrupt buffers', async () => {
  assert.equal(isOfficeDocumentFile('notes.docx'), true);
  assert.equal(isOfficeDocumentFile('budget.xlsx'), true);
  assert.equal(isOfficeDocumentFile('deck.pptx'), true);
  assert.equal(isOfficeDocumentFile('photo.png', 'image/png'), false);

  assert.equal(detectOfficeKind('notes.docx'), 'word');
  assert.equal(detectOfficeKind('budget.xlsx'), 'excel');
  assert.equal(detectOfficeKind('deck.pptx'), 'powerpoint');

  // Legacy OLE2 header: D0 CF 11 E0 A1 B1 1A E1
  const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).buffer;
  const legacyRes = await parseOfficeDocumentBuffer(ole2, 'legacy.doc', 'application/msword');
  assert.equal(legacyRes.kind, 'unsupported');

  const corrupt = new Uint8Array([1, 2, 3, 4, 5, 6]).buffer;
  const corruptRes = await parseOfficeDocumentBuffer(
    corrupt,
    'broken.xlsx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  assert.equal(corruptRes.kind, 'unsupported');
});
