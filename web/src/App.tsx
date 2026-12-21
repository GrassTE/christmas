import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { PageLoader, SessionError } from './components/Feedback';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ToastProvider } from './context/ToastContext';
import AdminDashboard from './pages/AdminDashboard';
import AdminLoginPage from './pages/AdminLoginPage';
import LandingPage from './pages/LandingPage';
import NotFoundPage from './pages/NotFoundPage';
import UserDashboard from './pages/UserDashboard';

/** Scroll to top on route change; honour in-page anchors (#join). */
function ScrollToTop() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    if (hash) {
      const id = decodeURIComponent(hash.slice(1));
      const element = document.getElementById(id);
      if (element) {
        element.scrollIntoView({ block: 'start' });
        return;
      }
    }
    window.scrollTo({ top: 0, left: 0 });
  }, [pathname, hash]);
  return null;
}

function UserRoute() {
  const auth = useAuth();
  if (auth.status === 'loading') return <PageLoader label="加载中…" />;
  if (auth.status === 'error') {
    return (
      <SessionError
        message={auth.error ?? '暂时无法确认登录状态，请稍后再试。'}
        onRetry={() => {
          void auth.refreshSession();
        }}
      />
    );
  }
  if (!auth.user) return <Navigate to="/" replace />;
  return <UserDashboard />;
}

function AdminRoute() {
  const auth = useAuth();
  if (auth.status === 'loading') return <PageLoader label="加载中…" />;
  if (auth.status === 'error') {
    return (
      <SessionError
        message={auth.error ?? '暂时无法确认登录状态，请稍后再试。'}
        onRetry={() => {
          void auth.refreshSession();
        }}
      />
    );
  }
  if (!auth.admin) return <Navigate to="/admin/login" replace />;
  return <AdminDashboard />;
}

export default function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <ScrollToTop />
          <a className="skip-link" href="#main-content">
            跳到主要内容
          </a>
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/app" element={<UserRoute />} />
            <Route path="/admin/login" element={<AdminLoginPage />} />
            <Route path="/admin" element={<AdminRoute />} />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
