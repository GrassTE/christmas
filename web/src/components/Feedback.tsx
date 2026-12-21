import { Link } from 'react-router-dom';
import { LoaderCircle, RefreshCw } from 'lucide-react';
import { Brand } from './Brand';

export function Spinner({ size = 16, className = '' }: { size?: number; className?: string }) {
  return <LoaderCircle size={size} className={`spinner${className ? ` ${className}` : ''}`} aria-hidden="true" />;
}

/** Centered loading state used by route guards and initial page loads. */
export function PageLoader({ label = '加载中…' }: { label?: string }) {
  return (
    <div className="page-loader" role="status" aria-live="polite">
      <Spinner size={22} />
      <p className="page-loader__text">{label}</p>
    </div>
  );
}

/** Shown when the session endpoint itself cannot be reached. */
export function SessionError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="state-page">
      <header className="app-header">
        <div className="container header-inner">
          <Brand />
        </div>
      </header>
      <main id="main-content" className="state-main" tabIndex={-1}>
        <div className="card state-card">
          <h1>无法确认登录状态</h1>
          <p className="muted" role="alert">
            {message || '请稍后再试。'}
          </p>
          <div className="state-actions">
            <button type="button" className="btn btn--primary" onClick={onRetry}>
              <RefreshCw size={15} aria-hidden="true" /> 重试
            </button>
            <Link className="btn btn--secondary" to="/">
              返回首页
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}

interface LoadErrorPanelProps {
  title?: string;
  message?: string;
  onRetry: () => void;
  retrying?: boolean;
}

/** Inline error card for a page whose first data request failed. */
export function LoadErrorPanel({
  title = '加载失败',
  message = '请检查网络后重试。',
  onRetry,
  retrying = false,
}: LoadErrorPanelProps) {
  return (
    <div className="card load-error" role="alert">
      <h2>{title}</h2>
      <p className="muted">{message}</p>
      <button type="button" className="btn btn--primary" onClick={onRetry} disabled={retrying}>
        {retrying ? <Spinner size={15} /> : <RefreshCw size={15} aria-hidden="true" />}
        {retrying ? '重试中…' : '重试'}
      </button>
    </div>
  );
}
