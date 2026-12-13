import crypto from 'crypto';

const VAULT_DOMAIN = 'kadam-cloud-share-vault-v1';

export function deriveShareSecretCipherKey(secretMaterial: string): Buffer | null {
  const clean = (secretMaterial || '').trim();
  if (!clean) return null;
  return crypto.createHmac('sha256', clean).update(VAULT_DOMAIN).digest();
}

export function hashShareSecretSha256(token: string): string {
  return crypto.createHash('sha256').update(token.trim(), 'utf8').digest('hex');
}

export function encryptShareTokenSecret(token: string, key: Buffer): string {
  const clean = token.trim();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${authTag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptShareTokenSecret(ciphertext: string, key: Buffer): string | null {
  try {
    const parts = ciphertext.split(':');
    if (parts.length !== 4 || parts[0] !== 'v1') return null;
    const iv = Buffer.from(parts[1], 'base64url');
    const authTag = Buffer.from(parts[2], 'base64url');
    const encrypted = Buffer.from(parts[3], 'base64url');
    if (iv.length !== 12 || authTag.length !== 16 || encrypted.length === 0) {
      return null;
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    return decrypted.trim() || null;
  } catch {
    return null;
  }
}
