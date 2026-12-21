import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Pool, RowDataPacket } from 'mysql2/promise';

/**
 * Split a migration file into individual SQL statements. Handles quotes,
 * backtick identifiers, line comments (-- and #) and block comments so we can
 * run migrations without enabling multipleStatements on the app pool.
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let quote: "'" | '"' | '`' | null = null;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i]!;
    const next = sql[i + 1];

    if (quote) {
      current += ch;
      if (ch === '\\' && quote !== '`') {
        if (i + 1 < sql.length) {
          i += 1;
          current += sql[i]!;
        }
        continue;
      }
      if (ch === quote) {
        if (next === quote && quote !== '`') {
          i += 1;
          current += next;
          continue;
        }
        quote = null;
      }
      continue;
    }

    if (ch === '-' && next === '-' && (i + 2 >= sql.length || /\s/.test(sql[i + 2]!))) {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      current += '\n';
      continue;
    }
    if (ch === '#') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      current += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
      i += 1;
      current += ' ';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ';') {
      const statement = current.trim();
      if (statement) statements.push(statement);
      current = '';
      continue;
    }
    current += ch;
  }

  const last = current.trim();
  if (last) statements.push(last);
  return statements;
}

export function defaultMigrationsDir(): string {
  return process.env.MIGRATIONS_DIR?.trim()
    ? path.resolve(process.env.MIGRATIONS_DIR.trim())
    : path.resolve(process.cwd(), 'migrations');
}

export async function runMigrations(pool: Pool, migrationsDir = defaultMigrationsDir()): Promise<void> {
  const connection = await pool.getConnection();
  const lockName = 'gift_exchange_schema_migrations';
  let hasLock = false;
  try {
    await connection.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(100) NOT NULL,
        applied_at DATETIME(3) NOT NULL,
        PRIMARY KEY (version)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    );

    const [lockRows] = await connection.query<RowDataPacket[]>(
      'SELECT GET_LOCK(?, 30) AS acquired',
      [lockName],
    );
    hasLock = Number(lockRows[0]?.acquired) === 1;
    if (!hasLock) {
      throw new Error('Timed out waiting for the database migration lock.');
    }

    const files = readdirSync(migrationsDir)
      .filter((file) => file.endsWith('.sql'))
      .sort((a, b) => a.localeCompare(b));

    for (const file of files) {
      const [appliedRows] = await connection.query<RowDataPacket[]>(
        'SELECT 1 AS applied FROM schema_migrations WHERE version = ? LIMIT 1',
        [file],
      );
      if (appliedRows.length > 0) continue;

      const sql = readFileSync(path.join(migrationsDir, file), 'utf8');
      const statements = splitSqlStatements(sql);
      for (let index = 0; index < statements.length; index += 1) {
        try {
          await connection.query(statements[index]!);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(`Migration ${file} failed at statement ${index + 1}: ${message}`);
        }
      }
      await connection.query(
        'INSERT INTO schema_migrations (version, applied_at) VALUES (?, UTC_TIMESTAMP(3))',
        [file],
      );
      console.log(`[migrate] applied ${file}`);
    }
  } finally {
    if (hasLock) {
      try {
        await connection.query('SELECT RELEASE_LOCK(?)', [lockName]);
      } catch {
        // Connection release below clears the session lock too.
      }
    }
    connection.release();
  }
}
