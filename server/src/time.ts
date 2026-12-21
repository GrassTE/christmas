import { DateTime } from 'luxon';

export function toIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function formatInZone(
  value: Date | string | number,
  timezone: string,
  format = 'yyyy-MM-dd HH:mm',
): string {
  let dt: DateTime;
  if (value instanceof Date) dt = DateTime.fromJSDate(value, { zone: 'utc' });
  else if (typeof value === 'number') dt = DateTime.fromMillis(value, { zone: 'utc' });
  else dt = DateTime.fromISO(value, { zone: 'utc' });
  return dt.setZone(timezone).toFormat(format);
}

export function millisToIso(value: number): string {
  return new Date(value).toISOString();
}
