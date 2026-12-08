import crypto from 'crypto';

/**
 * Privacy Gate & PII Sanitizer for AI Multimodal Inference
 *
 * SCOPE & BOUNDARIES:
 * 1. Pre-inference PII scrubbing: Strips or masks 12-digit Aadhaar patterns,
 *    9-18 digit bank account numbers, unmasked phone numbers, and emails from TEXT strings.
 * 2. CRITICAL LIMITATION - TEXT ONLY:
 *    This filter scrubs text strings. It does NOT redact faces from photos, blur
 *    sensitive text inside image pixels, or bleep acoustic identifiers inside audio files.
 *    Any media sent to cloud endpoints contains raw visual or acoustic representations.
 * 3. Provider Data Retention & Training Opt-Out:
 *    - OpenRouter: Nested `provider: { data_collection: 'deny' }` parameter signals
 *      OpenRouter not to log completions for model training. Note: upstream model hosts
 *      may retain transient server logs (typically 30 days) for abuse prevention unless an
 *      enterprise BAA with zero-retention is active.
 *    - NVIDIA NIM: Developer cloud APIs bound by standard API terms.
 *    - Local Deterministic Engine: 100% local in-process execution with ZERO network egress
 *      and guaranteed zero external retention.
 * 4. SHA-256 phone hashing & masking (+91 ******3210) for all audit logs.
 */

export class PrivacyFilter {
  // Regex patterns for sensitive identifiers
  private static readonly AADHAAR_SPACED_REGEX = /\b[2-9]\d{3}\s\d{4}\s\d{4}\b/g;
  private static readonly AADHAAR_CONTEXT_REGEX = /(?:aadhaar|uidai)[^\d]{0,10}\b([2-9]\d{11})\b/gi;
  private static readonly BANK_ACCOUNT_CONTEXT_REGEX = /(?:account|a\/c|passbook|khata)[^\d]{0,10}\b(\d{9,18})\b/gi;
  private static readonly GENERIC_LONG_NUMBER_REGEX = /\b\d{9,18}\b/g;
  private static readonly PHONE_REGEX = /(\+?91[\-\s]?)?[6-9]\d{9}\b/g;
  private static readonly EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  private static readonly STORAGE_URI_REGEX = /\b(?:gcs|gs):\/\/[^\s"'`<>]+/gi;

  /**
   * Scrubs raw text before sending to any external AI provider.
   * Replaces identifiable numbers and storage references with structural tokens.
   */
  public static scrubTextForInference(rawText: string): string {
    if (!rawText) return '';

    let scrubbed = rawText;

    // 0. Strip raw GCS / internal storage references
    scrubbed = scrubbed.replace(this.STORAGE_URI_REGEX, '[redacted-storage-ref]');

    // 1. Spaced Aadhaar numbers: e.g. 5482 1928 3841
    scrubbed = scrubbed.replace(this.AADHAAR_SPACED_REGEX, (match) => {
      const clean = match.replace(/\s+/g, '');
      return `[AADHAAR_MASKED_XXXX_XXXX_${clean.slice(-4)}]`;
    });

    // 2. Aadhaar with preceding keyword: e.g. "Aadhaar 548219283841"
    scrubbed = scrubbed.replace(this.AADHAAR_CONTEXT_REGEX, (match, digits) => {
      return match.replace(digits, `[AADHAAR_MASKED_XXXX_XXXX_${digits.slice(-4)}]`);
    });

    // 3. Bank Account numbers with preceding context: e.g. "account number 918273645123"
    scrubbed = scrubbed.replace(this.BANK_ACCOUNT_CONTEXT_REGEX, (match, digits) => {
      return match.replace(digits, `[BANK_ACCOUNT_MASKED_${digits.slice(-4)}]`);
    });

    // 4. Any remaining standalone 9 to 18 digit numbers (treated as bank accounts / IDs)
    scrubbed = scrubbed.replace(this.GENERIC_LONG_NUMBER_REGEX, (match) => {
      if (match.startsWith('[') || match.endsWith(']')) return match;
      return `[BANK_ACCOUNT_MASKED_${match.slice(-4)}]`;
    });

    // 5. Mask phone numbers
    scrubbed = scrubbed.replace(this.PHONE_REGEX, (match) => {
      if (match.includes('MASKED')) return match;
      const digits = match.replace(/\D/g, '');
      const last4 = digits.slice(-4);
      return `[PHONE_MASKED_******${last4}]`;
    });

    // 6. Redact emails
    scrubbed = scrubbed.replace(this.EMAIL_REGEX, '[EMAIL_REDACTED]');

    return scrubbed;
  }

  /**
   * Generates display-masked phone number: +91 ******3210
   */
  public static maskPhone(phone: string): string {
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 10) return '+91 **********';
    const last4 = digits.slice(-4);
    return `+91 ******${last4}`;
  }

  /**
   * Deterministic SHA-256 hash for audit logs (zero raw phone in storage)
   */
  public static hashPhone(phone: string): string {
    const digits = phone.replace(/\D/g, '');
    return crypto.createHash('sha256').update(digits).digest('hex');
  }

  /**
   * OpenRouter Privacy Payload Decorator:
   * Sets nested `provider: { data_collection: 'deny' }` parameter to request zero prompt retention
   * and prevent provider model training.
   */
  public static decorateOpenRouterPayload<T extends Record<string, any>>(payload: T): T & { provider: { data_collection: 'deny' } } {
    return {
      ...payload,
      provider: {
        ...(payload.provider || {}),
        data_collection: 'deny',
      },
    };
  }

  private static readonly SENSITIVE_OBJECT_KEYS = new Set<string>([
    'childAadhaarNumber',
    'Child Aadhaar Number',
    'child_aadhaar_number',
    'aadhaarNumber',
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
   * Deeply redacts sensitive PII/PHI keys inside structured payloads for logs and AI prompts.
   */
  public static scrubObjectForAudit<T>(input: T): T {
    if (input === null || input === undefined) return input;
    if (typeof input === 'string') {
      return this.scrubTextForInference(input) as unknown as T;
    }
    if (Array.isArray(input)) {
      return input.map((item) => this.scrubObjectForAudit(item)) as unknown as T;
    }
    if (typeof input === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
        if (this.SENSITIVE_OBJECT_KEYS.has(key)) {
          out[key] = value !== null && value !== undefined && String(value).trim() !== '' ? '[REDACTED]' : null;
        } else {
          out[key] = this.scrubObjectForAudit(value);
        }
      }
      return out as T;
    }
    return input;
  }

  /**
   * Masks an identifier to last 4 characters (e.g. XXXX XXXX 1234 or ******1234).
   */
  public static maskIdentifierLast4(raw?: string | number | null, prefix: string = 'XXXX XXXX '): string {
    if (raw === undefined || raw === null) return '—';
    const clean = String(raw).replace(/\s+/g, '').trim();
    if (!clean) return '—';
    if (clean.length <= 4) return clean;
    return `${prefix}${clean.slice(-4)}`;
  }

  /**
   * Verifies that the requested provider adheres to the project's zero-retention privacy policy.
   * Fails closed if an unapproved provider is requested.
   */
  public static validateProviderCompliance(provider: string): { isApproved: boolean; policy: string } {
    const normalized = provider.toUpperCase();

    if (normalized === 'OLLAMA_ADK' || normalized === 'LOCAL_ADK') {
      return {
        isApproved: true,
        policy: 'Air-Gapped Loopback Google ADK + Ollama: Strictly bound to loopback (127.0.0.1/localhost), zero telemetry, zero external egress.',
      };
    }

    if (normalized === 'NVIDIA' || normalized === 'NVIDIA_NIM') {
      return {
        isApproved: true,
        policy: 'NVIDIA Cloud Functions API: Customer data is processed in-memory and not stored or used for model training.',
      };
    }

    if (normalized === 'OPENROUTER') {
      return {
        isApproved: true,
        policy: 'OpenRouter Data Privacy: Enforced with provider.data_collection=deny to prohibit prompt logging and model training. Upstream free-tier model host terms apply.',
      };
    }

    if (normalized === 'DETERMINISTIC_FALLBACK') {
      return {
        isApproved: true,
        policy: 'Local In-Process Deterministic Rules: Zero network egress, 100% privacy-compliant.',
      };
    }

    return {
      isApproved: false,
      policy: `UNAPPROVED_PROVIDER: Provider '${provider}' has not undergone security review. Egress blocked.`,
    };
  }
}
