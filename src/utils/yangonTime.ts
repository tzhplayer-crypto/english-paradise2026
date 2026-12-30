/**
 * Pure Myanmar business timezone (`Asia/Yangon`, UTC+06:30, no DST) date helpers.
 * Safe for Cloudflare Workers, Node.js, and browser environments.
 */

export const ASIA_YANGON_TIMEZONE = 'Asia/Yangon';
export const YANGON_UTC_OFFSET_MS = (6 * 60 + 30) * 60 * 1000; // +06:30 (no DST)

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function toValidDate(input?: Date | string | number | null): Date {
  if (input instanceof Date) {
    return Number.isFinite(input.getTime()) ? input : new Date();
  }
  if (typeof input === 'number') {
    const d = new Date(input);
    return Number.isFinite(d.getTime()) ? d : new Date();
  }
  if (typeof input === 'string' && input.trim()) {
    const trimmed = input.trim();
    const d = new Date(trimmed);
    if (Number.isFinite(d.getTime())) return d;
  }
  return new Date();
}

function getShiftedYangonParts(date: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  // Asia/Yangon has a fixed UTC+06:30 offset with no daylight saving time.
  const shifted = new Date(date.getTime() + YANGON_UTC_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  };
}

function pad2(n: number): string {
  return String(Math.trunc(n)).padStart(2, '0');
}

/**
 * Returns `YYYY-MM-DD` in `Asia/Yangon`.
 */
export function getYangonDateString(input?: Date | string | number | null): string {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (ISO_DATE_ONLY_RE.test(trimmed)) return trimmed;
  }
  const p = getShiftedYangonParts(toValidDate(input));
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/**
 * Returns `YYYY-MM-DD HH:mm:ss` in `Asia/Yangon`.
 */
export function getYangonDateTimeString(input?: Date | string | number | null): string {
  const p = getShiftedYangonParts(toValidDate(input));
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`;
}

/**
 * Returns `YYYY-MM` in `Asia/Yangon`.
 */
export function getYangonMonthKey(input?: Date | string | number | null): string {
  const ds = getYangonDateString(input);
  return ds.slice(0, 7);
}

/**
 * Returns numeric full year in `Asia/Yangon` (supports future years e.g. 2026..2080+).
 */
export function getYangonYear(input?: Date | string | number | null): number {
  const ds = getYangonDateString(input);
  return Number(ds.slice(0, 4));
}

/**
 * Resolves an authoritative business payment date (`YYYY-MM-DD` in `Asia/Yangon`).
 * - Preserves an explicit valid `YYYY-MM-DD` date string.
 * - Converts ISO timestamps (e.g. `2026-12-31T18:00:00Z`) to `Asia/Yangon` (`2027-01-01`).
 * - Falls back to `fallbackAt` (or current time) converted to `Asia/Yangon`.
 */
export function resolveBusinessPaymentDate(
  rawPaymentDate?: string | null,
  fallbackAt?: Date | string | number | null
): string {
  const trimmed = typeof rawPaymentDate === 'string' ? rawPaymentDate.trim() : '';
  if (trimmed) {
    const match = trimmed.match(ISO_DATE_ONLY_RE);
    if (match) {
      const y = Number(match[1]);
      const m = Number(match[2]);
      const d = Number(match[3]);
      if (y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        return trimmed;
      }
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) {
      return getYangonDateString(parsed);
    }
  }
  return getYangonDateString(fallbackAt);
}

/**
 * Extracts a Firestore timestamp/ISO/date-like value into a valid millisecond epoch, or `null`.
 */
export function parseAnyTimestampToMs(raw: unknown): number | null {
  if (!raw) return null;
  if (raw instanceof Date) {
    const t = raw.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e12 ? raw : raw * 1000;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (ISO_DATE_ONLY_RE.test(trimmed)) {
      // Treat date-only strings as midnight Asia/Yangon
      const parsed = Date.parse(`${trimmed}T00:00:00+06:30`);
      return Number.isFinite(parsed) ? parsed : null;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof raw === 'object') {
    const obj = raw as { seconds?: unknown; _seconds?: unknown; toDate?: () => Date };
    if (typeof obj.toDate === 'function') {
      try {
        const d = obj.toDate();
        const t = d.getTime();
        return Number.isFinite(t) ? t : null;
      } catch {
        return null;
      }
    }
    const secs =
      typeof obj.seconds === 'number'
        ? obj.seconds
        : typeof obj._seconds === 'number'
          ? obj._seconds
          : null;
    if (secs !== null && Number.isFinite(secs)) {
      return secs * 1000;
    }
  }
  return null;
}
