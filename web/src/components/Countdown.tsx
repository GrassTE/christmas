import { useCountdown } from '../hooks/useCountdown';
import type { ExchangePhase } from '../lib/types';

interface CountdownProps {
  deadlineAt: string | null;
  phase: ExchangePhase;
  serverTime: string | null;
  onExpire?: () => void;
  size?: 'lg' | 'md' | 'sm';
  className?: string;
}

function pad(value: number): string {
  return value < 0 ? '00' : String(value).padStart(2, '0');
}

function describe(phase: ExchangePhase, days: number, hours: number, minutes: number, seconds: number): string {
  switch (phase) {
    case 'open':
      return `距离截止还有 ${days} 天 ${hours} 小时 ${minutes} 分 ${seconds} 秒`;
    case 'waiting':
      return '截止时间待公布';
    case 'pending_draw':
      return '已到截止时间，正在开奖';
    case 'blocked':
      return '开奖暂缓，等待管理员处理';
    case 'drawn':
      return '本轮已开奖';
    default:
      return '倒计时';
  }
}

/**
 * Four-part countdown (天 / 时 / 分 / 秒) shared by all pages. It always
 * renders four zero-padded number nodes; waiting/pending/blocked/drawn show
 * 00 00 00 00 instead of stale or negative values.
 */
export function Countdown({
  deadlineAt,
  phase,
  serverTime,
  onExpire,
  size = 'md',
  className,
}: CountdownProps) {
  const { days, hours, minutes, seconds } = useCountdown(deadlineAt, phase, serverTime, onExpire);
  const label = describe(phase, days, hours, minutes, seconds);

  return (
    <div
      className={`countdown countdown--${size}${className ? ` ${className}` : ''}`}
      data-testid="countdown"
      role="timer"
      aria-live="off"
      aria-label={label}
    >
      <div className="countdown__unit">
        <span className="countdown__num" data-testid="countdown-days">
          {pad(days)}
        </span>
        <span className="countdown__unit-label">天</span>
      </div>
      <span className="countdown__colon" aria-hidden="true">
        :
      </span>
      <div className="countdown__unit">
        <span className="countdown__num" data-testid="countdown-hours">
          {pad(hours)}
        </span>
        <span className="countdown__unit-label">时</span>
      </div>
      <span className="countdown__colon" aria-hidden="true">
        :
      </span>
      <div className="countdown__unit">
        <span className="countdown__num" data-testid="countdown-minutes">
          {pad(minutes)}
        </span>
        <span className="countdown__unit-label">分</span>
      </div>
      <span className="countdown__colon" aria-hidden="true">
        :
      </span>
      <div className="countdown__unit">
        <span className="countdown__num" data-testid="countdown-seconds">
          {pad(seconds)}
        </span>
        <span className="countdown__unit-label">秒</span>
      </div>
    </div>
  );
}
