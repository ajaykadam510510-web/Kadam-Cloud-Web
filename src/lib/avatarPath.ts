export type AvatarPathValidationResult =
  | { valid: true; path: string }
  | { valid: false; reason: string };

/**
 * Validates that a Storage object key strictly targets a direct file inside
 * `${authenticatedUserId}/avatars/` with no traversal, URL schemes, or non-avatar paths.
 */
export function validateAvatarObjectPath(
  authenticatedUserId: string,
  rawPath: unknown
): AvatarPathValidationResult {
  if (!authenticatedUserId || typeof authenticatedUserId !== 'string') {
    return { valid: false, reason: 'Authenticated user ID is required.' };
  }
  if (
    authenticatedUserId.includes('/') ||
    authenticatedUserId.includes('\\') ||
    authenticatedUserId.includes('..') ||
    authenticatedUserId.trim() !== authenticatedUserId
  ) {
    return { valid: false, reason: 'Invalid authenticated user ID.' };
  }

  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    return { valid: false, reason: 'Avatar path is required.' };
  }
  if (rawPath !== rawPath.trim() || rawPath.includes('\0')) {
    return { valid: false, reason: 'Invalid whitespace or control characters in avatar path.' };
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawPath) || rawPath.includes('://')) {
    return { valid: false, reason: 'Absolute URLs are not allowed.' };
  }
  if (rawPath.startsWith('/') || rawPath.endsWith('/')) {
    return { valid: false, reason: 'Leading or trailing slashes are not allowed.' };
  }
  if (rawPath.includes('\\')) {
    return { valid: false, reason: 'Backslashes are not allowed.' };
  }
  if (rawPath.includes('?') || rawPath.includes('#')) {
    return { valid: false, reason: 'Query strings and fragments are not allowed.' };
  }
  if (rawPath.includes('..')) {
    return { valid: false, reason: 'Path traversal sequences are not allowed.' };
  }
  if (/%2e|%2f|%5c/i.test(rawPath)) {
    return { valid: false, reason: 'Encoded path traversal characters are not allowed.' };
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return { valid: false, reason: 'Malformed URL encoding in avatar path.' };
  }
  if (decoded.includes('..') || decoded.includes('\\') || decoded.includes('\0')) {
    return { valid: false, reason: 'Path traversal sequences are not allowed.' };
  }

  const expectedPrefix = `${authenticatedUserId}/avatars/`;
  if (!rawPath.startsWith(expectedPrefix)) {
    return {
      valid: false,
      reason: "Path must target an object inside the authenticated user's avatars folder.",
    };
  }

  const fileName = rawPath.slice(expectedPrefix.length);
  if (!fileName || fileName === '.' || fileName === '..') {
    return { valid: false, reason: 'Avatar filename is missing or invalid.' };
  }
  if (fileName.includes('/')) {
    return { valid: false, reason: 'Avatar path cannot target nested subfolders.' };
  }

  return { valid: true, path: rawPath };
}
