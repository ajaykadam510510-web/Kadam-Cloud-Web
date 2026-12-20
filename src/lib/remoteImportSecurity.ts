import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';

export interface ResolvedHostAddress {
  address: string;
  family: 4 | 6;
}

export interface UrlValidationOptions {
  allowHttp?: boolean;
  allowedPorts?: number[];
}

export interface UrlValidationResult {
  ok: true;
  url: URL;
  normalizedUrl: string;
  sourceUrlHash: string;
}

export interface UrlValidationFailure {
  ok: false;
  error: string;
}

export type HostLookupFn = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

export const MAX_REMOTE_URL_LENGTH = 2048;
export const MAX_REMOTE_REDIRECTS = 5;
export const DEFAULT_MAX_REMOTE_IMPORT_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'kubernetes',
  'kubernetes.default',
  'kubernetes.default.svc',
  'kubernetes.default.svc.cluster.local',
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
  '.nip.io',
  '.sslip.io',
  '.xip.io',
];

const BLOCKED_EXTENSIONS = new Set([
  '.exe',
  '.msi',
  '.msp',
  '.com',
  '.bat',
  '.cmd',
  '.scr',
  '.pif',
  '.ps1',
  '.psm1',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.mjs',
  '.cjs',
  '.wsf',
  '.wsh',
  '.hta',
  '.jar',
  '.html',
  '.htm',
  '.xhtml',
  '.shtml',
  '.svg',
  '.svgz',
  '.php',
  '.phtml',
  '.asp',
  '.aspx',
  '.jsp',
  '.sh',
  '.bash',
  '.zsh',
  '.fish',
  '.dll',
  '.so',
  '.dylib',
  '.elf',
  '.reg',
  '.lnk',
  '.url',
  '.swf',
]);

const BLOCKED_MIME_PREFIXES = [
  'text/html',
  'application/xhtml',
  'text/javascript',
  'application/javascript',
  'application/x-javascript',
  'image/svg+xml',
  'application/x-msdownload',
  'application/x-dosexec',
  'application/x-msdos-program',
  'application/x-sh',
  'application/x-shellscript',
  'application/x-elf',
  'application/x-sharedlib',
  'application/x-httpd-php',
  'application/java-archive',
];

const MIME_TO_EXTENSION: Record<string, string> = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/x-matroska': '.mkv',
  'video/x-msvideo': '.avi',
  'video/mpeg': '.mpeg',
  'video/ogg': '.ogv',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/ogg': '.ogg',
  'audio/flac': '.flac',
  'audio/aac': '.aac',
  'audio/webm': '.weba',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'image/avif': '.avif',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'application/pdf': '.pdf',
  'application/zip': '.zip',
  'application/x-zip-compressed': '.zip',
  'application/gzip': '.gz',
  'application/x-tar': '.tar',
  'application/x-7z-compressed': '.7z',
  'application/x-rar-compressed': '.rar',
  'application/vnd.rar': '.rar',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/msword': '.doc',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.ms-powerpoint': '.ppt',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'application/json': '.json',
  'application/rtf': '.rtf',
};

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    result = ((result << 8) | n) >>> 0;
  }
  return result;
}

function inCidr4(ipInt: number, base: string, prefixLen: number): boolean {
  const baseInt = ipv4ToInt(base);
  if (baseInt === null) return false;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const ipInt = ipv4ToInt(ip);
  if (ipInt === null) return true;
  return (
    inCidr4(ipInt, '0.0.0.0', 8) || // Current network / unspecified
    inCidr4(ipInt, '10.0.0.0', 8) || // RFC 1918 private
    inCidr4(ipInt, '100.64.0.0', 10) || // Carrier-grade NAT
    inCidr4(ipInt, '127.0.0.0', 8) || // Loopback
    inCidr4(ipInt, '169.254.0.0', 16) || // Link-local / cloud metadata
    inCidr4(ipInt, '172.16.0.0', 12) || // RFC 1918 private
    inCidr4(ipInt, '192.0.0.0', 24) || // IETF protocol assignments
    inCidr4(ipInt, '192.0.2.0', 24) || // TEST-NET-1
    inCidr4(ipInt, '192.88.99.0', 24) || // 6to4 relay anycast
    inCidr4(ipInt, '192.168.0.0', 16) || // RFC 1918 private
    inCidr4(ipInt, '198.18.0.0', 15) || // Benchmarking
    inCidr4(ipInt, '198.51.100.0', 24) || // TEST-NET-2
    inCidr4(ipInt, '203.0.113.0', 24) || // TEST-NET-3
    inCidr4(ipInt, '224.0.0.0', 4) || // Multicast
    inCidr4(ipInt, '240.0.0.0', 4) // Reserved + broadcast
  );
}

function expandIpv6(ip: string): number[] | null {
  const withoutZone = ip.split('%')[0].toLowerCase();
  if (!withoutZone) return null;

  // Handle embedded IPv4 tail (e.g. ::ffff:127.0.0.1)
  let normalized = withoutZone;
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    if (lastColon === -1) return null;
    const v4Part = normalized.slice(lastColon + 1);
    const v4Int = ipv4ToInt(v4Part);
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];

  const missing = 8 - (left.length + right.length);
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 0)) {
    return null;
  }

  const groups = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right];
  if (groups.length !== 8) return null;

  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out.push(parseInt(g, 16));
  }
  return out;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '');
  const version = net.isIP(cleaned);
  if (version === 4) {
    return isPrivateOrReservedIpv4(cleaned);
  }
  if (version === 6) {
    const groups = expandIpv6(cleaned);
    if (!groups) return true;

    const allZeroExceptLast =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0;

    // :: (unspecified) and ::1 (loopback)
    if (allZeroExceptLast && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) {
      return true;
    }

    // ::ffff:0:0/96 (IPv4-mapped IPv6) — unwrap and validate embedded IPv4
    if (
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0xffff
    ) {
      const a = (groups[6] >>> 8) & 0xff;
      const b = groups[6] & 0xff;
      const c = (groups[7] >>> 8) & 0xff;
      const d = groups[7] & 0xff;
      return isPrivateOrReservedIpv4(`${a}.${b}.${c}.${d}`);
    }

    // IPv4-compatible IPv6 (deprecated) ::w.x.y.z
    if (allZeroExceptLast && (groups[6] !== 0 || groups[7] > 1)) {
      const a = (groups[6] >>> 8) & 0xff;
      const b = groups[6] & 0xff;
      const c = (groups[7] >>> 8) & 0xff;
      const d = groups[7] & 0xff;
      return isPrivateOrReservedIpv4(`${a}.${b}.${c}.${d}`);
    }

    // NAT64 64:ff9b::/96 & 64:ff9b:1::/48
    if (groups[0] === 0x0064 && groups[1] === 0xff9b) return true;

    // 6to4 2002::/16 — unwrap embedded IPv4 or block entirely
    if (groups[0] === 0x2002) return true;

    // Unique local fc00::/7
    if ((groups[0] & 0xfe00) === 0xfc00) return true;

    // Link-local fe80::/10
    if ((groups[0] & 0xffc0) === 0xfe80) return true;

    // Site-local deprecated fec0::/10
    if ((groups[0] & 0xffc0) === 0xfec0) return true;

    // Multicast ff00::/8
    if ((groups[0] & 0xff00) === 0xff00) return true;

    // Documentation 2001:db8::/32
    if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true;

    // Discard-only 100::/64
    if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) {
      return true;
    }

    return false;
  }

  // Not a valid IP literal — fail closed
  return true;
}

export function normalizeSourceUrlForHash(url: URL): string {
  const copy = new URL(url.toString());
  copy.hash = '';
  copy.hostname = copy.hostname.toLowerCase();
  return copy.toString();
}

export function hashSourceUrl(normalizedUrl: string): string {
  return crypto.createHash('sha256').update(normalizedUrl, 'utf8').digest('hex');
}

export function validateRemoteUrlSyntax(
  rawUrl: unknown,
  options: UrlValidationOptions = {}
): UrlValidationResult | UrlValidationFailure {
  if (typeof rawUrl !== 'string') {
    return { ok: false, error: 'Please enter a valid download URL.' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'Please enter a download URL.' };
  }
  if (trimmed.length > MAX_REMOTE_URL_LENGTH) {
    return { ok: false, error: 'URL is too long (maximum 2,048 characters).' };
  }
  if (/[\r\n\0]/.test(trimmed)) {
    return { ok: false, error: 'URL contains invalid control characters.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format. Please paste a full https:// link.' };
  }

  const allowHttp = options.allowHttp === true;
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    return {
      ok: false,
      error: 'Only secure HTTPS URLs are allowed for Remote Import.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: 'URLs containing embedded credentials are not allowed.',
    };
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!rawHost) {
    return { ok: false, error: 'URL is missing a valid hostname.' };
  }

  if (BLOCKED_HOSTNAMES.has(rawHost)) {
    return {
      ok: false,
      error: 'Internal, localhost, and cloud metadata addresses are blocked.',
    };
  }

  if (BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => rawHost.endsWith(suffix))) {
    return {
      ok: false,
      error: 'Internal and local network hostnames are blocked.',
    };
  }

  // Block integer/hex/octal obfuscated IP literals like http://2130706433 or http://0x7f000001
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(rawHost)) {
    return {
      ok: false,
      error: 'Numeric IP literals are not allowed.',
    };
  }

  if (net.isIP(rawHost) !== 0 && isPrivateOrReservedIp(rawHost)) {
    return {
      ok: false,
      error: 'Private, loopback, and reserved IP addresses are blocked.',
    };
  }

  // Strict port allowlist
  const effectivePort = parsed.port
    ? Number(parsed.port)
    : parsed.protocol === 'https:'
      ? 443
      : 80;
  const allowedPorts = options.allowedPorts || (allowHttp ? [443, 80] : [443]);
  if (!Number.isInteger(effectivePort) || !allowedPorts.includes(effectivePort)) {
    return {
      ok: false,
      error: `Port ${effectivePort} is not permitted for Remote Import.`,
    };
  }

  const normalizedUrl = normalizeSourceUrlForHash(parsed);
  return {
    ok: true,
    url: parsed,
    normalizedUrl,
    sourceUrlHash: hashSourceUrl(normalizedUrl),
  };
}

export async function defaultHostLookup(
  hostname: string
): Promise<Array<{ address: string; family: number }>> {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return Array.isArray(results) ? results : [];
}

/**
 * Resolves DNS and validates EVERY returned IP address is publicly routable.
 * Returns a single pinned IP address to pass into Node's http/https lookup callback
 * so DNS rebinding (TOCTOU) cannot redirect the connection to an internal host.
 */
export async function resolveAndValidateHost(
  hostname: string,
  lookupFn: HostLookupFn = defaultHostLookup
): Promise<{ ok: true; pinned: ResolvedHostAddress } | { ok: false; error: string }> {
  const cleaned = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!cleaned) {
    return { ok: false, error: 'Missing hostname.' };
  }

  if (net.isIP(cleaned) !== 0) {
    if (isPrivateOrReservedIp(cleaned)) {
      return {
        ok: false,
        error: 'Private, loopback, and reserved IP addresses are blocked.',
      };
    }
    return {
      ok: true,
      pinned: {
        address: cleaned,
        family: net.isIP(cleaned) === 6 ? 6 : 4,
      },
    };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(cleaned);
  } catch {
    return { ok: false, error: 'Could not resolve the download host. Check the URL and try again.' };
  }

  if (!records || records.length === 0) {
    return { ok: false, error: 'Download host did not resolve to a valid address.' };
  }

  for (const rec of records) {
    if (!rec.address || isPrivateOrReservedIp(rec.address)) {
      return {
        ok: false,
        error: 'Blocked connection to a private, loopback, or reserved network address.',
      };
    }
  }

  const preferred = records.find((r) => r.family === 4) || records[0];
  return {
    ok: true,
    pinned: {
      address: preferred.address,
      family: preferred.family === 6 ? 6 : 4,
    },
  };
}

export function normalizeMimeType(rawMime: string | null | undefined): string {
  if (!rawMime || typeof rawMime !== 'string') return 'application/octet-stream';
  const base = rawMime.split(';')[0].trim().toLowerCase();
  if (!base || !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(base)) {
    return 'application/octet-stream';
  }
  return base;
}

export function sanitizeImportedFileName(
  rawName: string | null | undefined,
  mimeType?: string | null
): string {
  let candidate = String(rawName || '').trim();
  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    // keep raw candidate if percent-encoding is malformed
  }

  // Strip directory paths (both POSIX and Windows)
  candidate = candidate.replace(/^.*[\\/]/, '');
  // Remove null bytes, control chars, quotes, reserved FS chars
  candidate = candidate
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\.\.+/g, '.')
    .replace(/^\.+/, '')
    .trim();

  if (!candidate) {
    candidate = 'imported-file';
  }

  const normMime = normalizeMimeType(mimeType);
  const currentExt = path.extname(candidate).toLowerCase();
  if (!currentExt && MIME_TO_EXTENSION[normMime]) {
    candidate = `${candidate}${MIME_TO_EXTENSION[normMime]}`;
  }

  // Enforce safe length while preserving extension
  const MAX_LEN = 180;
  if (candidate.length > MAX_LEN) {
    const ext = path.extname(candidate);
    const stem = candidate.slice(0, Math.max(1, MAX_LEN - ext.length));
    candidate = `${stem}${ext}`;
  }

  return candidate || 'imported-file';
}

export function extractFileNameFromResponse(
  finalUrl: URL,
  contentDisposition: string | null | undefined,
  contentType: string | null | undefined
): string {
  if (contentDisposition && typeof contentDisposition === 'string') {
    // Prefer RFC 5987 filename*=UTF-8''...
    const extMatch = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i.exec(contentDisposition);
    if (extMatch && extMatch[1]) {
      return sanitizeImportedFileName(extMatch[1].trim().replace(/^["']|["']$/g, ''), contentType);
    }
    const plainMatch = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)/i.exec(
      contentDisposition
    );
    const picked = plainMatch?.[1] || plainMatch?.[2];
    if (picked) {
      return sanitizeImportedFileName(picked.trim(), contentType);
    }
  }

  const baseName = path.posix.basename(finalUrl.pathname || '');
  if (baseName && baseName !== '/' && baseName !== '.') {
    return sanitizeImportedFileName(baseName, contentType);
  }

  return sanitizeImportedFileName('imported-file', contentType);
}

export function validateMimeAndExtensionForImport(
  mimeType: string,
  fileName: string
): { ok: true; mimeType: string; ext: string } | { ok: false; error: string } {
  const normMime = normalizeMimeType(mimeType);
  const ext = path.extname(fileName || '').toLowerCase();

  if (BLOCKED_MIME_PREFIXES.some((prefix) => normMime.startsWith(prefix))) {
    if (normMime.startsWith('text/html') || normMime.startsWith('application/xhtml')) {
      return {
        ok: false,
        error:
          'This URL returns a web page instead of a direct downloadable file. Paste a direct file link.',
      };
    }
    return {
      ok: false,
      error: `File type "${normMime}" is blocked for security reasons.`,
    };
  }

  if (ext && BLOCKED_EXTENSIONS.has(ext)) {
    if (ext === '.html' || ext === '.htm' || ext === '.xhtml') {
      return {
        ok: false,
        error:
          'HTML web pages cannot be imported directly. Paste a direct file download link.',
      };
    }
    return {
      ok: false,
      error: `File extension "${ext}" is blocked for security reasons.`,
    };
  }

  return { ok: true, mimeType: normMime, ext };
}

export function computeSafeStoragePath(userId: string, jobId: string, fileName: string): string {
  const safeSlug = sanitizeImportedFileName(fileName)
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/\.+/g, '.')
    .replace(/^[-_.]+/, '')
    .slice(0, 120) || 'file';
  return `${userId}/imports/${jobId}-${safeSlug}`;
}

export function buildStorageSlug(fileName: string): string {
  return (
    sanitizeImportedFileName(fileName)
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/\.\.+/g, '.')
      .replace(/^[-_.]+/, '')
      .slice(0, 120) || 'file'
  );
}
