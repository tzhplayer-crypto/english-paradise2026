export const MIN_DISPLAY_NAME_LENGTH = 2;
export const MAX_DISPLAY_NAME_LENGTH = 80;

export type DisplayNameValidationResult =
  | { ok: true; value: string }
  | { ok: false; error: string };

/**
 * Collapses repeated whitespace and trims outer spaces while preserving
 * valid Unicode characters (including Myanmar and accented Latin names).
 */
export function normalizeCustomerDisplayName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

/**
 * Validates a customer display name for both client UX and authoritative server checks.
 * Rejects empty, too short/long, control characters, HTML delimiters, formula prefixes,
 * and strings containing no letters.
 */
export function validateCustomerDisplayName(raw: unknown): DisplayNameValidationResult {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Please enter a valid display name.' };
  }

  // Reject raw control characters before normalization
  if (/[\u0000-\u001F\u007F]/.test(raw)) {
    return { ok: false, error: 'Display name contains invalid control characters.' };
  }

  const normalized = normalizeCustomerDisplayName(raw);
  if (!normalized) {
    return { ok: false, error: 'Display name cannot be empty.' };
  }
  if (normalized.length < MIN_DISPLAY_NAME_LENGTH) {
    return {
      ok: false,
      error: `Display name must be at least ${MIN_DISPLAY_NAME_LENGTH} characters long.`,
    };
  }
  if (normalized.length > MAX_DISPLAY_NAME_LENGTH) {
    return {
      ok: false,
      error: `Display name must be ${MAX_DISPLAY_NAME_LENGTH} characters or fewer.`,
    };
  }
  if (/[<>{}`\\]/.test(normalized)) {
    return { ok: false, error: 'Display name cannot include <, >, {, }, `, or \\ characters.' };
  }
  if (/^[=+\-@]/.test(normalized)) {
    return { ok: false, error: 'Display name cannot start with =, +, -, or @.' };
  }
  if (!/\p{L}/u.test(normalized)) {
    return { ok: false, error: 'Display name must include at least one letter.' };
  }

  return { ok: true, value: normalized };
}

/**
 * Resolves the authoritative customer name for new payment submissions.
 * Always prioritizes the latest saved Firestore profile name over a potentially
 * stale Google OAuth ID token claim.
 */
export function resolveAuthoritativeCustomerName(params: {
  profileName?: string | null;
  tokenName?: string | null;
  email?: string | null;
}): string {
  const email = (params.email || '').trim();
  const emailLocalPart = email.includes('@') ? email.split('@')[0] : '';
  const profileName = (params.profileName || '').trim();
  const tokenName = (params.tokenName || '').trim();

  if (profileName && profileName !== 'Student' && profileName !== emailLocalPart) {
    return profileName.slice(0, 120);
  }
  const hasRealTokenName = Boolean(
    tokenName && tokenName !== 'Student' && tokenName !== emailLocalPart
  );
  if (hasRealTokenName) {
    return tokenName.slice(0, 120);
  }
  return profileName.slice(0, 120);
}
