import { existsSync } from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import helmet from 'helmet';
import type { Pool } from 'mysql2/promise';
import {
  adminCredentialTag,
  clearAdminCookie,
  clearUserCookie,
  createSession,
  destroySessionByToken,
  getAdminBySession,
  getUserBySession,
  readCookie,
  requireAdmin,
  requireUser,
  setAdminCookie,
  setUserCookie,
  type SessionUser,
} from './auth.js';
import {
  ADMIN_SESSION_COOKIE,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  RATE_LIMIT_WINDOW_MS,
  USER_SESSION_COOKIE,
} from './constants.js';
import type { AppConfig, RuntimeEnv } from './config.js';
import {
  fakeVerifyPassword,
  hashPassword,
  safeEqualText,
  ShippingCipher,
  verifyPassword,
} from './crypto.js';
import { exec, getNowMs, one, withTransaction } from './db.js';
import { AppError } from './errors.js';
import {
  drawNow,
  getAdminOverview,
  getPublicConfig,
  getUserDashboard,
  restartCountdown,
  updateDeadline,
  upsertShipping,
} from './exchange.js';
import { FixedWindowRateLimiter } from './rateLimit.js';
import { refreshTracking, submitTracking, validateTrackingInput } from './tracking.js';
import {
  parseDeadlineAt,
  validateAdminLoginInput,
  validateLoginInput,
  validateRegistrationInput,
  validateShippingInput,
} from './validators.js';

export interface AppDependencies {
  config: AppConfig;
  env: RuntimeEnv;
  pool: Pool;
}

type AsyncHandler = (req: Request, res: Response, next: NextFunction) => Promise<unknown>;

function asyncRoute(handler: AsyncHandler): RequestHandler {
  return (req, res, next) => {
    void Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function isDuplicateEntry(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ER_DUP_ENTRY'
  );
}

function retryMessage(seconds: number): string {
  if (seconds < 60) return `操作过于频繁，请在 ${Math.max(1, seconds)} 秒后重试。`;
  return `操作过于频繁，请在 ${Math.ceil(seconds / 60)} 分钟后重试。`;
}

function createRateLimitMiddleware(limiter: FixedWindowRateLimiter, bucket: string): RequestHandler {
  return (req, res, next) => {
    const key = `${bucket}:${req.ip ?? 'unknown'}`;
    const result = limiter.consume(key);
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      next(new AppError(429, 'RATE_LIMITED', retryMessage(result.retryAfterSeconds)));
      return;
    }
    next();
  };
}

function bodyOf(req: Request): unknown {
  return req.body ?? {};
}

export function createApp({ config, env, pool }: AppDependencies): Express {
  const app = express();
  if (env.trustProxy !== false) app.set('trust proxy', env.trustProxy);
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          baseUri: ["'self'"],
          fontSrc: ["'self'", 'data:'],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          imgSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          scriptSrc: ["'self'"],
          scriptSrcAttr: ["'none'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          connectSrc: ["'self'"],
          ...(env.cookieSecure ? { upgradeInsecureRequests: [] } : {}),
        },
      },
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'same-origin' },
      referrerPolicy: { policy: 'no-referrer' },
      strictTransportSecurity: env.cookieSecure
        ? { maxAge: 15_552_000, includeSubDomains: false }
        : false,
    }),
  );

  app.use(express.json({ limit: '32kb' }));
  app.use(cookieParser());

  // API-wide headers + a custom-header CSRF guard. SameSite=Lax cookies are
  // the primary browser defense; the custom header prevents cross-site simple
  // form posts and forces any attempted cross-origin call through CORS (which
  // this server deliberately does not enable).
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    const method = req.method.toUpperCase();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      if (req.get(CSRF_HEADER_NAME) !== CSRF_HEADER_VALUE) {
        next(new AppError(403, 'CSRF_REJECTED', '请求校验失败，请刷新页面后重试。'));
        return;
      }
    }
    next();
  });

  const cipher = new ShippingCipher(config.encryptionKey);
  const userAuthLimiter = new FixedWindowRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    max: env.authRateLimitMax,
  });
  const adminAuthLimiter = new FixedWindowRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    max: env.adminAuthRateLimitMax,
  });
  const limitUserAuth = createRateLimitMiddleware(userAuthLimiter, 'user-auth');
  const limitAdminAuth = createRateLimitMiddleware(adminAuthLimiter, 'admin-auth');

  // -------------------------------------------------------------------------
  // Public
  // -------------------------------------------------------------------------

  app.get(
    '/api/health',
    asyncRoute(async (_req, res) => {
      try {
        await pool.query('SELECT 1');
        res.json({ status: 'ok', database: 'up', timestamp: new Date().toISOString() });
      } catch {
        res.status(503).json({ status: 'error', database: 'down', timestamp: new Date().toISOString() });
      }
    }),
  );

  app.get(
    '/api/public/config',
    asyncRoute(async (_req, res) => {
      res.json(await getPublicConfig(pool, config));
    }),
  );

  app.get(
    '/api/auth/session',
    asyncRoute(async (req, res) => {
      const [user, admin] = await Promise.all([
        getUserBySession(pool, req),
        getAdminBySession(pool, req, config),
      ]);
      res.json({
        user: user ? { nickname: user.nickname } : null,
        admin: admin ? { username: admin.username } : null,
      });
    }),
  );

  // -------------------------------------------------------------------------
  // User authentication
  // -------------------------------------------------------------------------

  app.post(
    '/api/auth/register',
    limitUserAuth,
    asyncRoute(async (req, res) => {
      const input = validateRegistrationInput(bodyOf(req), config);
      const passwordHash = await hashPassword(input.password);
      const oldToken = readCookie(req, USER_SESSION_COOKIE);

      let created: { user: SessionUser; token: string };
      try {
        created = await withTransaction(pool, async (conn) => {
          // Serialize against the draw and against a concurrent registration
          // so nobody can slip in after the exchange has been completed.
          const state = await one<{ status: string }>(
            conn,
            'SELECT status FROM exchange_state WHERE id = 1 FOR UPDATE',
          );
          if (!state || state.status !== 'collecting') {
            throw new AppError(409, 'REGISTRATION_CLOSED', '本轮已完成开奖，新用户注册已关闭。');
          }

          const duplicate = await one<{ id: number | string }>(
            conn,
            'SELECT id FROM users WHERE nickname_key = ? LIMIT 1',
            [input.nicknameKey],
          );
          if (duplicate) {
            const message = '这个昵称已经被使用了，换一个试试吧。';
            throw new AppError(409, 'NICKNAME_TAKEN', message, { fields: { nickname: message } });
          }

          const nowMs = await getNowMs(conn);
          const now = new Date(nowMs);
          const result = await exec(
            conn,
            `INSERT INTO users (nickname, nickname_key, password_hash, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
            [input.nickname, input.nicknameKey, passwordHash, now, now],
          );
          const userId = Number(result.insertId);
          if (oldToken) await destroySessionByToken(conn, oldToken, 'user');
          const session = await createSession(conn, { kind: 'user', userId });
          return { user: { id: userId, nickname: input.nickname }, token: session.token };
        });
      } catch (error) {
        if (isDuplicateEntry(error)) {
          const message = '这个昵称已经被使用了，换一个试试吧。';
          throw new AppError(409, 'NICKNAME_TAKEN', message, { fields: { nickname: message } });
        }
        throw error;
      }

      setUserCookie(res, created.token, env);
      res.status(201).json({ user: { nickname: created.user.nickname } });
    }),
  );

  app.post(
    '/api/auth/login',
    limitUserAuth,
    asyncRoute(async (req, res) => {
      const input = validateLoginInput(bodyOf(req));
      const row = await one<{ id: number | string; nickname: string; password_hash: string }>(
        pool,
        'SELECT id, nickname, password_hash FROM users WHERE nickname_key = ? LIMIT 1',
        [input.nicknameKey],
      );

      let valid = false;
      if (row) valid = await verifyPassword(input.password, row.password_hash);
      else await fakeVerifyPassword(input.password);

      if (!row || !valid) {
        throw new AppError(401, 'INVALID_CREDENTIALS', '昵称或密码不正确。');
      }

      const oldToken = readCookie(req, USER_SESSION_COOKIE);
      if (oldToken) await destroySessionByToken(pool, oldToken, 'user');
      const session = await createSession(pool, { kind: 'user', userId: Number(row.id) });
      setUserCookie(res, session.token, env);
      res.json({ user: { nickname: row.nickname } });
    }),
  );

  app.post(
    '/api/auth/logout',
    asyncRoute(async (req, res) => {
      const token = readCookie(req, USER_SESSION_COOKIE);
      await destroySessionByToken(pool, token, 'user');
      clearUserCookie(res, env);
      res.status(204).end();
    }),
  );

  // -------------------------------------------------------------------------
  // Authenticated user endpoints
  // -------------------------------------------------------------------------

  app.use('/api/me', requireUser(pool));

  app.get(
    '/api/me',
    asyncRoute(async (req, res) => {
      res.json(await getUserDashboard(pool, config, req.authUser!, cipher));
    }),
  );

  app.put(
    '/api/me/shipping',
    asyncRoute(async (req, res) => {
      const input = validateShippingInput(bodyOf(req));
      const result = await upsertShipping(pool, cipher, req.authUser!.id, input);
      res.json(result);
    }),
  );

  app.put(
    '/api/me/tracking',
    asyncRoute(async (req, res) => {
      const input = validateTrackingInput(bodyOf(req));
      res.json(await submitTracking(pool, config, req.authUser!.id, input));
    }),
  );

  app.post(
    '/api/me/tracking/refresh',
    asyncRoute(async (req, res) => {
      res.json(await refreshTracking(pool, config, req.authUser!.id));
    }),
  );

  // -------------------------------------------------------------------------
  // Administrator authentication
  // -------------------------------------------------------------------------

  app.post(
    '/api/admin/auth/login',
    limitAdminAuth,
    asyncRoute(async (req, res) => {
      const input = validateAdminLoginInput(bodyOf(req));
      const usernameOk = safeEqualText(input.username, config.admin.username);
      const passwordOk = safeEqualText(input.password, config.admin.password);
      if (!(usernameOk && passwordOk)) {
        throw new AppError(401, 'INVALID_CREDENTIALS', '管理员账号或密码不正确。');
      }

      const oldToken = readCookie(req, ADMIN_SESSION_COOKIE);
      if (oldToken) await destroySessionByToken(pool, oldToken, 'admin');
      const session = await createSession(pool, {
        kind: 'admin',
        adminUsername: config.admin.username,
        credentialTag: adminCredentialTag(config),
      });
      setAdminCookie(res, session.token, env);
      res.json({ admin: { username: config.admin.username } });
    }),
  );

  app.post(
    '/api/admin/auth/logout',
    asyncRoute(async (req, res) => {
      const token = readCookie(req, ADMIN_SESSION_COOKIE);
      await destroySessionByToken(pool, token, 'admin');
      clearAdminCookie(res, env);
      res.status(204).end();
    }),
  );

  // -------------------------------------------------------------------------
  // Administrator endpoints
  // -------------------------------------------------------------------------

  app.use('/api/admin', requireAdmin(pool, config));

  app.get(
    '/api/admin/overview',
    asyncRoute(async (req, res) => {
      res.json(await getAdminOverview(pool, config, req.authAdmin!.username));
    }),
  );

  app.put(
    '/api/admin/deadline',
    asyncRoute(async (req, res) => {
      const body = bodyOf(req);
      const rawDeadline =
        body && typeof body === 'object' && !Array.isArray(body)
          ? (body as Record<string, unknown>).deadlineAt
          : undefined;
      const targetMs = parseDeadlineAt(rawDeadline);
      res.json(await updateDeadline(pool, config, req.authAdmin!.username, targetMs));
    }),
  );

  app.post(
    '/api/admin/countdown/restart',
    asyncRoute(async (req, res) => {
      const body = bodyOf(req);
      const rawDuration =
        body && typeof body === 'object' && !Array.isArray(body)
          ? (body as Record<string, unknown>).durationMinutes
          : undefined;
      const durationMinutes = typeof rawDuration === 'number' ? rawDuration : Number.NaN;
      res.json(await restartCountdown(pool, config, req.authAdmin!.username, durationMinutes));
    }),
  );

  app.post(
    '/api/admin/draw',
    asyncRoute(async (req, res) => {
      await drawNow(pool, config, { kind: 'admin', username: req.authAdmin!.username });
      res.json(await getAdminOverview(pool, config, req.authAdmin!.username));
    }),
  );

  // -------------------------------------------------------------------------
  // API 404 + static SPA
  // -------------------------------------------------------------------------

  app.use('/api', (_req, _res, next) => {
    next(new AppError(404, 'NOT_FOUND', '接口不存在。'));
  });

  const indexFile = path.join(env.staticDir, 'index.html');
  if (existsSync(indexFile)) {
    app.use(
      express.static(env.staticDir, {
        index: false,
        setHeaders: (res, filePath) => {
          if (path.basename(filePath) === 'index.html') {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      }),
    );
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(indexFile, (error) => {
        if (error) next(error);
      });
    });
  } else {
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res
        .status(503)
        .type('text/plain; charset=utf-8')
        .send('前端尚未构建。请运行 npm run build:web，或使用 Docker 部署。');
    });
  }

  // -------------------------------------------------------------------------
  // Error handler
  // -------------------------------------------------------------------------
  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;

    if (error instanceof AppError) {
      res.status(error.status).json({
        error: {
          code: error.code,
          message: error.message,
          ...(error.fields ? { fields: error.fields } : {}),
          ...(error.details ? { details: error.details } : {}),
        },
      });
      return;
    }

    const maybeBodyError = error as { type?: string; status?: number };
    if (maybeBodyError?.type === 'entity.too.large') {
      res.status(413).json({
        error: { code: 'PAYLOAD_TOO_LARGE', message: '请求内容过大。' },
      });
      return;
    }
    if (maybeBodyError?.type === 'entity.parse.failed') {
      res.status(400).json({
        error: { code: 'INVALID_JSON', message: '请求格式不正确，请刷新页面后重试。' },
      });
      return;
    }

    console.error(
      `[error] ${req.method} ${req.path}:`,
      error instanceof Error ? (error.stack ?? error.message) : error,
    );
    res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: '服务器开小差了，请稍后再试。' },
    });
  });

  return app;
}
