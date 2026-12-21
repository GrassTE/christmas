/**
 * Client-side mirrors of the server's validation rules (docs/API.md).
 * Messages intentionally match the server's Chinese wording so an inline
 * error reads the same whether it came from the browser or the API.
 */

export type LoginField = 'nickname' | 'password';
export type RegisterField = 'nickname' | 'password' | 'confirmPassword';
export type ShippingField = 'recipientName' | 'recipientPhone' | 'shippingAddress';
export type AdminLoginField = 'username' | 'password';

export type FieldErrors<K extends string> = Partial<Record<K, string>>;

export interface RegisterValues {
  nickname: string;
  password: string;
  confirmPassword: string;
}

export interface ShippingValues {
  recipientName: string;
  recipientPhone: string;
  shippingAddress: string;
}

/** Count Unicode code points the same way the server does. */
export function charLength(value: string): number {
  return Array.from(value).length;
}

/** Trim edges and collapse consecutive whitespace, mirroring the server. */
export function normalizeNickname(raw: string): string {
  return raw.trim().replace(/\s+/gu, ' ');
}

export function normalizeRecipientName(raw: string): string {
  return raw.trim().replace(/\s+/gu, ' ');
}

export function normalizeRecipientPhone(raw: string): string {
  return raw.trim().replace(/[ \t]+/g, ' ');
}

export function normalizeShippingAddress(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .trim()
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
}

export function normalizeShippingValues(values: ShippingValues): ShippingValues {
  return {
    recipientName: normalizeRecipientName(values.recipientName),
    recipientPhone: normalizeRecipientPhone(values.recipientPhone),
    shippingAddress: normalizeShippingAddress(values.shippingAddress),
  };
}

export function addressCharCount(raw: string): number {
  return charLength(normalizeShippingAddress(raw));
}

export function validateLogin(values: { nickname: string; password: string }): FieldErrors<LoginField> {
  const errors: FieldErrors<LoginField> = {};
  if (!normalizeNickname(values.nickname)) errors.nickname = '请填写昵称。';
  if (values.password.length === 0) errors.password = '请填写密码。';
  return errors;
}

const NICKNAME_ALLOWED = /^[\p{L}\p{N} _·.\-]+$/u;

export function validateRegister(values: RegisterValues): FieldErrors<RegisterField> {
  const errors: FieldErrors<RegisterField> = {};
  const nickname = normalizeNickname(values.nickname);
  if (!nickname) {
    errors.nickname = '请填写昵称。';
  } else {
    const length = charLength(nickname);
    if (length < 2 || length > 20) {
      errors.nickname = '昵称需为 2–20 个字符。';
    } else if (!NICKNAME_ALLOWED.test(nickname)) {
      errors.nickname = '昵称只能包含中文、字母、数字、空格及 _ - · . 这些符号。';
    }
  }

  const passwordLength = charLength(values.password);
  if (passwordLength < 8 || passwordLength > 72) {
    errors.password = '密码需为 8–72 个字符。';
  }

  if (values.confirmPassword.length === 0) {
    errors.confirmPassword = '请再次输入密码以确认。';
  } else if (values.confirmPassword !== values.password) {
    errors.confirmPassword = '两次输入的密码不一致，请重新确认。';
  }
  return errors;
}

export function validateAdminLogin(values: { username: string; password: string }): FieldErrors<AdminLoginField> {
  const errors: FieldErrors<AdminLoginField> = {};
  if (!values.username.trim()) errors.username = '请填写管理员用户名。';
  if (!values.password) errors.password = '请填写管理员密码。';
  return errors;
}

export function hasErrors<K extends string>(errors: FieldErrors<K>): boolean {
  return Object.keys(errors).length > 0;
}

export function validateShipping(values: ShippingValues): FieldErrors<ShippingField> {
  const errors: FieldErrors<ShippingField> = {};
  const normalized = normalizeShippingValues(values);

  const nameLength = charLength(normalized.recipientName);
  if (nameLength < 1 || nameLength > 40 || /[\u0000-\u001f\u007f]/.test(normalized.recipientName)) {
    errors.recipientName = '请填写 1–40 个字符的收件人姓名。';
  }

  const phone = normalized.recipientPhone;
  const phoneDigits = (phone.match(/\d/g) ?? []).length;
  const phoneChars = charLength(phone);
  if (
    phoneChars < 7 ||
    phoneChars > 24 ||
    phoneDigits < 7 ||
    phoneDigits > 15 ||
    !/^\+?[0-9()\- ]+$/.test(phone)
  ) {
    errors.recipientPhone = '请填写有效的收件手机号（7–15 位数字，可含 + - 空格 括号）。';
  }

  const address = normalized.shippingAddress;
  const addressLength = charLength(address);
  if (
    addressLength < 5 ||
    addressLength > 200 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(address)
  ) {
    errors.shippingAddress = '请填写 5–200 个字符的收件地址。';
  }
  return errors;
}
