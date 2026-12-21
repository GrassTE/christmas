import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Clock3, Copy, RefreshCw } from 'lucide-react';
import { useToast } from '../context/ToastContext';
import { api, getErrorFields, getErrorMessage, isApiError } from '../lib/api';
import { copyTextToClipboard } from '../lib/clipboard';
import { formatDateTimeWithSeconds, formatShortDateTime } from '../lib/datetime';
import {
  TRACKING_CARRIERS,
  hasTrackingErrors,
  normalizeTrackingNumber,
  validateTrackingForm,
  type TrackingFormErrors,
  type TrackingFormValues,
} from '../lib/tracking';
import type { TrackingInfo, TrackingSaveResult } from '../lib/types';
import { FormAlert, SelectField, TextField } from './FormControls';
import { Spinner } from './Feedback';

const CARRIER_OPTIONS = TRACKING_CARRIERS.map((carrier) => ({
  value: carrier.code,
  label: carrier.name,
}));

const EMPTY_TRACKING_FORM: TrackingFormValues = { carrierCode: '', trackingNumber: '' };

function TrackingSummary({
  tracking,
  timezone,
  prefix,
}: {
  tracking: TrackingInfo;
  timezone: string;
  prefix: 'outgoing-tracking' | 'incoming-tracking';
}) {
  const toast = useToast();
  const numberRef = useRef<HTMLSpanElement | null>(null);

  async function handleCopyNumber() {
    const ok = await copyTextToClipboard(tracking.trackingNumber);
    if (ok) {
      toast.showToast('已复制快递单号。');
    } else {
      if (numberRef.current) {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(numberRef.current);
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      toast.showToast('复制失败，已选中单号，请手动复制。');
    }
  }

  return (
    <dl className="kv tracking-summary">
      <div className="kv-row">
        <dt>快递公司</dt>
        <dd data-testid={`${prefix}-carrier`}>{tracking.carrierName}</dd>
      </div>
      <div className="kv-row">
        <dt>快递单号</dt>
        <dd className="kv-phone">
          <span className="tracking-number" data-testid={`${prefix}-number`} ref={numberRef}>
            {tracking.trackingNumber}
          </span>
          <button
            type="button"
            className="link-btn link-btn--icon"
            onClick={handleCopyNumber}
            data-testid={`copy-${prefix}`}
            aria-label="复制快递单号"
          >
            <Copy size={13} aria-hidden="true" />
            复制
          </button>
        </dd>
      </div>
      <div className="kv-row">
        <dt>提交时间</dt>
        <dd>
          {formatShortDateTime(tracking.submittedAt, timezone)}
          {tracking.updatedAt !== tracking.submittedAt
            ? `（更新于 ${formatShortDateTime(tracking.updatedAt, timezone)}）`
            : ''}
        </dd>
      </div>
    </dl>
  );
}

function TrackingProgressBlock({
  tracking,
  timezone,
  refreshing,
  onRefresh,
  prefix,
}: {
  tracking: TrackingInfo;
  timezone: string;
  refreshing: boolean;
  onRefresh: () => void;
  prefix: 'outgoing-tracking' | 'incoming-tracking';
}) {
  const progress = tracking.progress;
  const statusTestId = `${prefix}-status`;
  const eventsTestId = `${prefix}-events`;
  const messageTestId = `${prefix}-message`;
  const refreshTestId = `${prefix}-refresh`;

  return (
    <div className="tracking-progress" data-testid={`${prefix}-progress`}>
      <div className="tracking-progress__head">
        <div className="tracking-progress__status">
          <span
            className={`badge tracking-state${progress.stateCode === '3' ? ' tracking-state--done' : ''}`}
            data-testid={statusTestId}
          >
            {progress.stateLabel}
          </span>
          {progress.syncedAt ? (
            <span className="hint">
              查询于 {formatDateTimeWithSeconds(Date.parse(progress.syncedAt), timezone)}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="btn btn--secondary btn--sm"
          onClick={onRefresh}
          disabled={refreshing}
          data-testid={refreshTestId}
          aria-busy={refreshing}
        >
          {refreshing ? (
            <Spinner size={13} />
          ) : (
            <RefreshCw size={13} aria-hidden="true" />
          )}
          {refreshing ? '刷新中…' : '刷新物流'}
        </button>
      </div>

      {progress.message ? (
        <p className="notice notice--info tracking-message" data-testid={messageTestId} role="status">
          {progress.message}
        </p>
      ) : null}

      {progress.description && progress.events.length > 0 ? (
        <p className="tracking-desc">{progress.description}</p>
      ) : null}

      {progress.events.length > 0 ? (
        <ol className="tracking-timeline" data-testid={eventsTestId}>
          {progress.events.map((event, index) => (
            <li
              className={`tracking-event${index === 0 ? ' tracking-event--latest' : ''}`}
              key={`${event.time}-${index}`}
            >
              <span className="tracking-event__dot" aria-hidden="true" />
              <div className="tracking-event__body">
                <p className="tracking-event__meta">
                  <time>{event.time || '时间未知'}</time>
                  {event.location ? <span> · {event.location}</span> : null}
                </p>
                <p className="tracking-event__context">{event.context}</p>
              </div>
            </li>
          ))}
        </ol>
      ) : progress.message ? null : (
        <p className="muted tracking-empty-text">暂无物流轨迹，稍后刷新看看。</p>
      )}
    </div>
  );
}

export function OutgoingTrackingCard({
  tracking,
  timezone,
  refreshing,
  onRefresh,
  onSaved,
}: {
  tracking: TrackingInfo | null;
  timezone: string;
  refreshing: boolean;
  onRefresh: () => void;
  onSaved: (result: TrackingSaveResult) => void;
}) {
  const toast = useToast();
  const [values, setValues] = useState<TrackingFormValues>(EMPTY_TRACKING_FORM);
  const [errors, setErrors] = useState<TrackingFormErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (dirtyRef.current) return;
    setValues({
      carrierCode: tracking?.carrierCode ?? '',
      trackingNumber: tracking?.trackingNumber ?? '',
    });
  }, [tracking?.carrierCode, tracking?.trackingNumber]);

  function handleChange(field: keyof TrackingFormValues, value: string) {
    dirtyRef.current = true;
    setValues((prev) => ({ ...prev, [field]: value }));
    setFormError(null);
    setErrors((prev) => {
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
    const nextErrors = validateTrackingForm(values);
    setErrors(nextErrors);
    if (hasTrackingErrors(nextErrors)) {
      setFormError('请检查填写内容，修正后再提交。');
      return;
    }
    setSaving(true);
    try {
      const result = await api.saveTracking({
        carrierCode: values.carrierCode,
        trackingNumber: normalizeTrackingNumber(values.trackingNumber),
      });
      dirtyRef.current = false;
      setValues({
        carrierCode: result.tracking.outgoing?.carrierCode ?? values.carrierCode,
        trackingNumber:
          result.tracking.outgoing?.trackingNumber ?? normalizeTrackingNumber(values.trackingNumber),
      });
      setErrors({});
      onSaved(result);
      toast.showToast('快递单号已保存，收礼人可以看到并查询物流进度。');
    } catch (error) {
      const fields = getErrorFields(error);
      setErrors({
        carrierCode: fields.carrierCode,
        trackingNumber: fields.trackingNumber,
      });
      setFormError(getErrorMessage(error, '快递单号没有保存成功，请稍后再试。'));
      if (isApiError(error) && error.status === 409) onRefresh();
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card" data-testid="outgoing-tracking" aria-labelledby="outgoing-tracking-title">
      <div className="card-head">
        <h2 id="outgoing-tracking-title" className="card-title">
          寄出礼物 · 快递单号
        </h2>
        <span className="card-count">收礼人可见</span>
      </div>
      <p className="card-desc">
        寄出礼物后，填写快递公司和快递单号。收礼人可以看到单号和物流进度，但不会知道你的身份。
      </p>

      {tracking ? (
        <>
          <div className="saved-banner" data-testid="tracking-saved" role="status">
            <Check size={16} aria-hidden="true" />
            <div>
              <strong>快递单号已提交</strong>
              <span>收礼人已可查看；修改单号后进度会重新查询。</span>
            </div>
          </div>
          <TrackingSummary tracking={tracking} timezone={timezone} prefix="outgoing-tracking" />
        </>
      ) : null}

      <form
        className="form-stack tracking-form"
        data-testid="tracking-form"
        onSubmit={handleSubmit}
        noValidate
        aria-label="填写快递单号"
      >
        <div className="form-grid">
          <SelectField
            id="tracking-carrier"
            name="carrierCode"
            label="快递公司"
            value={values.carrierCode}
            onChange={(value) => handleChange('carrierCode', value)}
            options={CARRIER_OPTIONS}
            testId="tracking-carrier"
            placeholder="请选择快递公司"
            hint="选择“其他 / 不确定”时不能自动查询进度，只能展示单号。"
            error={errors.carrierCode}
            disabled={saving}
          />
          <TextField
            id="tracking-number"
            name="trackingNumber"
            label="快递单号"
            value={values.trackingNumber}
            onChange={(value) => handleChange('trackingNumber', value)}
            testId="tracking-number"
            placeholder="例如：SF1234567890"
            hint="可粘贴单号，空格会自动去除。"
            error={errors.trackingNumber}
            disabled={saving}
            autoComplete="off"
          />
        </div>

        <FormAlert message={formError} testId="tracking-error" />

        <div className="form-actions">
          <button
            type="submit"
            className="btn btn--primary"
            data-testid="tracking-submit"
            disabled={saving}
            aria-busy={saving}
          >
            {saving ? (
              <>
                <Spinner size={15} /> 保存中…
              </>
            ) : tracking ? (
              '更新快递单号'
            ) : (
              '提交快递单号'
            )}
          </button>
          <p className="hint form-actions__hint">
            保存后会自动查询一次物流进度；如暂无轨迹，可稍后点击“刷新物流”。
          </p>
        </div>
      </form>

      {tracking ? (
        <TrackingProgressBlock
          tracking={tracking}
          timezone={timezone}
          refreshing={refreshing}
          onRefresh={onRefresh}
          prefix="outgoing-tracking"
        />
      ) : null}
    </section>
  );
}

export function IncomingTrackingCard({
  tracking,
  timezone,
  refreshing,
  onRefresh,
}: {
  tracking: TrackingInfo | null;
  timezone: string;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <section className="card" data-testid="incoming-tracking" aria-labelledby="incoming-tracking-title">
      <div className="card-head">
        <h2 id="incoming-tracking-title" className="card-title">
          我收到的礼物 · 物流进度
        </h2>
        <span className="card-count">不显示送礼人身份</span>
      </div>
      <p className="card-desc">
        送礼人填写快递单号后，这里会显示快递单号和物流进度。系统不会向你展示送礼人是谁。
      </p>

      {tracking ? (
        <>
          <TrackingSummary tracking={tracking} timezone={timezone} prefix="incoming-tracking" />
          <TrackingProgressBlock
            tracking={tracking}
            timezone={timezone}
            refreshing={refreshing}
            onRefresh={onRefresh}
            prefix="incoming-tracking"
          />
        </>
      ) : (
        <p className="muted-note" data-testid="incoming-tracking-empty" role="status">
          <Clock3 size={14} aria-hidden="true" />
          <span>送礼人还没有提交快递单号。提交后这里会自动显示，无需你操作。</span>
        </p>
      )}
    </section>
  );
}
