import { useCallback } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { AuthCard } from '../components/AuthCard';
import { Brand } from '../components/Brand';
import { Countdown } from '../components/Countdown';
import { useAuth } from '../context/AuthContext';
import { usePolling } from '../hooks/usePolling';
import { usePageTitle } from '../hooks/usePageTitle';
import { api, getErrorMessage } from '../lib/api';
import { formatLongDateTime } from '../lib/datetime';
import { PHASE_LABELS, pollIntervalWithDeadline } from '../lib/phase';
import type { ExchangePhase, PublicConfig, UserInfo } from '../lib/types';

export default function LandingPage() {
  usePageTitle('交换礼物');
  const auth = useAuth();
  const navigate = useNavigate();

  const configPoll = usePolling<PublicConfig>((signal) => api.getPublicConfig(signal), {
    getInterval: (data) =>
      data
        ? pollIntervalWithDeadline(data.exchange.phase, data.exchange.deadlineAt, data.serverTime)
        : 5000,
  });
  const config = configPoll.data;
  const timezone = config?.timezone ?? 'Asia/Shanghai';
  const phase: ExchangePhase = config?.exchange.phase ?? 'waiting';
  const registrationOpen = config?.exchange.registrationOpen ?? true;

  const handleAuthenticated = useCallback(
    (user: UserInfo) => {
      auth.setUser(user);
      navigate('/app', { replace: true });
    },
    [auth, navigate],
  );

  // Already signed in → user console. Admin sessions do not interfere.
  if (auth.status === 'ready' && auth.user) {
    return <Navigate to="/app" replace />;
  }

  let countdownCaption: string;
  let deadlineLine: string;
  if (!config) {
    countdownCaption = '加载中…';
    deadlineLine = '正在获取截止时间…';
  } else if (phase === 'open') {
    countdownCaption = '距离截止还有';
    deadlineLine = config.exchange.deadlineAt
      ? `截止时间：${formatLongDateTime(config.exchange.deadlineAt, timezone)}（${timezone}）`
      : '截止时间待公布';
  } else if (phase === 'waiting') {
    countdownCaption = '截止时间待公布';
    deadlineLine = '管理员尚未设置截止时间。';
  } else if (phase === 'pending_draw') {
    countdownCaption = '已到截止时间，正在开奖…';
    deadlineLine = config.exchange.deadlineAt
      ? `截止时间：${formatLongDateTime(config.exchange.deadlineAt, timezone)}（${timezone}）`
      : '正在开奖';
  } else if (phase === 'blocked') {
    countdownCaption = '开奖暂缓，等待管理员处理';
    deadlineLine = config.exchange.deadlineAt
      ? `截止时间：${formatLongDateTime(config.exchange.deadlineAt, timezone)}（${timezone}）`
      : '填写收件信息的人数不足。';
  } else {
    countdownCaption = '本轮已开奖';
    deadlineLine = config.exchange.drawnAt
      ? `开奖时间：${formatLongDateTime(config.exchange.drawnAt, timezone)}（${timezone}）`
      : '本轮已开奖。';
  }

  const eligibleDisplay = config ? String(config.exchange.eligibleCount) : '—';
  const minParticipants = config?.minParticipants ?? 3;

  return (
    <div className="app-shell" data-testid="landing-page">
      <header className="app-header">
        <div className="container header-inner">
          <Brand />
          <nav className="header-nav" aria-label="页面导航">
            <Link to="/admin/login" className="header-link" data-testid="admin-entry-link">
              管理后台
            </Link>
          </nav>
        </div>
      </header>

      <main id="main-content" className="container landing-main" tabIndex={-1}>
        <section className="landing-intro" aria-labelledby="landing-title">
          <p className="landing-kicker">随机礼物交换</p>
          <h1 id="landing-title" className="landing-title">
            交换礼物
          </h1>
          <p className="landing-lead">
            填写收件信息，截止后系统会为所有参与者随机匹配一位送礼对象。每人送出 1 份，也收到 1 份，不送自己，也不互送。
          </p>

          <div className="countdown-panel" aria-labelledby="countdown-caption">
            <div className="countdown-panel__head">
              <p id="countdown-caption" className="countdown-caption" aria-live="polite">
                {countdownCaption}
              </p>
              <span className={`badge phase-badge phase-badge--${config ? phase : 'loading'}`}>
                {config ? PHASE_LABELS[phase] : '加载中'}
              </span>
            </div>
            <Countdown
              deadlineAt={config?.exchange.deadlineAt ?? null}
              phase={phase}
              serverTime={config?.serverTime ?? null}
              onExpire={configPoll.refresh}
              size="lg"
            />
            <p className="countdown-deadline">{deadlineLine}</p>
            {configPoll.error && !config ? (
              <p className="inline-error" role="alert">
                <span>{getErrorMessage(configPoll.error, '无法获取活动状态。')}</span>
                <button type="button" className="link-btn" onClick={configPoll.refresh}>
                  重试
                </button>
              </p>
            ) : null}
          </div>

          <p className="participant-count">
            已有 <strong>{eligibleDisplay}</strong> 人填写收件信息
            <span className="dot-sep" aria-hidden="true">
              ·
            </span>
            至少 {minParticipants} 人可开奖
          </p>

          <div className="rules-block">
            <h2 className="rules-title">规则说明</h2>
            <ul className="rules">
              <li>
                <strong>完全洗牌</strong>
                <span>每人送出 1 份、收到 1 份；不送自己，也不互送。</span>
              </li>
              <li>
                <strong>至少 3 人</strong>
                <span>已填写收件信息的参与者达到 3 位后才会开奖；人数不足时自动暂缓。</span>
              </li>
              <li>
                <strong>隐私加密</strong>
                <span>收件信息加密保存，开奖后只对唯一抽中你的送礼人可见。</span>
              </li>
            </ul>
          </div>
        </section>

        <div className="landing-auth">
          <AuthCard
            registrationOpen={registrationOpen}
            onAuthenticated={handleAuthenticated}
            onConfigStale={configPoll.refresh}
          />
        </div>
      </main>

      <footer className="app-footer">
        <div className="container footer-inner">
          <span>© 2026 交换礼物</span>
          <span className="footer-muted">收件信息仅用于本轮寄送。</span>
        </div>
      </footer>
    </div>
  );
}
