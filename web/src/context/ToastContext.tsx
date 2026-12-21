import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Sparkles, X } from 'lucide-react';

interface ToastContextValue {
  showToast: (message: string) => void;
  dismissToast: () => void;
}

interface ToastItem {
  id: number;
  message: string;
}

const ToastContext = createContext<ToastContextValue | null>(null);

/** A single, gentle toast (role=status) used for copy feedback & notices. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastItem | null>(null);
  const timerRef = useRef<number | null>(null);
  const seqRef = useRef(0);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const dismissToast = useCallback(() => {
    clearTimer();
    setToast(null);
  }, [clearTimer]);

  const showToast = useCallback(
    (message: string) => {
      clearTimer();
      seqRef.current += 1;
      setToast({ id: seqRef.current, message });
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setToast(null);
      }, 3800);
    },
    [clearTimer],
  );

  useEffect(() => clearTimer, [clearTimer]);

  const value = useMemo<ToastContextValue>(
    () => ({ showToast, dismissToast }),
    [showToast, dismissToast],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toast ? (
        <div className="toast-viewport">
          <div className="toast" data-testid="toast" role="status" key={toast.id}>
            <span className="toast__icon" aria-hidden="true">
              <Sparkles size={15} strokeWidth={1.8} />
            </span>
            <span className="toast__text">{toast.message}</span>
            <button type="button" className="toast__close" onClick={dismissToast} aria-label="关闭提示">
              <X size={14} strokeWidth={2.2} aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast 必须在 <ToastProvider> 内使用。');
  return ctx;
}
