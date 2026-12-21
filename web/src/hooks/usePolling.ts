import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { isAbortError } from '../lib/api';

export interface UsePollingOptions<T> {
  enabled?: boolean;
  /** Delay (ms) before the next poll, computed from the freshest payload. */
  getInterval: (data: T | null) => number;
  onSuccess?: (data: T) => void;
  onError?: (error: unknown) => void;
}

export interface UsePollingResult<T> {
  data: T | null;
  error: unknown;
  /** True until the first request has settled (success or failure). */
  loading: boolean;
  refreshing: boolean;
  /** Trigger an immediate load (countdown hit zero, manual retry, etc.). */
  refresh: () => void;
  setData: Dispatch<SetStateAction<T | null>>;
}

/**
 * Polling + revalidation hook built for this app:
 * - one request in flight at a time; a trigger during a request queues one
 *   follow-up (never a storm);
 * - the next delay is derived from the latest payload (1s while pending_draw,
 *   calm cadence otherwise);
 * - timers pause while the tab is hidden, and visibility/focus trigger an
 *   immediate refresh;
 * - every timer, AbortController and listener is cleaned up on unmount.
 */
export function usePolling<T>(
  loader: (signal: AbortSignal) => Promise<T>,
  options: UsePollingOptions<T>,
): UsePollingResult<T> {
  const { enabled = true } = options;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [refreshing, setRefreshing] = useState(false);

  const dataRef = useRef<T | null>(null);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const triggerRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }

    let disposed = false;
    let timer: number | null = null;
    let inFlight = false;
    let pending = false;
    let firstLoad = true;
    let controller: AbortController | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const schedule = () => {
      clearTimer();
      if (disposed) return;
      const delay = Math.max(400, optionsRef.current.getInterval(dataRef.current));
      timer = window.setTimeout(() => {
        timer = null;
        if (disposed || document.hidden) return;
        void load();
      }, delay);
    };

    const load = async (): Promise<void> => {
      if (disposed) return;
      if (inFlight) {
        pending = true;
        return;
      }
      inFlight = true;
      clearTimer();
      const current = new AbortController();
      controller = current;
      if (firstLoad) setLoading(true);
      else setRefreshing(true);
      try {
        const result = await loaderRef.current(current.signal);
        if (disposed) return;
        firstLoad = false;
        dataRef.current = result;
        setData(result);
        setError(null);
        try {
          optionsRef.current.onSuccess?.(result);
        } catch {
          // A callback problem must never break the polling loop.
        }
      } catch (err) {
        if (disposed || isAbortError(err)) return;
        firstLoad = false;
        setError(err);
        try {
          optionsRef.current.onError?.(err);
        } catch {
          // Ignore callback errors; the error state is already recorded above.
        }
      } finally {
        if (controller === current) controller = null;
        inFlight = false;
        if (!disposed) {
          setLoading(false);
          setRefreshing(false);
          if (pending) {
            pending = false;
            void load();
          } else {
            schedule();
          }
        }
      }
    };

    const trigger = () => {
      if (disposed) return;
      if (inFlight) {
        pending = true;
        return;
      }
      void load();
    };
    triggerRef.current = trigger;

    const onVisibility = () => {
      if (document.hidden) clearTimer();
      else trigger();
    };
    const onFocus = () => {
      if (!document.hidden) trigger();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    setLoading(true);
    void load();

    return () => {
      disposed = true;
      clearTimer();
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      if (triggerRef.current === trigger) triggerRef.current = null;
    };
  }, [enabled]);

  const refresh = useCallback(() => {
    triggerRef.current?.();
  }, []);

  return { data, error, loading, refreshing, refresh, setData };
}
