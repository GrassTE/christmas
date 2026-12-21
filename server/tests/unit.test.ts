import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfig, type AppConfig } from '../src/config.js';
import {
  fakeVerifyPassword,
  hashPassword,
  safeEqualText,
  ShippingCipher,
  verifyPassword,
} from '../src/crypto.js';
import { AppError } from '../src/errors.js';
import { splitSqlStatements } from '../src/migrate.js';
import { FixedWindowRateLimiter } from '../src/rateLimit.js';
import { generateFullShuffle, isValidFullShuffle } from '../src/shuffle.js';
import { formatInZone } from '../src/time.js';
import {
  nicknameKey,
  parseDeadlineAt,
  validateRegistrationInput,
  validateShippingInput,
} from '../src/validators.js';

const testConfig: AppConfig = {
  timezone: 'Asia/Shanghai',
  initialDeadlineAt: null,
  database: {
    host: '127.0.0.1',
    port: 3306,
    name: 'gift_exchange',
    user: 'gift_exchange',
    password: 'DbPass#12345',
    ssl: false,
    sslRejectUnauthorized: true,
    connectionLimit: 10,
  },
  admin: { username: 'sys-admin', password: 'AdminPass#12345' },
  encryptionKey: randomBytes(32).toString('base64'),
};

test('external MySQL settings are loaded and validated from the config file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gift-config-'));
  const key = randomBytes(32).toString('base64');
  const base = {
    timezone: 'Asia/Shanghai',
    initialDeadlineAt: null,
    database: {
      host: 'mysql.example.com',
      port: 3307,
      name: 'gift_exchange',
      user: 'gift_app',
      password: 'external-db-password',
      ssl: true,
      sslRejectUnauthorized: false,
      connectionLimit: 7,
    },
    admin: { username: 'admin', password: 'AdminPass#12345' },
    encryptionKey: key,
  };
  try {
    const validPath = path.join(dir, 'valid.json');
    writeFileSync(validPath, JSON.stringify(base), 'utf8');
    const loaded = loadConfig(validPath);
    assert.deepEqual(loaded.database, base.database);
    assert.equal(loaded.admin.username, 'admin');
    // UTF-8 BOM written by some Windows editors should not break the config.
    const bomPath = path.join(dir, 'bom.json');
    writeFileSync(bomPath, '\uFEFF' + JSON.stringify(base), 'utf8');
    assert.equal(loadConfig(bomPath).database.host, 'mysql.example.com');

    // Defaults for optional database fields.
    const minimalPath = path.join(dir, 'minimal.json');
    writeFileSync(
      minimalPath,
      JSON.stringify({
        ...base,
        database: {
          host: 'db.internal',
          port: 3306,
          name: 'gift_exchange',
          user: 'app',
          password: 'pw',
        },
      }),
      'utf8',
    );
    const minimal = loadConfig(minimalPath);
    assert.equal(minimal.database.ssl, false);
    assert.equal(minimal.database.sslRejectUnauthorized, true);
    assert.equal(minimal.database.connectionLimit, 10);

    const invalidCases: Array<[string, Record<string, unknown>]> = [
      ['missing database', { ...base, database: undefined }],
      ['empty host', { ...base, database: { ...base.database, host: '  ' } }],
      ['bad host whitespace', { ...base, database: { ...base.database, host: 'bad host' } }],
      ['bad port', { ...base, database: { ...base.database, port: 70000 } }],
      ['string port', { ...base, database: { ...base.database, port: '3306' } }],
      ['bad database name', { ...base, database: { ...base.database, name: 'bad/name' } }],
      ['bad ssl', { ...base, database: { ...base.database, ssl: 'yes' } }],
      ['bad ssl verifier', { ...base, database: { ...base.database, sslRejectUnauthorized: 'no' } }],
      ['bad connectionLimit', { ...base, database: { ...base.database, connectionLimit: 0 } }],
    ];
    for (const [label, payload] of invalidCases) {
      const file = path.join(dir, 'invalid.json');
      writeFileSync(file, JSON.stringify(payload), 'utf8');
      assert.throws(() => loadConfig(file), /配置错误/, `expected ${label} to be rejected`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Full shuffle algorithm
// ---------------------------------------------------------------------------

test('shuffle validation rejects self-gifts, mutual pairs and non-permutations', () => {
  assert.equal(isValidFullShuffle([]), false);
  assert.equal(isValidFullShuffle([1, 0]), false);
  assert.equal(isValidFullShuffle([0, 1, 2]), false);
  assert.equal(isValidFullShuffle([1, 2, 0]), true);
  assert.equal(isValidFullShuffle([2, 0, 1]), true);
  assert.equal(isValidFullShuffle([1, 0, 2]), false); // mutual 0<->1 + self
  assert.equal(isValidFullShuffle([1, 2, 1]), false); // duplicate recipient
  assert.equal(isValidFullShuffle([1, 2, 3, 0]), true); // 4-cycle
  assert.equal(isValidFullShuffle([1, 0, 3, 2]), false); // two mutual pairs
  assert.equal(isValidFullShuffle([1, 2, 0, 3]), false); // self
});

test('generator refuses impossible participant counts (fewer than 3)', () => {
  for (const n of [-1, 0, 1, 2, 2.5]) {
    assert.throws(() => generateFullShuffle(n));
  }
});

test('generator produces valid full shuffles for 3..40 participants', () => {
  for (let n = 3; n <= 40; n += 1) {
    for (let trial = 0; trial < 15; trial += 1) {
      const perm = generateFullShuffle(n);
      assert.equal(perm.length, n);
      assert.equal(isValidFullShuffle(perm), true, `invalid shuffle for n=${n}: ${perm.join(',')}`);
    }
  }
});

test('generator with n=3 samples both valid 3-cycles (uniform support)', () => {
  const counts = new Map<string, number>();
  for (let i = 0; i < 600; i += 1) {
    const key = generateFullShuffle(3).join('');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  assert.deepEqual([...counts.keys()].sort(), ['120', '201']);
  // Both outcomes should be comfortably present; no assertion on exact fairness
  // beyond statistical reasonableness.
  for (const count of counts.values()) assert.ok(count > 150 && count < 450);
});

test('generator with n=4 reaches exactly the six valid 4-cycles', () => {
  const observed = new Set<string>();
  for (let i = 0; i < 3000; i += 1) {
    const perm = generateFullShuffle(4);
    assert.equal(isValidFullShuffle(perm), true);
    observed.add(perm.join(''));
  }
  assert.equal(observed.size, 6);
  for (const key of observed) assert.equal(isValidFullShuffle([...key].map(Number)), true);
});

// ---------------------------------------------------------------------------
// Validation & normalization
// ---------------------------------------------------------------------------

test('nickname normalization and canonical key prevent lookalike duplicates', () => {
  assert.equal(nicknameKey('  小   满  '), '小 满');
  assert.equal(nicknameKey('Ｍｉａ'), 'mia');
  assert.equal(nicknameKey('Mia'), 'mia');

  const input = validateRegistrationInput({ nickname: '  小   满  ', password: 'Abcd1234' }, testConfig);
  assert.equal(input.nickname, '小 满');
  assert.equal(input.nicknameKey, '小 满');
  assert.equal(input.password, 'Abcd1234');

  const spaced = validateRegistrationInput({ nickname: '  Mia  ', password: 'Abcd1234' }, testConfig);
  assert.equal(spaced.nickname, 'Mia');
  assert.equal(spaced.nicknameKey, 'mia');
});

test('registration validation reports field-level Chinese errors', () => {
  const check = (body: Record<string, unknown>, field: string) => {
    assert.throws(
      () => validateRegistrationInput(body, testConfig),
      (error: unknown) =>
        error instanceof AppError &&
        error.code === 'VALIDATION_ERROR' &&
        Boolean(error.fields?.[field]),
    );
  };
  check({ nickname: '小', password: 'Abcd1234' }, 'nickname');
  check({ nickname: 'a'.repeat(21), password: 'Abcd1234' }, 'nickname');
  check({ nickname: '小满😀', password: 'Abcd1234' }, 'nickname');
  check({ nickname: 'admin', password: 'Abcd1234' }, 'nickname');
  check({ nickname: 'Sys-Admin', password: 'Abcd1234' }, 'nickname'); // config admin
  check({ nickname: '小满', password: 'short' }, 'password');
  check({ nickname: '小满', password: 'x'.repeat(73) }, 'password');
  check({}, 'nickname');
});

test('passwords are never trimmed and the 8-character minimum is literal', () => {
  assert.throws(
    () => validateRegistrationInput({ nickname: '小满', password: '  pass ' }, testConfig),
    (error: unknown) => error instanceof AppError && Boolean(error.fields?.password),
  );
  const accepted = validateRegistrationInput({ nickname: '小满', password: '  pass  ' }, testConfig);
  assert.equal(accepted.password, '  pass  ');
});

test('shipping validation normalizes names, phone and multi-line addresses', () => {
  const result = validateShippingInput({
    recipientName: '  林   小满  ',
    recipientPhone: '  +86 138-0013-8000  ',
    shippingAddress: '  上海市 徐汇区\n\n\n\n漕溪北路   1 号  ',
  });
  assert.equal(result.recipientName, '林 小满');
  assert.equal(result.recipientPhone, '+86 138-0013-8000');
  assert.equal(result.shippingAddress, '上海市 徐汇区\n\n漕溪北路 1 号');

  const badPhone = (phone: string) =>
    assert.throws(
      () => validateShippingInput({ recipientName: '小满', recipientPhone: phone, shippingAddress: '上海市徐汇区漕溪北路1号' }),
      (error: unknown) => error instanceof AppError && Boolean(error.fields?.recipientPhone),
    );
  badPhone('123456'); // too few digits
  badPhone('1234567890123456'); // too many digits
  badPhone('13800138000abc'); // invalid characters
  badPhone('++13800138000');

  assert.throws(
    () => validateShippingInput({ recipientName: '小满', recipientPhone: '13800138000', shippingAddress: '短短' }),
    (error: unknown) => error instanceof AppError && Boolean(error.fields?.shippingAddress),
  );
  assert.throws(
    () => validateShippingInput({ recipientName: '', recipientPhone: '13800138000', shippingAddress: '上海市徐汇区漕溪北路1号' }),
    (error: unknown) => error instanceof AppError && Boolean(error.fields?.recipientName),
  );
  assert.throws(
    () => validateShippingInput({ recipientName: 'a'.repeat(41), recipientPhone: '13800138000', shippingAddress: '上海市徐汇区漕溪北路1号' }),
    (error: unknown) => error instanceof AppError && Boolean(error.fields?.recipientName),
  );
});

test('deadline parser requires an explicit offset and converts to UTC', () => {
  assert.equal(parseDeadlineAt('2026-12-25T20:00:00+08:00'), Date.UTC(2026, 11, 25, 12, 0, 0));
  assert.equal(parseDeadlineAt('2026-12-25T12:00:00.000Z'), Date.UTC(2026, 11, 25, 12, 0, 0));
  for (const bad of ['2026-12-25T20:00', '2026-12-25', 'not-a-date', 123, null]) {
    assert.throws(
      () => parseDeadlineAt(bad),
      (error: unknown) => error instanceof AppError && error.code === 'INVALID_DEADLINE',
    );
  }
  // Timezone helper sanity: UTC 12:00 is 20:00 in Shanghai.
  assert.equal(formatInZone('2026-12-25T12:00:00.000Z', 'Asia/Shanghai', 'yyyy-MM-dd HH:mm'), '2026-12-25 20:00');
});

// ---------------------------------------------------------------------------
// Password hashing & field encryption
// ---------------------------------------------------------------------------

test('scrypt password hashes verify correctly and are salted', async () => {
  const hash1 = await hashPassword('TestPass#2026');
  const hash2 = await hashPassword('TestPass#2026');
  assert.notEqual(hash1, hash2);
  assert.match(hash1, /^scrypt\$32768\$8\$1\$/);
  assert.equal(hash1.includes('TestPass#2026'), false);
  assert.equal(await verifyPassword('TestPass#2026', hash1), true);
  assert.equal(await verifyPassword('TestPass#2027', hash1), false);
  assert.equal(await verifyPassword('TestPass#2026', hash2), true);
  assert.equal(await verifyPassword('TestPass#2026', 'garbage'), false);
  assert.equal(await verifyPassword('TestPass#2026', hash1.replace('$32768$', '$16384$')), false);
  await fakeVerifyPassword('does-not-exist');
});

test('AES-256-GCM shipping encryption hides PII, uses random IVs and binds AAD', () => {
  const cipher = new ShippingCipher(randomBytes(32).toString('base64'));
  const otherCipher = new ShippingCipher(randomBytes(32).toString('base64'));
  const info = {
    recipientName: '林小满',
    recipientPhone: '13800138000',
    shippingAddress: '上海市徐汇区漕溪北路 1 号 3 楼',
  };

  const enc1 = cipher.encryptShipping(42, info);
  const enc2 = cipher.encryptShipping(42, info);
  assert.notEqual(enc1.recipientNameEnc, enc2.recipientNameEnc); // fresh IV each call
  assert.notEqual(enc1.shippingAddressEnc, enc2.shippingAddressEnc);
  const joined = JSON.stringify(enc1);
  for (const value of Object.values(info)) assert.equal(joined.includes(value), false);
  for (const value of [enc1.recipientNameEnc, enc1.recipientPhoneEnc, enc1.shippingAddressEnc]) {
    assert.match(value, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  }
  assert.deepEqual(cipher.decryptShipping(42, enc1), info);
  assert.deepEqual(cipher.decryptShipping(42, enc2), info);

  // AAD binds ciphertext to its owner id and field position.
  assert.throws(() => cipher.decryptShipping(43, enc1));
  assert.throws(() => otherCipher.decryptShipping(42, enc1));
  assert.throws(() =>
    cipher.decryptShipping(42, {
      recipientNameEnc: enc1.recipientNameEnc,
      recipientPhoneEnc: enc1.recipientNameEnc, // swapped field
      shippingAddressEnc: enc1.shippingAddressEnc,
    }),
  );
  assert.throws(() =>
    cipher.decryptShipping(42, {
      ...enc1,
      shippingAddressEnc: enc1.shippingAddressEnc.slice(0, -3) + 'abc',
    }),
  );
  assert.throws(() => new ShippingCipher(Buffer.alloc(16).toString('base64')));
});

test('constant-time text comparison works for config credentials', () => {
  assert.equal(safeEqualText('gift-admin', 'gift-admin'), true);
  assert.equal(safeEqualText('gift-admin', 'gift-admin '), false);
  assert.equal(safeEqualText('', ''), true);
  assert.equal(safeEqualText('长密码', '长密码'), true);
});

// ---------------------------------------------------------------------------
// Rate limiter, migration splitter, misc
// ---------------------------------------------------------------------------

test('rate limiter blocks over limit, reports retry and resets with window', () => {
  const limiter = new FixedWindowRateLimiter({ windowMs: 1000, max: 2 });
  assert.deepEqual(limiter.consume('ip:a', 1000), { allowed: true, retryAfterSeconds: 0, remaining: 1 });
  assert.deepEqual(limiter.consume('ip:a', 1100), { allowed: true, retryAfterSeconds: 0, remaining: 0 });
  const blocked = limiter.consume('ip:a', 1500);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 1);
  assert.equal(limiter.consume('ip:b', 1500).allowed, true); // separate bucket
  const reset = limiter.consume('ip:a', 2000);
  assert.equal(reset.allowed, true);
  limiter.prune(3000);
  assert.equal(limiter.consume('ip:b', 3000).allowed, true);
});

test('SQL migration splitter respects comments, quotes and statement boundaries', () => {
  const statements = splitSqlStatements(`
    -- a comment with ; inside
    CREATE TABLE demo (id INT, note VARCHAR(20));
    /* block ; comment */
    INSERT INTO demo VALUES (1, 'semi;colon'), (2, "double;quote");
    # hash comment ;
    INSERT INTO demo VALUES (3, 'it''s; fine');
  `);
  assert.equal(statements.length, 3);
  assert.match(statements[0]!, /^CREATE TABLE demo/);
  assert.match(statements[1]!, /^INSERT INTO demo/);
  assert.match(statements[2]!, /^INSERT INTO demo/);
});
