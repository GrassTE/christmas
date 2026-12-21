import type { ExchangePhase } from './types';

/** Human labels shared by the user console, landing countdown and admin desk. */
export const PHASE_LABELS: Record<ExchangePhase, string> = {
  waiting: '等待设置',
  open: '征集中',
  pending_draw: '即将开奖',
  blocked: '人数不足',
  drawn: '已开奖',
};

export const PHASE_ORDER: readonly ExchangePhase[] = ['waiting', 'open', 'pending_draw', 'blocked', 'drawn'];

export function isEditablePhase(phase: ExchangePhase): boolean {
  return phase === 'waiting' || phase === 'open';
}

/**
 * Polling cadence for the landing page and the user console.
 * pending_draw is tense — poll about once a second; calm phases every 5–8s;
 * drawn results are locked, so a slower sync is enough.
 */
export function pollIntervalFor(phase: ExchangePhase | null | undefined): number {
  switch (phase) {
    case 'pending_draw':
      return 1000;
    case 'blocked':
      return 4000;
    case 'open':
      return 6000;
    case 'waiting':
      return 7000;
    case 'drawn':
      return 12000;
    default:
      return 5000;
  }
}

/**
 * When the clock is about to strike (or just has), tighten the cadence to 1s
 * so a server that is a beat behind still flips the UI immediately.
 */
export function pollIntervalWithDeadline(
  phase: ExchangePhase | null | undefined,
  deadlineAt: string | null | undefined,
  serverTime: string | null | undefined,
): number {
  if (phase === 'open' && deadlineAt && serverTime) {
    const remaining = Date.parse(deadlineAt) - Date.parse(serverTime);
    if (Number.isFinite(remaining) && remaining <= 1500) return 1000;
  }
  return pollIntervalFor(phase);
}

/** Admin desk polls every ~3s; a touch faster while the draw is in flight. */
export function adminPollIntervalFor(phase: ExchangePhase | null | undefined): number {
  return phase === 'pending_draw' ? 1500 : 3000;
}
