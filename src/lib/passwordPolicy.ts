export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

export const PASSWORD_POLICY_HINT =
  'Use at least 10 characters including uppercase, lowercase, a number, and a special character.';

const COMMON_WEAK_PASSWORDS = new Set([
  'password123',
  'password1234',
  'qwerty12345',
  'admin123456',
  'welcome123!',
  'letmein123!',
  '1234567890',
  'kadamcloud1',
]);

export interface PasswordValidationResult {
  valid: boolean;
  reason?: string;
}

export function validateStrongPassword(
  password: string,
  context?: { email?: string }
): PasswordValidationResult {
  if (typeof password !== 'string') {
    return { valid: false, reason: 'Password is required.' };
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    return {
      valid: false,
      reason: `Password must be at least ${PASSWORD_MIN_LENGTH} characters long.`,
    };
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return {
      valid: false,
      reason: `Password must be ${PASSWORD_MAX_LENGTH} characters or fewer.`,
    };
  }
  if (password.trim() !== password) {
    return {
      valid: false,
      reason: 'Password cannot start or end with spaces.',
    };
  }
  if (!/[a-z]/.test(password)) {
    return {
      valid: false,
      reason: 'Password must include at least one lowercase letter.',
    };
  }
  if (!/[A-Z]/.test(password)) {
    return {
      valid: false,
      reason: 'Password must include at least one uppercase letter.',
    };
  }
  if (!/[0-9]/.test(password)) {
    return {
      valid: false,
      reason: 'Password must include at least one number.',
    };
  }
  if (!/[^A-Za-z0-9\s]/.test(password)) {
    return {
      valid: false,
      reason: 'Password must include at least one special character (for example !@#$%^&*).',
    };
  }

  const lower = password.toLowerCase();
  if (COMMON_WEAK_PASSWORDS.has(lower)) {
    return {
      valid: false,
      reason: 'Choose a less predictable password.',
    };
  }

  const emailLocal = (context?.email || '').trim().split('@')[0]?.toLowerCase() || '';
  if (emailLocal.length >= 4 && lower.includes(emailLocal)) {
    return {
      valid: false,
      reason: 'Password must not contain your email username.',
    };
  }

  return { valid: true };
}
