const BASE64URL_SAFE_BYTES = 24; // 192 bits >= 128-bit minimum

function toBase64Url(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64url');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Generates a URL-safe cryptographically secure share token with at least 128 bits of entropy
 * (defaults to 24 random bytes = 192 bits = 32 base64url chars).
 */
export function generateSecureShareToken(byteLength = BASE64URL_SAFE_BYTES): string {
  const safeBytes = Math.max(16, Math.floor(byteLength));
  if (typeof globalThis.crypto === 'undefined' || typeof globalThis.crypto.getRandomValues !== 'function') {
    throw new Error('Cryptographically secure random generator is unavailable.');
  }
  const bytes = new Uint8Array(safeBytes);
  globalThis.crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

/**
 * Computes a lowercase SHA-256 hex digest for share tokens and pairing secrets
 * so database records only persist token hashes rather than plaintext secrets.
 */
export async function hashShareToken(token: string): Promise<string> {
  const normalized = typeof token === 'string' ? token.trim() : '';
  if (!normalized) {
    throw new Error('Cannot hash an empty token.');
  }
  if (typeof globalThis.crypto === 'undefined' || !globalThis.crypto.subtle) {
    throw new Error('WebCrypto SHA-256 digest is unavailable.');
  }
  const encoded = new TextEncoder().encode(normalized);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  return toHex(new Uint8Array(digest));
}
