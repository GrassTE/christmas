/** Minimum eligible participants for a full shuffle with no self-gifts and no mutual pairs. */
export const MIN_PARTICIPANTS = 3;

export const USER_SESSION_COOKIE = 'gift_user_session';
export const ADMIN_SESSION_COOKIE = 'gift_admin_session';

export const USER_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const SESSION_COOKIE_MAX_AGE_MS = USER_SESSION_TTL_MS;

export const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;

export const CSRF_HEADER_NAME = 'x-requested-with';
export const CSRF_HEADER_VALUE = 'gift-exchange';

export const RESERVED_NICKNAME_KEYS = new Set([
  'admin',
  'administrator',
  'root',
  'system',
  '管理员',
  '系统管理员',
]);
