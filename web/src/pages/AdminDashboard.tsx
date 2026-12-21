import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ArrowRight, Check, CircleAlert, LogOut, UserRound } from 'lucide-react';
import { Brand } from '../components/Brand';
import { Countdown } from '../components/Countdown';
import { FormAlert } from '../components/FormControls';
import { LoadErrorPanel, PageLoader, Spinner } from '../components/Feedback';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { usePolling } from '../hooks/usePolling';
import { usePageTitle } from '../hooks/usePageTitle';
import { api, getErrorMessage, isApiError, isUnauthorizedError } from '../lib/api';
import {
  deadlineInputToUtcIso,
  formatDateTimeWithSeconds,
  formatLongDateTime,
  formatShortDateTime,
  timezoneLabel,
  toDeadlineInput,
} from '../lib/datetime';
import { PHASE_LABELS, adminPollIntervalFor } from '../lib/phase';
import type {
  AdminAssignment,
  AdminOverview,
  AdminParticipant,
  ExchangePhase,
} from '../lib/types';

const PHASE_HINTS: Record<ExchangePhase, string> = {
  waiting: '尚未设置截止时间',
  open: '收件信息收集中',
  pending_draw: '正在自动开奖',
  blocked: '人数不足，等待延长',
  drawn: '结果已锁定',
};

const AUDIT_ACTION_LABELS: Record<string, string> = {
  deadline_updated: '截止时间更新',
  countdown_restarted: '重新开始倒计时',
  draw_completed: '完成开奖',
};

const RESTART_DURATIONS = [
  { minutes: 1, label: '1 分钟' },
  { minutes: 5, label: '5 分钟' },
  { minutes: 10, label: '10 分钟' },
  { minutes: 30, label: '30 分钟' },
  { minutes: 60, label: '1 小时' },
  { minutes: 1440, label: '1 天' },
  { minutes: 4320, label: '3 天' },
  { minutes: 10080, label: '7 天' },
] as const;

function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}

interface ShuffleCheck {
  valid: boolean;
  oneOut: boolean;
  oneIn: boolean;
  noSelf: boolean;
  noMutual: boolean;
}

function verifyShuffle(assignments: AdminAssignment[], minParticipants: number): ShuffleCheck {
  const n = assignments.length;
  const givers = new Set(assignments.map((a) => a.giverNickname));
  const recipients = new Set(assignments.map((a) => a.recipientNickname));
  const pairs = new Set(assignments.map((a) => `${a.giverNickname}\u0000${a.recipientNickname}`));
  const oneOut = n > 0 && givers.size === n;
  const oneIn = n > 0 && recipients.size === n;
  const noSelf = assignments.every((a) => a.giverNickname !== a.recipientNickname);
  const noMutual = assignments.every(
    (a) => !pairs.has(`${a.recipientNickname}\u0000${a.giverNickname}`),
  );
  const sameSet = [...givers].every((giver) => recipients.has(giver));
  const enough = n >= minParticipants;
  return {
    valid: oneOut && oneIn && noSelf && noMutual && sameSet && enough,
    oneOut,
    oneIn,
    noSelf,
    noMutual,
  };
}

function drawStatusOf(participant: AdminParticipant, completed: boolean): string {
  if (completed) return participant.includedInDraw ? '已参与' : '未参与';
  return participant.includedInDraw ? '将进入抽签' : '未进入抽签';
}

function AdminHeader({
  username,
  loggingOut,
  onLogout,
}: {
  username: string;
  loggingOut: boolean;
  onLogout: () => void;
}) {
  return (
    <header className="app-header app-header--admin">
      <div className="container header-inner">
        <div className="header-left">
          <Brand to="/admin" ariaLabel="交换礼物 · 管理后台" />
          <span className="header-divider" aria-hidden="true" />
          <span className="header-section">管理后台</span>
        </div>
        <div className="header-right">
          <span className="header-user">
            <UserRound size={15} aria-hidden="true" />
            <span>{username}</span>
          </span>
          <Link to="/" className="header-link">
            查看前台
          </Link>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            data-testid="admin-logout"
            onClick={onLogout}
            disabled={loggingOut}
          >
            {loggingOut ? <Spinner size={14} /> : <LogOut size={14} aria-hidden="true" />}
            {loggingOut ? '退出中…' : '退出'}
          </button>
        </div>
      </div>
    </header>
  );
}

export default function AdminDashboard() {
  usePageTitle('管理后台');
  const auth = useAuth();
  const navigate = useNavigate();
  const toast = useToast();

  const [deadlineInput, setDeadlineInput] = useState('');
  const serverInputRef = useRef('');
  const dirtyRef = useRef(false);
  const [deadlineDirty, setDeadlineDirty] = useState(false);
  const [deadlineError, setDeadlineError] = useState<string | null>(null);
  const [deadlineSuccess, setDeadlineSuccess] = useState<string | null>(null);
  const [savingDeadline, setSavingDeadline] = useState(false);

  const [drawError, setDrawError] = useState<string | null>(null);
  const [drawSuccess, setDrawSuccess] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);

  const [restartDurationMinutes, setRestartDurationMinutes] = useState(10);
  const [restartConfirming, setRestartConfirming] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);
  const [restartSuccess, setRestartSuccess] = useState<string | null>(null);

  const [loggingOut, setLoggingOut] = useState(false);
  const offsetRef = useRef(0);
  const [serverNowMs, setServerNowMs] = useState(0);

  const syncDeadline = useCallback((data: AdminOverview, force = false) => {
    const next = data.exchange.deadlineAt
      ? toDeadlineInput(data.exchange.deadlineAt, data.timezone)
      : '';
    serverInputRef.current = next;
    if (force || !dirtyRef.current) {
      setDeadlineInput(next);
      if (force) {
        dirtyRef.current = false;
        setDeadlineDirty(false);
      }
    }
  }, []);

  const handlePollError = useCallback(
    (error: unknown) => {
      if (isUnauthorizedError(error)) {
        auth.setAdmin(null);
        toast.showToast('管理员登录已失效，请重新登录。');
      }
    },
    [auth, toast],
  );

  const poll = usePolling<AdminOverview>((signal) => api.getAdminOverview(signal), {
    enabled: Boolean(auth.admin),
    getInterval: (data) => adminPollIntervalFor(data?.exchange.phase),
    onSuccess: (data) => syncDeadline(data, false),
    onError: handlePollError,
  });
  const overview = poll.data;

  // Keep the calibrated "server now" used for the live server clock and
  // deadline validation in sync with every overview response. The display
  // ticks locally once per second from that server-derived offset (never from
  // the browser's raw clock).
  useEffect(() => {
    if (!overview) return;
    const serverMs = Date.parse(overview.serverTime);
    if (!Number.isFinite(serverMs)) return;
    offsetRef.current = serverMs - Date.now();
    setServerNowMs(serverMs);
    const timer = window.setInterval(() => {
      setServerNowMs(Date.now() + offsetRef.current);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [overview?.serverTime]);

  function applyOverview(next: AdminOverview, forceDeadline = false) {
    poll.setData(next);
    syncDeadline(next, forceDeadline);
  }

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await api.adminLogout();
      auth.setAdmin(null);
      navigate('/admin/login', { replace: true });
    } catch (error) {
      if (isUnauthorizedError(error)) {
        auth.setAdmin(null);
        navigate('/admin/login', { replace: true });
        return;
      }
      toast.showToast(getErrorMessage(error, '退出失败，请稍后重试。'));
      setLoggingOut(false);
    }
  }

  if (!auth.admin) return <Navigate to="/admin/login" replace />;

  if (!overview) {
    if (poll.error && !poll.loading) {
      return (
        <div className="app-shell">
          <AdminHeader username={auth.admin.username} loggingOut={loggingOut} onLogout={handleLogout} />
          <main id="main-content" className="container page-main" tabIndex={-1}>
            <LoadErrorPanel
              title="加载失败"
              message={getErrorMessage(poll.error, '请检查网络后再试一次。')}
              onRetry={poll.refresh}
              retrying={poll.refreshing}
            />
          </main>
        </div>
      );
    }
    return <PageLoader label="加载中…" />;
  }

  const exchange = overview.exchange;
  const phase = exchange.phase;
  const tz = overview.timezone;
  const minParticipants = overview.minParticipants;
  const participants = overview.participants;
  const assignments = overview.assignments;
  const auditLogs = overview.auditLogs;
  const adminName = overview.admin.username || auth.admin.username;
  const completed = exchange.status === 'completed' || phase === 'drawn';
  const verification = assignments ? verifyShuffle(assignments, minParticipants) : null;
  const missing = Math.max(0, minParticipants - exchange.eligibleCount);
  const serverClockMs = serverNowMs || Date.parse(overview.serverTime);

  const deadlineLabel = exchange.deadlineAt
    ? `${formatLongDateTime(exchange.deadlineAt, tz)} · ${tz}`
    : '尚未设置截止时间';

  const canDraw = phase === 'pending_draw';
  const restartDurationLabel =
    RESTART_DURATIONS.find((option) => option.minutes === restartDurationMinutes)?.label ??
    `${restartDurationMinutes} 分钟`;
  const restartPreviewLabel = formatLongDateTime(
    new Date(serverClockMs + restartDurationMinutes * 60_000).toISOString(),
    tz,
  );

  let drawText: string;
  let drawReason: string;
  if (phase === 'waiting') {
    drawText = '尚未设置截止时间，暂时不能开奖。请先在左侧设置一个未来的截止时间。';
    drawReason = '请先设置截止时间。';
  } else if (phase === 'open') {
    drawText = '截止时间尚未到达。到点后系统会自动完成随机匹配，无需手动操作；如遇延迟可在此补触发。';
    drawReason = '截止时间尚未到达，到点后将自动开奖。';
  } else if (phase === 'pending_draw') {
    drawText = '已到截止时间，系统会在约 1 秒内自动完成随机匹配。如页面没有及时更新，可点击下方按钮补触发。';
    drawReason = '已到截止时间，可以立即开奖。';
  } else if (phase === 'blocked') {
    drawText = `至少需要 ${minParticipants} 位已填写收件信息的参与者才能开奖。请先延长截止时间。`;
    drawReason = `人数不足，无法开奖（当前 ${exchange.eligibleCount} 位 / 至少 ${minParticipants} 位）。`;
  } else {
    drawText = '本轮已开奖，配对结果已锁定，不再接受任何修改。如需再次测试，可在左侧使用「重新开始倒计时」开启新一轮。';
    drawReason = '';
  }

  function handleDeadlineChange(value: string) {
    setDeadlineInput(value);
    const dirty = value !== serverInputRef.current;
    dirtyRef.current = dirty;
    setDeadlineDirty(dirty);
    setDeadlineError(null);
    setDeadlineSuccess(null);
    setRestartConfirming(false);
    setRestartError(null);
    setRestartSuccess(null);
  }

  function handleDeadlineReset() {
    setDeadlineInput(serverInputRef.current);
    dirtyRef.current = false;
    setDeadlineDirty(false);
    setDeadlineError(null);
    setDeadlineSuccess(null);
  }

  async function handleDeadlineSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingDeadline) return;
    setDeadlineError(null);
    setDeadlineSuccess(null);
    setRestartConfirming(false);
    setRestartError(null);
    setRestartSuccess(null);

    const local = deadlineInput.trim();
    if (!local) {
      setDeadlineError('请选择新的截止时间。');
      return;
    }
    const iso = deadlineInputToUtcIso(local, tz);
    if (!iso) {
      setDeadlineError('截止时间格式不正确，请重新选择。');
      return;
    }
    const targetMs = Date.parse(iso);
    const serverNowMs = Date.now() + offsetRef.current;
    if (!Number.isFinite(targetMs) || targetMs <= serverNowMs + 1000) {
      setDeadlineError('截止时间必须晚于当前时间。');
      return;
    }

    setSavingDeadline(true);
    try {
      const next = await api.updateDeadline(iso);
      applyOverview(next, true);
      setDeadlineSuccess('截止时间已保存，倒计时已更新。');
      setDrawError(null);
      setDrawSuccess(null);
    } catch (error) {
      setDeadlineError(getErrorMessage(error, '截止时间没有保存成功，请稍后再试。'));
      if (isApiError(error) && (error.status === 409 || error.status === 400)) {
        poll.refresh();
      }
    } finally {
      setSavingDeadline(false);
    }
  }

  async function handleDraw() {
    if (drawing || !canDraw) return;
    setDrawError(null);
    setDrawSuccess(null);
    setRestartConfirming(false);
    setRestartError(null);
    setRestartSuccess(null);
    setDrawing(true);
    try {
      const next = await api.drawNow();
      applyOverview(next, false);
      setDeadlineSuccess(null);
      setDrawSuccess('开奖完成，配对结果已保存。');
    } catch (error) {
      setDrawError(getErrorMessage(error, '开奖没有完成，请稍后再试。'));
      if (isApiError(error) && error.status === 409) poll.refresh();
    } finally {
      setDrawing(false);
    }
  }

  function handleRestartRequest() {
    setRestartError(null);
    setRestartSuccess(null);
    setRestartConfirming(true);
  }

  function handleRestartCancel() {
    if (restarting) return;
    setRestartConfirming(false);
    setRestartError(null);
  }

  async function handleRestartConfirm() {
    if (restarting) return;
    setRestarting(true);
    setRestartError(null);
    setRestartSuccess(null);
    try {
      const next = await api.restartCountdown(restartDurationMinutes);
      applyOverview(next, true);
      setRestartConfirming(false);
      setDeadlineError(null);
      setDeadlineSuccess(null);
      setDrawError(null);
      setDrawSuccess(null);
      const when = next.exchange.deadlineAt
        ? formatLongDateTime(next.exchange.deadlineAt, tz)
        : '已设置';
      const message = `倒计时已重新开始，新的截止时间为 ${when}（${tz}）。`;
      setRestartSuccess(message);
      toast.showToast(message);
    } catch (error) {
      if (isUnauthorizedError(error)) {
        auth.setAdmin(null);
        toast.showToast('管理员登录已失效，请重新登录。');
        return;
      }
      setRestartError(getErrorMessage(error, '重新开始倒计时失败，请稍后再试。'));
      if (isApiError(error) && error.status === 409) poll.refresh();
    } finally {
      setRestarting(false);
    }
  }

  return (
    <div className="app-shell" data-testid="admin-dashboard">
      <AdminHeader username={adminName} loggingOut={loggingOut} onLogout={handleLogout} />

      <main id="main-content" className="container page-main page-main--wide" tabIndex={-1}>
        <div className="page-head">
          <div>
            <h1 className="page-title">活动管理</h1>
            <p className="page-sub">
              所有时间按 {timezoneLabel(tz)} 显示和填写（活动时区：{tz}）
            </p>
          </div>
          <div className="server-clock" role="group" aria-label="服务器时间">
            <span className="server-clock__label">服务器时间</span>
            <time
              className="server-clock__value"
              data-testid="admin-server-time"
              dateTime={new Date(serverClockMs).toISOString()}
            >
              {formatDateTimeWithSeconds(serverClockMs, tz)}
            </time>
            <span className="server-clock__zone">
              {timezoneLabel(tz)} · {tz}
            </span>
          </div>
        </div>

        {poll.error ? (
          <div className="notice notice--danger sync-warning" role="status">
            <span>刷新失败，当前显示的数据可能不是最新状态。</span>
            <button type="button" className="link-btn" onClick={poll.refresh}>
              重试
            </button>
          </div>
        ) : null}

        {/* Statistics */}
        <div className="stats-grid">
          <div className="card stat-card">
            <p className="stat-label">已注册用户</p>
            <p className="stat-value">
              <strong data-testid="admin-stat-registered">{exchange.registeredCount}</strong>
              <span className="stat-unit">人</span>
            </p>
          </div>
          <div className="card stat-card">
            <p className="stat-label">已填写收件信息</p>
            <p className="stat-value">
              <strong data-testid="admin-stat-eligible">{exchange.eligibleCount}</strong>
              <span className="stat-unit">人</span>
            </p>
          </div>
          <div className="card stat-card">
            <p className="stat-label">待补充</p>
            <p className="stat-value">
              <strong data-testid="admin-stat-incomplete">{exchange.incompleteCount}</strong>
              <span className="stat-unit">人</span>
            </p>
          </div>
          <div className="card stat-card">
            <p className="stat-label">当前阶段</p>
            <p className="stat-value stat-value--phase" data-testid="admin-stat-phase">
              {PHASE_LABELS[phase]}
            </p>
            <p className="stat-hint">{PHASE_HINTS[phase]}</p>
          </div>
        </div>

        <div className="admin-row admin-row--top">
          {/* Deadline */}
          <section className="card" aria-labelledby="admin-deadline-title">
            <div className="card-head">
              <h2 id="admin-deadline-title" className="card-title">
                截止时间
              </h2>
              <span className="card-count">到点自动开奖</span>
            </div>

            <div className="deadline-summary">
              <div>
                <p className="field__label">当前截止时间</p>
                <p className="deadline-value" data-testid="admin-deadline-label">
                  {deadlineLabel}
                </p>
                <p className="hint">
                  {timezoneLabel(tz)} · {tz}
                </p>
              </div>
              <div className="deadline-countdown">
                <p className="field__label">
                  {phase === 'drawn' ? '本轮已开奖' : phase === 'waiting' ? '倒计时' : '距离截止'}
                </p>
                <Countdown
                  deadlineAt={exchange.deadlineAt}
                  phase={phase}
                  serverTime={overview.serverTime}
                  onExpire={poll.refresh}
                  size="md"
                />
              </div>
            </div>

            {phase === 'blocked' ? (
              <div className="notice notice--danger" role="status">
                <strong>人数不足，开奖暂缓</strong>
                <span>
                  至少 {minParticipants} 位已填写收件信息的参与者才可开奖，延长截止时间后可继续收集。目前已有{' '}
                  {exchange.eligibleCount} 位，还差 {missing} 位。
                </span>
              </div>
            ) : null}

            {phase === 'pending_draw' ? (
              <div className="notice notice--info" role="status">
                <strong>已到截止时间，正在自动开奖</strong>
                <span>系统会在约 1 秒内完成随机匹配；如未及时更新，可在右侧点击「立即开奖」。</span>
              </div>
            ) : null}

            {phase === 'waiting' ? (
              <div className="notice notice--info" role="status">
                <strong>尚未设置截止时间</strong>
                <span>设置一个未来的时间后，活动会进入「征集中」并开始倒计时。</span>
              </div>
            ) : null}

            {phase === 'drawn' ? (
              <div className="notice notice--info" role="status">
                <strong>本轮已开奖，截止时间已锁定</strong>
                <span>
                  {exchange.drawnAt
                    ? `开奖时间：${formatLongDateTime(exchange.drawnAt, tz)}（${tz}）`
                    : '开奖结果已保存。'}
                  {' '}如需再次测试，可使用下方「重新开始倒计时」开启新一轮（会清除本轮配对结果与快递单号，保留账号与收件信息）。
                </span>
              </div>
            ) : null}

            {phase !== 'drawn' ? (
              <form
                className="form-stack"
                data-testid="admin-deadline-form"
                onSubmit={handleDeadlineSubmit}
                noValidate
                aria-label="设置新的截止时间"
              >
                <div className="field">
                  <div className="field__label-row">
                    <label htmlFor="admin-deadline-input" className="field__label">
                      新的截止时间
                    </label>
                    <span className={`field__counter${deadlineDirty ? ' field__counter--dirty' : ''}`}>
                      {deadlineDirty ? '有未保存的修改' : '已同步'}
                    </span>
                  </div>
                  <input
                    id="admin-deadline-input"
                    name="deadlineAt"
                    type="datetime-local"
                    step={60}
                    value={deadlineInput}
                    onChange={(event) => handleDeadlineChange(event.target.value)}
                    className="text-input"
                    data-testid="admin-deadline-input"
                    aria-invalid={deadlineError ? true : undefined}
                    aria-describedby="admin-deadline-hint"
                    disabled={savingDeadline}
                  />
                  <p id="admin-deadline-hint" className="field__hint">
                    请按 {timezoneLabel(tz)} 填写，保存时会自动换算为 UTC。
                    {phase === 'blocked' ? ' 选择一个未来时间，即可重新开放收集。' : ''}
                  </p>
                </div>

                <div className="form-actions">
                  <button
                    type="submit"
                    className="btn btn--primary"
                    data-testid="admin-deadline-submit"
                    disabled={savingDeadline}
                    aria-busy={savingDeadline}
                  >
                    {savingDeadline ? (
                      <>
                        <Spinner size={15} /> 保存中…
                      </>
                    ) : (
                      '保存截止时间'
                    )}
                  </button>
                  {deadlineDirty ? (
                    <button
                      type="button"
                      className="btn btn--secondary"
                      onClick={handleDeadlineReset}
                      disabled={savingDeadline}
                    >
                      恢复为当前值
                    </button>
                  ) : null}
                </div>

                <FormAlert message={deadlineError} testId="admin-deadline-error" />
                <FormAlert message={deadlineSuccess} testId="admin-deadline-success" tone="success" />
              </form>
            ) : null}

            <div className="restart-panel" data-testid="admin-restart-panel">
              <div className="restart-panel__row">
                <div className="restart-panel__intro">
                  <h3 className="restart-panel__title">重新开始倒计时</h3>
                  <p className="hint">
                    一键开启新一轮：清除本轮配对结果与快递单号，恢复为未开奖并重新开放注册；保留账号、登录状态和已填写的收件信息。
                  </p>
                </div>
                <div className="restart-controls">
                  <div className="restart-duration-field">
                    <label htmlFor="admin-restart-duration" className="field__label">
                      倒计时时长
                    </label>
                    <select
                      id="admin-restart-duration"
                      name="restartDurationMinutes"
                      className="text-input select-input restart-duration"
                      data-testid="admin-restart-duration"
                      value={restartDurationMinutes}
                      onChange={(event) => {
                        setRestartDurationMinutes(Number(event.target.value));
                        setRestartError(null);
                        setRestartSuccess(null);
                      }}
                      disabled={restarting}
                    >
                      {RESTART_DURATIONS.map((option) => (
                        <option key={option.minutes} value={option.minutes}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    className="btn btn--secondary"
                    data-testid="admin-restart-button"
                    onClick={handleRestartRequest}
                    disabled={
                      restarting ||
                      restartConfirming ||
                      savingDeadline ||
                      drawing
                    }
                  >
                    {restarting ? (
                      <>
                        <Spinner size={14} /> 重新开始中…
                      </>
                    ) : (
                      '重新开始倒计时'
                    )}
                  </button>
                </div>
              </div>

              {restartConfirming ? (
                <div
                  className="restart-confirm"
                  role="alertdialog"
                  aria-labelledby="admin-restart-confirm-title"
                  aria-describedby="admin-restart-confirm-desc"
                >
                  <p id="admin-restart-confirm-title">
                    <strong>确认开启新一轮？</strong>
                  </p>
                  <p id="admin-restart-confirm-desc">
                    将重新开始 {restartDurationLabel} 的倒计时，并清除本轮配对结果和已提交的快递单号、恢复为未开奖、重新开放注册。
                  </p>
                  <p>
                    保留现有账号、登录状态与已填写的收件信息；历史操作日志保留。新截止时间约为{' '}
                    {restartPreviewLabel}（{timezoneLabel(tz)}）。
                  </p>
                  <p className="restart-confirm__warning">此操作清除的配对结果和快递单号无法恢复。</p>
                  <div className="restart-confirm__actions">
                    <button
                      type="button"
                      className="btn btn--primary"
                      data-testid="admin-restart-confirm"
                      onClick={() => void handleRestartConfirm()}
                      disabled={restarting}
                      aria-busy={restarting}
                    >
                      {restarting ? (
                        <>
                          <Spinner size={15} /> 重新开始中…
                        </>
                      ) : (
                        '确认重新开始'
                      )}
                    </button>
                    <button
                      type="button"
                      className="btn btn--secondary"
                      data-testid="admin-restart-cancel"
                      onClick={handleRestartCancel}
                      disabled={restarting}
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : null}

              <FormAlert message={restartError} testId="admin-restart-error" />
              <FormAlert message={restartSuccess} testId="admin-restart-success" tone="success" />
            </div>
          </section>

          {/* Draw */}
          <section className="card" aria-labelledby="admin-draw-title">
            <div className="card-head">
              <h2 id="admin-draw-title" className="card-title">
                开奖
              </h2>
              <span className="card-count">自动 + 手动</span>
            </div>

            <p className="card-desc">{drawText}</p>

            {phase !== 'drawn' ? (
              <>
                <button
                  type="button"
                  className="btn btn--primary btn--block"
                  data-testid="admin-draw-button"
                  onClick={handleDraw}
                  disabled={!canDraw || drawing}
                  aria-busy={drawing}
                  aria-describedby="admin-draw-reason"
                >
                  {drawing ? (
                    <>
                      <Spinner size={15} /> 开奖中…
                    </>
                  ) : (
                    '立即开奖'
                  )}
                </button>
                <p id="admin-draw-reason" className="hint hint--center">
                  {drawReason}
                </p>
              </>
            ) : null}

            <FormAlert message={drawError} testId="admin-draw-error" />
            <FormAlert message={drawSuccess} testId="admin-draw-success" tone="success" />

            <p className="hint">到点后系统会自动开奖；此按钮用于补触发。开奖结果永久锁定。</p>
          </section>
        </div>

        {/* Participants */}
        <section className="card" aria-labelledby="admin-participants-title">
          <div className="card-head">
            <h2 id="admin-participants-title" className="card-title">
              参与者
            </h2>
            <span className="card-count">共 {participants.length} 人</span>
          </div>
          <p className="card-desc">仅显示昵称和填写状态；不显示收件人姓名、电话或地址。</p>

          <div
            className="table-wrap"
            data-testid="admin-participants"
            role="region"
            aria-label="参与者列表，可横向滚动"
            tabIndex={0}
          >
            {participants.length === 0 ? (
              <p className="empty">暂无参与者。</p>
            ) : (
              <table className="table">
                <caption className="sr-only">参与者列表（仅昵称、时间与填写状态）</caption>
                <thead>
                  <tr>
                    <th scope="col">昵称</th>
                    <th scope="col">注册时间</th>
                    <th scope="col">收件信息</th>
                    <th scope="col">更新时间</th>
                    <th scope="col">抽签状态</th>
                  </tr>
                </thead>
                <tbody>
                  {participants.map((participant, index) => (
                    <tr key={`${participant.nickname}-${index}`}>
                      <td className="cell-nickname">{participant.nickname}</td>
                      <td>
                        {participant.registeredAt ? (
                          <time dateTime={participant.registeredAt}>
                            {formatShortDateTime(participant.registeredAt, tz)}
                          </time>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        <span
                          className={`tag ${
                            participant.hasShippingInfo ? 'tag--accent' : 'tag--neutral'
                          }`}
                        >
                          {participant.hasShippingInfo ? '已填写' : '待填写'}
                        </span>
                      </td>
                      <td>
                        {participant.shippingUpdatedAt ? (
                          <time dateTime={participant.shippingUpdatedAt}>
                            {formatShortDateTime(participant.shippingUpdatedAt, tz)}
                          </time>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td className={participant.includedInDraw ? undefined : 'muted'}>
                        {drawStatusOf(participant, completed)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>

        <div className="admin-row admin-row--bottom">
          {/* Assignments */}
          <section className="card" aria-labelledby="admin-assignments-title">
            <div className="card-head">
              <h2 id="admin-assignments-title" className="card-title">
                开奖结果
              </h2>
              <span className="card-count">{assignments ? `${assignments.length} 组配对` : '尚未开奖'}</span>
            </div>

            <div className="assignments" data-testid="admin-assignments">
              {!assignments ? (
                <>
                  <p className="empty">尚未开奖。开奖后将在这里显示完整配对，并自动校验洗牌结果。</p>
                  <p className="hint">校验项：每人送出 1 份、每人收到 1 份、无自送、无互送。</p>
                </>
              ) : (
                <>
                  {verification ? (
                    <>
                      <div
                        className={`verify ${verification.valid ? 'verify--ok' : 'verify--bad'}`}
                        role={verification.valid ? 'status' : 'alert'}
                      >
                        {verification.valid ? (
                          <Check size={16} aria-hidden="true" />
                        ) : (
                          <CircleAlert size={16} aria-hidden="true" />
                        )}
                        <p>
                          {verification.valid
                            ? '完整洗牌已验证：每人送出 1 份、每人收到 1 份、无自送、无互送'
                            : '配对数据未通过自动校验，请人工核对后再发布。'}
                        </p>
                      </div>

                      <ul className="verify-list" aria-label="洗牌校验项">
                        <li className={verification.oneOut ? 'is-ok' : 'is-bad'}>
                          <Check size={12} aria-hidden="true" /> 每人送出 1 份
                        </li>
                        <li className={verification.oneIn ? 'is-ok' : 'is-bad'}>
                          <Check size={12} aria-hidden="true" /> 每人收到 1 份
                        </li>
                        <li className={verification.noSelf ? 'is-ok' : 'is-bad'}>
                          <Check size={12} aria-hidden="true" /> 无自送
                        </li>
                        <li className={verification.noMutual ? 'is-ok' : 'is-bad'}>
                          <Check size={12} aria-hidden="true" /> 无互送
                        </li>
                      </ul>
                    </>
                  ) : null}

                  <ol className="mapping-list" aria-label="送出者与收礼者的配对">
                    {assignments.map((assignment, index) => (
                      <li
                        className="mapping-row"
                        key={`${assignment.giverNickname}-${assignment.recipientNickname}-${index}`}
                      >
                        <span className="mapping-giver">{assignment.giverNickname}</span>
                        <span className="mapping-arrow" aria-hidden="true">
                          <ArrowRight size={15} />
                          <span className="sr-only">送给</span>
                        </span>
                        <span className="mapping-recipient">{assignment.recipientNickname}</span>
                      </li>
                    ))}
                  </ol>

                  <p className="hint">
                    仅显示昵称，不含任何收件信息。
                    {exchange.drawnAt
                      ? ` 开奖时间：${formatLongDateTime(exchange.drawnAt, tz)}（${tz}）。`
                      : ''}
                  </p>
                </>
              )}
            </div>
          </section>

          {/* Audit log */}
          <section className="card" aria-labelledby="admin-audit-title">
            <div className="card-head">
              <h2 id="admin-audit-title" className="card-title">
                操作记录
              </h2>
              <span className="card-count">最近 {auditLogs.length} 条</span>
            </div>
            <p className="card-desc">记录截止时间调整、开奖等操作，不包含任何收件信息。</p>

            <div data-testid="admin-audit-log">
              {auditLogs.length === 0 ? (
                <p className="empty">暂无操作记录。</p>
              ) : (
                <ol className="log-list">
                  {auditLogs.map((log) => (
                    <li className="log-item" key={log.id}>
                      <div className="log-meta">
                        <time dateTime={log.createdAt}>
                          {log.createdAt ? formatShortDateTime(log.createdAt, tz) : '—'}
                        </time>
                        <span className="log-actor">
                          {log.actor === 'system' ? '系统 (system)' : log.actor}
                        </span>
                        <span className="log-action">{auditActionLabel(log.action)}</span>
                      </div>
                      <p className="log-summary">{log.summary}</p>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </section>
        </div>
      </main>

      <footer className="app-footer">
        <div className="container footer-inner">
          <span>© 2026 交换礼物</span>
          <span className="footer-muted">管理后台 · 仅限管理员使用</span>
        </div>
      </footer>
    </div>
  );
}
