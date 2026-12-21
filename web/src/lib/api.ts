import {
  PayloadError,
  parseAdminAuth,
  parseAdminOverview,
  parseMe,
  parsePublicConfig,
  parseSession,
  parseShippingSave,
  parseTrackingSave,
  parseUserAuth,
} from './normalize';
import type {
  AdminCredentialsPayload,
  AdminInfo,
  AdminOverview,
  CredentialsPayload,
  MeInfo,
  PublicConfig,
  SessionInfo,
  ShippingPayload,
  ShippingSaveResult,
  TrackingPayload,
  TrackingSaveResult,
  UserInfo,
} from './types';

/**
 * The single client for the exchange API.
 *
 * - same-origin cookies travel via `credentials: 'include'` (tokens never
 *   touch JS, localStorage or sessionStorage);
 * - every request (including reads) carries `X-Requested-With: gift-exchange`;
 * - uniform, typed ApiError with status/code/message/fields/details;
 * - 204 responses resolve to undefined, JSON is parsed defensively;
 * - network failures and aborts are distinguished so polling can ignore
 *   cancelled requests while the UI can show a friendly Chinese message.
 */

export const CSRF_HEADER = 'X-Requested-With';
export const CSRF_VALUE = 'gift-exchange';

export interface ApiErrorInit {
  status: number;
  code: string;
  message: string;
  fields?: Record<string, string>;
  details?: Record<string, unknown>;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields?: Record<string, string>;
  readonly details?: Record<string, unknown>;

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    if (init.fields) this.fields = init.fields;
    if (init.details) this.details = init.details;
  }

  get isNetworkError(): boolean {
    return this.code === 'NETWORK_ERROR' && this.status === 0;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}

/** 401 from either cookie realm — callers decide which session to clear. */
export function isUnauthorizedError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export function getErrorMessage(error: unknown, fallback = '出了点小状况，请稍后再试。'): string {
  if (error instanceof ApiError) return error.message || fallback;
  return fallback;
}

export function getErrorFields(error: unknown): Record<string, string> {
  if (error instanceof ApiError && error.fields) return error.fields;
  return {};
}

const FALLBACK_BY_STATUS: Record<number, string> = {
  400: '请检查填写内容。',
  401: '登录状态已失效，请重新登录。',
  403: '请求校验失败，请刷新页面后重试。',
  404: '没有找到这封信。',
  409: '当前状态已发生变化，请刷新后再试。',
  429: '操作有点频繁，请稍等片刻再试。',
  500: '服务器出了点问题，请稍后重试。',
  503: '服务暂时不可用，请稍后重试。',
};

function fallbackForStatus(status: number): string {
  return FALLBACK_BY_STATUS[status] ?? '请求没有成功，请稍后再试。';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeFields(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const fields: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw === 'string') fields[key] = raw;
    else if (typeof raw === 'number' || typeof raw === 'boolean') fields[key] = String(raw);
  }
  return Object.keys(fields).length > 0 ? fields : undefined;
}

function networkError(): ApiError {
  return new ApiError({
    status: 0,
    code: 'NETWORK_ERROR',
    message: '网络连接不太顺利，请检查网络后再试一次。',
  });
}

function invalidResponseError(message?: string): ApiError {
  return new ApiError({
    status: 502,
    code: 'INVALID_RESPONSE',
    message: message ?? '服务返回了无法识别的数据，请稍后再试。',
  });
}

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface RequestOptions {
  method?: HttpMethod;
  body?: unknown;
  signal?: AbortSignal;
}

async function request(path: string, options: RequestOptions = {}): Promise<unknown> {
  const method: HttpMethod = options.method ?? 'GET';
  const headers: Record<string, string> = {
    Accept: 'application/json',
    [CSRF_HEADER]: CSRF_VALUE,
  };
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body,
      credentials: 'include',
      cache: 'no-store',
      signal: options.signal,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw networkError();
  }

  let rawText = '';
  try {
    rawText = await response.text();
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw networkError();
  }

  if (response.status === 204) return null;

  let payload: unknown = undefined;
  if (rawText.trim() !== '') {
    try {
      payload = JSON.parse(rawText);
    } catch {
      payload = undefined;
    }
  }

  if (!response.ok) {
    const envelope = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
    const code = typeof envelope?.code === 'string' ? envelope.code : `HTTP_${response.status}`;
    const serverMessage = typeof envelope?.message === 'string' ? envelope.message.trim() : '';
    const message = serverMessage || fallbackForStatus(response.status);
    const fields = normalizeFields(envelope?.fields);
    const details = isRecord(envelope?.details) ? envelope.details : undefined;
    throw new ApiError({ status: response.status, code, message, fields, details });
  }

  if (payload === undefined) throw invalidResponseError();
  return payload;
}

function parseOrThrow<T>(parser: (raw: unknown) => T, raw: unknown): T {
  try {
    return parser(raw);
  } catch (error) {
    if (error instanceof PayloadError) throw invalidResponseError(error.message);
    throw error;
  }
}

export const api = {
  getPublicConfig(signal?: AbortSignal): Promise<PublicConfig> {
    return request('/api/public/config', { signal }).then((raw) => parseOrThrow(parsePublicConfig, raw));
  },

  getSession(signal?: AbortSignal): Promise<SessionInfo> {
    return request('/api/auth/session', { signal }).then((raw) => parseOrThrow(parseSession, raw));
  },

  register(payload: CredentialsPayload): Promise<UserInfo> {
    return request('/api/auth/register', { method: 'POST', body: payload }).then((raw) =>
      parseOrThrow(parseUserAuth, raw),
    );
  },

  login(payload: CredentialsPayload): Promise<UserInfo> {
    return request('/api/auth/login', { method: 'POST', body: payload }).then((raw) =>
      parseOrThrow(parseUserAuth, raw),
    );
  },

  logout(): Promise<void> {
    return request('/api/auth/logout', { method: 'POST' }).then(() => undefined);
  },

  getMe(signal?: AbortSignal): Promise<MeInfo> {
    return request('/api/me', { signal }).then((raw) => parseOrThrow(parseMe, raw));
  },

  saveShipping(payload: ShippingPayload): Promise<ShippingSaveResult> {
    return request('/api/me/shipping', { method: 'PUT', body: payload }).then((raw) =>
      parseOrThrow(parseShippingSave, raw),
    );
  },

  saveTracking(payload: TrackingPayload): Promise<TrackingSaveResult> {
    return request('/api/me/tracking', { method: 'PUT', body: payload }).then((raw) =>
      parseOrThrow(parseTrackingSave, raw),
    );
  },

  refreshTracking(): Promise<TrackingSaveResult> {
    return request('/api/me/tracking/refresh', { method: 'POST' }).then((raw) =>
      parseOrThrow(parseTrackingSave, raw),
    );
  },

  adminLogin(payload: AdminCredentialsPayload): Promise<AdminInfo> {
    return request('/api/admin/auth/login', { method: 'POST', body: payload }).then((raw) =>
      parseOrThrow(parseAdminAuth, raw),
    );
  },

  adminLogout(): Promise<void> {
    return request('/api/admin/auth/logout', { method: 'POST' }).then(() => undefined);
  },

  getAdminOverview(signal?: AbortSignal): Promise<AdminOverview> {
    return request('/api/admin/overview', { signal }).then((raw) => parseOrThrow(parseAdminOverview, raw));
  },

  updateDeadline(deadlineAt: string): Promise<AdminOverview> {
    return request('/api/admin/deadline', { method: 'PUT', body: { deadlineAt } }).then((raw) =>
      parseOrThrow(parseAdminOverview, raw),
    );
  },

  restartCountdown(durationMinutes: number): Promise<AdminOverview> {
    return request('/api/admin/countdown/restart', {
      method: 'POST',
      body: { durationMinutes },
    }).then((raw) => parseOrThrow(parseAdminOverview, raw));
  },

  drawNow(): Promise<AdminOverview> {
    return request('/api/admin/draw', { method: 'POST' }).then((raw) => parseOrThrow(parseAdminOverview, raw));
  },
};
