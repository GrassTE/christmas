import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../src/app.js';
import type { AppConfig, DatabaseConfig, RuntimeEnv } from '../src/config.js';
import { closeDb, createDb } from '../src/db.js';
import { runMigrations } from '../src/migrate.js';
import { runSchedulerTick } from '../src/scheduler.js';

type Agent = ReturnType<typeof request.agent>;

const hasTestDb = Boolean(process.env.TEST_DB_NAME);
const CSRF = { 'X-Requested-With': 'gift-exchange' } as const;

const testDatabase: DatabaseConfig = {
  host: process.env.TEST_DB_HOST ?? '127.0.0.1',
  port: Number(process.env.TEST_DB_PORT ?? '3306'),
  user: process.env.TEST_DB_USER ?? 'gift_test',
  password: process.env.TEST_DB_PASSWORD ?? '',
  name: process.env.TEST_DB_NAME ?? 'gift_exchange_test',
  ssl: process.env.TEST_DB_SSL === 'true',
  sslRejectUnauthorized: process.env.TEST_DB_SSL_REJECT_UNAUTHORIZED !== 'false',
  connectionLimit: 8,
};

const config: AppConfig = {
  timezone: 'Asia/Shanghai',
  initialDeadlineAt: null,
  database: testDatabase,
  admin: { username: 'test-admin', password: 'AdminPass#12345' },
  encryptionKey: randomBytes(32).toString('base64'),
};

const env: RuntimeEnv = {
  host: '127.0.0.1',
  port: 0,
  nodeEnv: 'test',
  staticDir: path.resolve(process.cwd(), '.local', 'no-static-dir'),
  cookieSecure: false,
  trustProxy: false,
  authRateLimitMax: 500,
  adminAuthRateLimitMax: 200,
};

const PASSWORD = 'TestPass#2026';

describe('Gift Exchange API integration', { skip: hasTestDb ? false : 'Set TEST_DB_* to run API integration tests.' }, () => {
  let pool: ReturnType<typeof createDb>;
  let app: ReturnType<typeof createApp>;

  before(async () => {
    pool = createDb(config.database);
    await runMigrations(pool);
  });

  after(async () => {
    await closeDb(pool);
  });

  beforeEach(async () => {
    const connection = await pool.getConnection();
    try {
      await connection.query('SET FOREIGN_KEY_CHECKS = 0');
      for (const table of [
        'assignments',
        'shipping_profiles',
        'sessions',
        'audit_logs',
        'users',
        'exchange_state',
      ]) {
        await connection.query(`TRUNCATE TABLE ${table}`);
      }
      await connection.query('SET FOREIGN_KEY_CHECKS = 1');
      await connection.query(
        `INSERT INTO exchange_state (id, status, deadline_at, drawn_at, created_at, updated_at)
         VALUES (1, 'collecting', NULL, NULL, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
      );
    } finally {
      connection.release();
    }
    app = createApp({ config, env, pool });
  });

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  async function register(nickname: string, password = PASSWORD): Promise<Agent> {
    const agent = request.agent(app);
    const response = await agent
      .post('/api/auth/register')
      .set(CSRF)
      .send({ nickname, password });
    assert.equal(response.status, 201, `register ${nickname}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.user.nickname, nickname);
    return agent;
  }

  async function login(nickname: string, password = PASSWORD): Promise<Agent> {
    const agent = request.agent(app);
    const response = await agent.post('/api/auth/login').set(CSRF).send({ nickname, password });
    assert.equal(response.status, 200, `login ${nickname}: ${JSON.stringify(response.body)}`);
    return agent;
  }

  async function loginAdmin(): Promise<Agent> {
    const agent = request.agent(app);
    const response = await agent
      .post('/api/admin/auth/login')
      .set(CSRF)
      .send({ username: config.admin.username, password: config.admin.password });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return agent;
  }

  interface Shipping {
    recipientName: string;
    recipientPhone: string;
    shippingAddress: string;
  }

  async function submitShipping(agent: Agent, info: Shipping) {
    const response = await agent.put('/api/me/shipping').set(CSRF).send(info);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(
      {
        recipientName: response.body.shipping.recipientName,
        recipientPhone: response.body.shipping.recipientPhone,
        shippingAddress: response.body.shipping.shippingAddress,
      },
      info,
    );
    return response;
  }

  async function setDeadline(admin: Agent, deadlineAt: string) {
    return admin.put('/api/admin/deadline').set(CSRF).send({ deadlineAt });
  }

  async function expireDeadlineNow(): Promise<void> {
    await pool.query(
      "UPDATE exchange_state SET deadline_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 SECOND), updated_at = UTC_TIMESTAMP(3) WHERE id = 1",
    );
  }

  function assertAppError(response: request.Response, status: number, code: string): void {
    assert.equal(response.status, status, JSON.stringify(response.body));
    assert.equal(response.body.error?.code, code, JSON.stringify(response.body));
    assert.equal(typeof response.body.error?.message, 'string');
  }

  function fixtureInformation(count: number): Shipping[] {
    return Array.from({ length: count }, (_, index) => ({
      recipientName: `收件人${String.fromCharCode(0x7532 + index)}`,
      recipientPhone: `13800138${String(index).padStart(3, '0')}`,
      shippingAddress: `上海市徐汇区 example 路 ${100 + index} 号 ${index + 1} 室`,
    }));
  }

  const nicknames = ['小满', '阿澈', '知夏', '晚舟', '青禾', '星野', '南栀'];

  function validatePairs(
    assignments: Array<{ giverNickname: string; recipientNickname: string }>,
    eligibleNicknames: string[],
  ): void {
    assert.equal(assignments.length, eligibleNicknames.length);
    assert.deepEqual(
      [...new Set(assignments.map((pair) => pair.giverNickname))].sort(),
      [...eligibleNicknames].sort(),
    );
    assert.deepEqual(
      [...new Set(assignments.map((pair) => pair.recipientNickname))].sort(),
      [...eligibleNicknames].sort(),
    );
    const byGiver = new Map(assignments.map((pair) => [pair.giverNickname, pair.recipientNickname]));
    for (const [giver, recipient] of byGiver) {
      assert.notEqual(giver, recipient, 'self-gift must not occur');
      const reverse = byGiver.get(recipient);
      if (reverse !== undefined) {
        assert.notEqual(reverse, giver, `mutual pair must not occur: ${giver} <-> ${recipient}`);
      }
    }
  }

  async function drawEligible(admin: Agent): Promise<Array<{ giverNickname: string; recipientNickname: string }>> {
    const before = await admin.get('/api/admin/overview');
    assert.equal(before.status, 200);
    await setDeadline(admin, new Date(Date.now() + 60_000).toISOString());
    await expireDeadlineNow();
    const tick = await runSchedulerTick(pool, config);
    assert.equal(tick, true);
    const overview = await admin.get('/api/admin/overview');
    assert.equal(overview.status, 200);
    assert.equal(overview.body.exchange.status, 'completed');
    return overview.body.assignments;
  }

  // -------------------------------------------------------------------------
  // Public & baseline security
  // -------------------------------------------------------------------------

  it('serves health, public config, security headers and a 404 JSON for unknown APIs', async () => {
    const health = await request(app).get('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.status, 'ok');
    assert.equal(health.body.database, 'up');

    const response = await request(app).get('/api/public/config');
    assert.equal(response.status, 200);
    assert.equal(response.body.timezone, 'Asia/Shanghai');
    assert.equal(response.body.minParticipants, 3);
    assert.equal(response.body.exchange.status, 'collecting');
    assert.equal(response.body.exchange.phase, 'waiting');
    assert.equal(response.body.exchange.deadlineAt, null);
    assert.equal(response.body.exchange.drawnAt, null);
    assert.equal(response.body.exchange.eligibleCount, 0);
    assert.equal(response.body.exchange.registrationOpen, true);
    assert.match(response.headers['cache-control'], /no-store/);
    assert.equal(response.headers['x-powered-by'], undefined);
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    const csp = String(response.headers['content-security-policy']);
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(String(response.headers['referrer-policy']), 'no-referrer');

    const missing = await request(app).get('/api/does-not-exist');
    assertAppError(missing, 404, 'NOT_FOUND');
    assert.match(missing.headers['cache-control'], /no-store/);
  });

  it('rejects state-changing requests without the CSRF header and handles malformed JSON', async () => {
    for (const pathName of ['/api/auth/register', '/api/auth/login', '/api/admin/auth/login']) {
      const response = await request(app).post(pathName).send({});
      assertAppError(response, 403, 'CSRF_REJECTED');
    }
    const malformed = await request(app)
      .post('/api/auth/login')
      .set(CSRF)
      .set('Content-Type', 'application/json')
      .send('{"nickname":');
    assertAppError(malformed, 400, 'INVALID_JSON');
  });

  it('requires authentication for user and admin endpoints', async () => {
    assertAppError(await request(app).get('/api/me'), 401, 'UNAUTHENTICATED');
    assertAppError(await request(app).put('/api/me/shipping').set(CSRF).send({}), 401, 'UNAUTHENTICATED');
    assertAppError(await request(app).get('/api/admin/overview'), 401, 'ADMIN_UNAUTHENTICATED');
    assertAppError(await request(app).post('/api/admin/draw').set(CSRF), 401, 'ADMIN_UNAUTHENTICATED');
    assertAppError(
      await request(app).put('/api/admin/deadline').set(CSRF).send({ deadlineAt: new Date(Date.now() + 60_000).toISOString() }),
      401,
      'ADMIN_UNAUTHENTICATED',
    );
  });

  // -------------------------------------------------------------------------
  // Registration, login, sessions and roles
  // -------------------------------------------------------------------------

  it('registers an account with HttpOnly session cookie, normalizes nickname and blocks duplicates/lookalikes', async () => {
    const agent = request.agent(app);
    const response = await agent
      .post('/api/auth/register')
      .set(CSRF)
      .send({ nickname: '  Mia   Chen  ', password: PASSWORD });
    assert.equal(response.status, 201);
    assert.equal(response.body.user.nickname, 'Mia Chen');
    const cookies = (response.headers['set-cookie'] as unknown as string[]) ?? [];
    assert.ok(cookies.some((cookie) => cookie.startsWith('gift_user_session=')));
    const sessionCookie = cookies.find((cookie) => cookie.startsWith('gift_user_session='))!;
    assert.match(sessionCookie, /HttpOnly/i);
    assert.match(sessionCookie, /SameSite=Lax/i);
    assert.match(sessionCookie, /Path=\//i);

    const session = await agent.get('/api/auth/session');
    assert.equal(session.status, 200);
    assert.deepEqual(session.body, { user: { nickname: 'Mia Chen' }, admin: null });

    const me = await agent.get('/api/me');
    assert.equal(me.status, 200);
    assert.deepEqual(me.body.user, { nickname: 'Mia Chen' });
    assert.equal(me.body.exchange.phase, 'waiting');
    assert.equal(me.body.shipping, null);
    assert.equal(me.body.assignment, null);

    const duplicate = await request.agent(app)
      .post('/api/auth/register')
      .set(CSRF)
      .send({ nickname: 'Ｍｉａ   Chen', password: PASSWORD });
    assertAppError(duplicate, 409, 'NICKNAME_TAKEN');
    assert.ok(duplicate.body.error.fields?.nickname);
  });

  it('validates registration input with field errors and blocks reserved admin-like nicknames', async () => {
    const cases: Array<{ body: Record<string, unknown>; field: string }> = [
      { body: { nickname: '小', password: PASSWORD }, field: 'nickname' },
      { body: { nickname: '小满', password: 'short' }, field: 'password' },
      { body: { nickname: '小满😀', password: PASSWORD }, field: 'nickname' },
      { body: { nickname: 'test-admin', password: PASSWORD }, field: 'nickname' },
      { body: { nickname: 'admin', password: PASSWORD }, field: 'nickname' },
      { body: { nickname: '', password: PASSWORD }, field: 'nickname' },
    ];
    for (const testCase of cases) {
      const response = await request(app).post('/api/auth/register').set(CSRF).send(testCase.body);
      assertAppError(response, 400, 'VALIDATION_ERROR');
      assert.ok(response.body.error.fields?.[testCase.field], JSON.stringify(testCase.body));
    }
  });

  it('supports login, logout, session expiry cleanup and generic credential errors', async () => {
    const created = await register('小满');
    assert.equal((await created.post('/api/auth/logout').set(CSRF)).status, 204);
    assertAppError(await created.get('/api/me'), 401, 'UNAUTHENTICATED');

    const wrong = await request(app)
      .post('/api/auth/login')
      .set(CSRF)
      .send({ nickname: '小满', password: 'WrongPass#2026' });
    assertAppError(wrong, 401, 'INVALID_CREDENTIALS');
    assert.equal(wrong.body.error.message, '昵称或密码不正确。');

    const unknown = await request(app)
      .post('/api/auth/login')
      .set(CSRF)
      .send({ nickname: '不存在的人', password: 'WrongPass#2026' });
    assertAppError(unknown, 401, 'INVALID_CREDENTIALS');
    assert.equal(unknown.body.error.message, wrong.body.error.message);

    const loggedIn = await login('  小满  ');
    const me = await loggedIn.get('/api/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.user.nickname, '小满');

    // Expire the session server-side: the opaque cookie no longer works.
    await pool.query('UPDATE sessions SET expires_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 MINUTE)');
    assertAppError(await loggedIn.get('/api/me'), 401, 'UNAUTHENTICATED');
    assert.equal((await loggedIn.post('/api/auth/logout').set(CSRF)).status, 204);
  });

  it('keeps user and administrator sessions and credentials strictly separate', async () => {
    const userAgent = await register('小满');

    const viaUserLogin = await request(app)
      .post('/api/auth/login')
      .set(CSRF)
      .send({ nickname: config.admin.username, password: config.admin.password });
    assertAppError(viaUserLogin, 401, 'INVALID_CREDENTIALS');

    assertAppError(await userAgent.get('/api/admin/overview'), 401, 'ADMIN_UNAUTHENTICATED');
    assertAppError(await userAgent.post('/api/admin/draw').set(CSRF), 401, 'ADMIN_UNAUTHENTICATED');

    const wrongAdmin = await request(app)
      .post('/api/admin/auth/login')
      .set(CSRF)
      .send({ username: config.admin.username, password: 'WrongAdmin#123' });
    assertAppError(wrongAdmin, 401, 'INVALID_CREDENTIALS');

    const adminAgent = request.agent(app);
    const adminLogin = await adminAgent
      .post('/api/admin/auth/login')
      .set(CSRF)
      .send({ username: config.admin.username, password: config.admin.password });
    assert.equal(adminLogin.status, 200);
    assert.deepEqual(adminLogin.body, { admin: { username: config.admin.username } });

    const adminCookie = ((adminLogin.headers['set-cookie'] as unknown as string[]) ?? []).find((cookie) =>
      cookie.startsWith('gift_admin_session='),
    );
    assert.ok(adminCookie);
    assert.match(adminCookie!, /HttpOnly/i);

    const adminSession = await adminAgent.get('/api/auth/session');
    assert.deepEqual(adminSession.body, { user: null, admin: { username: config.admin.username } });

    // Admin session does not open user endpoints; user session does not open admin endpoints.
    assertAppError(await adminAgent.get('/api/me'), 401, 'UNAUTHENTICATED');
    assert.equal((await adminAgent.get('/api/admin/overview')).status, 200);
    assert.equal((await userAgent.get('/api/me')).status, 200);

    assert.equal((await adminAgent.post('/api/admin/auth/logout').set(CSRF)).status, 204);
    assertAppError(await adminAgent.get('/api/admin/overview'), 401, 'ADMIN_UNAUTHENTICATED');
    // Logging out of admin did not log the user out.
    assert.equal((await userAgent.get('/api/me')).status, 200);
  });

  it('binds admin sessions to the configured credentials, so a password change revokes old sessions', async () => {
    const oldLogin = await request(app)
      .post('/api/admin/auth/login')
      .set(CSRF)
      .send({ username: config.admin.username, password: config.admin.password });
    assert.equal(oldLogin.status, 200);
    const cookieHeader = ((oldLogin.headers['set-cookie'] as unknown as string[]) ?? [])
      .map((cookie) => cookie.split(';')[0]!)
      .join('; ');
    assert.equal(
      (await request(app).get('/api/admin/overview').set('Cookie', cookieHeader)).status,
      200,
    );

    const changedConfig: AppConfig = {
      ...config,
      admin: { ...config.admin, password: 'RotatedAdminPass#999' },
    };
    const rotatedApp = createApp({ config: changedConfig, env, pool });

    // The old cookie is rejected by the rotated app...
    assertAppError(
      await request(rotatedApp).get('/api/admin/overview').set('Cookie', cookieHeader),
      401,
      'ADMIN_UNAUTHENTICATED',
    );
    // ...the old password no longer works...
    assertAppError(
      await request(rotatedApp)
        .post('/api/admin/auth/login')
        .set(CSRF)
        .send({ username: config.admin.username, password: config.admin.password }),
      401,
      'INVALID_CREDENTIALS',
    );
    // ...and the new password can sign in.
    const newAgent = request.agent(rotatedApp);
    const newLogin = await newAgent
      .post('/api/admin/auth/login')
      .set(CSRF)
      .send({ username: changedConfig.admin.username, password: changedConfig.admin.password });
    assert.equal(newLogin.status, 200);
    assert.equal((await newAgent.get('/api/admin/overview')).status, 200);
  });

  // -------------------------------------------------------------------------
  // Shipping PII: validation, encryption at rest, visibility
  // -------------------------------------------------------------------------

  it('validates shipping fields and separates field errors', async () => {
    const agent = await register('小满');
    const response = await agent
      .put('/api/me/shipping')
      .set(CSRF)
      .send({ recipientName: '', recipientPhone: 'abc', shippingAddress: '太短' });
    assertAppError(response, 400, 'VALIDATION_ERROR');
    assert.deepEqual(Object.keys(response.body.error.fields).sort(), [
      'recipientName',
      'recipientPhone',
      'shippingAddress',
    ]);

    const phoneOnly = await agent
      .put('/api/me/shipping')
      .set(CSRF)
      .send({ recipientName: '林小满', recipientPhone: '123', shippingAddress: '上海市徐汇区漕溪北路1号' });
    assertAppError(phoneOnly, 400, 'VALIDATION_ERROR');
    assert.ok(phoneOnly.body.error.fields.recipientPhone);
    assert.equal(phoneOnly.body.error.fields.recipientName, undefined);
    assert.equal((await agent.get('/api/me')).body.shipping, null);
  });

  it('encrypts all shipping PII at rest, returns it only to its owner before the draw, and never exposes it to admin', async () => {
    const agent = await register('小满');
    const info: Shipping = {
      recipientName: '收件人甲',
      recipientPhone: '13800138000',
      shippingAddress: '上海市徐汇区秘密花园路 88 号 502 室',
    };
    const saved = await submitShipping(agent, info);
    assert.ok(saved.body.shipping.updatedAt);
    assert.equal(saved.body.participation.hasShippingInfo, true);
    assert.equal(saved.body.participation.includedInDraw, true);

    const [rows] = await pool.query<any[]>(
      'SELECT recipient_name_enc, recipient_phone_enc, shipping_address_enc FROM shipping_profiles',
    );
    assert.equal(rows.length, 1);
    const raw = rows[0];
    for (const value of [
      raw.recipient_name_enc,
      raw.recipient_phone_enc,
      raw.shipping_address_enc,
    ] as string[]) {
      assert.match(value, /^v1\./);
    }
    const rawDump = JSON.stringify(raw);
    for (const plain of Object.values(info)) assert.equal(rawDump.includes(plain), false);

    // Owner sees their own saved info before the draw.
    const own = await agent.get('/api/me');
    assert.equal(own.status, 200);
    assert.equal(own.body.shipping.recipientName, info.recipientName);
    assert.equal(own.body.shipping.recipientPhone, info.recipientPhone);
    assert.equal(own.body.shipping.shippingAddress, info.shippingAddress);
    assert.equal(own.body.participation.hasShippingInfo, true);

    // A different logged-in user sees none of it.
    const other = await register('阿澈');
    const otherMe = await other.get('/api/me');
    assert.equal(otherMe.body.shipping, null);
    const otherDump = JSON.stringify(otherMe.body);
    for (const plain of Object.values(info)) assert.equal(otherDump.includes(plain), false);

    // Admin can see metadata but no plaintext, ciphertext or field names full of PII.
    const admin = await loginAdmin();
    const overview = await admin.get('/api/admin/overview');
    assert.equal(overview.status, 200);
    const adminDump = JSON.stringify(overview.body);
    for (const plain of Object.values(info)) assert.equal(adminDump.includes(plain), false);
    assert.equal(adminDump.includes('recipient_name_enc'), false);
    assert.equal(adminDump.includes('shipping_address_enc'), false);
    assert.equal(adminDump.includes('v1.'), false);
    assert.equal(overview.body.participants[0].nickname, '小满');
    assert.equal(overview.body.participants[0].hasShippingInfo, true);
    assert.equal(overview.body.participants[0].shippingUpdatedAt === null, false);
    assert.equal(overview.body.exchange.eligibleCount, 1);
    assert.equal(overview.body.exchange.incompleteCount, 1);

    // Public config exposes only an aggregate count.
    const publicConfig = await request(app).get('/api/public/config');
    assert.equal(publicConfig.body.exchange.eligibleCount, 1);
    for (const plain of Object.values(info)) assert.equal(JSON.stringify(publicConfig.body).includes(plain), false);

    // Owner can update before the deadline; ciphertext changes, old plaintext is gone.
    const updated: Shipping = {
      recipientName: '收件人乙',
      recipientPhone: '+86 139-0013-9000',
      shippingAddress: '北京市朝阳区新地址路 9 号院 3 单元 201',
    };
    await submitShipping(agent, updated);
    const [rows2] = await pool.query<any[]>('SELECT recipient_name_enc FROM shipping_profiles');
    assert.notEqual(rows2[0].recipient_name_enc, raw.recipient_name_enc);
    assert.equal(JSON.stringify(rows2[0]).includes(updated.recipientName), false);
    assert.equal((await agent.get('/api/me')).body.shipping.recipientPhone, updated.recipientPhone);
  });

  // -------------------------------------------------------------------------
  // Deadline rules
  // -------------------------------------------------------------------------

  it('lets admin set/extend deadline, rejects invalid/past deadlines, and logs the change', async () => {
    const admin = await loginAdmin();
    const initial = await admin.get('/api/admin/overview');
    assert.equal(initial.body.exchange.deadlineAt, null);
    assert.equal(initial.body.admin.username, config.admin.username);
    assertAppError(await admin.post('/api/admin/draw').set(CSRF), 409, 'NO_DEADLINE');

    assertAppError(
      await setDeadline(admin, '2026-12-25T20:00'),
      400,
      'INVALID_DEADLINE',
    );
    assertAppError(
      await setDeadline(admin, new Date(Date.now() - 5_000).toISOString()),
      400,
      'INVALID_DEADLINE',
    );

    const deadlineIso = new Date(Date.now() + 3_600_000).toISOString();
    const updated = await setDeadline(admin, deadlineIso);
    assert.equal(updated.status, 200);
    assert.equal(updated.body.exchange.phase, 'open');
    assert.equal(updated.body.exchange.deadlineAt, deadlineIso);
    assert.equal(updated.body.auditLogs[0].action, 'deadline_updated');
    assert.equal(updated.body.auditLogs[0].actor, config.admin.username);
    assert.match(updated.body.auditLogs[0].summary, /^将截止时间设为 \d{4}-\d{2}-\d{2} \d{2}:\d{2}（Asia\/Shanghai）$/);

    // Admin cannot draw before the configured deadline.
    assertAppError(await admin.post('/api/admin/draw').set(CSRF), 409, 'DEADLINE_NOT_REACHED');

    // Public config now exposes the countdown timestamp and open phase.
    const configResponse = await request(app).get('/api/public/config');
    assert.equal(configResponse.body.exchange.phase, 'open');
    assert.equal(configResponse.body.exchange.deadlineAt, deadlineIso);

    // Extending the deadline again works and appends another audit entry.
    const deadline2 = new Date(Date.now() + 7_200_000).toISOString();
    const extended = await setDeadline(admin, deadline2);
    assert.equal(extended.status, 200);
    assert.equal(extended.body.exchange.deadlineAt, deadline2);
    assert.equal(extended.body.auditLogs.filter((entry: any) => entry.action === 'deadline_updated').length, 2);
  });

  it('locks shipping updates at the deadline and blocks draws until at least 3 eligible participants exist', async () => {
    const admin = await loginAdmin();
    const first = await register(nicknames[0]!);
    const second = await register(nicknames[1]!);
    const info = fixtureInformation(3);
    await submitShipping(first, info[0]!);
    await submitShipping(second, info[1]!);
    await setDeadline(admin, new Date(Date.now() + 60_000).toISOString());
    await expireDeadlineNow();

    // A late third user can still register (registration closes only at draw)
    // but can no longer submit shipping info after the deadline.
    const third = await register(nicknames[2]!);
    assertAppError(await third.put('/api/me/shipping').set(CSRF).send(info[2]), 409, 'DEADLINE_PASSED');
    assertAppError(await first.put('/api/me/shipping').set(CSRF).send(info[0]), 409, 'DEADLINE_PASSED');
    assert.equal(await runSchedulerTick(pool, config), false);

    const publicConfig = await request(app).get('/api/public/config');
    assert.equal(publicConfig.body.exchange.phase, 'blocked');
    assert.equal(publicConfig.body.exchange.status, 'collecting');
    assert.equal(publicConfig.body.exchange.eligibleCount, 2);
    assert.equal(publicConfig.body.exchange.registrationOpen, true);

    const firstMe = await first.get('/api/me');
    assert.equal(firstMe.status, 200);
    assert.equal(firstMe.body.exchange.phase, 'blocked');
    assert.equal(firstMe.body.assignment, null);
    assert.equal(firstMe.body.participation.hasShippingInfo, true);
    assert.equal(firstMe.body.shipping.recipientName, info[0]!.recipientName);

    const blockedDraw = await admin.post('/api/admin/draw').set(CSRF);
    assertAppError(blockedDraw, 409, 'INSUFFICIENT_PARTICIPANTS');
    assert.equal(blockedDraw.body.error.details.eligibleCount, 2);
    assert.equal(blockedDraw.body.error.details.minParticipants, 3);

    const adminOverview = await admin.get('/api/admin/overview');
    assert.equal(adminOverview.body.exchange.phase, 'blocked');
    assert.equal(adminOverview.body.assignments, null);
    assert.equal(adminOverview.body.exchange.assignmentCount, 0);
    assert.equal(adminOverview.body.participants.length, 3);
    assert.equal(adminOverview.body.participants.find((p: any) => p.nickname === nicknames[2]).hasShippingInfo, false);

    // Extend the deadline: collection re-opens, late participant can join.
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const reopened = await setDeadline(admin, future);
    assert.equal(reopened.status, 200);
    assert.equal(reopened.body.exchange.phase, 'open');
    await submitShipping(third, info[2]!);
    await submitShipping(first, { ...info[0]!, shippingAddress: '上海市徐汇区更新后的地址 6 号' });
    assert.equal((await first.get('/api/me')).body.exchange.eligibleCount, 3);

    await expireDeadlineNow();
    assert.equal(await runSchedulerTick(pool, config), true);
    const drawn = await admin.get('/api/admin/overview');
    assert.equal(drawn.body.exchange.status, 'completed');
    assert.equal(drawn.body.exchange.phase, 'drawn');
    assert.equal(drawn.body.exchange.assignmentCount, 3);
    validatePairs(drawn.body.assignments, nicknames.slice(0, 3));
  });

  // -------------------------------------------------------------------------
  // Full draw: visibility, complete shuffle, immutability
  // -------------------------------------------------------------------------

  it('auto-draws a complete no-self no-mutual shuffle over exactly the eligible users and reveals only one recipient per user', async () => {
    const admin = await loginAdmin();
    const allInfo = fixtureInformation(4);
    const eligibleNames = nicknames.slice(0, 4);

    const agents: Record<string, Agent> = {};
    for (let i = 0; i < 4; i += 1) {
      agents[eligibleNames[i]!] = await register(eligibleNames[i]!);
      await submitShipping(agents[eligibleNames[i]!]!, allInfo[i]!);
    }
    // Registered but never submitted shipping info.
    const excludedName = nicknames[4]!;
    agents[excludedName] = await register(excludedName);

    await setDeadline(admin, new Date(Date.now() + 60_000).toISOString());
    const beforeDeadline = await request(app).get('/api/public/config');
    assert.equal(beforeDeadline.body.exchange.phase, 'open');
    assert.equal(beforeDeadline.body.exchange.eligibleCount, 4);

    await expireDeadlineNow();
    assert.equal(await runSchedulerTick(pool, config), true);
    // A second tick is a harmless no-op.
    assert.equal(await runSchedulerTick(pool, config), false);

    const overview = await admin.get('/api/admin/overview');
    assert.equal(overview.status, 200);
    assert.equal(overview.body.exchange.status, 'completed');
    assert.equal(overview.body.exchange.phase, 'drawn');
    assert.equal(overview.body.exchange.eligibleCount, 4);
    assert.equal(overview.body.exchange.assignmentCount, 4);
    assert.equal(overview.body.exchange.registeredCount, 5);
    assert.equal(overview.body.exchange.incompleteCount, 1);
    assert.equal(overview.body.exchange.registrationOpen, false);
    assert.ok(overview.body.exchange.drawnAt);
    assert.equal(overview.body.assignments.length, 4);
    validatePairs(overview.body.assignments, eligibleNames);

    // Admin result never includes sensitive shipping fields.
    const adminDump = JSON.stringify(overview.body);
    for (const info of allInfo) {
      assert.equal(adminDump.includes(info.recipientPhone), false);
      assert.equal(adminDump.includes(info.recipientName), false);
      assert.equal(adminDump.includes(info.shippingAddress), false);
    }
    for (const participant of overview.body.participants) {
      assert.equal(
        participant.includedInDraw,
        eligibleNames.includes(participant.nickname),
        `includedInDraw for ${participant.nickname}`,
      );
    }

    const byGiver = new Map(
      overview.body.assignments.map((pair: any) => [pair.giverNickname, pair.recipientNickname]),
    );
    const infoByNickname = new Map(eligibleNames.map((name, index) => [name, allInfo[index]!]));

    for (const giver of eligibleNames) {
      const me = await agents[giver]!.get('/api/me');
      assert.equal(me.status, 200);
      assert.equal(me.body.exchange.phase, 'drawn');
      assert.equal(me.body.shipping, null, 'own shipping info is no longer exposed after the draw');
      assert.equal(me.body.participation.includedInDraw, true);
      assert.equal(me.body.participation.hasShippingInfo, true);

      const recipient = byGiver.get(giver)!;
      assert.ok(recipient);
      assert.notEqual(recipient, giver);
      const expected = infoByNickname.get(recipient)!;
      assert.deepEqual(
        {
          recipientNickname: me.body.assignment.recipientNickname,
          recipientName: me.body.assignment.recipientName,
          recipientPhone: me.body.assignment.recipientPhone,
          shippingAddress: me.body.assignment.shippingAddress,
        },
        { recipientNickname: recipient, ...expected },
      );
      assert.ok(me.body.assignment.drawnAt);

      // The response contains only the assigned recipient's PII.
      const dump = JSON.stringify(me.body);
      for (const [name, info] of infoByNickname) {
        if (name === recipient) continue;
        assert.equal(dump.includes(info.recipientPhone), false, `${giver} saw ${name}'s phone`);
        assert.equal(dump.includes(info.shippingAddress), false, `${giver} saw ${name}'s address`);
      }
    }

    // The registered-but-ineligible user sees nothing and gets no assignment.
    const excludedMe = await agents[excludedName]!.get('/api/me');
    assert.equal(excludedMe.status, 200);
    assert.equal(excludedMe.body.exchange.phase, 'drawn');
    assert.equal(excludedMe.body.assignment, null);
    assert.equal(excludedMe.body.shipping, null);
    assert.equal(excludedMe.body.participation.includedInDraw, false);
    assert.equal(excludedMe.body.participation.hasShippingInfo, false);
    const excludedDump = JSON.stringify(excludedMe.body);
    for (const info of allInfo) {
      assert.equal(excludedDump.includes(info.recipientPhone), false);
      assert.equal(excludedDump.includes(info.recipientName), false);
      assert.equal(excludedDump.includes(info.shippingAddress), false);
    }

    // Post-draw state is immutable and registration is closed.
    assertAppError(await admin.post('/api/admin/draw').set(CSRF), 409, 'ALREADY_DRAWN');
    assertAppError(
      await setDeadline(admin, new Date(Date.now() + 3_600_000).toISOString()),
      409,
      'DRAW_COMPLETED',
    );
    assertAppError(
      await agents[eligibleNames[0]!]!.put('/api/me/shipping').set(CSRF).send(allInfo[0]),
      409,
      'DRAW_COMPLETED',
    );
    const closedRegistration = await request.agent(app)
      .post('/api/auth/register')
      .set(CSRF)
      .send({ nickname: '迟到的人', password: PASSWORD });
    assertAppError(closedRegistration, 409, 'REGISTRATION_CLOSED');

    // Existing users can still log in and retrieve their stable result.
    const loginAgain = await login(eligibleNames[0]!);
    const meAgain = await loginAgain.get('/api/me');
    assert.equal(meAgain.status, 200);
    assert.equal(meAgain.body.assignment.recipientNickname, byGiver.get(eligibleNames[0]!));

    // Audit trail records the automated draw and keeps the deadline log.
    assert.equal(overview.body.auditLogs[0].action, 'draw_completed');
    assert.equal(overview.body.auditLogs[0].actor, 'system');
    assert.match(overview.body.auditLogs[0].summary, /4 位参与者/);
    assert.ok(overview.body.auditLogs.some((entry: any) => entry.action === 'deadline_updated'));
  });

  it('serializes concurrent admin draw requests: exactly one succeeds and the result is valid', async () => {
    const admin = await loginAdmin();
    const info = fixtureInformation(4);
    for (let i = 0; i < 4; i += 1) {
      const agent = await register(nicknames[i]!);
      await submitShipping(agent, info[i]!);
    }
    await setDeadline(admin, new Date(Date.now() + 60_000).toISOString());
    await expireDeadlineNow();

    const makeRequest = () => admin.post('/api/admin/draw').set(CSRF).send({});
    const [responseA, responseB] = await Promise.all([makeRequest(), makeRequest()]);
    const statuses = [responseA.status, responseB.status].sort();
    assert.deepEqual(statuses, [200, 409]);
    const loser = responseA.status === 409 ? responseA : responseB;
    const winner = responseA.status === 200 ? responseA : responseB;
    assert.equal(loser.body.error.code, 'ALREADY_DRAWN');
    validatePairs(winner.body.assignments, nicknames.slice(0, 4));
    assert.equal(winner.body.auditLogs[0].actor, config.admin.username);
    assert.match(winner.body.auditLogs[0].summary, /管理员完成开奖/);

    const rows = await pool.query<any[]>('SELECT COUNT(*) AS c FROM assignments');
    assert.equal(Number(rows[0][0].c), 4);
  });

  it('rate-limits repeated authentication attempts with Retry-After', async () => {
    const limitedApp = createApp({ config, env: { ...env, authRateLimitMax: 2 }, pool });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await request(limitedApp)
        .post('/api/auth/login')
        .set(CSRF)
        .send({ nickname: '不存在的人', password: 'WrongPass#2026' });
      assertAppError(response, 401, 'INVALID_CREDENTIALS');
    }
    const blocked = await request(limitedApp)
      .post('/api/auth/login')
      .set(CSRF)
      .send({ nickname: '不存在的人', password: 'WrongPass#2026' });
    assertAppError(blocked, 429, 'RATE_LIMITED');
    assert.ok(Number(blocked.headers['retry-after']) > 0);
  });
});
