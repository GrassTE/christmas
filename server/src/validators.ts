import { DateTime } from 'luxon';
import type { AppConfig } from './config.js';
import { RESERVED_NICKNAME_KEYS } from './constants.js';
import { AppError, validationError } from './errors.js';

const NICKNAME_ALLOWED = /^[\p{L}\p{N} _·.\-]+$/u;
const ISO_WITH_ZONE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

function charLength(value: string): number {
  return Array.from(value).length;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function normalizeDisplayNickname(raw: string): string {
  return raw.trim().replace(/\s+/gu, ' ');
}

/** Canonical lookup/uniqueness key for a nickname. */
export function nicknameKey(nickname: string): string {
  return normalizeDisplayNickname(nickname).normalize('NFKC').toLowerCase();
}

export interface RegistrationInput {
  nickname: string;
  nicknameKey: string;
  password: string;
}

export function validateRegistrationInput(body: unknown, config: AppConfig): RegistrationInput {
  const input = asRecord(body);
  const fields: Record<string, string> = {};

  let nickname = '';
  let key = '';
  if (typeof input.nickname !== 'string' || input.nickname.trim() === '') {
    fields.nickname = '请填写昵称。';
  } else {
    nickname = normalizeDisplayNickname(input.nickname);
    const length = charLength(nickname);
    if (length < 2 || length > 20) {
      fields.nickname = '昵称需为 2–20 个字符。';
    } else if (!NICKNAME_ALLOWED.test(nickname)) {
      fields.nickname = '昵称只能包含中文、字母、数字、空格及 _ - · . 这些符号。';
    } else {
      key = nicknameKey(nickname);
      if (key.length > 120) {
        fields.nickname = '昵称过长，请换一个。';
      } else if (
        RESERVED_NICKNAME_KEYS.has(key) ||
        key === nicknameKey(config.admin.username)
      ) {
        fields.nickname = '该昵称不可用，请换一个。';
      }
    }
  }

  let password = '';
  if (typeof input.password !== 'string') {
    fields.password = '请填写密码。';
  } else {
    password = input.password;
    const length = charLength(password);
    if (length < 8 || length > 72) {
      fields.password = '密码需为 8–72 个字符。';
    }
  }

  if (Object.keys(fields).length > 0) throw validationError(fields);
  return { nickname, nicknameKey: key, password };
}

export interface LoginInput {
  nickname: string;
  nicknameKey: string;
  password: string;
}

export function validateLoginInput(body: unknown): LoginInput {
  const input = asRecord(body);
  const fields: Record<string, string> = {};
  const nicknameRaw = typeof input.nickname === 'string' ? input.nickname : '';
  const nickname = normalizeDisplayNickname(nicknameRaw);
  if (!nickname) fields.nickname = '请填写昵称。';
  if (typeof input.password !== 'string' || input.password.length === 0) {
    fields.password = '请填写密码。';
  } else if (input.password.length > 200) {
    fields.password = '昵称或密码不正确。';
  }
  if (nicknameRaw.length > 120) fields.nickname = '昵称或密码不正确。';
  if (Object.keys(fields).length > 0) throw validationError(fields);
  return { nickname, nicknameKey: nicknameKey(nickname), password: input.password as string };
}

export interface ShippingInput {
  recipientName: string;
  recipientPhone: string;
  shippingAddress: string;
}

export function validateShippingInput(body: unknown): ShippingInput {
  const input = asRecord(body);
  const fields: Record<string, string> = {};

  const nameRaw = typeof input.recipientName === 'string' ? input.recipientName : '';
  const recipientName = nameRaw.trim().replace(/\s+/gu, ' ');
  const nameLength = charLength(recipientName);
  if (
    nameLength < 1 ||
    nameLength > 40 ||
    /[\u0000-\u001f\u007f]/.test(recipientName)
  ) {
    fields.recipientName = '请填写 1–40 个字符的收件人姓名。';
  }

  const phoneRaw = typeof input.recipientPhone === 'string' ? input.recipientPhone : '';
  const recipientPhone = phoneRaw.trim().replace(/[ \t]+/g, ' ');
  const phoneDigits = (recipientPhone.match(/\d/g) ?? []).length;
  const phoneChars = charLength(recipientPhone);
  if (
    phoneChars < 7 ||
    phoneChars > 24 ||
    phoneDigits < 7 ||
    phoneDigits > 15 ||
    !/^\+?[0-9()\- ]+$/.test(recipientPhone)
  ) {
    fields.recipientPhone = '请填写有效的收件手机号（7–15 位数字，可含 + - 空格 括号）。';
  }

  const addressRaw = typeof input.shippingAddress === 'string' ? input.shippingAddress : '';
  const shippingAddress = addressRaw
    .replace(/\r\n?/g, '\n')
    .trim()
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  const addressLength = charLength(shippingAddress);
  if (
    addressLength < 5 ||
    addressLength > 200 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(shippingAddress)
  ) {
    fields.shippingAddress = '请填写 5–200 个字符的收件地址。';
  }

  if (Object.keys(fields).length > 0) throw validationError(fields);
  return { recipientName, recipientPhone, shippingAddress };
}

export function parseDeadlineAt(raw: unknown): number {
  if (typeof raw !== 'string') {
    throw new AppError(400, 'INVALID_DEADLINE', '截止时间格式不正确，请重新选择。');
  }
  const value = raw.trim();
  if (!ISO_WITH_ZONE.test(value)) {
    throw new AppError(400, 'INVALID_DEADLINE', '截止时间格式不正确，请重新选择。');
  }
  const dt = DateTime.fromISO(value, { setZone: true });
  if (!dt.isValid) {
    throw new AppError(400, 'INVALID_DEADLINE', '截止时间格式不正确，请重新选择。');
  }
  return dt.toUTC().toMillis();
}

export function validateAdminLoginInput(body: unknown): { username: string; password: string } {
  const input = asRecord(body);
  const fields: Record<string, string> = {};
  const username = typeof input.username === 'string' ? input.username.trim() : '';
  const password = typeof input.password === 'string' ? input.password : '';
  if (!username) fields.username = '请填写管理员用户名。';
  if (!password) fields.password = '请填写管理员密码。';
  if (Object.keys(fields).length > 0) throw validationError(fields);
  return { username, password };
}
