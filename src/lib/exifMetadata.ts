import exifr from 'exifr';
import type { CloudFile } from '../types/cloud';
import { getDisplayFileName } from './trashUtils';

export interface ImageExifMetadata {
  dateTimeOriginal: string | null;
  fileLastModified: string | null;
  cameraMake: string | null;
  cameraModel: string | null;
  lensModel: string | null;
  fNumber: number | null;
  exposureTime: number | null;
  iso: number | null;
  focalLength: number | null;
  width: number | null;
  height: number | null;
  checkedAt: number;
}

const CACHE_KEY = 'kadam_exif_metadata_cache_v1';
const MAX_CACHE_ENTRIES = 1500;
const EXIF_SUPPORTED_EXT = /\.(jpe?g|heic|heif|webp|png|tiff?|avif)$/i;

let memoryCache: Map<string, ImageExifMetadata> | null = null;
const listeners = new Set<() => void>();
const inflightExtractions = new Map<string, Promise<ImageExifMetadata | null>>();

function loadCache(): Map<string, ImageExifMetadata> {
  if (memoryCache) return memoryCache;
  memoryCache = new Map();
  if (typeof window === 'undefined') return memoryCache;
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) return memoryCache;
    const parsed = JSON.parse(raw) as Record<string, ImageExifMetadata>;
    if (parsed && typeof parsed === 'object') {
      for (const [key, val] of Object.entries(parsed)) {
        if (val && typeof val === 'object') {
          memoryCache.set(key, val);
        }
      }
    }
  } catch {
    // ignore storage read error
  }
  return memoryCache;
}

function persistCache() {
  if (typeof window === 'undefined' || !memoryCache) return;
  try {
    // Prune oldest checked entries if above cap
    if (memoryCache.size > MAX_CACHE_ENTRIES) {
      const sorted = Array.from(memoryCache.entries()).sort(
        (a, b) => (a[1].checkedAt || 0) - (b[1].checkedAt || 0)
      );
      const excess = memoryCache.size - MAX_CACHE_ENTRIES;
      for (let i = 0; i < excess; i += 1) {
        memoryCache.delete(sorted[i][0]);
      }
    }
    const obj: Record<string, ImageExifMetadata> = {};
    for (const [k, v] of memoryCache.entries()) {
      obj[k] = v;
    }
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(obj));
  } catch {
    // ignore quota errors
  }
}

function notifyListeners() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

export function subscribeExifCache(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isExifCandidateNameOrMime(name: string, mimeType = ''): boolean {
  const mime = (mimeType || '').toLowerCase();
  if (EXIF_SUPPORTED_EXT.test(name)) return true;
  return (
    mime === 'image/jpeg' ||
    mime === 'image/jpg' ||
    mime === 'image/heic' ||
    mime === 'image/heif' ||
    mime === 'image/webp' ||
    mime === 'image/png' ||
    mime === 'image/tiff' ||
    mime === 'image/avif'
  );
}

/**
 * Safely normalizes EXIF date values (Date instance, "YYYY:MM:DD HH:MM:SS" string, or ISO)
 * with optional OffsetTimeOriginal like "+05:30" or "-07:00". Returns valid ISO UTC string or null.
 */
export function normalizeExifDateValue(
  rawDate: unknown,
  offsetString?: unknown
): string | null {
  if (!rawDate) return null;

  let parsed: Date | null = null;
  if (rawDate instanceof Date) {
    if (!Number.isNaN(rawDate.getTime())) {
      parsed = rawDate;
    }
  } else if (typeof rawDate === 'string') {
    const trimmed = rawDate.trim();
    if (!trimmed) return null;
    // Standard EXIF format: "YYYY:MM:DD HH:MM:SS" with optional trailing Z or offset
    const exifMatch =
      /^(\d{4}):(\d{2}):(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2}))?(Z|[+-]\d{2}:?\d{2})?$/i.exec(
        trimmed
      );
    if (exifMatch) {
      const [, y, m, d, hh = '00', mm = '00', ss = '00', inlineZone] = exifMatch;
      const rawZone =
        inlineZone || (typeof offsetString === 'string' ? offsetString.trim() : '');
      const offset =
        rawZone.toUpperCase() === 'Z'
          ? 'Z'
          : /^[+-]\d{2}:?\d{2}$/.test(rawZone)
            ? rawZone.replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')
            : '';
      const isoCandidate = `${y}-${m}-${d}T${hh}:${mm}:${ss}${offset}`;
      const candidate = new Date(isoCandidate);
      if (!Number.isNaN(candidate.getTime())) {
        parsed = candidate;
      }
    } else {
      const candidate = new Date(trimmed);
      if (!Number.isNaN(candidate.getTime())) {
        parsed = candidate;
      }
    }
  } else if (typeof rawDate === 'number' && Number.isFinite(rawDate)) {
    const candidate = new Date(rawDate);
    if (!Number.isNaN(candidate.getTime())) {
      parsed = candidate;
    }
  }

  if (!parsed) return null;
  const year = parsed.getUTCFullYear();
  if (year < 1970 || year > 2100) return null;
  return parsed.toISOString();
}

export function formatExposureTime(seconds: number | null | undefined): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds >= 1) return `${Number(seconds.toFixed(1))}s`;
  const denom = Math.round(1 / seconds);
  return denom > 1 ? `1/${denom}s` : `${seconds.toFixed(2)}s`;
}

export async function extractExifFromBlobOrBuffer(
  source: Blob | ArrayBuffer | Uint8Array,
  fileLastModifiedMs?: number
): Promise<ImageExifMetadata> {
  const lastModifiedIso =
    typeof fileLastModifiedMs === 'number' &&
    Number.isFinite(fileLastModifiedMs) &&
    fileLastModifiedMs > 0
      ? normalizeExifDateValue(fileLastModifiedMs)
      : null;

  const base: ImageExifMetadata = {
    dateTimeOriginal: null,
    fileLastModified: lastModifiedIso,
    cameraMake: null,
    cameraModel: null,
    lensModel: null,
    fNumber: null,
    exposureTime: null,
    iso: null,
    focalLength: null,
    width: null,
    height: null,
    checkedAt: Date.now(),
  };

  try {
    const raw = await exifr.parse(source as any, {
      pick: [
        'DateTimeOriginal',
        'OffsetTimeOriginal',
        'CreateDate',
        'OffsetTimeDigitized',
        'DateTimeDigitized',
        'ModifyDate',
        'Make',
        'Model',
        'LensModel',
        'FNumber',
        'ExposureTime',
        'ISO',
        'ISOSpeedRatings',
        'FocalLength',
        'ExifImageWidth',
        'ExifImageHeight',
        'ImageWidth',
        'ImageHeight',
      ],
      tiff: true,
      exif: true,
      gps: false,
      xmp: false,
      icc: false,
      iptc: false,
      jfif: false,
    });

    if (!raw || typeof raw !== 'object') {
      return base;
    }

    const dto =
      normalizeExifDateValue(raw.DateTimeOriginal, raw.OffsetTimeOriginal) ||
      normalizeExifDateValue(raw.DateTimeDigitized, raw.OffsetTimeDigitized) ||
      normalizeExifDateValue(raw.CreateDate, raw.OffsetTimeDigitized) ||
      normalizeExifDateValue(raw.ModifyDate);

    const make = typeof raw.Make === 'string' && raw.Make.trim() ? raw.Make.trim() : null;
    const model = typeof raw.Model === 'string' && raw.Model.trim() ? raw.Model.trim() : null;
    const lens =
      typeof raw.LensModel === 'string' && raw.LensModel.trim() ? raw.LensModel.trim() : null;

    const rawIso = raw.ISO ?? raw.ISOSpeedRatings;
    const isoVal = Array.isArray(rawIso) ? Number(rawIso[0]) : Number(rawIso);

    return {
      dateTimeOriginal: dto,
      fileLastModified: lastModifiedIso,
      cameraMake: make,
      cameraModel: model,
      lensModel: lens,
      fNumber:
        typeof raw.FNumber === 'number' && Number.isFinite(raw.FNumber) ? raw.FNumber : null,
      exposureTime:
        typeof raw.ExposureTime === 'number' && Number.isFinite(raw.ExposureTime)
          ? raw.ExposureTime
          : null,
      iso: Number.isFinite(isoVal) && isoVal > 0 ? isoVal : null,
      focalLength:
        typeof raw.FocalLength === 'number' && Number.isFinite(raw.FocalLength)
          ? raw.FocalLength
          : null,
      width:
        typeof (raw.ExifImageWidth ?? raw.ImageWidth) === 'number'
          ? Number(raw.ExifImageWidth ?? raw.ImageWidth)
          : null,
      height:
        typeof (raw.ExifImageHeight ?? raw.ImageHeight) === 'number'
          ? Number(raw.ExifImageHeight ?? raw.ImageHeight)
          : null,
      checkedAt: Date.now(),
    };
  } catch {
    return base;
  }
}

export function getCachedExifMetadata(file: Pick<CloudFile, 'storagePath' | 'id'>): ImageExifMetadata | null {
  const cache = loadCache();
  const key = file.storagePath || file.id;
  return cache.get(key) || null;
}

export function setCachedExifMetadata(
  fileKey: string,
  meta: ImageExifMetadata
): void {
  if (!fileKey) return;
  const cache = loadCache();
  cache.set(fileKey, meta);
  persistCache();
  notifyListeners();
}

/**
 * Returns the best capture timestamp for photo organization:
 * 1) EXIF DateTimeOriginal (or CreateDate) when available
 * 2) File creation / lastModified timestamp recorded at upload if available
 * 3) Upload timestamp (`file.createdAt`)
 */
export function resolvePhotoCaptureDate(
  file: Pick<CloudFile, 'id' | 'storagePath' | 'createdAt' | 'updatedAt'>,
  exifOverride?: ImageExifMetadata | null
): { iso: string; source: 'exif' | 'file' | 'upload' } {
  const exif = exifOverride !== undefined ? exifOverride : getCachedExifMetadata(file);
  if (exif?.dateTimeOriginal) {
    return { iso: exif.dateTimeOriginal, source: 'exif' };
  }
  if (exif?.fileLastModified) {
    return { iso: exif.fileLastModified, source: 'file' };
  }
  return { iso: file.createdAt || file.updatedAt, source: 'upload' };
}

/**
 * Lazily fetches image header bytes via a signed URL without modifying any stored file
 * and populates the client-side EXIF cache.
 */
export async function ensureExifMetadataForFile(
  file: CloudFile,
  getSignedUrl: (file: CloudFile) => Promise<string>
): Promise<ImageExifMetadata | null> {
  const displayName = getDisplayFileName(file);
  if (file.category !== 'image' || !isExifCandidateNameOrMime(displayName, file.mimeType)) {
    return null;
  }
  const key = file.storagePath || file.id;
  const existing = getCachedExifMetadata(file);
  if (existing) return existing;

  const inflight = inflightExtractions.get(key);
  if (inflight) return inflight;

  const task = (async (): Promise<ImageExifMetadata | null> => {
    try {
      const signedUrl = await getSignedUrl(file);
      // Request header range first (256 KB covers EXIF/APP1 headers for JPEG/HEIC/PNG/WebP)
      let res = await fetch(signedUrl, {
        headers: { Range: 'bytes=0-262143' },
        cache: 'force-cache',
      }).catch(() => null);
      if (!res || (!res.ok && res.status !== 206)) {
        res = await fetch(signedUrl, { cache: 'force-cache' });
      }
      if (!res.ok && res.status !== 206) {
        return null;
      }
      const buf = await res.arrayBuffer();
      const meta = await extractExifFromBlobOrBuffer(buf);
      setCachedExifMetadata(key, meta);
      return meta;
    } catch {
      return null;
    } finally {
      inflightExtractions.delete(key);
    }
  })();

  inflightExtractions.set(key, task);
  return task;
}
