import { useCallback, useEffect, useRef, useState } from 'react';
import { CloudFile } from '../types/cloud';
import { cloudClient } from './cloudClient';

export type PreviewVariant = 'thumb' | 'full';

const THUMB_MAX_EDGE = 480;
const THUMB_CACHE_LIMIT = 240;
const FULL_CACHE_LIMIT = 24;
const MAX_CONCURRENT_DECODES = 2;

const HEIC_BRANDS = new Set([
  'mif1',
  'msf1',
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heif',
  'heim',
  'heis',
  'avic',
]);

class LruBlobUrlCache {
  private map = new Map<string, string>();
  private maxEntries: number;

  constructor(maxEntries: number) {
    this.maxEntries = maxEntries;
  }

  get(key: string): string | undefined {
    const val = this.map.get(key);
    if (!val) return undefined;
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: string, blobUrl: string): void {
    const existing = this.map.get(key);
    if (existing && existing !== blobUrl) {
      URL.revokeObjectURL(existing);
      this.map.delete(key);
    }
    this.map.set(key, blobUrl);
    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestUrl = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      if (oldestUrl) URL.revokeObjectURL(oldestUrl);
    }
  }

  has(key: string): boolean {
    return this.map.has(key);
  }
}

const thumbUrlCache = new LruBlobUrlCache(THUMB_CACHE_LIMIT);
const fullUrlCache = new LruBlobUrlCache(FULL_CACHE_LIMIT);
const inFlightThumb = new Map<string, Promise<string>>();
const inFlightFull = new Map<string, Promise<string>>();

type QueuedJob = {
  run: () => void;
};

let activeDecodeCount = 0;
const highPriorityQueue: QueuedJob[] = [];
const normalPriorityQueue: QueuedJob[] = [];

function scheduleHeicTask<T>(priority: 'high' | 'normal', task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const job: QueuedJob = {
      run: () => {
        activeDecodeCount += 1;
        task()
          .then(resolve, reject)
          .finally(() => {
            activeDecodeCount = Math.max(0, activeDecodeCount - 1);
            pumpQueue();
          });
      },
    };
    if (priority === 'high') {
      highPriorityQueue.push(job);
    } else {
      normalPriorityQueue.push(job);
    }
    pumpQueue();
  });
}

function pumpQueue(): void {
  while (activeDecodeCount < MAX_CONCURRENT_DECODES) {
    const next = highPriorityQueue.shift() ?? normalPriorityQueue.shift();
    if (!next) break;
    next.run();
  }
}

let heicToModulePromise: Promise<typeof import('heic-to/csp')> | null = null;
function loadHeicToModule(): Promise<typeof import('heic-to/csp')> {
  if (!heicToModulePromise) {
    heicToModulePromise = import('heic-to/csp');
  }
  return heicToModulePromise;
}

export function isHeicLikeNameOrMime(name: string, mimeType?: string | null): boolean {
  const lower = (name || '').toLowerCase();
  const mime = (mimeType || '').toLowerCase();
  return /\.(heic|heif)$/i.test(lower) || mime.includes('heic') || mime.includes('heif');
}

export function isHeicLikeFile(
  file: Pick<CloudFile, 'name' | 'originalName' | 'mimeType'>
): boolean {
  return (
    isHeicLikeNameOrMime(file.name, file.mimeType) ||
    Boolean(file.originalName && isHeicLikeNameOrMime(file.originalName, file.mimeType))
  );
}

function getCacheKey(file: Pick<CloudFile, 'id' | 'storagePath' | 'updatedAt' | 'sizeBytes'>): string {
  return `${file.storagePath || file.id}|${file.updatedAt || ''}|${file.sizeBytes || 0}`;
}

async function detectBinaryKind(blob: Blob): Promise<'heic' | 'native' | 'unknown'> {
  try {
    const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
      return 'native'; // JPEG
    }
    if (
      head.length >= 4 &&
      head[0] === 0x89 &&
      head[1] === 0x50 &&
      head[2] === 0x4e &&
      head[3] === 0x47
    ) {
      return 'native'; // PNG
    }
    if (
      head.length >= 4 &&
      head[0] === 0x47 &&
      head[1] === 0x49 &&
      head[2] === 0x46 &&
      head[3] === 0x38
    ) {
      return 'native'; // GIF
    }
    if (
      head.length >= 12 &&
      head[0] === 0x52 &&
      head[1] === 0x49 &&
      head[2] === 0x46 &&
      head[3] === 0x46 &&
      head[8] === 0x57 &&
      head[9] === 0x45 &&
      head[10] === 0x42 &&
      head[11] === 0x50
    ) {
      return 'native'; // WEBP
    }
    if (head.length >= 12) {
      const box = String.fromCharCode(head[4], head[5], head[6], head[7]);
      if (box === 'ftyp') {
        const brand = String.fromCharCode(head[8], head[9], head[10], head[11]).toLowerCase();
        if (HEIC_BRANDS.has(brand)) return 'heic';
      }
    }
    const { isHeic } = await loadHeicToModule();
    if (await isHeic(blob as File)) return 'heic';
  } catch {
    // ignore detection errors
  }
  return 'unknown';
}

async function downscaleBitmapToJpegBlob(
  bitmap: ImageBitmap,
  maxEdge = THUMB_MAX_EDGE,
  quality = 0.84
): Promise<Blob> {
  const srcW = Math.max(1, bitmap.width);
  const srcH = Math.max(1, bitmap.height);
  const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = dstW;
  canvas.height = dstH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable');
  }
  ctx.drawImage(bitmap, 0, 0, dstW, dstH);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/jpeg', quality)
  );
  canvas.width = 1;
  canvas.height = 1;
  if (!blob) {
    throw new Error('Failed to encode thumbnail JPEG');
  }
  return blob;
}

async function downscaleImageBlobForThumb(blob: Blob): Promise<Blob> {
  if (typeof createImageBitmap !== 'function') return blob;
  const bitmap = await createImageBitmap(blob);
  try {
    return await downscaleBitmapToJpegBlob(bitmap, THUMB_MAX_EDGE, 0.84);
  } finally {
    bitmap.close();
  }
}

export async function convertHeicBlobToDisplayUrl(
  rawBlob: Blob,
  variant: PreviewVariant
): Promise<string> {
  const kind = await detectBinaryKind(rawBlob);
  if (kind === 'native') {
    if (variant === 'thumb') {
      try {
        const resized = await downscaleImageBlobForThumb(rawBlob);
        return URL.createObjectURL(resized);
      } catch {
        return URL.createObjectURL(rawBlob);
      }
    }
    return URL.createObjectURL(rawBlob);
  }

  const { heicTo } = await loadHeicToModule();

  if (variant === 'thumb') {
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await heicTo({ blob: rawBlob, type: 'bitmap' });
        try {
          const resized = await downscaleBitmapToJpegBlob(bitmap, THUMB_MAX_EDGE, 0.84);
          return URL.createObjectURL(resized);
        } finally {
          bitmap.close();
        }
      } catch {
        // Fallback to direct JPEG encode below
      }
    }
    const jpegBlob = await heicTo({ blob: rawBlob, type: 'image/jpeg', quality: 0.84 });
    return URL.createObjectURL(jpegBlob);
  }

  try {
    const jpegBlob = await heicTo({ blob: rawBlob, type: 'image/jpeg', quality: 0.92 });
    return URL.createObjectURL(jpegBlob);
  } catch {
    const pngBlob = await heicTo({ blob: rawBlob, type: 'image/png' });
    return URL.createObjectURL(pngBlob);
  }
}

async function fetchAndConvertHeicFile(
  file: CloudFile,
  variant: PreviewVariant
): Promise<string> {
  const signedUrl = await cloudClient.getFileObjectUrl(file);
  const res = await fetch(signedUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch HEIC image (HTTP ${res.status})`);
  }
  const rawBlob = await res.blob();
  if (!rawBlob || rawBlob.size === 0) {
    throw new Error('HEIC image file is empty');
  }
  return convertHeicBlobToDisplayUrl(rawBlob, variant);
}

export async function getHeicPreviewUrl(
  file: CloudFile,
  variant: PreviewVariant
): Promise<string> {
  const key = getCacheKey(file);

  if (variant === 'full') {
    const cachedFull = fullUrlCache.get(key);
    if (cachedFull) return cachedFull;
    const existing = inFlightFull.get(key);
    if (existing) return existing;

    const promise = scheduleHeicTask('high', async () => {
      const convertedUrl = await fetchAndConvertHeicFile(file, 'full');
      fullUrlCache.set(key, convertedUrl);
      return convertedUrl;
    }).finally(() => {
      inFlightFull.delete(key);
    });

    inFlightFull.set(key, promise);
    return promise;
  }

  const cachedThumb = thumbUrlCache.get(key);
  if (cachedThumb) return cachedThumb;
  const cachedFull = fullUrlCache.get(key);
  if (cachedFull) return cachedFull;
  const existing = inFlightThumb.get(key);
  if (existing) return existing;

  const promise = scheduleHeicTask('normal', async () => {
    const convertedUrl = await fetchAndConvertHeicFile(file, 'thumb');
    thumbUrlCache.set(key, convertedUrl);
    return convertedUrl;
  }).finally(() => {
    inFlightThumb.delete(key);
  });

  inFlightThumb.set(key, promise);
  return promise;
}

export async function tryConvertRemoteImageIfHeic(
  file: CloudFile,
  variant: PreviewVariant
): Promise<string | null> {
  try {
    const signedUrl = await cloudClient.getFileObjectUrl(file);
    const res = await fetch(signedUrl);
    if (!res.ok) return null;
    const rawBlob = await res.blob();
    const kind = await detectBinaryKind(rawBlob);
    if (kind !== 'heic') return null;

    const key = getCacheKey(file);
    const convertedUrl = await convertHeicBlobToDisplayUrl(rawBlob, variant);
    if (variant === 'full') {
      fullUrlCache.set(key, convertedUrl);
    } else {
      thumbUrlCache.set(key, convertedUrl);
    }
    return convertedUrl;
  } catch {
    return null;
  }
}

export function useResolvedImageUrl(
  file: CloudFile | null | undefined,
  options: {
    enabled: boolean;
    variant: PreviewVariant;
    lazy?: boolean;
  }
) {
  const { enabled, variant, lazy = false } = options;
  const targetRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(!lazy);
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);
  const triedFallbackRef = useRef(false);

  const fileKey = file
    ? `${file.id}|${file.storagePath}|${file.updatedAt}|${file.sizeBytes}|${variant}`
    : '';

  useEffect(() => {
    if (!lazy || !enabled) {
      setInView(true);
      return;
    }
    const el = targetRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '360px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [lazy, enabled, fileKey]);

  useEffect(() => {
    setUrl(null);
    setError(null);
    setImgFailed(false);
    triedFallbackRef.current = false;

    if (!file || !enabled || !inView) {
      setLoading(false);
      return;
    }

    let active = true;
    setLoading(true);

    const loader = isHeicLikeFile(file)
      ? getHeicPreviewUrl(file, variant)
      : cloudClient.getFileObjectUrl(file);

    loader
      .then((resolvedUrl) => {
        if (!active) return;
        setUrl(resolvedUrl);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load image preview');
        setImgFailed(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [fileKey, enabled, inView, file, variant]);

  const onImgError = useCallback(() => {
    if (file && !isHeicLikeFile(file) && !triedFallbackRef.current) {
      triedFallbackRef.current = true;
      setLoading(true);
      void tryConvertRemoteImageIfHeic(file, variant).then((converted) => {
        setLoading(false);
        if (converted) {
          setUrl(converted);
          setImgFailed(false);
        } else {
          setImgFailed(true);
        }
      });
      return;
    }
    setImgFailed(true);
  }, [file, variant]);

  return {
    targetRef,
    url,
    loading,
    error,
    imgFailed,
    onImgError,
  };
}
