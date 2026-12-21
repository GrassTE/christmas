import type { Pool } from 'mysql2/promise';
import type { AppConfig } from './config.js';
import { MIN_PARTICIPANTS } from './constants.js';
import { getNowMs, one } from './db.js';
import { drawNow } from './exchange.js';
import { AppError } from './errors.js';

interface SchedulerStateRow {
  status: 'collecting' | 'completed';
  deadline_at: Date | string | null;
}

function toMs(value: Date | string | null): number | null {
  if (value === null) return null;
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * One scheduler tick. Fast-path read decides whether a draw is due; drawNow
 * performs the authoritative checks again inside a row-locked transaction.
 * Returns true when this tick completed a draw.
 */
export async function runSchedulerTick(pool: Pool, config: AppConfig): Promise<boolean> {
  const nowMs = await getNowMs(pool);
  const state = await one<SchedulerStateRow>(
    pool,
    'SELECT status, deadline_at FROM exchange_state WHERE id = 1',
  );
  if (!state || state.status !== 'collecting') return false;
  const deadlineMs = toMs(state.deadline_at);
  if (deadlineMs === null || nowMs < deadlineMs) return false;

  const countRow = await one<{ c: number | string }>(
    pool,
    'SELECT COUNT(*) AS c FROM shipping_profiles',
  );
  if (Number(countRow?.c ?? 0) < MIN_PARTICIPANTS) return false;

  try {
    const result = await drawNow(pool, config, { kind: 'system', username: 'system' });
    console.log(`[scheduler] automatic draw completed for ${result.assignmentCount} participants`);
    return true;
  } catch (error) {
    if (error instanceof AppError) {
      const expected = new Set([
        'ALREADY_DRAWN',
        'DEADLINE_NOT_REACHED',
        'INSUFFICIENT_PARTICIPANTS',
        'NO_DEADLINE',
      ]);
      if (expected.has(error.code)) return false;
    }
    throw error;
  }
}

export interface SchedulerHandle {
  stop: () => void;
  tickNow: () => Promise<boolean>;
}

export function startScheduler(
  pool: Pool,
  config: AppConfig,
  intervalMs = 1000,
): SchedulerHandle {
  let stopped = false;
  let inFlight = false;

  const tick = async (): Promise<boolean> => {
    if (stopped || inFlight) return false;
    inFlight = true;
    try {
      return await runSchedulerTick(pool, config);
    } catch (error) {
      // Never log payloads. Scheduler failures should be visible but must not
      // crash the HTTP server; the next tick retries idempotently.
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[scheduler] tick failed: ${message}`);
      return false;
    } finally {
      inFlight = false;
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, intervalMs);
  timer.unref?.();

  // Catch up immediately after a restart or a cold start at/after the deadline.
  void tick();

  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
    tickNow: tick,
  };
}
