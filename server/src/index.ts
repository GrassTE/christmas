import type { Server } from 'node:http';
import {
  cleanupExpiredSessions,
} from './auth.js';
import { createApp } from './app.js';
import { loadConfig, loadDotEnvIfPresent, loadEnv } from './config.js';
import { closeDb, createDb } from './db.js';
import { applyInitialDeadline } from './exchange.js';
import { runMigrations } from './migrate.js';
import { startScheduler } from './scheduler.js';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitForDatabase(
  pool: ReturnType<typeof createDb>,
  target: string,
  attempts = 30,
  delayMs = 2000,
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (error) {
      lastError = error;
      if (attempt === 0) console.log(`[boot] waiting for external MySQL at ${target}...`);
      if (attempt < attempts - 1) await sleep(delayMs);
    }
  }
  const message = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`无法连接外部 MySQL（${target}）：${message}`);
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const config = loadConfig();
  const env = loadEnv();
  const pool = createDb(config.database);
  const databaseTarget = `${config.database.host}:${config.database.port}/${config.database.name}`;

  await waitForDatabase(pool, databaseTarget);
  await runMigrations(pool);
  await applyInitialDeadline(pool, config);
  await cleanupExpiredSessions(pool).catch(() => undefined);

  const app = createApp({ config, env, pool });
  const server = await new Promise<Server>((resolve, reject) => {
    const listener = app.listen(env.port, env.host, () => resolve(listener));
    listener.on('error', reject);
  });

  const scheduler = startScheduler(pool, config, 1000);
  const cleanupTimer = setInterval(() => {
    void cleanupExpiredSessions(pool).catch(() => undefined);
  }, 10 * 60 * 1000);
  cleanupTimer.unref?.();

  console.log(
    `[boot] 交换礼物已启动 · http://${env.host}:${env.port} · db=${databaseTarget} · timezone=${config.timezone} · env=${env.nodeEnv}`,
  );

  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`[shutdown] received ${signal}, closing...`);
    scheduler.stop();
    clearInterval(cleanupTimer);

    const forceTimer = setTimeout(() => {
      console.error('[shutdown] graceful close timed out, exiting.');
      process.exit(1);
    }, 10_000);
    forceTimer.unref?.();

    server.close(async (error) => {
      try {
        await closeDb(pool);
      } catch {
        // ignore pool shutdown errors
      }
      clearTimeout(forceTimer);
      if (error) {
        console.error('[shutdown] HTTP server close error:', error.message);
        process.exit(1);
      }
      console.log('[shutdown] closed cleanly.');
      process.exit(0);
    });
    server.closeIdleConnections?.();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[fatal] ${message}`);
  process.exit(1);
});
