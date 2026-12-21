import { Link } from 'react-router-dom';
import { Brand } from '../components/Brand';
import { usePageTitle } from '../hooks/usePageTitle';

export default function NotFoundPage() {
  usePageTitle('页面不存在');
  return (
    <div className="app-shell" data-testid="not-found-page">
      <header className="app-header">
        <div className="container header-inner">
          <Brand />
        </div>
      </header>
      <main id="main-content" className="not-found-main" tabIndex={-1}>
        <p className="not-found-code">404</p>
        <h1 className="not-found-title">页面不存在</h1>
        <p className="not-found-text">你访问的页面不存在，或者已经被移动。</p>
        <Link to="/" className="btn btn--primary">
          返回首页
        </Link>
      </main>
    </div>
  );
}
