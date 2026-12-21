import { useEffect, useMemo, useRef, useState } from 'react';
import type { ExchangePhase } from '../lib/types';

export interface CountdownParts {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  /** Milliseconds left (0 when inactive / expired). */
  totalMs: number;
}

const ZERO: CountdownParts = { days: 0, hours: 0, minutes: 0, seconds: 0, totalMs: 0 };

export function splitDuration(ms: number): CountdownParts {
  if (!Number.isFinite(ms) || ms <= 0) return ZERO;
  const totalSeconds = Math.ceil(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return { days, hours, minutes, seconds, totalMs: ms };
}

/**
 * Server-calibrated countdown.
 *
 * `offset = Date.parse(serverTime) - Date.now()` is refreshed whenever a new
 * API payload arrives; the ticking clock is always local time + offset, so a
 * wrong device clock cannot skew the countdown. While phase === 'open' the
 * hook ticks every 250ms and calls onExpire exactly once per deadline when the
 * remaining time reaches zero (the page then refreshes immediately).
 */
export function useCountdown(
  deadlineAt: string | null,
  phase: ExchangePhase,
  serverTime: string | null,
  onExpire?: () => void,
): CountdownParts {
  const offsetRef = useRef<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(0);
  const [synced, setSynced] = useState(false);
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;
  const firedRef = useRef<string | null>(null);

  const deadlineMs = useMemo(() => {
    if (!deadlineAt) return null;
    const parsed = Date.parse(deadlineAt);
    return Number.isFinite(parsed) ? parsed : null;
  }, [deadlineAt]);

  useEffect(() => {
    if (!serverTime) return;
    const serverMs = Date.parse(serverTime);
    if (!Number.isFinite(serverMs)) return;
    offsetRef.current = serverMs - Date.now();
    setNowMs(Date.now() + offsetRef.current);
    setSynced(true);
  }, [serverTime]);

  const active = phase === 'open' && deadlineMs !== null;

  useEffect(() => {
    if (!active || !synced) return;
    setNowMs(Date.now() + (offsetRef.current ?? 0));
    const id = window.setInterval(() => {
      setNowMs(Date.now() + (offsetRef.current ?? 0));
    }, 250);
    return () => window.clearInterval(id);
  }, [active, synced, deadlineMs]);

  const parts = useMemo<CountdownParts>(() => {
    if (!active || deadlineMs === null || !synced) return ZERO;
    return splitDuration(deadlineMs - nowMs);
  }, [active, deadlineMs, nowMs, synced]);

  useEffect(() => {
    if (!active || deadlineMs === null || !synced) return;
    if (firedRef.current !== null && firedRef.current !== deadlineAt) firedRef.current = null;
    if (parts.totalMs <= 0 && firedRef.current !== deadlineAt) {
      firedRef.current = deadlineAt;
      onExpireRef.current?.();
    }
  }, [active, deadlineMs, synced, parts.totalMs, deadlineAt]);

  return parts;
}
