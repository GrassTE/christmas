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
import { api, getErrorMessage } from '../lib/api';
import type { AdminInfo, UserInfo } from '../lib/types';

export type AuthStatus = 'loading' | 'ready' | 'error';

interface AuthState {
  status: AuthStatus;
  user: UserInfo | null;
  admin: AdminInfo | null;
  error: string | null;
}

interface AuthContextValue extends AuthState {
  setUser: (user: UserInfo | null) => void;
  setAdmin: (admin: AdminInfo | null) => void;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Holds the two independent cookie sessions (user + admin) for the SPA.
 * A version counter makes sure a slow initial `/api/auth/session` response can
 * never overwrite a fresher login/logout performed while it was in flight.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({
    status: 'loading',
    user: null,
    admin: null,
    error: null,
  });
  const versionRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshSession = useCallback(async () => {
    const version = ++versionRef.current;
    setState((prev) => ({ ...prev, status: 'loading', error: null }));
    try {
      const session = await api.getSession();
      if (!mountedRef.current || version !== versionRef.current) return;
      setState({ status: 'ready', user: session.user, admin: session.admin, error: null });
    } catch (error) {
      if (!mountedRef.current || version !== versionRef.current) return;
      setState((prev) => ({
        ...prev,
        status: 'error',
        error: getErrorMessage(error, '暂时无法确认登录状态，请稍后再试。'),
      }));
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const setUser = useCallback((user: UserInfo | null) => {
    versionRef.current += 1;
    setState((prev) => ({ ...prev, user, status: 'ready', error: null }));
  }, []);

  const setAdmin = useCallback((admin: AdminInfo | null) => {
    versionRef.current += 1;
    setState((prev) => ({ ...prev, admin, status: 'ready', error: null }));
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ ...state, setUser, setAdmin, refreshSession }),
    [state, setUser, setAdmin, refreshSession],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth 必须在 <AuthProvider> 内使用。');
  return ctx;
}
