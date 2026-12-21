import { IANAZone } from 'luxon';
import { DEFAULT_TIMEZONE } from './datetime';
import type {
  AdminAssignment,
  AdminExchangeInfo,
  AdminInfo,
  AdminOverview,
  AdminParticipant,
  AssignmentInfo,
  AuditLogEntry,
  ExchangeInfo,
  ExchangePhase,
  ExchangeStatus,
  MeInfo,
  ParticipationInfo,
  PublicConfig,
  SessionInfo,
  ShippingInfo,
  ShippingSaveResult,
  TrackingEvent,
  TrackingInfo,
  TrackingProgress,
  TrackingSaveResult,
  UserTrackingInfo,
  UserInfo,
} from './types';

/**
 * Raised when a 2xx payload cannot be understood. `api.ts` turns this into a
 * typed ApiError (code INVALID_RESPONSE) instead of letting the UI crash on
 * `undefined` fields. Every parser below tolerates missing optional pieces.
 */
export class PayloadError extends Error {
  constructor(message = '服务返回了无法识别的数据，请稍后再试。') {
    super(message);
    this.name = 'PayloadError';
  }
}

type Dict = Record<string, unknown>;

const PHASES: readonly ExchangePhase[] = ['waiting', 'open', 'pending_draw', 'blocked', 'drawn'];

function asRecord(value: unknown): Dict | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Dict) : null;
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function textOrNumber(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function chrono(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  return Number.isFinite(Date.parse(value)) ? value : null;
}

function count(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : fallback;
}

function flag(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function timeZoneOf(value: unknown): string {
  if (typeof value === 'string' && value.trim() !== '' && IANAZone.isValidZone(value.trim())) {
    return value.trim();
  }
  return DEFAULT_TIMEZONE;
}

function serverTimeOf(value: unknown): string {
  return chrono(value) ?? new Date().toISOString();
}

function minParticipantsOf(value: unknown): number {
  const n = count(value, 3);
  return n > 0 ? n : 3;
}

function normalizeExchange(raw: unknown): ExchangeInfo {
  const ro = asRecord(raw);
  if (!ro) throw new PayloadError('服务返回的交换信息不完整。');
  const status: ExchangeStatus = ro.status === 'completed' ? 'completed' : 'collecting';
  const deadlineAt = chrono(ro.deadlineAt);
  const drawnAt = chrono(ro.drawnAt);
  let phase: ExchangePhase;
  if (typeof ro.phase === 'string' && (PHASES as readonly string[]).includes(ro.phase)) {
    phase = ro.phase as ExchangePhase;
  } else if (status === 'completed') {
    phase = 'drawn';
  } else {
    phase = deadlineAt ? 'open' : 'waiting';
  }
  return {
    status,
    phase,
    deadlineAt,
    drawnAt,
    eligibleCount: count(ro.eligibleCount, 0),
    registrationOpen: flag(ro.registrationOpen, status === 'collecting'),
  };
}

function normalizeAdminExchange(raw: unknown): AdminExchangeInfo {
  const base = normalizeExchange(raw);
  const ro = asRecord(raw) ?? {};
  return {
    ...base,
    registeredCount: count(ro.registeredCount, 0),
    incompleteCount: count(ro.incompleteCount, 0),
    assignmentCount: count(ro.assignmentCount, 0),
  };
}

function normalizeParticipation(raw: unknown): ParticipationInfo {
  const ro = asRecord(raw) ?? {};
  return {
    hasShippingInfo: flag(ro.hasShippingInfo, false),
    includedInDraw: flag(ro.includedInDraw, false),
    shippingUpdatedAt: chrono(ro.shippingUpdatedAt),
  };
}

function normalizeShipping(raw: unknown): ShippingInfo | null {
  const ro = asRecord(raw);
  if (!ro) return null;
  return {
    recipientName: text(ro.recipientName),
    recipientPhone: textOrNumber(ro.recipientPhone),
    shippingAddress: text(ro.shippingAddress),
    updatedAt: chrono(ro.updatedAt) ?? new Date().toISOString(),
  };
}

function normalizeAssignment(raw: unknown): AssignmentInfo | null {
  const ro = asRecord(raw);
  if (!ro) return null;
  return {
    recipientNickname: text(ro.recipientNickname),
    recipientName: text(ro.recipientName),
    recipientPhone: textOrNumber(ro.recipientPhone),
    shippingAddress: text(ro.shippingAddress),
    drawnAt: chrono(ro.drawnAt) ?? '',
  };
}

function normalizeTrackingEvent(raw: unknown): TrackingEvent | null {
  const ro = asRecord(raw);
  if (!ro) return null;
  const time = text(ro.time);
  const context = text(ro.context);
  if (!time && !context) return null;
  return {
    time,
    context,
    location: text(ro.location) || null,
  };
}

function normalizeTrackingProgress(raw: unknown): TrackingProgress {
  const ro = asRecord(raw) ?? {};
  const events = Array.isArray(ro.events)
    ? ro.events.map(normalizeTrackingEvent).filter((event): event is TrackingEvent => event !== null)
    : [];
  return {
    available: flag(ro.available, events.length > 0),
    stateCode: ro.stateCode === null || ro.stateCode === undefined ? null : textOrNumber(ro.stateCode) || null,
    stateLabel: text(ro.stateLabel) || '尚未查询',
    description: text(ro.description),
    events,
    syncedAt: chrono(ro.syncedAt),
    source: text(ro.source) || null,
    message: text(ro.message) || null,
  };
}

function normalizeTrackingInfo(raw: unknown): TrackingInfo | null {
  const ro = asRecord(raw);
  if (!ro) return null;
  const carrierCode = text(ro.carrierCode);
  const trackingNumber = text(ro.trackingNumber);
  if (!carrierCode || !trackingNumber) return null;
  return {
    carrierCode,
    carrierName: text(ro.carrierName) || carrierCode,
    trackingNumber,
    submittedAt: chrono(ro.submittedAt) ?? new Date().toISOString(),
    updatedAt: chrono(ro.updatedAt) ?? new Date().toISOString(),
    progress: normalizeTrackingProgress(ro.progress),
  };
}

function normalizeUserTracking(raw: unknown): UserTrackingInfo {
  const ro = asRecord(raw) ?? {};
  return {
    outgoing: normalizeTrackingInfo(ro.outgoing),
    incoming: normalizeTrackingInfo(ro.incoming),
  };
}

function normalizeParticipant(raw: unknown): AdminParticipant | null {
  const ro = asRecord(raw);
  if (!ro) return null;
  const nickname = text(ro.nickname);
  if (!nickname) return null;
  return {
    nickname,
    registeredAt: chrono(ro.registeredAt) ?? '',
    hasShippingInfo: flag(ro.hasShippingInfo, false),
    shippingUpdatedAt: chrono(ro.shippingUpdatedAt),
    includedInDraw: flag(ro.includedInDraw, false),
  };
}

function normalizeAdminAssignment(raw: unknown): AdminAssignment | null {
  const ro = asRecord(raw);
  if (!ro) return null;
  const giverNickname = text(ro.giverNickname);
  const recipientNickname = text(ro.recipientNickname);
  if (!giverNickname || !recipientNickname) return null;
  return {
    giverNickname,
    recipientNickname,
    assignedAt: chrono(ro.assignedAt),
  };
}

function normalizeAuditLog(raw: unknown): AuditLogEntry | null {
  const ro = asRecord(raw);
  if (!ro) return null;
  const summary = text(ro.summary);
  if (!summary) return null;
  const id: number | string =
    typeof ro.id === 'number' && Number.isFinite(ro.id) ? ro.id : text(ro.id, `log-${text(ro.createdAt)}`);
  return {
    id,
    actor: text(ro.actor, 'system'),
    action: text(ro.action, 'unknown'),
    summary,
    createdAt: chrono(ro.createdAt) ?? '',
  };
}

function requireRecord(raw: unknown, what: string): Dict {
  const ro = asRecord(raw);
  if (!ro) throw new PayloadError(`服务返回的${what}不完整，请稍后再试。`);
  return ro;
}

function parseUser(raw: unknown): UserInfo | null {
  const ro = asRecord(raw);
  if (!ro) return null;
  const nickname = text(ro.nickname);
  return nickname ? { nickname } : null;
}

function parseAdminInfo(raw: unknown): AdminInfo | null {
  const ro = asRecord(raw);
  if (!ro) return null;
  const username = text(ro.username);
  return username ? { username } : null;
}

export function parsePublicConfig(raw: unknown): PublicConfig {
  const ro = requireRecord(raw, '公共配置');
  return {
    serverTime: serverTimeOf(ro.serverTime),
    timezone: timeZoneOf(ro.timezone),
    minParticipants: minParticipantsOf(ro.minParticipants),
    exchange: normalizeExchange(ro.exchange),
  };
}

export function parseSession(raw: unknown): SessionInfo {
  const ro = requireRecord(raw, '登录状态');
  return {
    user: parseUser(ro.user),
    admin: parseAdminInfo(ro.admin),
  };
}

export function parseUserAuth(raw: unknown): UserInfo {
  const ro = requireRecord(raw, '用户凭证');
  const user = parseUser(ro.user);
  if (!user) throw new PayloadError('登录成功，但没有收到用户信息，请重试。');
  return user;
}

export function parseAdminAuth(raw: unknown): AdminInfo {
  const ro = requireRecord(raw, '管理员凭证');
  const admin = parseAdminInfo(ro.admin);
  if (!admin) throw new PayloadError('登录成功，但没有收到管理员信息，请重试。');
  return admin;
}

export function parseMe(raw: unknown): MeInfo {
  const ro = requireRecord(raw, '用户信息');
  const user = parseUser(ro.user);
  if (!user) throw new PayloadError('服务没有返回当前用户信息，请重新登录。');
  return {
    serverTime: serverTimeOf(ro.serverTime),
    timezone: timeZoneOf(ro.timezone),
    minParticipants: minParticipantsOf(ro.minParticipants),
    user,
    exchange: normalizeExchange(ro.exchange),
    shipping: normalizeShipping(ro.shipping),
    participation: normalizeParticipation(ro.participation),
    assignment: normalizeAssignment(ro.assignment),
    tracking: normalizeUserTracking(ro.tracking),
  };
}

export function parseShippingSave(raw: unknown): ShippingSaveResult {
  const ro = requireRecord(raw, '收件信息');
  const shipping = normalizeShipping(ro.shipping);
  if (!shipping) throw new PayloadError('收件信息没有保存成功，请重试。');
  return {
    shipping,
    participation: normalizeParticipation(ro.participation),
    serverTime: serverTimeOf(ro.serverTime),
  };
}

export function parseTrackingSave(raw: unknown): TrackingSaveResult {
  const ro = requireRecord(raw, '快递信息');
  return {
    tracking: normalizeUserTracking(ro.tracking),
    serverTime: serverTimeOf(ro.serverTime),
  };
}

export function parseAdminOverview(raw: unknown): AdminOverview {
  const ro = requireRecord(raw, '管理后台数据');
  const exchange = normalizeAdminExchange(ro.exchange);
  const participants = Array.isArray(ro.participants)
    ? ro.participants.map(normalizeParticipant).filter((p): p is AdminParticipant => p !== null)
    : [];
  const assignments = Array.isArray(ro.assignments)
    ? ro.assignments.map(normalizeAdminAssignment).filter((a): a is AdminAssignment => a !== null)
    : null;
  const auditLogs = Array.isArray(ro.auditLogs)
    ? ro.auditLogs
        .map(normalizeAuditLog)
        .filter((log): log is AuditLogEntry => log !== null)
        .slice()
        .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
    : [];
  return {
    serverTime: serverTimeOf(ro.serverTime),
    timezone: timeZoneOf(ro.timezone),
    minParticipants: minParticipantsOf(ro.minParticipants),
    admin: parseAdminInfo(ro.admin) ?? { username: '' },
    exchange,
    participants,
    assignments,
    auditLogs,
  };
}
