const INTERNAL_ERROR_PATTERNS = [
  /violates row-level security/i,
  /violates unique constraint/i,
  /violates foreign key constraint/i,
  /violates check constraint/i,
  /null value in column/i,
  /could not find the '[^']+' column/i,
  /could not find the table/i,
  /relation "[^"]+" does not exist/i,
  /column "?[a-zA-Z0-9_]+(?:"?\."?[a-zA-Z0-9_]+)?"? (?:of relation "[^"]+" )?does not exist/i,
  /permission denied for (?:table|relation|schema|function)/i,
  /pg_[a-z0-9_]+/i,
  /pgrst\d+/i,
  /service_role/i,
  /supabaseAdmin/i,
  /key \([^)]+\)=\([^)]+\)/i,
  /\bsqlstate\b/i,
];

export function isMissingTableOrColumnError(message: string): boolean {
  if (!message) return false;
  return (
    /could not find the table/i.test(message) ||
    /pgrst205/i.test(message) ||
    /relation "[^"]+" does not exist/i.test(message) ||
    /could not find the '[^']+' column/i.test(message) ||
    /column "?[a-zA-Z0-9_]+(?:"?\."?[a-zA-Z0-9_]+)?"? (?:of relation "[^"]+" )?does not exist/i.test(message)
  );
}

export function sanitizeSupabaseError(
  errorOrMessage: unknown,
  fallback = 'Request could not be completed. Please try again.'
): string {
  const raw =
    typeof errorOrMessage === 'string'
      ? errorOrMessage
      : errorOrMessage &&
          typeof errorOrMessage === 'object' &&
          'message' in errorOrMessage &&
          typeof (errorOrMessage as { message?: unknown }).message === 'string'
        ? (errorOrMessage as { message: string }).message
        : '';

  const trimmed = raw.trim();
  if (!trimmed) return fallback;

  if (/invalid login credentials|invalid_credentials/i.test(trimmed)) {
    return 'Invalid email or password.';
  }
  if (/email not confirmed/i.test(trimmed)) {
    return 'Please confirm your email address before signing in.';
  }
  if (/user already registered|already been registered/i.test(trimmed)) {
    return 'An account with this email address already exists.';
  }
  if (/rate limit|too many requests|over_email_send_rate_limit/i.test(trimmed)) {
    return 'Too many attempts. Please wait a moment and try again.';
  }
  if (/jwt expired|session.*expired|invalid.*jwt|token.*expired/i.test(trimmed)) {
    return 'Your session has expired. Please sign in again.';
  }
  if (/password should be|weak_password/i.test(trimmed)) {
    return 'Password does not meet security requirements.';
  }
  if (/new password should be different/i.test(trimmed)) {
    return 'New password must be different from your current password.';
  }
  if (/email address.*invalid|unable to validate email/i.test(trimmed)) {
    return 'Please enter a valid email address.';
  }

  for (const pattern of INTERNAL_ERROR_PATTERNS) {
    if (pattern.test(trimmed)) {
      return fallback;
    }
  }

  if (trimmed.length > 220 || trimmed.includes('\n')) {
    return fallback;
  }

  return trimmed;
}
