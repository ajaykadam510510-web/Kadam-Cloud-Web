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

/**
 * Generates a URL-safe cryptographically secure share token with at least 128 bits of entropy
 * (defaults to 24 random bytes = 192 bits = 32 base64url chars).
 */
export function generateSecureShareToken(byteLength = BASE64URL_SAFE_BYTES): string {
  const safeBytes = Math.max(16, Math.floor(byteLength));
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    throw new Error('Cryptographically secure random generator is unavailable.');
  }
  const bytes = new Uint8Array(safeBytes);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}
