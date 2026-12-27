import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingTableOrColumnError, sanitizeSupabaseError } from './errorSanitizer.ts';
import { detectFileCategory } from './format.ts';
import { detectRowTrashMetadata } from './trashUtils.ts';
import {
  buildStorageSlug,
  DEFAULT_MAX_REMOTE_IMPORT_BYTES,
  defaultHostLookup,
  extractFileNameFromResponse,
  MAX_REMOTE_REDIRECTS,
  normalizeMimeType,
  resolveAndValidateHost,
  sanitizeImportedFileName,
  validateMimeAndExtensionForImport,
  validateRemoteUrlSyntax,
  type HostLookupFn,
  type ResolvedHostAddress,
} from './remoteImportSecurity.ts';

export type RemoteImportStatus =
  | 'waiting'
  | 'connecting'
  | 'downloading'
  | 'uploading'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface RemoteImportJobRow {
  id: string;
  user_id: string;
  source_url: string;
  source_url_hash: string;
  folder_id: string | null;
  file_name: string;
  mime_type: string;
  storage_path: string | null;
  file_id: string | null;
  total_bytes: number | null;
  downloaded_bytes: number;
  uploaded_bytes: number;
  transferred_bytes: number;
  progress_pct: number;
  speed_bytes_per_sec: number;
  eta_seconds: number | null;
  status: RemoteImportStatus;
  supports_range: boolean;
  etag: string | null;
  last_modified: string | null;
  error_message: string | null;
  retry_count: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface RemoteImportJobDto {
  id: string;
  userId: string;
  sourceUrl: string;
  folderId: string | null;
  fileName: string;
  mimeType: string;
  storagePath: string | null;
  fileId: string | null;
  totalBytes: number | null;
  downloadedBytes: number;
  uploadedBytes: number;
  transferredBytes: number;
  remainingBytes: number | null;
  progressPct: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  status: RemoteImportStatus;
  supportsRange: boolean;
  errorMessage: string | null;
  retryCount: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface RemoteImportInspectResult {
  valid: true;
  finalUrl: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number | null;
  supportsRange: boolean;
  etag: string | null;
  lastModified: string | null;
}

export function mapRemoteImportRow(row: RemoteImportJobRow): RemoteImportJobDto {
  const totalBytes =
    typeof row.total_bytes === 'number' && Number.isFinite(row.total_bytes) && row.total_bytes >= 0
      ? row.total_bytes
      : null;
  const downloadedBytes = Number(row.downloaded_bytes || 0);
  const uploadedBytes = Number(row.uploaded_bytes || 0);
  const transferredBytes = Number(row.transferred_bytes || 0);
  const remainingBytes =
    totalBytes !== null
      ? row.status === 'completed'
        ? 0
        : row.status === 'uploading'
          ? Math.max(0, totalBytes - uploadedBytes)
          : Math.max(0, totalBytes - downloadedBytes)
      : null;

  return {
    id: row.id,
    userId: row.user_id,
    sourceUrl: row.source_url,
    folderId: row.folder_id,
    fileName: row.file_name,
    mimeType: row.mime_type || 'application/octet-stream',
    storagePath: row.storage_path,
    fileId: row.file_id,
    totalBytes,
    downloadedBytes,
    uploadedBytes,
    transferredBytes,
    remainingBytes,
    progressPct:
      row.status === 'completed'
        ? 100
        : Math.max(0, Math.min(100, Math.round(Number(row.progress_pct || 0)))),
    speedBytesPerSec: Math.max(0, Number(row.speed_bytes_per_sec || 0)),
    etaSeconds:
      typeof row.eta_seconds === 'number' && Number.isFinite(row.eta_seconds) && row.eta_seconds >= 0
        ? Math.round(row.eta_seconds)
        : null,
    status: row.status,
    supportsRange: Boolean(row.supports_range),
    errorMessage: row.error_message || null,
    retryCount: Number(row.retry_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at || null,
  };
}

export interface RemoteImportWorkerOptions {
  supabaseAdmin: SupabaseClient | null;
  supabaseUrl: string;
  serviceRoleKey: string;
  storageBucket: string;
  tempDir?: string;
  maxFileSizeBytes?: number;
  maxConcurrentGlobal?: number;
  maxConcurrentPerUser?: number;
  connectTimeoutMs?: number;
  readTimeoutMs?: number;
  jobTimeoutMs?: number;
  tusChunkBytes?: number;
  allowHttpForTesting?: boolean;
  hostLookupFn?: HostLookupFn;
}

const ACTIVE_STATUSES: RemoteImportStatus[] = ['waiting', 'connecting', 'downloading', 'uploading'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_TUS_CHUNK_BYTES = 6 * 1024 * 1024; // 6 MB (Supabase recommended chunk size)
const DB_PROGRESS_THROTTLE_MS = 650;

class WorkerAbortError extends Error {
  readonly reasonKind: 'pause' | 'cancel' | 'timeout';
  constructor(reasonKind: 'pause' | 'cancel' | 'timeout', message: string) {
    super(message);
    this.name = 'WorkerAbortError';
    this.reasonKind = reasonKind;
  }
}

interface OpenedRemoteStream {
  response: http.IncomingMessage;
  request: http.ClientRequest;
  finalUrl: URL;
  statusCode: number;
  headers: http.IncomingHttpHeaders;
}

function createPinnedLookup(pinned: ResolvedHostAddress) {
  return (
    _hostname: string,
    optionsOrCb: unknown,
    maybeCb?: (
      err: NodeJS.ErrnoException | null,
      address: string | Array<{ address: string; family: number }>,
      family?: number
    ) => void
  ) => {
    const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
    const opts =
      typeof optionsOrCb === 'object' && optionsOrCb !== null
        ? (optionsOrCb as { all?: boolean })
        : {};
    if (typeof cb !== 'function') return;
    if (opts.all) {
      cb(null, [{ address: pinned.address, family: pinned.family }]);
    } else {
      cb(null, pinned.address, pinned.family);
    }
  };
}

function parseContentLength(headers: http.IncomingHttpHeaders): number | null {
  const cr = headers['content-range'];
  if (typeof cr === 'string') {
    const totalMatch = /\/(\d+)$/.exec(cr.trim());
    if (totalMatch) {
      const n = Number(totalMatch[1]);
      if (Number.isSafeInteger(n) && n >= 0) return n;
    }
  }
  const cl = headers['content-length'];
  if (typeof cl === 'string' && /^\d+$/.test(cl.trim())) {
    const n = Number(cl.trim());
    if (Number.isSafeInteger(n) && n >= 0) return n;
  }
  return null;
}

function headerToString(value: string | string[] | undefined): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (Array.isArray(value) && value.length > 0) {
    const trimmed = String(value[0]).trim();
    return trimmed || null;
  }
  return null;
}

/**
 * Opens an HTTP/HTTPS request with strict SSRF validation, DNS pinning,
 * connection timeout, and per-redirect re-validation.
 */
async function openSafeRemoteRequest(params: {
  rawUrl: string;
  method: 'HEAD' | 'GET';
  extraHeaders?: Record<string, string>;
  connectTimeoutMs: number;
  readTimeoutMs: number;
  signal?: AbortSignal;
  allowHttp?: boolean;
  lookupFn?: HostLookupFn;
}): Promise<OpenedRemoteStream> {
  let currentUrl = params.rawUrl;
  const lookupFn = params.lookupFn || defaultHostLookup;

  for (let hop = 0; hop <= MAX_REMOTE_REDIRECTS; hop += 1) {
    if (params.signal?.aborted) {
      throw new Error('Request aborted.');
    }

    const syntax = validateRemoteUrlSyntax(currentUrl, {
      allowHttp: params.allowHttp,
      allowedPorts: params.allowHttp ? [443, 80, ...extractPortIfAllowed(currentUrl, true)] : [443],
    });
    if (!syntax.ok) {
      throw new Error(syntax.error);
    }

    const resolved = await resolveAndValidateHost(syntax.url.hostname, lookupFn);
    if (!resolved.ok) {
      throw new Error(resolved.error);
    }

    const opened = await new Promise<OpenedRemoteStream>((resolve, reject) => {
      let settled = false;
      const transport = syntax.url.protocol === 'https:' ? https : http;
      const reqHeaders: Record<string, string> = {
        'User-Agent': 'KadamCloud-RemoteImport/1.0',
        Accept: '*/*',
        ...(params.extraHeaders || {}),
      };

      const req = transport.request(
        {
          protocol: syntax.url.protocol,
          hostname: syntax.url.hostname,
          port: syntax.url.port || (syntax.url.protocol === 'https:' ? 443 : 80),
          path: `${syntax.url.pathname}${syntax.url.search}`,
          method: params.method,
          headers: reqHeaders,
          lookup: createPinnedLookup(resolved.pinned) as never,
          servername: syntax.url.protocol === 'https:' ? syntax.url.hostname : undefined,
        },
        (res) => {
          clearTimeout(connectTimer);
          if (settled) {
            res.resume();
            return;
          }
          settled = true;
          resolve({
            response: res,
            request: req,
            finalUrl: syntax.url,
            statusCode: res.statusCode || 0,
            headers: res.headers,
          });
        }
      );

      const onAbort = () => {
        if (!settled) {
          settled = true;
          clearTimeout(connectTimer);
          req.destroy(new Error('Request aborted.'));
          reject(new Error('Request aborted.'));
        } else {
          req.destroy();
        }
      };

      const connectTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          req.destroy(new Error('Connection timed out while reaching the download server.'));
          reject(new Error('Connection timed out while reaching the download server.'));
        }
      }, params.connectTimeoutMs);

      req.setTimeout(params.readTimeoutMs, () => {
        if (!settled) {
          settled = true;
          clearTimeout(connectTimer);
          req.destroy(new Error('Download server stopped responding (read timeout).'));
          reject(new Error('Download server stopped responding (read timeout).'));
        } else {
          req.destroy(new Error('Download server stopped responding (read timeout).'));
        }
      });

      if (params.signal) {
        if (params.signal.aborted) {
          onAbort();
          return;
        }
        params.signal.addEventListener('abort', onAbort, { once: true });
      }

      req.on('close', () => {
        clearTimeout(connectTimer);
        if (params.signal) {
          params.signal.removeEventListener('abort', onAbort);
        }
      });

      req.on('error', (err) => {
        clearTimeout(connectTimer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      req.end();
    });

    const isRedirect =
      opened.statusCode === 301 ||
      opened.statusCode === 302 ||
      opened.statusCode === 303 ||
      opened.statusCode === 307 ||
      opened.statusCode === 308;

    if (isRedirect) {
      opened.response.resume();
      const location = headerToString(opened.headers.location);
      if (!location) {
        throw new Error('Download server returned a redirect without a valid Location header.');
      }
      if (hop >= MAX_REMOTE_REDIRECTS) {
        throw new Error('Too many redirects while resolving the download URL.');
      }
      try {
        currentUrl = new URL(location, opened.finalUrl).toString();
      } catch {
        throw new Error('Download server returned an invalid redirect URL.');
      }
      continue;
    }

    return opened;
  }

  throw new Error('Too many redirects while resolving the download URL.');
}

function extractPortIfAllowed(rawUrl: string, allowHttp: boolean): number[] {
  if (!allowHttp) return [];
  try {
    const p = new URL(rawUrl);
    if (p.protocol === 'http:' && p.port) {
      const n = Number(p.port);
      if (Number.isInteger(n) && n >= 1024 && n <= 65535) return [n];
    }
  } catch {
    // ignore
  }
  return [];
}

function isMissingRemoteImportTableError(err: unknown): boolean {
  const msg =
    typeof err === 'string'
      ? err
      : err && typeof err === 'object' && 'message' in err
        ? String((err as { message?: unknown }).message || '')
        : '';
  return (
    /could not find the table.*remote_import_jobs/i.test(msg) ||
    /relation "?(?:public\.)?remote_import_jobs"? does not exist/i.test(msg) ||
    /pgrst205/i.test(msg)
  );
}

export class RemoteImportWorker {
  private readonly supabaseAdmin: SupabaseClient | null;
  private readonly supabaseUrl: string;
  private readonly serviceRoleKey: string;
  private readonly storageBucket: string;
  private readonly tempDir: string;
  private readonly maxFileSizeBytes: number;
  private readonly maxConcurrentGlobal: number;
  private readonly maxConcurrentPerUser: number;
  private readonly connectTimeoutMs: number;
  private readonly readTimeoutMs: number;
  private readonly jobTimeoutMs: number;
  private readonly tusChunkBytes: number;
  private readonly allowHttpForTesting: boolean;
  private readonly hostLookupFn?: HostLookupFn;

  private readonly activeControllers = new Map<
    string,
    { controller: AbortController; intent: 'pause' | 'cancel' | 'timeout' | 'superseded' | null; userId: string }
  >();
  private readonly queuedJobIds: string[] = [];
  private pumpRunning = false;
  private cachedBucketLimit: { value: number | null; fetchedAt: number } | null = null;

  constructor(options: RemoteImportWorkerOptions) {
    this.supabaseAdmin = options.supabaseAdmin;
    this.supabaseUrl = options.supabaseUrl.replace(/\/+$/, '');
    this.serviceRoleKey = options.serviceRoleKey;
    this.storageBucket = options.storageBucket;
    this.tempDir = options.tempDir || path.join(os.tmpdir(), 'kadam-remote-import');
    this.maxFileSizeBytes =
      options.maxFileSizeBytes && options.maxFileSizeBytes > 0
        ? options.maxFileSizeBytes
        : DEFAULT_MAX_REMOTE_IMPORT_BYTES;
    this.maxConcurrentGlobal = options.maxConcurrentGlobal ?? 6;
    this.maxConcurrentPerUser = options.maxConcurrentPerUser ?? 2;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
    this.readTimeoutMs = options.readTimeoutMs ?? 30_000;
    this.jobTimeoutMs = options.jobTimeoutMs ?? 30 * 60 * 1000;
    this.tusChunkBytes = options.tusChunkBytes ?? DEFAULT_TUS_CHUNK_BYTES;
    this.allowHttpForTesting = options.allowHttpForTesting === true;
    this.hostLookupFn = options.hostLookupFn;
  }

  private async getEffectiveMaxFileSizeBytes(): Promise<number> {
    if (!this.supabaseAdmin || typeof this.supabaseAdmin.storage?.getBucket !== 'function') {
      return this.maxFileSizeBytes;
    }
    const now = Date.now();
    if (this.cachedBucketLimit && now - this.cachedBucketLimit.fetchedAt < 60_000) {
      return this.cachedBucketLimit.value
        ? Math.min(this.maxFileSizeBytes, this.cachedBucketLimit.value)
        : this.maxFileSizeBytes;
    }
    try {
      const { data, error } = await this.supabaseAdmin.storage.getBucket(this.storageBucket);
      const rawLimit = !error && data ? Number(data.file_size_limit || 0) : 0;
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : null;
      this.cachedBucketLimit = { value: limit, fetchedAt: now };
      return limit ? Math.min(this.maxFileSizeBytes, limit) : this.maxFileSizeBytes;
    } catch {
      return this.maxFileSizeBytes;
    }
  }

  private getTempFilePath(jobId: string): string {
    const safeId = jobId.replace(/[^a-fA-F0-9-]/g, '');
    return path.join(this.tempDir, `${safeId}.part`);
  }

  private async ensureTempDir(): Promise<void> {
    await fsp.mkdir(this.tempDir, { recursive: true });
  }

  private async removeTempFile(jobId: string): Promise<void> {
    const p = this.getTempFilePath(jobId);
    try {
      await fsp.unlink(p);
    } catch {
      // ignore missing file
    }
  }

  /**
   * Called once on server boot to handle Render restarts/crashes safely.
   * Any job left active across a restart is moved to paused (if temp data survived)
   * or failed (with a clear Retry prompt).
   */
  async recoverInterruptedJobs(): Promise<number> {
    if (!this.supabaseAdmin) return 0;
    try {
      await this.ensureTempDir();
      const { data: stuckJobs, error } = await this.supabaseAdmin
        .from('remote_import_jobs')
        .select('*')
        .in('status', ACTIVE_STATUSES);

      if (error) {
        if (isMissingRemoteImportTableError(error)) {
          return 0;
        }
        console.warn('[RemoteImport] Could not inspect interrupted jobs:', error.message);
        return 0;
      }

      const rows = (stuckJobs || []) as RemoteImportJobRow[];
      let recovered = 0;

      for (const job of rows) {
        const partPath = this.getTempFilePath(job.id);
        let hasPart = false;
        let partSize = 0;
        try {
          const stat = await fsp.stat(partPath);
          hasPart = stat.isFile() && stat.size > 0;
          partSize = stat.size;
        } catch {
          hasPart = false;
        }

        if (job.status === 'uploading' && job.storage_path) {
          await this.safeRemoveStorageObject(job.storage_path);
        }

        if (hasPart && job.supports_range && job.status === 'downloading') {
          await this.supabaseAdmin
            .from('remote_import_jobs')
            .update({
              status: 'paused',
              downloaded_bytes: partSize,
              transferred_bytes: partSize,
              speed_bytes_per_sec: 0,
              eta_seconds: null,
              error_message: 'Paused after server restart. Click Resume to continue.',
              updated_at: new Date().toISOString(),
            })
            .eq('id', job.id);
        } else {
          await this.removeTempFile(job.id);
          await this.supabaseAdmin
            .from('remote_import_jobs')
            .update({
              status: 'failed',
              speed_bytes_per_sec: 0,
              eta_seconds: null,
              storage_path: null,
              error_message: 'Transfer was interrupted by a server restart. Click Retry to restart.',
              updated_at: new Date().toISOString(),
            })
            .eq('id', job.id);
        }
        recovered += 1;
      }

      // Clean up orphaned .part files not linked to any paused job
      const { data: pausedJobs } = await this.supabaseAdmin
        .from('remote_import_jobs')
        .select('id')
        .eq('status', 'paused');
      const keepIds = new Set(((pausedJobs || []) as Array<{ id: string }>).map((r) => r.id));
      const entries = await fsp.readdir(this.tempDir).catch(() => [] as string[]);
      for (const entry of entries) {
        if (!entry.endsWith('.part')) continue;
        const jobId = entry.slice(0, -'.part'.length);
        if (!keepIds.has(jobId)) {
          await fsp.unlink(path.join(this.tempDir, entry)).catch(() => {});
        }
      }

      return recovered;
    } catch (err) {
      console.warn('[RemoteImport] Restart recovery skipped:', err);
      return 0;
    }
  }

  /**
   * Probes a remote URL safely without downloading the file body.
   */
  async inspectUrl(rawUrl: unknown): Promise<
    | { ok: true; data: RemoteImportInspectResult }
    | { ok: false; status: number; error: string }
  > {
    const syntax = validateRemoteUrlSyntax(rawUrl, {
      allowHttp: this.allowHttpForTesting,
      allowedPorts: this.allowHttpForTesting
        ? [443, 80, ...extractPortIfAllowed(String(rawUrl || ''), true)]
        : [443],
    });
    if (!syntax.ok) {
      return { ok: false, status: 400, error: syntax.error };
    }

    let opened: OpenedRemoteStream | null = null;
    try {
      // Try HEAD first
      opened = await openSafeRemoteRequest({
        rawUrl: syntax.normalizedUrl,
        method: 'HEAD',
        connectTimeoutMs: this.connectTimeoutMs,
        readTimeoutMs: Math.min(this.readTimeoutMs, 15_000),
        allowHttp: this.allowHttpForTesting,
        lookupFn: this.hostLookupFn,
      });

      // Fallback to 1-byte Range GET when servers reject HEAD (405/403/501/400) or return an HTML placeholder for HEAD
      const headContentType = normalizeMimeType(headerToString(opened.headers['content-type']));
      const headLooksHtml =
        headContentType.startsWith('text/html') ||
        headContentType.startsWith('application/xhtml');
      if (
        opened.statusCode === 405 ||
        opened.statusCode === 403 ||
        opened.statusCode === 501 ||
        opened.statusCode === 400 ||
        headLooksHtml
      ) {
        opened.response.resume();
        opened = await openSafeRemoteRequest({
          rawUrl: opened.finalUrl.toString(),
          method: 'GET',
          extraHeaders: { Range: 'bytes=0-0' },
          connectTimeoutMs: this.connectTimeoutMs,
          readTimeoutMs: Math.min(this.readTimeoutMs, 15_000),
          allowHttp: this.allowHttpForTesting,
          lookupFn: this.hostLookupFn,
        });
      }

      if (opened.statusCode >= 400) {
        return {
          ok: false,
          status: 400,
          error:
            opened.statusCode === 401 || opened.statusCode === 403
              ? 'This URL requires authentication or access permission and cannot be imported.'
              : opened.statusCode === 404
                ? 'File not found at the provided URL (404).'
                : `Download server returned HTTP ${opened.statusCode}.`,
        };
      }

      const rawContentType = normalizeMimeType(headerToString(opened.headers['content-type']));
      const contentDisposition = headerToString(opened.headers['content-disposition']);
      const fileName = extractFileNameFromResponse(opened.finalUrl, contentDisposition, rawContentType);
      const isAttachment = Boolean(contentDisposition && /^\s*attachment\b/i.test(contentDisposition));
      const hasSafeExtension = Boolean(
        path.extname(fileName) &&
          validateMimeAndExtensionForImport('application/octet-stream', fileName).ok
      );
      const contentType =
        (rawContentType.startsWith('text/html') || rawContentType.startsWith('application/xhtml')) &&
        isAttachment &&
        hasSafeExtension
          ? 'application/octet-stream'
          : rawContentType;
      const mimeCheck = validateMimeAndExtensionForImport(contentType, fileName);
      if (!mimeCheck.ok) {
        if (
          rawContentType.startsWith('text/html') ||
          rawContentType.startsWith('application/xhtml')
        ) {
          const finalHost = opened.finalUrl.hostname.toLowerCase();
          let hint = ' Paste a direct file link.';
          if (finalHost.includes('dropbox.com') && opened.finalUrl.searchParams.get('dl') !== '1') {
            hint = ' For Dropbox links, change "dl=0" to "dl=1" for a direct download.';
          } else if (finalHost === 'github.com' && opened.finalUrl.pathname.includes('/blob/')) {
            hint = ' For GitHub files, click "Raw" and paste that direct link.';
          } else if (finalHost === 'drive.google.com') {
            hint =
              ' Google Drive viewer links return a web page (or virus-scan confirmation) instead of the raw file.';
          }
          return {
            ok: false,
            status: 400,
            error: `This URL returns a web page instead of a direct downloadable file (${finalHost}, HTTP ${opened.statusCode}, ${rawContentType}).${hint}`,
          };
        }
        return { ok: false, status: 400, error: mimeCheck.error };
      }

      const sizeBytes = parseContentLength(opened.headers);
      const effectiveLimit = await this.getEffectiveMaxFileSizeBytes();
      if (sizeBytes !== null && sizeBytes > effectiveLimit) {
        const limitMb = Math.round(effectiveLimit / (1024 * 1024));
        const fileMb = Math.round(sizeBytes / (1024 * 1024));
        const isBucketCap = effectiveLimit < this.maxFileSizeBytes;
        return {
          ok: false,
          status: 400,
          error: isBucketCap
            ? `This file (${fileMb} MB) exceeds your Supabase Storage per-file upload limit (${limitMb} MB). Increase it in Supabase Dashboard → Storage → Settings (Free plan is capped at 50 MB per file).`
            : `File exceeds the maximum allowed remote import size (${limitMb} MB).`,
        };
      }

      const acceptRanges = headerToString(opened.headers['accept-ranges']) || '';
      const supportsRange =
        opened.statusCode === 206 || acceptRanges.toLowerCase().includes('bytes');

      return {
        ok: true,
        data: {
          valid: true,
          finalUrl: opened.finalUrl.toString(),
          fileName,
          mimeType: mimeCheck.mimeType,
          sizeBytes,
          supportsRange,
          etag: headerToString(opened.headers.etag),
          lastModified: headerToString(opened.headers['last-modified']),
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach download URL.';
      return { ok: false, status: 400, error: msg };
    } finally {
      if (opened) {
        opened.response.resume();
        opened.request.destroy();
      }
    }
  }

  /** Resolves video URLs explicitly exposed in public HTML; no script execution or access-control bypass. */
  async resolvePublicVideoPage(rawUrl: unknown): Promise<
    | { ok: true; data: Array<RemoteImportInspectResult> }
    | { ok: false; status: number; error: string }
  > {
    const syntax = validateRemoteUrlSyntax(rawUrl, {
      allowHttp: this.allowHttpForTesting,
      allowedPorts: this.allowHttpForTesting ? [443, 80, ...extractPortIfAllowed(String(rawUrl || ''), true)] : [443],
    });
    if (!syntax.ok) return { ok: false, status: 400, error: syntax.error };
    let opened: OpenedRemoteStream | null = null;
    try {
      opened = await openSafeRemoteRequest({
        rawUrl: syntax.normalizedUrl,
        method: 'GET',
        extraHeaders: { Accept: 'text/html,application/xhtml+xml;q=0.9' },
        connectTimeoutMs: this.connectTimeoutMs,
        readTimeoutMs: Math.min(this.readTimeoutMs, 12_000),
        allowHttp: this.allowHttpForTesting,
        lookupFn: this.hostLookupFn,
      });
      if (opened.statusCode < 200 || opened.statusCode >= 300) {
        return { ok: false, status: 400, error: 'Website returned HTTP ' + opened.statusCode + '.' };
      }
      const contentType = normalizeMimeType(headerToString(opened.headers['content-type']));
      if (!contentType.startsWith('text/html') && !contentType.startsWith('application/xhtml')) {
        return { ok: false, status: 400, error: 'This is not a public HTML page. Paste a direct media URL instead.' };
      }
      const declaredLength = parseContentLength(opened.headers);
      if (declaredLength !== null && declaredLength > 512 * 1024) {
        return { ok: false, status: 413, error: 'Page exceeds the safe 512 KB inspection limit.' };
      }
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of opened.response) {
        const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += part.length;
        if (total > 512 * 1024) {
          opened.request.destroy();
          return { ok: false, status: 413, error: 'Page exceeds the safe 512 KB inspection limit.' };
        }
        chunks.push(part);
      }
      const html = Buffer.concat(chunks).toString('utf8');
      const candidates = new Set<string>();
      const addCandidate = (raw: string) => {
        const value = raw.replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').trim();
        if (!value || value.length > 2048 || /^(data|blob|javascript):/i.test(value)) return;
        try {
          const resolved = new URL(value, opened!.finalUrl);
          if (resolved.protocol === 'https:' && !resolved.username && !resolved.password &&
              resolved.toString() !== opened!.finalUrl.toString()) candidates.add(resolved.toString());
        } catch { /* malformed metadata is ignored */ }
      };
      const readAttr = (tag: string, name: string) => {
        const match = tag.match(new RegExp(name + '="([^"]*)"', 'i')) || tag.match(new RegExp(name + "='([^']*)'", 'i')) || tag.match(new RegExp(name + '=([^\\s>]+)', 'i'));
        return match?.[1] || '';
      };
      for (const match of html.matchAll(/<(?:video|source)\b[^>]*>/gi)) addCandidate(readAttr(match[0], 'src'));
      for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
        const tag = match[0];
        const key = (readAttr(tag, 'property') || readAttr(tag, 'name')).toLowerCase();
        if (['og:video', 'og:video:url', 'og:video:secure_url', 'twitter:player:stream'].includes(key)) {
          addCandidate(readAttr(tag, 'content'));
        }
      }
      for (const match of html.matchAll(/"contentUrl"\s*:\s*"([^"]+)"/gi)) addCandidate(match[1]);
      const checked: RemoteImportInspectResult[] = [];
      for (const candidate of [...candidates].slice(0, 8)) {
        const result = await this.inspectUrl(candidate);
        if (result.ok && result.data.mimeType.startsWith('video/')) checked.push(result.data);
      }
      if (!checked.length) {
        return { ok: false, status: 404, error: 'No directly downloadable public video was exposed by this page. Login-only, DRM-protected, and script-hidden streams are not supported.' };
      }
      return { ok: true, data: checked };
    } catch (err) {
      return { ok: false, status: 400, error: err instanceof Error ? err.message : 'Unable to inspect public webpage.' };
    } finally {
      if (opened) {
        opened.response.resume();
        opened.request.destroy();
      }
    }
  }

  private async verifyFolderOwnership(');
        const match = new RegExp('(?:^|\\s)' + escaped + '\\s*=\\s*(?:"([^"]*)"|\\'([^\\']*)\\'|([^\\s>]+))', 'i').exec(tag);
        return match?.[1] || match?.[2] || match?.[3] || '';
      };
      for (const match of html.matchAll(/<(?:video|source)\\b[^>]*>/gi)) addCandidate(readAttr(match[0], 'src'));
      for (const match of html.matchAll(/<meta\\b[^>]*>/gi)) {
        const tag = match[0];
        const key = (readAttr(tag, 'property') || readAttr(tag, 'name')).toLowerCase();
        if (['og:video', 'og:video:url', 'og:video:secure_url', 'twitter:player:stream'].includes(key)) {
          addCandidate(readAttr(tag, 'content'));
        }
      }
      for (const match of html.matchAll(/"contentUrl"\\s*:\\s*"([^"]+)"/gi)) addCandidate(match[1]);
      const checked: RemoteImportInspectResult[] = [];
      for (const candidate of [...candidates].slice(0, 8)) {
        const result = await this.inspectUrl(candidate);
        if (result.ok && result.data.mimeType.startsWith('video/')) checked.push(result.data);
      }
      if (!checked.length) {
        return { ok: false, status: 404, error: 'No directly downloadable public video was exposed by this page. Login-only, DRM-protected, and script-hidden streams are not supported.' };
      }
      return { ok: true, data: checked };
    } catch (err) {
      return { ok: false, status: 400, error: err instanceof Error ? err.message : 'Unable to inspect public webpage.' };
    } finally {
      if (opened) { opened.response.resume(); opened.request.destroy(); }
    }
  }

  private async verifyFolderOwnership(
    userId: string,
    folderId: string | null
  ): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    if (!folderId) return { ok: true };
    if (!UUID_RE.test(folderId)) {
      return { ok: false, status: 400, error: 'Invalid destination folder ID.' };
    }
    if (!this.supabaseAdmin) {
      return { ok: false, status: 503, error: 'Remote import database service is unavailable.' };
    }

    const { data, error } = await this.supabaseAdmin
      .from('folders')
      .select('*')
      .eq('id', folderId)
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      return {
        ok: false,
        status: 500,
        error: sanitizeSupabaseError(error, 'Unable to verify destination folder.'),
      };
    }
    const row = data as Record<string, unknown> | null;
    if (!row || String(row.user_id) !== userId) {
      return { ok: false, status: 404, error: 'Destination folder not found.' };
    }
    if (detectRowTrashMetadata(row).isTrashed) {
      return { ok: false, status: 400, error: 'Cannot import into a folder in the Recycle bin.' };
    }
    return { ok: true };
  }

  private async getUserRemainingQuota(
    userId: string
  ): Promise<{ ok: true; limitBytes: number; usedBytes: number; remainingBytes: number } | { ok: false; error: string }> {
    if (!this.supabaseAdmin) {
      return { ok: false, error: 'Storage quota service is unavailable.' };
    }
    let limitBytes = 20 * 1024 * 1024 * 1024;
    const { data: prof, error: profErr } = await this.supabaseAdmin
      .from('profiles')
      .select('storage_limit_bytes')
      .eq('id', userId)
      .maybeSingle();
    if (profErr) {
      if (!isMissingTableOrColumnError(profErr.message || '')) {
        return { ok: false, error: sanitizeSupabaseError(profErr, 'Unable to check storage quota.') };
      }
    } else if (prof?.storage_limit_bytes) {
      limitBytes = Number(prof.storage_limit_bytes);
    }

    // Paginate files to avoid silent 1,000-row truncation.
    // Use '*' + detectRowTrashMetadata so both deleted_at and legacy trash column variants work.
    let usedBytes = 0;
    let offset = 0;
    const pageSize = 1000;
    while (true) {
      const { data: rows, error: filesErr } = await this.supabaseAdmin
        .from('files')
        .select('*')
        .eq('user_id', userId)
        .range(offset, offset + pageSize - 1);
      if (filesErr) {
        return {
          ok: false,
          error: sanitizeSupabaseError(filesErr, 'Unable to calculate storage usage.'),
        };
      }
      const list = (rows || []) as Array<Record<string, unknown>>;
      for (const r of list) {
        if (!detectRowTrashMetadata(r).isTrashed) {
          usedBytes += Math.max(0, Number(r.size_bytes ?? r.size ?? 0));
        }
      }
      if (list.length < pageSize) break;
      offset += pageSize;
    }

    return {
      ok: true,
      limitBytes,
      usedBytes,
      remainingBytes: Math.max(0, limitBytes - usedBytes),
    };
  }

  async createJob(params: {
    userId: string;
    sourceUrl: unknown;
    folderId?: unknown;
    fileName?: unknown;
  }): Promise<
    | { ok: true; job: RemoteImportJobDto }
    | { ok: false; status: number; error: string }
  > {
    if (!this.supabaseAdmin) {
      return { ok: false, status: 503, error: 'Remote Import service requires server database credentials.' };
    }

    const folderId =
      params.folderId === null || params.folderId === undefined || params.folderId === ''
        ? null
        : String(params.folderId).trim();

    const folderCheck = await this.verifyFolderOwnership(params.userId, folderId);
    if (!folderCheck.ok) return folderCheck;

    const syntax = validateRemoteUrlSyntax(params.sourceUrl, {
      allowHttp: this.allowHttpForTesting,
      allowedPorts: this.allowHttpForTesting
        ? [443, 80, ...extractPortIfAllowed(String(params.sourceUrl || ''), true)]
        : [443],
    });
    if (!syntax.ok) {
      return { ok: false, status: 400, error: syntax.error };
    }

    // Inspect metadata upfront (rejects non-file pages, private hosts, and oversized files before queueing)
    const inspected = await this.inspectUrl(syntax.normalizedUrl);
    if (!inspected.ok) {
      return inspected;
    }

    const customName =
      typeof params.fileName === 'string' && params.fileName.trim()
        ? sanitizeImportedFileName(params.fileName.trim(), inspected.data.mimeType)
        : inspected.data.fileName;

    const extMimeCheck = validateMimeAndExtensionForImport(inspected.data.mimeType, customName);
    if (!extMimeCheck.ok) {
      return { ok: false, status: 400, error: extMimeCheck.error };
    }

    // Quota verification
    const quota = await this.getUserRemainingQuota(params.userId);
    if (!quota.ok) {
      return { ok: false, status: 500, error: quota.error };
    }
    if (quota.remainingBytes <= 0) {
      return {
        ok: false,
        status: 400,
        error: 'Your storage quota is full. Free up space before importing.',
      };
    }
    if (inspected.data.sizeBytes !== null && inspected.data.sizeBytes > quota.remainingBytes) {
      return {
        ok: false,
        status: 400,
        error: 'Insufficient storage quota for this file.',
      };
    }

    // Duplicate active job check
    let dupQuery = this.supabaseAdmin
      .from('remote_import_jobs')
      .select('id, status')
      .eq('user_id', params.userId)
      .eq('source_url_hash', syntax.sourceUrlHash)
      .in('status', ['waiting', 'connecting', 'downloading', 'uploading', 'paused']);
    dupQuery = folderId ? dupQuery.eq('folder_id', folderId) : dupQuery.is('folder_id', null);

    const { data: dupRows, error: dupErr } = await dupQuery.limit(1);
    if (dupErr) {
      if (isMissingRemoteImportTableError(dupErr)) {
        return {
          ok: false,
          status: 503,
          error:
            'Remote Import database migration is pending. Run supabase/migrations/20261220_05_remote_import_jobs.sql.',
        };
      }
      return {
        ok: false,
        status: 500,
        error: sanitizeSupabaseError(dupErr, 'Unable to check duplicate import jobs.'),
      };
    }
    if (Array.isArray(dupRows) && dupRows.length > 0) {
      return {
        ok: false,
        status: 409,
        error: 'This URL is already being imported into the selected folder.',
      };
    }

    const { data: inserted, error: insertErr } = await this.supabaseAdmin
      .from('remote_import_jobs')
      .insert({
        user_id: params.userId,
        source_url: syntax.normalizedUrl,
        source_url_hash: syntax.sourceUrlHash,
        folder_id: folderId,
        file_name: customName,
        mime_type: extMimeCheck.mimeType,
        total_bytes: inspected.data.sizeBytes,
        supports_range: inspected.data.supportsRange,
        etag: inspected.data.etag,
        last_modified: inspected.data.lastModified,
        status: 'waiting',
      })
      .select('*')
      .single();

    if (insertErr || !inserted) {
      if (insertErr && isMissingRemoteImportTableError(insertErr)) {
        return {
          ok: false,
          status: 503,
          error:
            'Remote Import database migration is pending. Run supabase/migrations/20261220_05_remote_import_jobs.sql.',
        };
      }
      if ((insertErr as { code?: string } | null)?.code === '23505') {
        return {
          ok: false,
          status: 409,
          error: 'This URL is already being imported into the selected folder.',
        };
      }
      return {
        ok: false,
        status: 500,
        error: sanitizeSupabaseError(insertErr, 'Unable to create remote import job.'),
      };
    }

    const dto = mapRemoteImportRow(inserted as RemoteImportJobRow);
    this.enqueue(dto.id);
    return { ok: true, job: dto };
  }

  async listJobs(userId: string): Promise<
    | { ok: true; jobs: RemoteImportJobDto[] }
    | { ok: false; status: number; error: string }
  > {
    if (!this.supabaseAdmin) {
      return { ok: true, jobs: [] };
    }
    const { data, error } = await this.supabaseAdmin
      .from('remote_import_jobs')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(30);

    if (error) {
      if (isMissingRemoteImportTableError(error)) {
        return { ok: true, jobs: [] };
      }
      return {
        ok: false,
        status: 500,
        error: sanitizeSupabaseError(error, 'Unable to load remote import jobs.'),
      };
    }

    return {
      ok: true,
      jobs: ((data || []) as RemoteImportJobRow[]).map(mapRemoteImportRow),
    };
  }

  async getJob(
    userId: string,
    jobId: string
  ): Promise<
    | { ok: true; job: RemoteImportJobDto }
    | { ok: false; status: number; error: string }
  > {
    if (!UUID_RE.test(jobId)) {
      return { ok: false, status: 400, error: 'Invalid import job ID.' };
    }
    if (!this.supabaseAdmin) {
      return { ok: false, status: 503, error: 'Remote Import service is unavailable.' };
    }
    const { data, error } = await this.supabaseAdmin
      .from('remote_import_jobs')
      .select('*')
      .eq('id', jobId)
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      if (isMissingRemoteImportTableError(error)) {
        return { ok: false, status: 503, error: 'Remote Import migration is pending.' };
      }
      return {
        ok: false,
        status: 500,
        error: sanitizeSupabaseError(error, 'Unable to load remote import job.'),
      };
    }
    if (!data || String(data.user_id) !== userId) {
      return { ok: false, status: 404, error: 'Remote import job not found.' };
    }
    return { ok: true, job: mapRemoteImportRow(data as RemoteImportJobRow) };
  }

  async deleteFailedJob(
    userId: string,
    jobId: string
  ): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    const found = await this.getJob(userId, jobId);
    if (!found.ok || !this.supabaseAdmin) return found;
    if (found.job.status !== 'failed' && found.job.status !== 'cancelled') {
      return { ok: false, status: 409, error: 'Only failed or cancelled imports can be removed.' };
    }
    const { error } = await this.supabaseAdmin
      .from('remote_import_jobs')
      .delete()
      .eq('id', jobId)
      .eq('user_id', userId);
    if (error) {
      return { ok: false, status: 500, error: sanitizeSupabaseError(error, 'Unable to remove import.') };
    }
    return { ok: true };
  }

  async pauseJob(
    userId: string,
    jobId: string
  ): Promise<{ ok: true; job: RemoteImportJobDto } | { ok: false; status: number; error: string }> {
    const found = await this.getJob(userId, jobId);
    if (!found.ok || !this.supabaseAdmin) return found;

    if (found.job.status === 'paused') return found;
    if (
      found.job.status === 'completed' ||
      found.job.status === 'cancelled' ||
      found.job.status === 'failed'
    ) {
      return { ok: false, status: 409, error: `Cannot pause a job that is ${found.job.status}.` };
    }

    const qIdx = this.queuedJobIds.indexOf(jobId);
    if (qIdx >= 0) this.queuedJobIds.splice(qIdx, 1);

    const active = this.activeControllers.get(jobId);
    if (active) {
      active.intent = 'pause';
      active.controller.abort();
    }

    const { data: updated, error } = await this.supabaseAdmin
      .from('remote_import_jobs')
      .update({
        status: 'paused',
        speed_bytes_per_sec: 0,
        eta_seconds: null,
        error_message: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', jobId)
      .eq('user_id', userId)
      .select('*')
      .single();

    if (error || !updated) {
      return {
        ok: false,
        status: 500,
        error: sanitizeSupabaseError(error, 'Unable to pause import job.'),
      };
    }
    return { ok: true, job: mapRemoteImportRow(updated as RemoteImportJobRow) };
  }

  async resumeJob(
    userId: string,
    jobId: string
  ): Promise<{ ok: true; job: RemoteImportJobDto } | { ok: false; status: number; error: string }> {
    const found = await this.getJob(userId, jobId);
    if (!found.ok || !this.supabaseAdmin) return found;

    if (found.job.status !== 'paused') {
      return { ok: false, status: 409, error: 'Only paused jobs can be resumed.' };
    }

    const { data: updated, error } = await this.supabaseAdmin
      .from('remote_import_jobs')
      .update({
        status: 'waiting',
        error_message: null,
        speed_bytes_per_sec: 0,
        eta_seconds: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', jobId)
      .eq('user_id', userId)
      .select('*')
      .single();

    if (error || !updated) {
      return {
        ok: false,
        status: 500,
        error: sanitizeSupabaseError(error, 'Unable to resume import job.'),
      };
    }
    const exiting = this.activeControllers.get(jobId);
    if (exiting) {
      exiting.intent = 'superseded';
      exiting.controller.abort();
    }
    this.enqueue(jobId, { allowWhileExiting: true });
    return { ok: true, job: mapRemoteImportRow(updated as RemoteImportJobRow) };
  }

  async cancelJob(
    userId: string,
    jobId: string
  ): Promise<{ ok: true; job: RemoteImportJobDto } | { ok: false; status: number; error: string }> {
    const found = await this.getJob(userId, jobId);
    if (!found.ok || !this.supabaseAdmin) return found;

    if (found.job.status === 'completed') {
      return { ok: false, status: 409, error: 'Completed imports cannot be cancelled.' };
    }

    const qIdx = this.queuedJobIds.indexOf(jobId);
    if (qIdx >= 0) this.queuedJobIds.splice(qIdx, 1);

    const active = this.activeControllers.get(jobId);
    if (active) {
      active.intent = 'cancel';
      active.controller.abort();
    }

    await this.removeTempFile(jobId);
    if (found.job.storagePath && !found.job.fileId) {
      await this.safeRemoveStorageObject(found.job.storagePath);
    }

    const { data: updated, error } = await this.supabaseAdmin
      .from('remote_import_jobs')
      .update({
        status: 'cancelled',
        storage_path: null,
        speed_bytes_per_sec: 0,
        eta_seconds: null,
        error_message: 'Cancelled by user.',
        updated_at: new Date().toISOString(),
      })
      .eq('id', jobId)
      .eq('user_id', userId)
      .select('*')
      .single();

    if (error || !updated) {
      return {
        ok: false,
        status: 500,
        error: sanitizeSupabaseError(error, 'Unable to cancel import job.'),
      };
    }
    return { ok: true, job: mapRemoteImportRow(updated as RemoteImportJobRow) };
  }

  async retryJob(
    userId: string,
    jobId: string
  ): Promise<{ ok: true; job: RemoteImportJobDto } | { ok: false; status: number; error: string }> {
    const found = await this.getJob(userId, jobId);
    if (!found.ok || !this.supabaseAdmin) return found;

    if (found.job.status !== 'failed' && found.job.status !== 'cancelled') {
      return { ok: false, status: 409, error: 'Only failed or cancelled jobs can be retried.' };
    }

    const folderCheck = await this.verifyFolderOwnership(userId, found.job.folderId);
    if (!folderCheck.ok) return folderCheck;

    await this.removeTempFile(jobId);
    if (found.job.storagePath && !found.job.fileId) {
      await this.safeRemoveStorageObject(found.job.storagePath);
    }

    const { data: updated, error } = await this.supabaseAdmin
      .from('remote_import_jobs')
      .update({
        status: 'waiting',
        downloaded_bytes: 0,
        uploaded_bytes: 0,
        transferred_bytes: 0,
        progress_pct: 0,
        speed_bytes_per_sec: 0,
        eta_seconds: null,
        storage_path: null,
        error_message: null,
        retry_count: found.job.retryCount + 1,
        updated_at: new Date().toISOString(),
      })
      .eq('id', jobId)
      .eq('user_id', userId)
      .select('*')
      .single();

    if (error || !updated) {
      if ((error as { code?: string } | null)?.code === '23505') {
        return {
          ok: false,
          status: 409,
          error: 'Another active import for this URL already exists in the selected folder.',
        };
      }
      return {
        ok: false,
        status: 500,
        error: sanitizeSupabaseError(error, 'Unable to retry import job.'),
      };
    }

    const exiting = this.activeControllers.get(jobId);
    if (exiting) {
      exiting.intent = 'superseded';
      exiting.controller.abort();
    }
    this.enqueue(jobId, { allowWhileExiting: true });
    return { ok: true, job: mapRemoteImportRow(updated as RemoteImportJobRow) };
  }

  private enqueue(jobId: string, options?: { allowWhileExiting?: boolean }) {
    if (
      !this.queuedJobIds.includes(jobId) &&
      (options?.allowWhileExiting || !this.activeControllers.has(jobId))
    ) {
      this.queuedJobIds.push(jobId);
    }
    void this.pumpQueue();
  }

  private async pumpQueue() {
    if (this.pumpRunning || !this.supabaseAdmin) return;
    this.pumpRunning = true;
    try {
      while (
        this.queuedJobIds.length > 0 &&
        this.activeControllers.size < this.maxConcurrentGlobal
      ) {
        let startedIndex = -1;
        for (let i = 0; i < this.queuedJobIds.length; i += 1) {
          const candidateId = this.queuedJobIds[i];
          if (this.activeControllers.has(candidateId)) {
            continue;
          }
          const { data: row } = await this.supabaseAdmin
            .from('remote_import_jobs')
            .select('id, user_id, status')
            .eq('id', candidateId)
            .maybeSingle();

          if (!row || (row.status !== 'waiting' && row.status !== 'paused')) {
            this.queuedJobIds.splice(i, 1);
            i -= 1;
            continue;
          }

          const uid = String(row.user_id);
          let userActive = 0;
          for (const ctx of this.activeControllers.values()) {
            if (ctx.userId === uid) userActive += 1;
          }
          if (userActive < this.maxConcurrentPerUser) {
            startedIndex = i;
            this.queuedJobIds.splice(i, 1);
            const controller = new AbortController();
            this.activeControllers.set(candidateId, {
              controller,
              intent: null,
              userId: uid,
            });
            void this.runJob(candidateId, controller).finally(() => {
              this.activeControllers.delete(candidateId);
              void this.pumpQueue();
            });
            break;
          }
        }
        if (startedIndex === -1) break;
      }
    } finally {
      this.pumpRunning = false;
    }
  }

  private async safeRemoveStorageObject(storagePath: string) {
    if (!this.supabaseAdmin || !storagePath) return;
    try {
      await this.supabaseAdmin.storage.from(this.storageBucket).remove([storagePath]);
    } catch {
      // Best-effort cleanup
    }
  }

  private async patchJob(
    jobId: string,
    patch: Partial<RemoteImportJobRow>,
    options?: { onlyIfActive?: boolean }
  ) {
    if (!this.supabaseAdmin) return;
    let query = this.supabaseAdmin
      .from('remote_import_jobs')
      .update({
        ...patch,
        updated_at: new Date().toISOString(),
      })
      .eq('id', jobId);
    if (options?.onlyIfActive) {
      query = query.in('status', ACTIVE_STATUSES);
    }
    await query;
  }

  private async runJob(jobId: string, controller: AbortController) {
    if (!this.supabaseAdmin) return;

    const getIntent = () => this.activeControllers.get(jobId)?.intent || null;
    const jobTimer = setTimeout(() => {
      const ctx = this.activeControllers.get(jobId);
      if (ctx) {
        ctx.intent = 'timeout';
        ctx.controller.abort();
      }
    }, this.jobTimeoutMs);

    let storagePath: string | null = null;
    let fileRecordCreated = false;

    try {
      const { data: rawJob, error: fetchErr } = await this.supabaseAdmin
        .from('remote_import_jobs')
        .select('*')
        .eq('id', jobId)
        .maybeSingle();

      if (fetchErr || !rawJob) return;
      const job = rawJob as RemoteImportJobRow;
      if (job.status !== 'waiting' && job.status !== 'paused') return;
      let effectiveMimeType = job.mime_type || 'application/octet-stream';

      const userId = job.user_id;
      const folderCheck = await this.verifyFolderOwnership(userId, job.folder_id);
      if (!folderCheck.ok) {
        throw new Error(folderCheck.error);
      }

      const quota = await this.getUserRemainingQuota(userId);
      if (!quota.ok) {
        throw new Error(quota.error);
      }
      if (quota.remainingBytes <= 0) {
        throw new Error('Your storage quota is full. Free up space before importing.');
      }

      const bucketOrEnvMaxBytes = await this.getEffectiveMaxFileSizeBytes();
      const effectiveMaxBytes = Math.min(bucketOrEnvMaxBytes, quota.remainingBytes);
      await this.ensureTempDir();
      const partPath = this.getTempFilePath(jobId);

      // Determine whether we can safely resume from an existing .part file
      let existingSize = 0;
      if (job.supports_range) {
        try {
          const stat = await fsp.stat(partPath);
          if (stat.isFile() && stat.size > 0) {
            existingSize = stat.size;
          }
        } catch {
          existingSize = 0;
        }
      } else {
        await this.removeTempFile(jobId);
      }

      await this.patchJob(
        jobId,
        {
          status: 'connecting',
          speed_bytes_per_sec: 0,
          eta_seconds: null,
          error_message: null,
        },
        { onlyIfActive: true }
      );

      const extraHeaders: Record<string, string> = {};
      if (existingSize > 0) {
        extraHeaders.Range = `bytes=${existingSize}-`;
        if (job.etag) extraHeaders['If-Range'] = job.etag;
      }

      const opened = await openSafeRemoteRequest({
        rawUrl: job.source_url,
        method: 'GET',
        extraHeaders,
        connectTimeoutMs: this.connectTimeoutMs,
        readTimeoutMs: this.readTimeoutMs,
        signal: controller.signal,
        allowHttp: this.allowHttpForTesting,
        lookupFn: this.hostLookupFn,
      });

      if (opened.statusCode === 416 && existingSize > 0 && job.total_bytes === existingSize) {
        // Already fully downloaded on disk — proceed directly to upload
        opened.response.resume();
      } else if (opened.statusCode >= 400) {
        opened.response.resume();
        throw new Error(
          opened.statusCode === 401 || opened.statusCode === 403
            ? 'Access denied by remote server (401/403). Protected files cannot be imported.'
            : opened.statusCode === 404
              ? 'File not found at the remote URL (404).'
              : `Download server returned HTTP ${opened.statusCode}.`
        );
      } else {
        const isResuming = opened.statusCode === 206 && existingSize > 0;
        const startOffset = isResuming ? existingSize : 0;

        const respMime = normalizeMimeType(headerToString(opened.headers['content-type']));
        const respDisposition = headerToString(opened.headers['content-disposition']);
        const resolvedName =
          job.file_name ||
          extractFileNameFromResponse(opened.finalUrl, respDisposition, respMime);
        const mimeCheck = validateMimeAndExtensionForImport(respMime, resolvedName);
        if (!mimeCheck.ok) {
          opened.response.resume();
          throw new Error(mimeCheck.error);
        }

        const totalBytes = parseContentLength(opened.headers);
        if (totalBytes !== null && totalBytes > effectiveMaxBytes) {
          opened.response.resume();
          throw new Error(
            totalBytes > quota.remainingBytes
              ? 'Insufficient storage quota for this file.'
              : `File exceeds maximum allowed import size (${Math.round(this.maxFileSizeBytes / (1024 * 1024))} MB).`
          );
        }

        const acceptRanges = headerToString(opened.headers['accept-ranges']) || '';
        const supportsRange =
          opened.statusCode === 206 || acceptRanges.toLowerCase().includes('bytes');
        const etag = headerToString(opened.headers.etag) || job.etag;
        const lastModified = headerToString(opened.headers['last-modified']) || job.last_modified;

        let downloadedBytes = startOffset;
        let lastFlushAt = 0;
        let speedStartAt = Date.now();
        let speedStartBytes = downloadedBytes;
        let currentSpeed = 0;

        effectiveMimeType = mimeCheck.mimeType;

        await this.patchJob(
          jobId,
          {
            status: 'downloading',
            mime_type: effectiveMimeType,
            total_bytes: totalBytes,
            downloaded_bytes: downloadedBytes,
            transferred_bytes: downloadedBytes,
            supports_range: supportsRange,
            etag,
            last_modified: lastModified,
            progress_pct: totalBytes ? Math.min(50, Math.round((downloadedBytes / totalBytes) * 50)) : 0,
          },
          { onlyIfActive: true }
        );

        await new Promise<void>((resolve, reject) => {
          const writeStream = fs.createWriteStream(partPath, {
            flags: isResuming ? 'a' : 'w',
          });
          let done = false;

          const finish = (err?: Error) => {
            if (done) return;
            done = true;
            controller.signal.removeEventListener('abort', onAbort);
            opened.response.removeListener('data', onData);
            opened.response.removeListener('end', onEnd);
            opened.response.removeListener('error', onRespErr);
            writeStream.removeListener('error', onWriteErr);
            if (err) {
              opened.response.destroy();
              opened.request.destroy();
              writeStream.destroy();
              reject(err);
            } else {
              writeStream.end(() => resolve());
            }
          };

          const onAbort = () => {
            const intent = getIntent();
            if (intent === 'pause') {
              finish(new WorkerAbortError('pause', 'Paused by user.'));
            } else if (intent === 'cancel') {
              finish(new WorkerAbortError('cancel', 'Cancelled by user.'));
            } else if (intent === 'timeout') {
              finish(new WorkerAbortError('timeout', 'Transfer timed out.'));
            } else {
              finish(new Error('Transfer aborted.'));
            }
          };

          const onRespErr = (err: Error) => finish(err);
          const onWriteErr = (err: Error) => finish(err);

          const onData = (chunk: Buffer) => {
            downloadedBytes += chunk.length;
            if (downloadedBytes > effectiveMaxBytes) {
              finish(
                new Error(
                  downloadedBytes > quota.remainingBytes
                    ? 'Transfer stopped: file exceeded your remaining storage quota.'
                    : `Transfer stopped: file exceeded the maximum import limit (${Math.round(this.maxFileSizeBytes / (1024 * 1024))} MB).`
                )
              );
              return;
            }

            // Backpressure handling: pause socket stream until disk write drains
            if (!writeStream.write(chunk)) {
              opened.response.pause();
              writeStream.once('drain', () => {
                if (!done && !controller.signal.aborted) {
                  opened.response.resume();
                }
              });
            }

            const now = Date.now();
            if (now - lastFlushAt >= DB_PROGRESS_THROTTLE_MS) {
              const dtSec = Math.max(0.05, (now - speedStartAt) / 1000);
              const dBytes = downloadedBytes - speedStartBytes;
              const instantSpeed = dBytes / dtSec;
              currentSpeed = currentSpeed > 0 ? currentSpeed * 0.6 + instantSpeed * 0.4 : instantSpeed;
              speedStartAt = now;
              speedStartBytes = downloadedBytes;
              lastFlushAt = now;

              const remaining = totalBytes !== null ? Math.max(0, totalBytes - downloadedBytes) : null;
              const etaSeconds =
                remaining !== null && currentSpeed > 1 ? Math.ceil(remaining / currentSpeed) : null;
              const pct = totalBytes
                ? Math.min(50, Math.round((downloadedBytes / totalBytes) * 50))
                : 0;

              void this.patchJob(
                jobId,
                {
                  status: 'downloading',
                  downloaded_bytes: downloadedBytes,
                  transferred_bytes: downloadedBytes,
                  progress_pct: pct,
                  speed_bytes_per_sec: Math.round(currentSpeed),
                  eta_seconds: etaSeconds,
                },
                { onlyIfActive: true }
              );
            }
          };

          const onEnd = () => {
            if (controller.signal.aborted) {
              onAbort();
              return;
            }
            finish();
          };

          if (controller.signal.aborted) {
            onAbort();
            return;
          }

          controller.signal.addEventListener('abort', onAbort, { once: true });
          opened.response.on('data', onData);
          opened.response.on('end', onEnd);
          opened.response.on('error', onRespErr);
          writeStream.on('error', onWriteErr);
        });
      }

      if (controller.signal.aborted) {
        const intent = getIntent();
        const reason: 'pause' | 'cancel' | 'timeout' =
          intent === 'pause' || intent === 'timeout' ? intent : 'cancel';
        throw new WorkerAbortError(reason, 'Transfer interrupted.');
      }

      // Verify exact downloaded size from disk
      const finalStat = await fsp.stat(partPath);
      const actualSize = finalStat.size;
      if (actualSize <= 0) {
        throw new Error('Remote server returned an empty file (0 bytes).');
      }
      if (actualSize > effectiveMaxBytes) {
        throw new Error('Insufficient storage quota for the downloaded file.');
      }

      // Check fresh quota immediately before uploading to Supabase Storage
      const freshQuota = await this.getUserRemainingQuota(userId);
      if (!freshQuota.ok) throw new Error(freshQuota.error);
      if (actualSize > freshQuota.remainingBytes) {
        throw new Error('Insufficient storage quota for this file.');
      }

      const finalFileName = sanitizeImportedFileName(job.file_name, effectiveMimeType);
      const storageSlug = buildStorageSlug(finalFileName);
      storagePath = `${userId}/imports/${jobId}-${storageSlug}`;

      await this.patchJob(
        jobId,
        {
          status: 'uploading',
          storage_path: storagePath,
          mime_type: effectiveMimeType,
          total_bytes: actualSize,
          downloaded_bytes: actualSize,
          uploaded_bytes: 0,
          transferred_bytes: 0,
          progress_pct: 50,
          speed_bytes_per_sec: 0,
          eta_seconds: null,
        },
        { onlyIfActive: true }
      );

      // Streamed chunked upload to private Supabase Storage via TUS Resumable Upload protocol
      await this.uploadViaSupabaseTus({
        jobId,
        partPath,
        totalBytes: actualSize,
        storagePath,
        mimeType: effectiveMimeType,
        controller,
        getIntent,
      });

      if (controller.signal.aborted) {
        const intent = getIntent();
        const reason: 'pause' | 'cancel' | 'timeout' =
          intent === 'pause' || intent === 'timeout' ? intent : 'cancel';
        throw new WorkerAbortError(reason, 'Upload interrupted.');
      }

      // Insert file record into existing public.files table
      const category = detectFileCategory(effectiveMimeType, finalFileName);
      const { data: insertedFile, error: fileErr } = await this.supabaseAdmin
        .from('files')
        .insert({
          user_id: userId,
          folder_id: job.folder_id,
          name: finalFileName,
          storage_path: storagePath,
          mime_type: effectiveMimeType,
          size_bytes: actualSize,
          category,
        })
        .select('id')
        .single();

      if (fileErr || !insertedFile) {
        // Consistency guarantee: clean up orphaned Storage object immediately on DB failure
        await this.safeRemoveStorageObject(storagePath);
        storagePath = null;
        throw new Error(sanitizeSupabaseError(fileErr, 'Failed to register imported file in Cloud drive.'));
      }
      fileRecordCreated = true;

      await this.removeTempFile(jobId);

      await this.patchJob(jobId, {
        status: 'completed',
        file_id: String(insertedFile.id),
        file_name: finalFileName,
        total_bytes: actualSize,
        downloaded_bytes: actualSize,
        uploaded_bytes: actualSize,
        transferred_bytes: actualSize,
        progress_pct: 100,
        speed_bytes_per_sec: 0,
        eta_seconds: 0,
        error_message: null,
        completed_at: new Date().toISOString(),
      });
    } catch (err) {
      const abortIntent =
        err instanceof WorkerAbortError
          ? getIntent() === 'superseded'
            ? 'superseded'
            : err.reasonKind
          : controller.signal.aborted
            ? getIntent()
            : null;

      if (abortIntent === 'superseded') {
        if (storagePath && !fileRecordCreated) {
          await this.safeRemoveStorageObject(storagePath);
        }
        return;
      }
      if (abortIntent === 'pause') {
        if (storagePath && !fileRecordCreated) {
          await this.safeRemoveStorageObject(storagePath);
        }
        await this.patchJob(jobId, {
          status: 'paused',
          storage_path: null,
          speed_bytes_per_sec: 0,
          eta_seconds: null,
          error_message: null,
        });
        return;
      }
      if (abortIntent === 'cancel') {
        await this.removeTempFile(jobId);
        if (storagePath && !fileRecordCreated) {
          await this.safeRemoveStorageObject(storagePath);
        }
        await this.patchJob(jobId, {
          status: 'cancelled',
          storage_path: null,
          speed_bytes_per_sec: 0,
          eta_seconds: null,
          error_message: 'Cancelled by user.',
        });
        return;
      }

      await this.removeTempFile(jobId);
      if (storagePath && !fileRecordCreated) {
        await this.safeRemoveStorageObject(storagePath);
      }

      const message =
        err instanceof Error && err.message
          ? err.message.slice(0, 260)
          : 'Remote import failed.';
      await this.patchJob(jobId, {
        status: 'failed',
        storage_path: null,
        speed_bytes_per_sec: 0,
        eta_seconds: null,
        error_message: message,
      });
    } finally {
      clearTimeout(jobTimer);
    }
  }

  /**
   * Uploads a file from disk to Supabase Storage using the TUS resumable upload protocol
   * in fixed-size chunks (default 6 MB) so server memory stays bounded even for large files.
   */
  private async uploadViaSupabaseTus(params: {
    jobId: string;
    partPath: string;
    totalBytes: number;
    storagePath: string;
    mimeType: string;
    controller: AbortController;
    getIntent: () => 'pause' | 'cancel' | 'timeout' | 'superseded' | null;
  }) {
    const tusEndpoint = `${this.supabaseUrl}/storage/v1/upload/resumable`;
    const encodeMeta = (v: string) => Buffer.from(v, 'utf8').toString('base64');
    const uploadMetadata = [
      `bucketName ${encodeMeta(this.storageBucket)}`,
      `objectName ${encodeMeta(params.storagePath)}`,
      `contentType ${encodeMeta(params.mimeType)}`,
      `cacheControl ${encodeMeta('3600')}`,
    ].join(',');

    // Step 1: Create resumable upload session
    const createRes = await fetch(tusEndpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.serviceRoleKey}`,
        apikey: this.serviceRoleKey,
        'Tus-Resumable': '1.0.0',
        'Upload-Length': String(params.totalBytes),
        'Upload-Metadata': uploadMetadata,
        'x-upsert': 'false',
      },
      signal: params.controller.signal,
    });

    if (!createRes.ok) {
      const detail = await createRes.text().catch(() => '');
      if (
        createRes.status === 413 ||
        /maximum size exceeded|exceeded the maximum allowed size|file_size_limit/i.test(detail)
      ) {
        const sizeMb = Math.round(params.totalBytes / (1024 * 1024));
        throw new Error(
          `This file (${sizeMb} MB) exceeds your Supabase Storage per-file upload limit. Increase the limit in Supabase Dashboard → Storage → Settings (Free plan is capped at 50 MB per file).`
        );
      }
      throw new Error(
        sanitizeSupabaseError(
          detail || `Storage upload session failed (${createRes.status}).`,
          'Unable to start upload to Cloud storage.'
        )
      );
    }

    const locationHeader = createRes.headers.get('location');
    if (!locationHeader) {
      throw new Error('Storage upload server did not return an upload session URL.');
    }
    const uploadUrl = new URL(locationHeader, tusEndpoint).toString();

    // Verify upload URL stays on the configured Supabase origin
    const expectedOrigin = new URL(this.supabaseUrl).origin;
    if (new URL(uploadUrl).origin !== expectedOrigin) {
      throw new Error('Storage upload redirect origin mismatch.');
    }

    // Step 2: PATCH file in fixed-size chunks from disk (bounded RAM)
    const fd = await fsp.open(params.partPath, 'r');
    try {
      let offset = 0;
      const chunkSize = Math.max(256 * 1024, Math.min(this.tusChunkBytes, 16 * 1024 * 1024));
      const chunkBuf = Buffer.allocUnsafe(Math.min(chunkSize, params.totalBytes));
      const startTime = Date.now();
      let currentSpeed = 0;

      while (offset < params.totalBytes) {
        if (params.controller.signal.aborted) {
          const intent = params.getIntent();
          const reason: 'pause' | 'cancel' | 'timeout' =
            intent === 'pause' || intent === 'timeout' ? intent : 'cancel';
          throw new WorkerAbortError(reason, 'Upload interrupted.');
        }

        const toRead = Math.min(chunkBuf.length, params.totalBytes - offset);
        const { bytesRead } = await fd.read(chunkBuf, 0, toRead, offset);
        if (bytesRead <= 0) {
          throw new Error('Unexpected end of temporary file during upload.');
        }

        const chunkSlice = chunkBuf.subarray(0, bytesRead);
        const chunkStarted = Date.now();

        const patchRes = await fetch(uploadUrl, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${this.serviceRoleKey}`,
            apikey: this.serviceRoleKey,
            'Tus-Resumable': '1.0.0',
            'Upload-Offset': String(offset),
            'Content-Type': 'application/offset+octet-stream',
          },
          body: new Uint8Array(chunkSlice),
          signal: params.controller.signal,
        });

        if (!patchRes.ok) {
          const detail = await patchRes.text().catch(() => '');
          throw new Error(
            sanitizeSupabaseError(
              detail || `Storage chunk upload failed (${patchRes.status}).`,
              'Failed while uploading file to Cloud storage.'
            )
          );
        }

        const nextOffsetHeader = patchRes.headers.get('upload-offset');
        const nextOffset = nextOffsetHeader ? Number(nextOffsetHeader) : offset + bytesRead;
        offset = Number.isFinite(nextOffset) && nextOffset > offset ? nextOffset : offset + bytesRead;

        const dtChunkSec = Math.max(0.05, (Date.now() - chunkStarted) / 1000);
        const chunkSpeed = bytesRead / dtChunkSec;
        const avgSpeed = offset / Math.max(0.05, (Date.now() - startTime) / 1000);
        currentSpeed = currentSpeed > 0 ? chunkSpeed * 0.5 + avgSpeed * 0.5 : avgSpeed;

        const remaining = Math.max(0, params.totalBytes - offset);
        const etaSeconds = currentSpeed > 1 ? Math.ceil(remaining / currentSpeed) : null;
        const pct = Math.min(99, 50 + Math.round((offset / params.totalBytes) * 50));

        await this.patchJob(
          params.jobId,
          {
            status: 'uploading',
            uploaded_bytes: offset,
            transferred_bytes: offset,
            progress_pct: pct,
            speed_bytes_per_sec: Math.round(currentSpeed),
            eta_seconds: etaSeconds,
          },
          { onlyIfActive: true }
        );
      }
    } finally {
      await fd.close();
    }
  }
}

export function generateJobCorrelationId(): string {
  return crypto.randomUUID();
}
