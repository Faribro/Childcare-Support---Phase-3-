/**
 * Converts stored date representations (ISO strings, YYYY-MM-DD, DD-MM-YYYY,
 * DD/MM/YYYY, Date instances, Firestore SDK Timestamps, and serialized
 * { seconds / _seconds, nanoseconds / _nanoseconds } objects) into HTML
 * <input type="date"> values ("YYYY-MM-DD").
 *
 * Avoids UTC off-by-one-day shifts on calendar dates and returns "" cleanly
 * for empty or invalid values (never "NaN-NaN-NaN").
 */

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() + 1 === month &&
    dt.getUTCDate() === day
  );
}

function formatYmd(year: number, month: number, day: number): string {
  if (!isValidCalendarDate(year, month, day)) return '';
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function dateInstanceToInputString(date: Date): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';

  // Exact UTC midnight -> preserve UTC calendar date across all timezones
  if (
    date.getUTCHours() === 0 &&
    date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 &&
    date.getUTCMilliseconds() === 0
  ) {
    return formatYmd(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
  }

  // Local midnight (e.g. `new Date(2015, 7, 15)` in IST) -> preserve local calendar date
  if (
    date.getHours() === 0 &&
    date.getMinutes() === 0 &&
    date.getSeconds() === 0 &&
    date.getMilliseconds() === 0
  ) {
    return formatYmd(date.getFullYear(), date.getMonth() + 1, date.getDate());
  }

  // General timestamp -> use UTC ISO date
  return formatYmd(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

export function toDateInputString(val: unknown): string {
  if (val === null || val === undefined || val === '') return '';

  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return '';

    // 1. YYYY-MM-DD or YYYY/MM/DD or ISO/datetime prefix "YYYY-MM-DDTHH:mm..." / "YYYY-MM-DD HH:mm..."
    const isoLeadingMatch = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ]\d{2}:\d{2}.*)?$/);
    if (isoLeadingMatch) {
      return formatYmd(
        Number(isoLeadingMatch[1]),
        Number(isoLeadingMatch[2]),
        Number(isoLeadingMatch[3])
      );
    }

    // 2. DD-MM-YYYY or DD/MM/YYYY (optionally with time suffix after space/T)
    const dmyMatch = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[T ]\d{2}:\d{2}.*)?$/);
    if (dmyMatch) {
      return formatYmd(
        Number(dmyMatch[3]),
        Number(dmyMatch[2]),
        Number(dmyMatch[1])
      );
    }

    // 3. Fallback native parse (e.g. "15 Aug 2015", RFC2822)
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return dateInstanceToInputString(parsed);
    }

    return '';
  }

  if (val instanceof Date) {
    return dateInstanceToInputString(val);
  }

  if (typeof val === 'object') {
    const obj = val as Record<string, any>;

    // Firestore SDK Timestamp (.toDate())
    if (typeof obj.toDate === 'function') {
      try {
        const dt = obj.toDate();
        if (dt instanceof Date) {
          return dateInstanceToInputString(dt);
        }
      } catch {
        return '';
      }
    }

    // Plain serialized Firestore Timestamp ({ seconds / _seconds, nanoseconds / _nanoseconds })
    const rawSeconds = obj.seconds !== undefined ? obj.seconds : obj._seconds;
    const rawNanos = obj.nanoseconds !== undefined ? obj.nanoseconds : obj._nanoseconds;
    if (typeof rawSeconds === 'number' && Number.isFinite(rawSeconds)) {
      const nanos = typeof rawNanos === 'number' && Number.isFinite(rawNanos) ? rawNanos : 0;
      const ms = rawSeconds * 1000 + Math.floor(nanos / 1_000_000);
      return dateInstanceToInputString(new Date(ms));
    }
  }

  return '';
}
