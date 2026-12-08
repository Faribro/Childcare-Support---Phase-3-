/**
 * Validates and sanitizes internal redirect/returnUrl targets to prevent open redirects.
 * Allows relative paths starting with a single '/' (rejecting '//', '/\', backslashes, schemes, and control chars).
 */
export function sanitizeReturnUrl(rawUrl?: string | null, fallback = '/supervisor'): string {
  if (!rawUrl || typeof rawUrl !== 'string') return fallback;
  const trimmed = rawUrl.trim();
  if (
    trimmed.startsWith('/') &&
    !trimmed.startsWith('//') &&
    !trimmed.startsWith('/\\') &&
    !trimmed.includes('\\') &&
    !trimmed.includes('://') &&
    !/[\r\n\t\0]/.test(trimmed)
  ) {
    return trimmed;
  }
  return fallback;
}
