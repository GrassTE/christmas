import { createHash } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Pool } from 'mysql2/promise';
import type { AppConfig, RuntimeEnv } from './config.js';
import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_TTL_MS,
  USER_SESSION_COOKIE,
  USER_SESSION_TTL_MS,
} from './constants.js';
import { generateSessionToken, hashToken, safeEqualText } from './crypto.js';
import { exec, getNowMs, one, type Db } from './db.js';
import { AppError } from './errors.js';

export interface SessionUser {
  id: number;
  nickname: string;
}

export interface AdminSession {
  username: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authUser?: SessionUser;
      authAdmin?: AdminSession;
    }
  }
}

function cookieOptions(env: RuntimeEnv, maxAge?: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: env.cookieSecure,
    path: '/',
    ...(maxAge === undefined ? {} : { maxAge }),
  };
}

export function readCookie(req: Request, name: string): string | undefined {
  const cookies = (req as Request & { cookies?: Record<string, unknown> }).cookies;
  const value = cookies?.[name];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function setUserCookie(res: Response, token: string, env: RuntimeEnv): void {
  res.cookie(USER_SESSION_COOKIE, token, cookieOptions(env, USER_SESSION_TTL_MS));
}

export function clearUserCookie(res: Response, env: RuntimeEnv): void {
  res.clearCookie(USER_SESSION_COOKIE, cookieOptions(env));
}

export function setAdminCookie(res: Response, token: string, env: RuntimeEnv): void {
  res.cookie(ADMIN_SESSION_COOKIE, token, cookieOptions(env, ADMIN_SESSION_TTL_MS));
}

export function clearAdminCookie(res: Response, env: RuntimeEnv): void {
  res.clearCookie(ADMIN_SESSION_COOKIE, cookieOptions(env));
}

export type NewSession =
  | { kind: 'user'; userId: number }
  | { kind: 'admin'; adminUsername: string; credentialTag: string };

/**
 * A stable, non-reversible tag derived from the configured administrator
 * credentials. Stored with each admin session: editing admin.username or
 * admin.password in config/app.json immediately invalidates old admin sessions.
 */
export function adminCredentialTag(config: AppConfig): string {
  return createHash('sha256')
    .update(`gift-exchange:admin-session:${config.admin.username}\u0000${config.admin.password}`, 'utf8')
    .digest('hex');
}

export async function createSession(
  db: Db,
  session: NewSession,
): Promise<{ token: string; expiresAt: Date }> {
  const token = generateSessionToken();
  const tokenHash = hashToken(token);
  const nowMs = await getNowMs(db);
  const ttl = session.kind === 'user' ? USER_SESSION_TTL_MS : ADMIN_SESSION_TTL_MS;
  const expiresAt = new Date(nowMs + ttl);
  await exec(
    db,
    `INSERT INTO sessions
       (token_hash, kind, user_id, admin_username, admin_credential_tag, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      tokenHash,
      session.kind,
      session.kind === 'user' ? session.userId : null,
      session.kind === 'admin' ? session.adminUsername : null,
      session.kind === 'admin' ? session.credentialTag : null,
      new Date(nowMs),
      expiresAt,
    ],
  );
  return { token, expiresAt };
}

export async function destroySessionByToken(
  db: Db,
  token: string | undefined,
  kind: 'user' | 'admin',
): Promise<void> {
  if (!token) return;
  await exec(db, 'DELETE FROM sessions WHERE token_hash = ? AND kind = ?', [hashToken(token), kind]);
}

export async function getUserBySession(pool: Pool, req: Request): Promise<SessionUser | null> {
  const token = readCookie(req, USER_SESSION_COOKIE);
  if (!token) return null;
  const row = await one<{ id: number | string; nickname: string }>(
    pool,
    `SELECT u.id, u.nickname
       FROM sessions s
       INNER JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.kind = 'user' AND s.expires_at > UTC_TIMESTAMP(3)
      LIMIT 1`,
    [hashToken(token)],
  );
  if (!row) return null;
  return { id: Number(row.id), nickname: row.nickname };
}

export async function getAdminBySession(
  pool: Pool,
  req: Request,
  config: AppConfig,
): Promise<AdminSession | null> {
  const token = readCookie(req, ADMIN_SESSION_COOKIE);
  if (!token) return null;
  const row = await one<{ admin_username: string | null; admin_credential_tag: string | null }>(
    pool,
    `SELECT admin_username, admin_credential_tag FROM sessions
      WHERE token_hash = ? AND kind = 'admin' AND expires_at > UTC_TIMESTAMP(3)
      LIMIT 1`,
    [hashToken(token)],
  );
  if (!row || row.admin_username !== config.admin.username) return null;
  if (!safeEqualText(row.admin_credential_tag ?? '', adminCredentialTag(config))) return null;
  return { username: config.admin.username };
}

export function requireUser(pool: Pool): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    void (async () => {
      const user = await getUserBySession(pool, req);
      if (!user) {
        next(new AppError(401, 'UNAUTHENTICATED', '登录已失效，请重新登录。'));
        return;
      }
      req.authUser = user;
      next();
    })().catch(next);
  };
}

export function requireAdmin(pool: Pool, config: AppConfig): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    void (async () => {
      const admin = await getAdminBySession(pool, req, config);
      if (!admin) {
        next(new AppError(401, 'ADMIN_UNAUTHENTICATED', '管理后台登录已失效，请重新登录。'));
        return;
      }
      req.authAdmin = admin;
      next();
    })().catch(next);
  };
}

export async function cleanupExpiredSessions(pool: Pool): Promise<void> {
  await exec(pool, 'DELETE FROM sessions WHERE expires_at <= UTC_TIMESTAMP(3) LIMIT 500');
}
