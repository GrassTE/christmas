import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Check, Clock3, Copy, Lock, LogOut, UserRound } from 'lucide-react';
import { Brand } from '../components/Brand';
import { Countdown } from '../components/Countdown';
import { FormAlert, TextAreaField, TextField } from '../components/FormControls';
import { LoadErrorPanel, PageLoader, Spinner } from '../components/Feedback';
import { IncomingTrackingCard, OutgoingTrackingCard } from '../components/TrackingPanels';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { usePolling } from '../hooks/usePolling';
import { usePageTitle } from '../hooks/usePageTitle';
import {
  api,
  getErrorMessage,
  getErrorFields,
  isApiError,
  isUnauthorizedError,
} from '../lib/api';
import { copyTextToClipboard, selectElementText } from '../lib/clipboard';
import {
  formatLongDateTime,
  formatShortDateTime,
  greetingFor,
} from '../lib/datetime';
import { PHASE_LABELS, isEditablePhase, pollIntervalWithDeadline } from '../lib/phase';
import type {
  AssignmentInfo,
  ExchangePhase,
  MeInfo,
  ShippingInfo,
  TrackingInfo,
  TrackingSaveResult,
} from '../lib/types';
import {
  addressCharCount,
  hasErrors,
  normalizeShippingValues,
  validateShipping,
  type FieldErrors,
  type ShippingField,
  type ShippingValues,
} from '../lib/validation';

const EMPTY_FORM: ShippingValues = { recipientName: '', recipientPhone: '', shippingAddress: '' };

function sameAsSaved(next: ShippingValues, saved: ShippingInfo | null): boolean {
  if (!saved) {
    return next.recipientName === '' && next.recipientPhone === '' && next.shippingAddress === '';
  }
  return (
    next.recipientName === saved.recipientName &&
    next.recipientPhone === saved.recipientPhone &&
    next.shippingAddress === saved.shippingAddress
  );
}

function ReadonlyShipping({ me, phase }: { me: MeInfo; phase: ExchangePhase }) {
  const pending = phase === 'pending_draw';
  return (
    <div className="readonly-block">
      <p className="muted-note" data-testid="shipping-readonly-note" role="status">
        <Lock size={14} aria-hidden="true" />
        <span>
          {pending
            ? '收件信息已锁定，开奖完成前不可修改。'
            : '截止时间已到，收件信息已锁定，当前不可修改。'}
        </span>
      </p>
      {me.shipping ? (
        <dl className="kv kv--compact">
          <div className="kv-row">
            <dt>收件人</dt>
            <dd>{me.shipping.recipientName}</dd>
          </div>
          <div className="kv-row">
            <dt>手机号</dt>
            <dd>{me.shipping.recipientPhone}</dd>
          </div>
          <div className="kv-row">
            <dt>收件地址</dt>
            <dd className="address-text">{me.shipping.shippingAddress}</dd>
          </div>
        </dl>
      ) : (
        <p className="muted">你还没有填写收件信息。</p>
      )}
    </div>
  );
}

function AssignmentCard({
  assignment,
  timezone,
}: {
  assignment: AssignmentInfo;
  timezone: string;
}) {
  const toast = useToast();
  const addressRef = useRef<HTMLParagraphElement | null>(null);

  async function handleCopyAddress() {
    const ok = await copyTextToClipboard(assignment.shippingAddress);
    if (ok) {
      toast.showToast('已复制收件地址。');
    } else {
      selectElementText(addressRef.current);
      toast.showToast('复制失败，已选中地址，请手动复制。');
    }
  }

  async function handleCopyPhone() {
    const ok = await copyTextToClipboard(assignment.recipientPhone);
    toast.showToast(ok ? '已复制手机号。' : '复制失败，请手动选择手机号复制。');
  }

  return (
    <section className="card assignment-card" data-testid="assignment-card" aria-labelledby="assignment-title">
      <div className="card-head">
        <h2 id="assignment-title" className="card-title">
          你的送礼对象
        </h2>
      </div>

      <p className="assignment-nickname" data-testid="recipient-nickname">
        {assignment.recipientNickname}
      </p>
      <p className="card-desc">请为 TA 准备一份礼物，并寄往以下地址。</p>

      <dl className="kv">
        <div className="kv-row">
          <dt>收件人</dt>
          <dd data-testid="recipient-name">{assignment.recipientName}</dd>
        </div>
        <div className="kv-row">
          <dt>手机号</dt>
          <dd className="kv-phone">
            <span data-testid="recipient-phone">{assignment.recipientPhone}</span>
            <button
              type="button"
              className="link-btn link-btn--icon"
              onClick={handleCopyPhone}
              data-testid="copy-phone"
              aria-label="复制手机号"
            >
              <Copy size={13} aria-hidden="true" />
              复制
            </button>
          </dd>
        </div>
        <div className="kv-row kv-row--address">
          <dt>收件地址</dt>
          <dd>
            <p className="address-text" data-testid="recipient-address" ref={addressRef}>
              {assignment.shippingAddress}
            </p>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              data-testid="copy-address"
              onClick={handleCopyAddress}
            >
              <Copy size={14} aria-hidden="true" />
              复制收件地址
            </button>
          </dd>
        </div>
      </dl>

      <p className="card-note">
        <Lock size={14} aria-hidden="true" />
        <span>请保护对方隐私，信息仅用于本次寄送，不要转发或另作他用。请尽快寄出。</span>
      </p>
      {assignment.drawnAt ? (
        <p className="hint">开奖时间：{formatShortDateTime(assignment.drawnAt, timezone)}</p>
      ) : null}
    </section>
  );
}

export default function UserDashboard() {
  usePageTitle('我的参与');
  const auth = useAuth();
  const navigate = useNavigate();
  const toast = useToast();

  const [form, setForm] = useState<ShippingValues>(EMPTY_FORM);
  const dirtyRef = useRef(false);
  const [formDirty, setFormDirty] = useState(false);
  const [formErrors, setFormErrors] = useState<FieldErrors<ShippingField>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [refreshingTracking, setRefreshingTracking] = useState(false);
  const lastAutoTrackingRefreshRef = useRef(0);

  const hydrateForm = useCallback((data: MeInfo) => {
    if (dirtyRef.current) return;
    const shipping = data.shipping;
    setForm({
      recipientName: shipping?.recipientName ?? '',
      recipientPhone: shipping?.recipientPhone ?? '',
      shippingAddress: shipping?.shippingAddress ?? '',
    });
  }, []);

  const handlePollError = useCallback(
    (error: unknown) => {
      if (isUnauthorizedError(error)) {
        auth.setUser(null);
        toast.showToast('登录已失效，请重新登录。');
      }
    },
    [auth, toast],
  );

  const poll = usePolling<MeInfo>((signal) => api.getMe(signal), {
    enabled: Boolean(auth.user),
    getInterval: (data) =>
      data
        ? pollIntervalWithDeadline(data.exchange.phase, data.exchange.deadlineAt, data.serverTime)
        : 5000,
    onSuccess: hydrateForm,
    onError: handlePollError,
  });
  const me = poll.data;
  const nickname = me?.user.nickname ?? auth.user?.nickname ?? '';

  function handleTrackingSaved(result: TrackingSaveResult) {
    poll.setData((prev) =>
      prev ? { ...prev, tracking: result.tracking, serverTime: result.serverTime } : prev,
    );
  }

  async function refreshTrackingFromServer(notify: boolean) {
    if (refreshingTracking) return;
    setRefreshingTracking(true);
    try {
      const result = await api.refreshTracking();
      poll.setData((prev) =>
        prev ? { ...prev, tracking: result.tracking, serverTime: result.serverTime } : prev,
      );
      if (notify) toast.showToast('物流进度已刷新。');
    } catch (error) {
      if (isUnauthorizedError(error)) {
        auth.setUser(null);
        toast.showToast('登录已失效，请重新登录。');
        return;
      }
      if (notify) toast.showToast(getErrorMessage(error, '物流进度刷新失败，请稍后再试。'));
    } finally {
      setRefreshingTracking(false);
    }
  }

  // When tracking info first appears (or its snapshot is old), ask the server
  // to query the courier API once. The server enforces its own cooldown.
  useEffect(() => {
    if (!me || me.exchange.phase !== 'drawn') return;
    const records: TrackingInfo[] = [];
    if (me.tracking?.outgoing) records.push(me.tracking.outgoing);
    if (me.tracking?.incoming) records.push(me.tracking.incoming);
    if (records.length === 0) return;
    const now = Date.now();
    const stale = records.some((record) => {
      const synced = record.progress.syncedAt ? Date.parse(record.progress.syncedAt) : NaN;
      return !Number.isFinite(synced) || now - synced > 120_000;
    });
    if (!stale) return;
    if (now - lastAutoTrackingRefreshRef.current < 45_000) return;
    lastAutoTrackingRefreshRef.current = now;
    void refreshTrackingFromServer(false);
    // Intentionally keyed on tracking freshness/identifiers only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    me?.exchange.phase,
    me?.tracking?.outgoing?.trackingNumber,
    me?.tracking?.outgoing?.progress.syncedAt,
    me?.tracking?.incoming?.trackingNumber,
    me?.tracking?.incoming?.progress.syncedAt,
  ]);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await api.logout();
      auth.setUser(null);
      navigate('/', { replace: true });
    } catch (error) {
      if (isUnauthorizedError(error)) {
        auth.setUser(null);
        navigate('/', { replace: true });
        return;
      }
      toast.showToast(getErrorMessage(error, '退出失败，请稍后重试。'));
      setLoggingOut(false);
    }
  }

  function handleChangeField(field: ShippingField, value: string) {
    setForm((prev) => {
      const next = { ...prev, [field]: value };
      const dirty = me ? !sameAsSaved(next, me.shipping) : true;
      dirtyRef.current = dirty;
      setFormDirty(dirty);
      return next;
    });
    setFormError(null);
    setFormErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setFormError(null);
    const errors = validateShipping(form);
    setFormErrors(errors);
    if (hasErrors(errors)) {
      setFormError('请检查填写内容，修正后再保存。');
      return;
    }
    setSaving(true);
    try {
      const payload = normalizeShippingValues(form);
      const result = await api.saveShipping(payload);
      setForm({
        recipientName: result.shipping.recipientName,
        recipientPhone: result.shipping.recipientPhone,
        shippingAddress: result.shipping.shippingAddress,
      });
      dirtyRef.current = false;
      setFormDirty(false);
      setFormErrors({});
      setFormError(null);
      poll.setData((prev) =>
        prev
          ? {
              ...prev,
              shipping: result.shipping,
              participation: result.participation,
              serverTime: result.serverTime,
            }
          : prev,
      );
      toast.showToast('收件信息已保存。');
      poll.refresh();
    } catch (error) {
      const fields = getErrorFields(error);
      setFormErrors({
        recipientName: fields.recipientName,
        recipientPhone: fields.recipientPhone,
        shippingAddress: fields.shippingAddress,
      });
      setFormError(getErrorMessage(error, '收件信息没有保存成功，请稍后再试。'));
      if (isApiError(error) && (error.status === 409 || error.status === 400)) {
        poll.refresh();
      }
    } finally {
      setSaving(false);
    }
  }

  const topbar = (
    <header className="app-header">
      <div className="container header-inner">
        <Brand to="/app" ariaLabel="交换礼物 · 我的参与" />
        <div className="header-right">
          <span className="header-user">
            <UserRound size={15} aria-hidden="true" />
            <span>{nickname}</span>
          </span>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            data-testid="user-logout"
            onClick={handleLogout}
            disabled={loggingOut}
          >
            {loggingOut ? <Spinner size={14} /> : <LogOut size={14} aria-hidden="true" />}
            {loggingOut ? '退出中…' : '退出'}
          </button>
        </div>
      </div>
    </header>
  );

  const footer = (
    <footer className="app-footer">
      <div className="container footer-inner">
        <span>© 2026 交换礼物</span>
        <span className="footer-muted">收件信息仅用于本轮寄送。</span>
      </div>
    </footer>
  );

  if (!auth.user) return <Navigate to="/" replace />;

  if (!me) {
    if (poll.error && !poll.loading) {
      return (
        <div className="app-shell">
          {topbar}
          <main id="main-content" className="container page-main" tabIndex={-1}>
            <LoadErrorPanel
              title="加载失败"
              message={getErrorMessage(poll.error, '请检查网络后再试一次。')}
              onRetry={poll.refresh}
              retrying={poll.refreshing}
            />
          </main>
          {footer}
        </div>
      );
    }
    return <PageLoader label="加载中…" />;
  }

  const exchange = me.exchange;
  const phase = exchange.phase;
  const timezone = me.timezone;
  const editable = isEditablePhase(phase);
  const greeting = greetingFor(me.serverTime, timezone);
  const hasShipping = me.participation.hasShippingInfo;

  let phaseSubline: string;
  if (phase === 'open') {
    phaseSubline = '请在截止前填写收件信息；截止后系统将自动随机匹配。';
  } else if (phase === 'waiting') {
    phaseSubline = '管理员尚未设置截止时间，你可以先填写收件信息。';
  } else if (phase === 'pending_draw') {
    phaseSubline = '已到截止时间，正在匹配送礼对象。';
  } else if (phase === 'blocked') {
    phaseSubline = '填写收件信息的人数不足，开奖暂缓。';
  } else if (me.assignment) {
    phaseSubline = '匹配已完成，请查看你的送礼对象。';
  } else {
    phaseSubline = '本轮已开奖，你没有参与抽签。';
  }

  let summaryCaption: string;
  let deadlineText: string;
  if (phase === 'open') {
    summaryCaption = '距离截止还有';
    deadlineText = exchange.deadlineAt
      ? `截止时间：${formatLongDateTime(exchange.deadlineAt, timezone)}（${timezone}）`
      : '截止时间待公布';
  } else if (phase === 'waiting') {
    summaryCaption = '截止时间待公布';
    deadlineText = '截止时间待公布';
  } else if (phase === 'pending_draw') {
    summaryCaption = '已到截止时间，正在开奖…';
    deadlineText = exchange.deadlineAt
      ? `截止时间：${formatLongDateTime(exchange.deadlineAt, timezone)}（${timezone}）`
      : '正在开奖';
  } else if (phase === 'blocked') {
    summaryCaption = '开奖暂缓，等待管理员处理';
    deadlineText = exchange.deadlineAt
      ? `截止时间：${formatLongDateTime(exchange.deadlineAt, timezone)}（${timezone}）`
      : '截止时间已到';
  } else {
    summaryCaption = '本轮已开奖';
    deadlineText = exchange.drawnAt
      ? `开奖时间：${formatLongDateTime(exchange.drawnAt, timezone)}（${timezone}）`
      : '本轮已开奖';
  }

  const participantSummary =
    phase === 'drawn'
      ? `本轮共 ${exchange.eligibleCount} 人参与交换。`
      : `已有 ${exchange.eligibleCount} 人填写，至少 ${me.minParticipants} 人可开奖。`;

  return (
    <div className="app-shell" data-testid="user-dashboard">
      {topbar}

      <main id="main-content" className="container page-main page-main--narrow" tabIndex={-1}>
        <div className="page-head">
          <div>
            <h1 className="page-title" data-testid="user-greeting">
              {greeting}，{nickname}
            </h1>
            <p className="page-sub">{phaseSubline}</p>
          </div>
          <span className={`badge phase-badge phase-badge--${phase}`}>
            <span className="badge-dot" aria-hidden="true" />
            <span data-testid="phase-label">{PHASE_LABELS[phase]}</span>
          </span>
        </div>

        {poll.error ? (
          <div className="notice notice--danger sync-warning" role="status">
            <span>刷新失败，当前显示的数据可能不是最新状态。</span>
            <button type="button" className="link-btn" onClick={poll.refresh}>
              重试
            </button>
          </div>
        ) : null}

        <section className="card summary-card" aria-label="截止状态">
          <div className="summary-main">
            <p className="summary-caption">{summaryCaption}</p>
            <Countdown
              deadlineAt={exchange.deadlineAt}
              phase={phase}
              serverTime={me.serverTime}
              onExpire={poll.refresh}
              size="lg"
            />
            <p className="summary-deadline" data-testid="deadline-label">
              <Clock3 size={14} aria-hidden="true" />
              <span>{deadlineText}</span>
            </p>
          </div>
          <div className="summary-aside">
            <p className="summary-label">收件信息</p>
            <p className={`summary-state${hasShipping ? ' is-done' : ''}`}>
              {hasShipping ? '已填写' : '未填写'}
            </p>
            <p className="summary-hint">{participantSummary}</p>
          </div>
        </section>

        {phase === 'waiting' ? (
          <div className="notice notice--info" data-testid="waiting-notice" role="status">
            <strong>截止时间待公布</strong>
            <span>管理员尚未设置截止时间。你现在可以先填写收件信息，设置后页面会自动更新。</span>
          </div>
        ) : null}

        {editable ? (
          <section className="card" aria-labelledby="shipping-title">
            <div className="card-head">
              <h2 id="shipping-title" className="card-title">
                收件信息
              </h2>
            </div>
            <p className="card-desc">
              请填写你自己的收件信息。开奖后，只有抽中你的送礼人能看到；你也会看到另一位参与者的收件信息。
            </p>

            {me.shipping ? (
              <div className="saved-banner" data-testid="shipping-saved" role="status">
                <Check size={16} aria-hidden="true" />
                <div>
                  <strong>已保存</strong>
                  <span>
                    保存于 {formatShortDateTime(me.shipping.updatedAt, timezone)} · 截止前可随时更新
                  </span>
                </div>
              </div>
            ) : null}

            <form
              className="form-stack"
              data-testid="shipping-form"
              onSubmit={handleSubmit}
              noValidate
              aria-label="填写收件信息"
            >
              <div className="form-grid">
                <TextField
                  id="shipping-recipient-name"
                  name="recipientName"
                  label="收件人姓名"
                  value={form.recipientName}
                  onChange={(value) => handleChangeField('recipientName', value)}
                  testId="shipping-recipient-name"
                  autoComplete="name"
                  placeholder="例如：张三"
                  hint="请填写可签收的真实姓名。"
                  error={formErrors.recipientName}
                  disabled={saving}
                />
                <TextField
                  id="shipping-recipient-phone"
                  name="recipientPhone"
                  label="收件手机号"
                  type="tel"
                  inputMode="tel"
                  value={form.recipientPhone}
                  onChange={(value) => handleChangeField('recipientPhone', value)}
                  testId="shipping-recipient-phone"
                  autoComplete="tel"
                  placeholder="例如：138 0013 8000"
                  hint="仅用于快递联系，开奖后只有你的送礼人可见。"
                  error={formErrors.recipientPhone}
                  disabled={saving}
                />
              </div>

              <TextAreaField
                id="shipping-address"
                name="shippingAddress"
                label="收件地址"
                value={form.shippingAddress}
                onChange={(value) => handleChangeField('shippingAddress', value)}
                testId="shipping-address"
                rows={3}
                placeholder="省 / 市 / 区 / 街道 / 门牌号 / 邮编"
                hint="请填写详细地址，可换行；地址只会展示给抽中你的送礼人。"
                counter={`${addressCharCount(form.shippingAddress)} / 200`}
                error={formErrors.shippingAddress}
                disabled={saving}
              />

              <FormAlert message={formError} testId="shipping-error" />

              <div className="form-actions">
                <button
                  type="submit"
                  className="btn btn--primary"
                  data-testid="shipping-save"
                  disabled={saving}
                  aria-busy={saving}
                >
                  {saving ? (
                    <>
                      <Spinner size={15} /> 保存中…
                    </>
                  ) : (
                    <>{me.shipping ? '更新收件信息' : '保存收件信息'}</>
                  )}
                </button>
                <p className="hint form-actions__hint">
                  {formDirty ? '有尚未保存的修改。' : '截止时间到达后将自动锁定，无法再修改。'}
                </p>
              </div>
            </form>

            <p className="card-note">
              <Lock size={14} aria-hidden="true" />
              <span>收件信息会加密保存，仅用于本轮寄送。</span>
            </p>
          </section>
        ) : null}

        {phase === 'pending_draw' ? (
          <section className="card" aria-label="正在开奖">
            <div className="status-block" data-testid="pending-draw" role="status">
              <Spinner size={20} />
              <div>
                <h2 className="card-title">已到截止时间，正在开奖…</h2>
                <p className="card-desc">
                  系统正在为 {exchange.eligibleCount} 位参与者随机匹配送礼对象，请稍候。页面会自动更新，无需刷新。
                </p>
              </div>
            </div>
            <ReadonlyShipping me={me} phase={phase} />
          </section>
        ) : null}

        {phase === 'blocked' ? (
          <section className="card" aria-label="开奖暂缓">
            <div className="notice notice--danger notice--block" data-testid="blocked-notice" role="status">
              <h2 className="notice-title">开奖暂缓</h2>
              <p>
                目前完成收件信息的参与者不足 {me.minParticipants} 位（已有 {exchange.eligibleCount} 位）。系统不会强行配对，也不会公开任何人的信息。
              </p>
              <p className="muted">
                等待管理员延长截止时间。倒计时重新开始后，页面会自动恢复为「征集中」，届时可以继续填写或修改收件信息。
              </p>
            </div>
            <ReadonlyShipping me={me} phase={phase} />
          </section>
        ) : null}

        {phase === 'drawn' && me.assignment ? (
          <>
            <AssignmentCard assignment={me.assignment} timezone={timezone} />
            <OutgoingTrackingCard
              tracking={me.tracking.outgoing}
              timezone={timezone}
              refreshing={refreshingTracking}
              onRefresh={() => void refreshTrackingFromServer(true)}
              onSaved={handleTrackingSaved}
            />
            <IncomingTrackingCard
              tracking={me.tracking.incoming}
              timezone={timezone}
              refreshing={refreshingTracking}
              onRefresh={() => void refreshTrackingFromServer(true)}
            />
          </>
        ) : null}

        {phase === 'drawn' && !me.assignment ? (
          <section className="card" data-testid="not-in-draw" aria-labelledby="not-in-draw-title">
            <h2 id="not-in-draw-title" className="card-title">
              未参与本轮交换
            </h2>
            <p className="card-desc">
              本轮未填写收件信息，因此没有进入抽签。你的信息没有展示给任何人。
            </p>
            <p className="muted">如有疑问，请联系管理员。</p>
          </section>
        ) : null}
      </main>

      {footer}
    </div>
  );
}
