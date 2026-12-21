import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Brand } from '../components/Brand';
import { FormAlert, PasswordField, TextField } from '../components/FormControls';
import { Spinner } from '../components/Feedback';
import { useAuth } from '../context/AuthContext';
import { usePageTitle } from '../hooks/usePageTitle';
import { api, getErrorMessage, getErrorFields, isApiError } from '../lib/api';
import {
  hasErrors,
  validateAdminLogin,
  type AdminLoginField,
  type FieldErrors,
} from '../lib/validation';

export default function AdminLoginPage() {
  usePageTitle('管理员登录');
  const auth = useAuth();
  const navigate = useNavigate();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<AdminLoginField>>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    const errors = validateAdminLogin({ username, password });
    setFieldErrors(errors);
    if (hasErrors(errors)) {
      setError('请检查填写内容。');
      return;
    }
    setSubmitting(true);
    try {
      const admin = await api.adminLogin({ username: username.trim(), password });
      auth.setAdmin(admin);
      navigate('/admin', { replace: true });
    } catch (err) {
      const fields = getErrorFields(err);
      const message = getErrorMessage(err, '登录没有成功，请稍后再试。');
      if (isApiError(err) && err.status === 401) {
        // 401 = wrong admin credentials: mark both inputs invalid for assistive
        // tech (plus the global alert); 429 and other failures stay global-only.
        setFieldErrors({ username: message, password: message });
      } else {
        setFieldErrors({ username: fields.username, password: fields.password });
      }
      setError(message);
    } finally {
      setSubmitting(false);
    }
  }

  if (auth.status === 'ready' && auth.admin) {
    return <Navigate to="/admin" replace />;
  }

  return (
    <div className="app-shell auth-page" data-testid="admin-login-page">
      <header className="app-header">
        <div className="container header-inner">
          <Brand />
          <Link to="/" className="header-link" data-testid="admin-back-link">
            <ArrowLeft size={14} aria-hidden="true" />
            返回首页
          </Link>
        </div>
      </header>

      <main id="main-content" className="auth-page-main" tabIndex={-1}>
        <div className="card admin-login-card">
          <h1 className="auth-title">管理员登录</h1>
          <p className="auth-sub">登录后可设置截止时间、查看参与者和开奖结果。</p>

          <form className="form-stack" onSubmit={handleSubmit} noValidate aria-label="管理员登录">
            <TextField
              id="admin-username"
              name="username"
              label="管理员用户名"
              value={username}
              onChange={(value) => {
                setUsername(value);
                setError(null);
                setFieldErrors((prev) => ({ ...prev, username: undefined }));
              }}
              testId="admin-username"
              autoComplete="username"
              placeholder="输入管理员用户名"
              error={fieldErrors.username}
              disabled={submitting}
              autoFocus
            />
            <PasswordField
              id="admin-password"
              name="password"
              label="管理员密码"
              value={password}
              onChange={(value) => {
                setPassword(value);
                setError(null);
                setFieldErrors((prev) => ({ ...prev, password: undefined }));
              }}
              testId="admin-password"
              autoComplete="current-password"
              placeholder="输入管理员密码"
              error={fieldErrors.password}
              disabled={submitting}
            />

            <FormAlert message={error} testId="admin-login-error" />

            <button
              type="submit"
              className="btn btn--primary btn--block"
              data-testid="admin-login-submit"
              disabled={submitting}
              aria-busy={submitting}
            >
              {submitting ? (
                <>
                  <Spinner size={16} /> 登录中…
                </>
              ) : (
                '登录'
              )}
            </button>
          </form>

          <p className="auth-foot">仅限管理员使用。</p>
        </div>
      </main>
    </div>
  );
}
