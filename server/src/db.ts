import {
  createPool,
  type Pool,
  type PoolConnection,
  type ResultSetHeader,
  type RowDataPacket,
} from 'mysql2/promise';
import type { DatabaseConfig } from './config.js';

export type Db = Pool | PoolConnection;
export type SqlValue = string | number | boolean | Date | null;

export function createDb(dbEnv: DatabaseConfig): Pool {
  return createPool({
    host: dbEnv.host,
    port: dbEnv.port,
    user: dbEnv.user,
    password: dbEnv.password,
    database: dbEnv.name,
    waitForConnections: true,
    connectionLimit: dbEnv.connectionLimit,
    queueLimit: 0,
    charset: 'utf8mb4',
    timezone: 'Z',
    dateStrings: false,
    supportBigNumbers: true,
    bigNumberStrings: false,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10_000,
    ...(dbEnv.ssl
      ? {
          ssl: {
            // Defaults to true. A self-signed MySQL certificate needs this set
            // to false in config (traffic is still encrypted, but the cert is
            // not verified; prefer a trusted certificate when available).
            rejectUnauthorized: dbEnv.sslRejectUnauthorized,
          },
        }
      : {}),
  });
}

export async function all<T extends object>(
  db: Db,
  sql: string,
  params: SqlValue[] = [],
): Promise<T[]> {
  const [rows] = await db.query<RowDataPacket[]>(sql, params);
  return rows as unknown as T[];
}

export async function one<T extends object>(
  db: Db,
  sql: string,
  params: SqlValue[] = [],
): Promise<T | undefined> {
  const rows = await all<T>(db, sql, params);
  return rows[0];
}

export async function exec(
  db: Db,
  sql: string,
  params: SqlValue[] = [],
): Promise<ResultSetHeader> {
  const [result] = await db.query<ResultSetHeader>(sql, params);
  return result;
}

/** Epoch milliseconds from the database clock (session-timezone independent). */
export async function getNowMs(db: Db): Promise<number> {
  const row = await one<{ nowMs: number | string }>(
    db,
    'SELECT ROUND(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000) AS nowMs',
  );
  const value = Number(row?.nowMs);
  if (!Number.isFinite(value)) throw new Error('Could not read database time.');
  return value;
}

export async function withTransaction<T>(
  pool: Pool,
  work: (connection: PoolConnection) => Promise<T>,
): Promise<T> {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // Preserve the original error.
    }
    throw error;
  } finally {
    connection.release();
  }
}

export async function closeDb(pool: Pool): Promise<void> {
  await pool.end();
}
