import { DateTime, IANAZone } from 'luxon';

export const DEFAULT_TIMEZONE = 'Asia/Shanghai';

/** True for a usable IANA zone name (e.g. Asia/Shanghai, America/New_York). */
export function isValidTimeZone(value: string): boolean {
  return Boolean(value) && IANAZone.isValidZone(value);
}

/** `2026年12月25日 20:00` rendered in the activity timezone. */
export function formatLongDateTime(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return '';
  const dt = DateTime.fromISO(iso, { zone: 'utc' }).setZone(safeZone(timeZone));
  if (!dt.isValid) return '';
  return dt.toFormat('yyyy年M月d日 HH:mm');
}

/** `12月25日 20:00` — compact form for table cells, logs and saved-at captions. */
export function formatShortDateTime(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return '';
  const dt = DateTime.fromISO(iso, { zone: 'utc' }).setZone(safeZone(timeZone));
  if (!dt.isValid) return '';
  return dt.toFormat('M月d日 HH:mm');
}

/** `17:30:05` — clock time in the activity timezone (admin's calibrated clock). */
export function formatTimeWithSeconds(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return '';
  const dt = DateTime.fromISO(iso, { zone: 'utc' }).setZone(safeZone(timeZone));
  if (!dt.isValid) return '';
  return dt.toFormat('HH:mm:ss');
}

/** `2026年12月21日 18:30:05` rendered from a server-calibrated epoch millisecond value. */
export function formatDateTimeWithSeconds(ms: number, timeZone: string): string {
  if (!Number.isFinite(ms)) return '';
  const dt = DateTime.fromMillis(ms, { zone: 'utc' }).setZone(safeZone(timeZone));
  if (!dt.isValid) return '';
  return dt.toFormat('yyyy年M月d日 HH:mm:ss');
}

/** `2026.12.21` — editorial date stamp. */
export function formatDateStamp(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return '';
  const dt = DateTime.fromISO(iso, { zone: 'utc' }).setZone(safeZone(timeZone));
  if (!dt.isValid) return '';
  return dt.toFormat('yyyy.MM.dd');
}

/**
 * Convert a UTC ISO instant into the `datetime-local` value shown/edited in the
 * admin desk, interpreted in the ACTIVITY timezone (never the browser's zone).
 */
export function toDeadlineInput(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return '';
  const dt = DateTime.fromISO(iso, { zone: 'utc' }).setZone(safeZone(timeZone));
  if (!dt.isValid) return '';
  return dt.toFormat("yyyy-MM-dd'T'HH:mm");
}

/**
 * Interpret a `datetime-local` string in the ACTIVITY timezone and return a UTC
 * ISO string ready for `PUT /api/admin/deadline`. Returns null when invalid.
 */
export function deadlineInputToUtcIso(local: string, timeZone: string): string | null {
  if (!local || !local.trim()) return null;
  const dt = DateTime.fromISO(local, { zone: safeZone(timeZone) });
  if (!dt.isValid) return null;
  return dt.toUTC().toISO();
}

/** Human label for the timezone field: Chinese name for Beijing, IANA otherwise. */
export function timezoneLabel(timeZone: string): string {
  return timeZone === 'Asia/Shanghai' ? '北京时间（UTC+8）' : timeZone;
}

/** Greeting based on the calibrated server time in the activity timezone. */
export function greetingFor(serverTime: string | null | undefined, timeZone: string): string {
  const dt = serverTime ? DateTime.fromISO(serverTime, { zone: 'utc' }).setZone(safeZone(timeZone)) : null;
  const hour = dt && dt.isValid ? dt.hour : new Date().getHours();
  if (hour >= 5 && hour < 11) return '早上好';
  if (hour >= 11 && hour < 13) return '中午好';
  if (hour >= 13 && hour < 18) return '下午好';
  if (hour >= 18) return '晚上好';
  return '夜深了';
}

function safeZone(timeZone: string | null | undefined): string {
  return timeZone && isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
}
