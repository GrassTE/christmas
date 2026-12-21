import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from 'node:crypto';
import type { ShippingInput } from './validators.js';

// scrypt parameters (OWASP-aligned memory-hard password hashing).
const SCRYPT_N = 32_768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

function deriveScrypt(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      SCRYPT_KEYLEN,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAXMEM },
      (error, derivedKey) => {
        if (error) reject(error);
        else resolve(derivedKey);
      },
    );
  });
}

/** Format: scrypt$N$r$p$saltBase64url$hashBase64url */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await deriveScrypt(password, salt);
  return [
    'scrypt',
    String(SCRYPT_N),
    String(SCRYPT_R),
    String(SCRYPT_P),
    salt.toString('base64url'),
    hash.toString('base64url'),
  ].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  // Only accept our current parameter set; prevents a malicious stored hash
  // from forcing huge memory use.
  if (n !== SCRYPT_N || r !== SCRYPT_R || p !== SCRYPT_P) return false;

  let salt: Buffer;
  let expected: Buffer;
  try {
    salt = Buffer.from(parts[4], 'base64url');
    expected = Buffer.from(parts[5], 'base64url');
  } catch {
    return false;
  }
  if (salt.length !== 16 || expected.length !== SCRYPT_KEYLEN) return false;

  try {
    const actual = await deriveScrypt(password, salt);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** Burns comparable CPU when the account does not exist (mitigates timing enumeration). */
export async function fakeVerifyPassword(password: string): Promise<void> {
  try {
    await deriveScrypt(password, Buffer.alloc(16, 0x5a));
  } catch {
    // Ignore; the caller always returns a generic credential error.
  }
}

export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Constant-time comparison for short secrets/config credentials. */
export function safeEqualText(a: string, b: string): boolean {
  const left = createHash('sha256').update(a, 'utf8').digest();
  const right = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(left, right);
}

export interface EncryptedShipping {
  recipientNameEnc: string;
  recipientPhoneEnc: string;
  shippingAddressEnc: string;
}

const SHIPPING_FIELDS = ['recipientName', 'recipientPhone', 'shippingAddress'] as const;
type ShippingField = (typeof SHIPPING_FIELDS)[number];

function shippingAad(userId: number, field: ShippingField): Buffer {
  return Buffer.from(`gift-exchange:shipping:v1:${userId}:${field}`, 'utf8');
}

/**
 * AES-256-GCM envelope for the three recipient PII fields. Each field has a
 * random 96-bit IV and an AAD binding it to its owner and field name, so rows
 * or columns cannot be swapped without breaking authentication.
 */
export class ShippingCipher {
  private readonly key: Buffer;

  constructor(base64Key: string) {
    const key = Buffer.from(base64Key, 'base64');
    if (key.length !== 32) throw new Error('encryptionKey must decode to exactly 32 bytes.');
    this.key = key;
  }

  private encryptField(userId: number, field: ShippingField, plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv, { authTagLength: 16 });
    cipher.setAAD(shippingAad(userId, field));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return ['v1', iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join(
      '.',
    );
  }

  private decryptField(userId: number, field: ShippingField, payload: string): string {
    const parts = payload.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1') {
      throw new Error(`Unsupported encrypted shipping format for field ${field}.`);
    }
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const ciphertext = Buffer.from(parts[3], 'base64url');
    if (iv.length !== 12 || tag.length !== 16) {
      throw new Error(`Malformed encrypted shipping field ${field}.`);
    }
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv, { authTagLength: 16 });
    decipher.setAAD(shippingAad(userId, field));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }

  encryptShipping(userId: number, input: ShippingInput): EncryptedShipping {
    return {
      recipientNameEnc: this.encryptField(userId, 'recipientName', input.recipientName),
      recipientPhoneEnc: this.encryptField(userId, 'recipientPhone', input.recipientPhone),
      shippingAddressEnc: this.encryptField(userId, 'shippingAddress', input.shippingAddress),
    };
  }

  decryptShipping(userId: number, encrypted: EncryptedShipping): ShippingInput {
    return {
      recipientName: this.decryptField(userId, 'recipientName', encrypted.recipientNameEnc),
      recipientPhone: this.decryptField(userId, 'recipientPhone', encrypted.recipientPhoneEnc),
      shippingAddress: this.decryptField(userId, 'shippingAddress', encrypted.shippingAddressEnc),
    };
  }
}
