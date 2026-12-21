import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ArrowRight } from 'lucide-react';
import { api, getErrorMessage, getErrorFields, isApiError } from '../lib/api';
import type { UserInfo } from '../lib/types';
import {
  hasErrors,
  normalizeNickname,
  validateLogin,
  validateRegister,
  type FieldErrors,
  type LoginField,
  type RegisterField,
} from '../lib/validation';
import { FormAlert, PasswordField, TextField } from './FormControls';
import { Spinner } from './Feedback';

interface AuthCardProps {
  registrationOpen: boolean;
  onAuthenticated: (user: UserInfo) => void;
  onConfigStale: () => void;
}

type Tab = 'login' | 'register';

const TAB_ORDER: Tab[] = ['login', 'register'];

export function AuthCard({ registrationOpen, onAuthenticated, onConfigStale }: AuthCardProps) {
  const [tab, setTab] = useState<Tab>('login');
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({ login: null, register: null });

  const [loginNickname, setLoginNickname] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginFieldErrors, setLoginFieldErrors] = useState<FieldErrors<LoginField>>({});
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginSubmitting, setLoginSubmitting] = useState(false);

  const [registerNickname, setRegisterNickname] = useState('');
  const [registerPassword, setRegisterPassword] = useState('');
  const [registerConfirm, setRegisterConfirm] = useState('');
  const [registerFieldErrors, setRegisterFieldErrors] = useState<FieldErrors<RegisterField>>({});
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [registerSubmitting, setRegisterSubmitting] = useState(false);

  // When registration closes, never leave the register form on screen.
  useEffect(() => {
    if (!registrationOpen && tab === 'register') setTab('login');
  }, [registrationOpen, tab]);

  function switchTab(next: Tab) {
    if (next === tab) return;
    if (next === 'register' && !registrationOpen) return;
    setTab(next);
    setLoginError(null);
    setLoginFieldErrors({});
    setRegisterError(null);
    setRegisterFieldErrors({});
  }

  function handleTabKeys(event: KeyboardEvent<HTMLButtonElement>) {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    let next: Tab;
    if (event.key === 'Home') next = 'login';
    else if (event.key === 'End') next = registrationOpen ? 'register' : 'login';
    else {
      const index = TAB_ORDER.indexOf(tab);
      const step = event.key === 'ArrowRight' ? 1 : TAB_ORDER.length - 1;
      next = TAB_ORDER[(index + step) % TAB_ORDER.length] ?? 'login';
    }
    if (next === 'register' && !registrationOpen) next = 'login';
    setTab(next);
    tabRefs.current[next]?.focus();
  }

  function clearLoginFieldError(key: LoginField) {
    setLoginFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function clearRegisterFieldError(key: RegisterField) {
    setRegisterFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loginSubmitting) return;
    setLoginError(null);
    const errors = validateLogin({ nickname: loginNickname, password: loginPassword });
    setLoginFieldErrors(errors);
    if (hasErrors(errors)) {
      setLoginError('请检查填写内容。');
      return;
    }
    setLoginSubmitting(true);
    try {
      const user = await api.login({
        nickname: normalizeNickname(loginNickname),
        password: loginPassword,
      });
      onAuthenticated(user);
    } catch (error) {
      const fields = getErrorFields(error);
      const message = getErrorMessage(error, '登录没有成功，请稍后再试。');
      if (isApiError(error) && error.status === 401) {
        // 401 means the credential pair was rejected: mark both fields invalid
        // for assistive tech (aria-invalid), while keeping the global alert.
        setLoginFieldErrors({ nickname: message, password: message });
      } else {
        setLoginFieldErrors({ nickname: fields.nickname, password: fields.password });
      }
      setLoginError(message);
    } finally {
      setLoginSubmitting(false);
    }
  }

  async function handleRegister(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (registerSubmitting) return;
    setRegisterError(null);
    const errors = validateRegister({
      nickname: registerNickname,
      password: registerPassword,
      confirmPassword: registerConfirm,
    });
    setRegisterFieldErrors(errors);
    if (hasErrors(errors)) {
      setRegisterError('请检查填写内容。');
      return;
    }
    setRegisterSubmitting(true);
    try {
      const user = await api.register({
        nickname: normalizeNickname(registerNickname),
        password: registerPassword,
      });
      onAuthenticated(user);
    } catch (error) {
      const fields = getErrorFields(error);
      setRegisterFieldErrors({
        nickname: fields.nickname,
        password: fields.password,
        confirmPassword: undefined,
      });
      setRegisterError(getErrorMessage(error, '注册没有成功，请稍后再试。'));
      if (isApiError(error) && error.code === 'REGISTRATION_CLOSED') onConfigStale();
    } finally {
      setRegisterSubmitting(false);
    }
  }

  return (
    <section className="card auth-card" id="join" aria-labelledby="auth-title">
      <div className="auth-tabs" role="tablist" aria-label="登录或注册">
        <button
          ref={(node) => {
            tabRefs.current.login = node;
          }}
          type="button"
          role="tab"
          id="auth-tab-login"
          aria-selected={tab === 'login'}
          aria-controls="auth-panel-login"
          tabIndex={tab === 'login' ? 0 : -1}
          className={`auth-tab${tab === 'login' ? ' is-active' : ''}`}
          data-testid="tab-login"
          onClick={() => switchTab('login')}
          onKeyDown={handleTabKeys}
        >
          登录
        </button>
        <button
          ref={(node) => {
            tabRefs.current.register = node;
          }}
          type="button"
          role="tab"
          id="auth-tab-register"
          aria-selected={tab === 'register'}
          aria-controls="auth-panel-register"
          tabIndex={tab === 'register' ? 0 : -1}
          className={`auth-tab${tab === 'register' ? ' is-active' : ''}`}
          data-testid="tab-register"
          onClick={() => switchTab('register')}
          onKeyDown={handleTabKeys}
          disabled={!registrationOpen}
          aria-disabled={!registrationOpen}
        >
          注册
        </button>
      </div>

      {!registrationOpen ? (
        <p className="notice notice--info auth-closed-note" role="status">
          本轮注册已结束，已有账号的用户仍可登录。
        </p>
      ) : null}

      {tab === 'login' ? (
        <div
          className="auth-panel"
          role="tabpanel"
          id="auth-panel-login"
          aria-labelledby="auth-tab-login"
          key="login-panel"
        >
          <h2 id="auth-title" className="auth-title">
            登录
          </h2>
          <p className="auth-sub">登录后填写收件信息，参与本轮交换。</p>

          <form
            className="form-stack"
            data-testid="login-form"
            onSubmit={handleLogin}
            noValidate
            aria-label="登录"
          >
            <TextField
              id="login-nickname"
              name="nickname"
              label="昵称"
              value={loginNickname}
              onChange={(value) => {
                setLoginNickname(value);
                setLoginError(null);
                clearLoginFieldError('nickname');
              }}
              testId="login-nickname"
              autoComplete="username"
              placeholder="输入昵称"
              error={loginFieldErrors.nickname}
              disabled={loginSubmitting}
              autoFocus
            />
            <PasswordField
              id="login-password"
              name="password"
              label="密码"
              value={loginPassword}
              onChange={(value) => {
                setLoginPassword(value);
                setLoginError(null);
                clearLoginFieldError('password');
              }}
              testId="login-password"
              autoComplete="current-password"
              placeholder="输入密码"
              error={loginFieldErrors.password}
              disabled={loginSubmitting}
            />
            <FormAlert message={loginError} testId="login-error" />
            <button
              type="submit"
              className="btn btn--primary btn--block"
              data-testid="login-submit"
              disabled={loginSubmitting}
              aria-busy={loginSubmitting}
            >
              {loginSubmitting ? (
                <>
                  <Spinner size={16} /> 登录中…
                </>
              ) : (
                <>
                  登录
                  <ArrowRight size={16} aria-hidden="true" />
                </>
              )}
            </button>
          </form>

          <p className="auth-switch">
            还没有账号？
            <button
              type="button"
              className="link-btn"
              onClick={() => switchTab('register')}
              disabled={!registrationOpen}
            >
              注册
            </button>
          </p>
        </div>
      ) : (
        <div
          className="auth-panel"
          role="tabpanel"
          id="auth-panel-register"
          aria-labelledby="auth-tab-register"
          key="register-panel"
        >
          <h2 id="auth-title" className="auth-title">
            注册
          </h2>
          <p className="auth-sub">注册后即可填写收件信息并参与交换。</p>

          <form
            className="form-stack"
            data-testid="register-form"
            onSubmit={handleRegister}
            noValidate
            aria-label="注册"
          >
            <TextField
              id="register-nickname"
              name="nickname"
              label="昵称"
              value={registerNickname}
              onChange={(value) => {
                setRegisterNickname(value);
                setRegisterError(null);
                clearRegisterFieldError('nickname');
              }}
              testId="register-nickname"
              autoComplete="username"
              placeholder="2–20 个字符"
              hint="2–20 个字符，可使用中文、字母、数字及 _ - · ."
              error={registerFieldErrors.nickname}
              disabled={registerSubmitting}
              autoFocus
            />
            <PasswordField
              id="register-password"
              name="password"
              label="密码"
              value={registerPassword}
              onChange={(value) => {
                setRegisterPassword(value);
                setRegisterError(null);
                clearRegisterFieldError('password');
              }}
              testId="register-password"
              autoComplete="new-password"
              placeholder="8–72 个字符"
              hint="8–72 个字符，请勿在首尾添加空格。"
              error={registerFieldErrors.password}
              disabled={registerSubmitting}
            />
            <PasswordField
              id="register-confirm-password"
              name="confirmPassword"
              label="确认密码"
              value={registerConfirm}
              onChange={(value) => {
                setRegisterConfirm(value);
                setRegisterError(null);
                clearRegisterFieldError('confirmPassword');
              }}
              testId="register-confirm-password"
              autoComplete="new-password"
              placeholder="再次输入密码"
              error={registerFieldErrors.confirmPassword}
              disabled={registerSubmitting}
            />
            <FormAlert message={registerError} testId="register-error" />
            <button
              type="submit"
              className="btn btn--primary btn--block"
              data-testid="register-submit"
              disabled={registerSubmitting}
              aria-busy={registerSubmitting}
            >
              {registerSubmitting ? (
                <>
                  <Spinner size={16} /> 注册中…
                </>
              ) : (
                <>
                  注册并登录
                  <ArrowRight size={16} aria-hidden="true" />
                </>
              )}
            </button>
          </form>

          <p className="auth-switch">
            已有账号？
            <button type="button" className="link-btn" onClick={() => switchTab('login')}>
              登录
            </button>
          </p>
        </div>
      )}

      <p className="auth-foot">收件信息仅用于本轮寄送。</p>
    </section>
  );
}
