import { PrivacyFilter } from '@/features/ai-multimodal/privacy-filter';

export const SENSITIVE_FIELD_KEYS = new Set<string>([
  'childAadhaarNumber',
  'Child Aadhaar Number',
  'child_aadhaar_number',
  'bankAccountNumber',
  'Bank Account Number',
  'bank_account_number',
  'accountNumber',
  'bankIfscCode',
  'Bank IFSC Code',
  'bank_ifsc_code',
  'ifscCode',
  'artIdNumber',
  'ART ID Number',
  'art_id_number',
  'viralLoad',
  'Viral Load',
  'viral_load',
  'cd4Count',
  'cd4CountLatest',
  'CD4 Count (Latest)',
  'cd4_count_latest',
  'contactNumber',
  'caregiverPhone',
  'caregiverContact',
  'bankLinkedMobileNumber',
]);

/**
 * Recursively redacts restricted PII/PHI keys inside any object or array
 * so raw sensitive values never appear in logs, error payloads, or unmasked UI cards.
 */
export function redactSensitiveObject<T>(input: T): T {
  if (input === null || input === undefined) return input;
  if (Array.isArray(input)) {
    return input.map((item) => redactSensitiveObject(item)) as unknown as T;
  }
  if (typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (SENSITIVE_FIELD_KEYS.has(key)) {
        out[key] = value !== null && value !== undefined && String(value).trim() !== '' ? '[REDACTED]' : null;
      } else {
        out[key] = redactSensitiveObject(value);
      }
    }
    return out as T;
  }
  return input;
}

/**
 * Sanitizes natural language assistant text or user prompts before rendering or logging.
 */
export function sanitizeCopilotText(rawText: string): string {
  return PrivacyFilter.scrubTextForInference(rawText);
}

/**
 * Masks sensitive Aadhaar, bank account, or phone identifiers to the trailing 4 characters.
 */
export function maskLastFour(
  raw?: string | number | null,
  style: 'aadhaar' | 'bank' | 'phone' | 'art' = 'bank'
): string {
  if (raw === undefined || raw === null) return '—';
  const str = String(raw).trim();
  if (!str) return '—';
  const digits = str.replace(/\s+/g, '');
  if (style === 'phone') {
    if (digits.length < 4) return '******';
    return `******${digits.slice(-4)}`;
  }
  if (style === 'aadhaar') {
    if (digits.length < 4) return 'XXXX XXXX';
    return `XXXX XXXX ${digits.slice(-4)}`;
  }
  if (style === 'art') {
    if (digits.length <= 3) return '***';
    return `***${digits.slice(-3)}`;
  }
  if (digits.length <= 4) return digits;
  return `XXXX XXXX ${digits.slice(-4)}`;
}

/**
 * Emits structured privacy-safe telemetry logs without PII/PHI leakage.
 */
export function safeAuditLog(event: string, payload?: Record<string, unknown>): void {
  const sanitized = payload ? redactSensitiveObject(payload) : {};
  console.info(JSON.stringify({ ts: new Date().toISOString(), event, ...sanitized }));
}
