import { createHash } from 'node:crypto';
import type { Pool } from 'mysql2/promise';
import type { AppConfig } from './config.js';
import { exec, getNowMs, one, withTransaction, type Db } from './db.js';
import { AppError, validationError } from './errors.js';

export interface Carrier {
  code: string;
  name: string;
}

/** Carrier codes match Kuaidi100's `com` codes. `other` skips automatic queries. */
export const CARRIERS: readonly Carrier[] = [
  { code: 'shunfeng', name: '顺丰速运' },
  { code: 'zhongtong', name: '中通快递' },
  { code: 'yuantong', name: '圆通速递' },
  { code: 'shentong', name: '申通快递' },
  { code: 'yunda', name: '韵达快递' },
  { code: 'jd', name: '京东物流' },
  { code: 'ems', name: 'EMS' },
  { code: 'youzhengguonei', name: '邮政快递包裹' },
  { code: 'jtexpress', name: '极兔速递' },
  { code: 'debangwuliu', name: '德邦快递' },
  { code: 'other', name: '其他 / 不确定' },
];

const CARRIER_BY_CODE = new Map(CARRIERS.map((carrier) => [carrier.code, carrier]));
const NO_RESULT_CONTEXT = /^(查无结果|查询无结果|暂无结果|暂无物流信息|无结果)$/;

const STATE_LABELS: Record<string, string> = {
  '0': '运输中',
  '1': '已揽收',
  '2': '疑难件',
  '3': '已签收',
  '4': '已退签',
  '5': '派送中',
  '6': '退回中',
  '7': '转投中',
  '8': '清关中',
  '9': '待清关',
  '10': '待清关',
  '11': '待上门收件',
  '12': '已下单',
  '13': '已入库',
  '14': '拒签',
};

export interface TrackingEvent {
  time: string;
  context: string;
  location: string | null;
}

export interface TrackingProgressView {
  available: boolean;
  stateCode: string | null;
  stateLabel: string;
  description: string;
  events: TrackingEvent[];
  syncedAt: string | null;
  source: string | null;
  message: string | null;
}

export interface TrackingView {
  carrierCode: string;
  carrierName: string;
  trackingNumber: string;
  submittedAt: string;
  updatedAt: string;
  progress: TrackingProgressView;
}

export interface UserTrackingView {
  outgoing: TrackingView | null;
  incoming: TrackingView | null;
}

export interface TrackingResult {
  tracking: UserTrackingView;
  serverTime: string;
}

export interface TrackingInput {
  carrierCode: string;
  trackingNumber: string;
}

export class TrackingProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TrackingProviderError';
  }
}

interface ShipmentRow {
  giver_user_id: number | string;
  carrier_code: string;
  tracking_number: string;
  submitted_at: Date | string;
  updated_at: Date | string;
  last_synced_at: Date | string | null;
  progress_state: string | null;
  progress_state_label: string | null;
  progress_description: string | null;
  progress_events: string | null;
  progress_source: string | null;
  progress_error: string | null;
}

interface ProviderResult {
  stateCode: string | null;
  stateLabel: string;
  description: string;
  events: TrackingEvent[];
  source: string;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

function dateMs(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function iso(value: Date | string | null | undefined): string | null {
  const ms = dateMs(value);
  return ms === null ? null : new Date(ms).toISOString();
}

function isoRequired(value: Date | string): string {
  const ms = dateMs(value);
  if (ms === null) throw new Error('Invalid timestamp returned by database.');
  return new Date(ms).toISOString();
}

function clamp(value: string, max: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function carrierNameOf(code: string): string {
  return CARRIER_BY_CODE.get(code)?.name ?? code;
}

export function isKnownCarrier(code: string): boolean {
  return CARRIER_BY_CODE.has(code);
}

/** Validate and normalize user input before storing/submitting a tracking number. */
export function validateTrackingInput(body: unknown): TrackingInput {
  const input = asRecord(body) ?? {};
  const fields: Record<string, string> = {};

  const carrierCode = typeof input.carrierCode === 'string' ? input.carrierCode.trim() : '';
  if (!isKnownCarrier(carrierCode)) {
    fields.carrierCode = '请选择快递公司。';
  }

  const rawNumber = typeof input.trackingNumber === 'string' ? input.trackingNumber : '';
  const trackingNumber = rawNumber.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Za-z0-9-]{6,40}$/.test(trackingNumber)) {
    fields.trackingNumber = '请输入 6–40 位字母、数字或连字符的快递单号。';
  }

  if (Object.keys(fields).length > 0) throw validationError(fields);
  return { carrierCode, trackingNumber };
}

function parseEvents(raw: string | null): TrackingEvent[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const events: TrackingEvent[] = [];
    for (const item of parsed) {
      const obj = asRecord(item);
      if (!obj) continue;
      const time = typeof obj.time === 'string' ? obj.time.slice(0, 40) : '';
      const context = typeof obj.context === 'string' ? obj.context.slice(0, 500) : '';
      const location = typeof obj.location === 'string' && obj.location ? obj.location.slice(0, 120) : null;
      if (!time && !context) continue;
      events.push({ time, context, location });
      if (events.length >= 80) break;
    }
    return events;
  } catch {
    return [];
  }
}

/**
 * Normalize a Kuaidi100-style tracking response. Only courier event fields are
 * kept (never raw payload fields such as sender/recipient details).
 * Exported for unit tests.
 */
export function normalizeKuaidi100Response(raw: unknown, source: string): ProviderResult {
  const obj = asRecord(raw);
  if (!obj) throw new TrackingProviderError('物流接口返回格式异常，请稍后再试。');

  const status = obj.status === undefined || obj.status === null ? '' : String(obj.status);
  const rawMessage = typeof obj.message === 'string' ? obj.message.trim() : '';
  const rawData = Array.isArray(obj.data) ? obj.data : [];

  if (status !== '200') {
    const shortMessage = rawMessage && rawMessage.length <= 100 ? rawMessage : '';
    throw new TrackingProviderError(
      shortMessage ? `物流查询失败：${shortMessage}` : '物流查询失败，请稍后再试。',
    );
  }

  const events: TrackingEvent[] = [];
  for (const item of rawData) {
    const entry = asRecord(item);
    if (!entry) continue;
    const time = typeof entry.time === 'string' ? entry.time.trim() : typeof entry.ftime === 'string' ? entry.ftime.trim() : '';
    const context = typeof entry.context === 'string' ? entry.context.trim() : '';
    const location = typeof entry.location === 'string' && entry.location.trim() ? entry.location.trim() : null;
    if (!time && !context) continue;
    // Kuaidi100 sometimes returns a pseudo-event "查无结果" together with a
    // misleading state; treat it as "no data" rather than a delivery event.
    if (NO_RESULT_CONTEXT.test(context)) continue;
    events.push({
      time: clamp(time, 40),
      context: clamp(context, 500),
      location: location ? clamp(location, 120) : null,
    });
    if (events.length >= 60) break;
  }

  // Some responses list events oldest-first. Normalize to newest-first so the
  // latest event is always used for the summary and highlighted in the UI.
  events.sort((a, b) => {
    const aMs = Date.parse(a.time.replace(' ', 'T'));
    const bMs = Date.parse(b.time.replace(' ', 'T'));
    if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) return bMs - aMs;
    return b.time.localeCompare(a.time);
  });

  const rawState = obj.state === undefined || obj.state === null ? null : String(obj.state);
  if (events.length === 0) {
    return {
      stateCode: null,
      stateLabel: '暂无物流信息',
      description: rawData.length > 0
        ? '快递公司暂未查询到该单号的物流记录，可能是刚寄出尚未揽收，请稍后再试。'
        : rawMessage && rawMessage !== 'ok'
          ? clamp(rawMessage, 300)
          : '快递公司暂未返回物流轨迹，请稍后再试。',
      events: [],
      source,
    };
  }

  const stateCode = rawState;
  return {
    stateCode,
    stateLabel: stateCode ? (STATE_LABELS[stateCode] ?? '物流更新') : '物流更新',
    description: clamp(events[0]!.context || events[0]!.time, 300),
    events,
    source,
  };
}

async function readJsonResponse(response: Response): Promise<unknown> {
  if (!response.ok) {
    throw new TrackingProviderError('物流查询服务响应异常，请稍后再试。');
  }
  try {
    return await response.json();
  } catch {
    throw new TrackingProviderError('物流接口返回格式异常，请稍后再试。');
  }
}

function wrapFetchError(error: unknown): never {
  if (error instanceof TrackingProviderError) throw error;
  const name = (error as { name?: string } | null)?.name;
  if (name === 'TimeoutError' || name === 'AbortError') {
    throw new TrackingProviderError('物流查询超时，请稍后再试。');
  }
  throw new TrackingProviderError('物流查询暂时不可用，请稍后再试。');
}

/**
 * Free public web query endpoint used by kuaidi100.com. Best-effort only; for
 * production traffic use the authenticated official provider (`kuaidi100`)
 * with your customer/key. The fetcher is injectable for tests.
 */
export async function queryKuaidi100Public(
  config: AppConfig,
  carrierCode: string,
  trackingNumber: string,
  fetcher: FetchLike = fetch,
): Promise<ProviderResult> {
  const params = new URLSearchParams({
    type: carrierCode,
    postid: trackingNumber,
    temp: String(Date.now()),
  });
  let response: Response;
  try {
    response = await fetcher(`https://www.kuaidi100.com/query?${params.toString()}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (compatible; GiftExchange/1.0)',
        Referer: 'https://www.kuaidi100.com/',
      },
      signal: AbortSignal.timeout(config.tracking.timeoutMs),
    });
  } catch (error) {
    wrapFetchError(error);
  }
  const payload = await readJsonResponse(response);
  return normalizeKuaidi100Response(payload, 'kuaidi100_public');
}

/** Official Kuaidi100 real-time query API (`customer` + `key`, MD5 signature). */
export async function queryKuaidi100Official(
  config: AppConfig,
  carrierCode: string,
  trackingNumber: string,
  fetcher: FetchLike = fetch,
): Promise<ProviderResult> {
  const param = JSON.stringify({ com: carrierCode, num: trackingNumber });
  const sign = createHash('md5')
    .update(`${param}${config.tracking.key}${config.tracking.customer}`, 'utf8')
    .digest('hex')
    .toUpperCase();
  const body = new URLSearchParams({
    customer: config.tracking.customer,
    sign,
    param,
  });
  let response: Response;
  try {
    response = await fetcher('https://poll.kuaidi100.com/poll/query.do', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(config.tracking.timeoutMs),
    });
  } catch (error) {
    wrapFetchError(error);
  }
  const payload = await readJsonResponse(response);
  return normalizeKuaidi100Response(payload, 'kuaidi100');
}

export async function queryTrackingProvider(
  config: AppConfig,
  carrierCode: string,
  trackingNumber: string,
  fetcher: FetchLike = fetch,
): Promise<ProviderResult> {
  if (config.tracking.provider === 'none') {
    throw new TrackingProviderError('未配置物流查询 API，可复制单号到快递官网查询。');
  }
  if (carrierCode === 'other') {
    throw new TrackingProviderError('该快递公司暂不支持自动查询，请复制单号到快递官网查询。');
  }
  if (config.tracking.provider === 'kuaidi100_public') {
    return queryKuaidi100Public(config, carrierCode, trackingNumber, fetcher);
  }
  return queryKuaidi100Official(config, carrierCode, trackingNumber, fetcher);
}

function toTrackingView(row: ShipmentRow): TrackingView {
  const events = parseEvents(row.progress_events);
  const error = row.progress_error ?? null;
  const stateLabel =
    row.progress_state_label ??
    (error ? '物流进度暂不可用' : row.last_synced_at ? '暂无物流信息' : '尚未查询');
  const description = row.progress_description ?? events[0]?.context ?? '';
  return {
    carrierCode: row.carrier_code,
    carrierName: carrierNameOf(row.carrier_code),
    trackingNumber: row.tracking_number,
    submittedAt: isoRequired(row.submitted_at),
    updatedAt: isoRequired(row.updated_at),
    progress: {
      available: Boolean(row.progress_state_label) || events.length > 0,
      stateCode: row.progress_state ?? null,
      stateLabel,
      description,
      events,
      syncedAt: iso(row.last_synced_at),
      source: row.progress_source ?? null,
      message: error,
    },
  };
}

/** Read the user's outgoing and incoming tracking info. Never returns giver identity. */
export async function getTrackingForUser(
  db: Db,
  _config: AppConfig,
  userId: number,
): Promise<UserTrackingView> {
  const outgoingRow = await one<ShipmentRow>(
    db,
    `SELECT s.*
       FROM shipments s
       INNER JOIN assignments a ON a.giver_user_id = s.giver_user_id
      WHERE s.giver_user_id = ?
      LIMIT 1`,
    [userId],
  );
  const incomingRow = await one<ShipmentRow>(
    db,
    `SELECT s.*
       FROM shipments s
       INNER JOIN assignments a ON a.giver_user_id = s.giver_user_id
      WHERE a.recipient_user_id = ?
      LIMIT 1`,
    [userId],
  );
  return {
    outgoing: outgoingRow ? toTrackingView(outgoingRow) : null,
    incoming: incomingRow ? toTrackingView(incomingRow) : null,
  };
}

async function getIncomingGiverId(db: Db, userId: number): Promise<number | null> {
  const row = await one<{ giver_user_id: number | string }>(
    db,
    'SELECT giver_user_id FROM assignments WHERE recipient_user_id = ? LIMIT 1',
    [userId],
  );
  return row ? Number(row.giver_user_id) : null;
}

async function getShipment(db: Db, giverUserId: number): Promise<ShipmentRow | undefined> {
  return one<ShipmentRow>(
    db,
    `SELECT giver_user_id, carrier_code, tracking_number, submitted_at, updated_at,
            last_synced_at, progress_state, progress_state_label, progress_description,
            progress_events, progress_source, progress_error
       FROM shipments
      WHERE giver_user_id = ?
      LIMIT 1`,
    [giverUserId],
  );
}

/**
 * Ask the configured provider for the latest progress of a giver's shipment
 * and cache the sanitized snapshot. Honors the per-shipment cooldown to avoid
 * hammering the external API. Network failures never throw: the tracking
 * number stays saved and the error is surfaced in `progress.message`.
 */
export async function syncGiverShipment(
  pool: Pool,
  config: AppConfig,
  giverUserId: number,
): Promise<boolean> {
  const row = await getShipment(pool, giverUserId);
  if (!row) return false;

  const nowMs = await getNowMs(pool);
  const lastSynced = dateMs(row.last_synced_at);
  const cooldownMs = config.tracking.refreshCooldownSeconds * 1000;
  if (lastSynced !== null && nowMs - lastSynced < cooldownMs) return false;

  let result: ProviderResult | null = null;
  let error: string | null = null;
  try {
    result = await queryTrackingProvider(config, row.carrier_code, row.tracking_number);
  } catch (caught) {
    error =
      caught instanceof TrackingProviderError
        ? caught.message
        : '物流查询暂时不可用，请稍后再试。';
  }

  const now = new Date(nowMs);
  if (result) {
    await exec(
      pool,
      `UPDATE shipments
          SET last_synced_at = ?, progress_state = ?, progress_state_label = ?,
              progress_description = ?, progress_events = ?, progress_source = ?,
              progress_error = NULL
        WHERE giver_user_id = ?`,
      [
        now,
        result.stateCode,
        clamp(result.stateLabel, 64),
        clamp(result.description, 600),
        JSON.stringify(result.events),
        clamp(result.source, 32),
        giverUserId,
      ],
    );
  } else {
    await exec(
      pool,
      `UPDATE shipments SET last_synced_at = ?, progress_error = ? WHERE giver_user_id = ?`,
      [now, clamp(error ?? '物流查询暂时不可用，请稍后再试。', 500), giverUserId],
    );
  }
  return true;
}

async function readTrackingResult(pool: Pool, config: AppConfig, userId: number): Promise<TrackingResult> {
  const nowMs = await getNowMs(pool);
  const tracking = await getTrackingForUser(pool, config, userId);
  return { tracking, serverTime: new Date(nowMs).toISOString() };
}

/**
 * Submit or update the giver's courier + tracking number for their assignment.
 * Requires a completed draw and an assignment for the current user.
 */
export async function submitTracking(
  pool: Pool,
  config: AppConfig,
  userId: number,
  input: TrackingInput,
): Promise<TrackingResult> {
  await withTransaction(pool, async (conn) => {
    const state = await one<{ status: string }>(
      conn,
      'SELECT status FROM exchange_state WHERE id = 1 FOR UPDATE',
    );
    if (!state || state.status !== 'completed') {
      throw new AppError(409, 'NOT_DRAWN', '开奖后才能填写快递单号。');
    }
    const assignment = await one<{ giver_user_id: number | string }>(
      conn,
      'SELECT giver_user_id FROM assignments WHERE giver_user_id = ? LIMIT 1',
      [userId],
    );
    if (!assignment) {
      throw new AppError(403, 'NOT_ELIGIBLE', '你没有本轮送礼对象，无法提交快递单号。');
    }

    const existing = await getShipment(conn, userId);
    const nowMs = await getNowMs(conn);
    const now = new Date(nowMs);
    if (!existing) {
      await exec(
        conn,
        `INSERT INTO shipments
           (giver_user_id, carrier_code, tracking_number, submitted_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        [userId, input.carrierCode, input.trackingNumber, now, now],
      );
    } else if (
      existing.carrier_code !== input.carrierCode ||
      existing.tracking_number !== input.trackingNumber
    ) {
      await exec(
        conn,
        `UPDATE shipments
            SET carrier_code = ?, tracking_number = ?, updated_at = ?,
                last_synced_at = NULL, progress_state = NULL, progress_state_label = NULL,
                progress_description = NULL, progress_events = NULL, progress_source = NULL,
                progress_error = NULL
          WHERE giver_user_id = ?`,
        [input.carrierCode, input.trackingNumber, now, userId],
      );
    }
  });

  await syncGiverShipment(pool, config, userId);
  return readTrackingResult(pool, config, userId);
}

/**
 * Refresh tracking progress for both the user's outgoing shipment and their
 * incoming gift (if any). Cooldown-protected; never reveals giver identity.
 */
export async function refreshTracking(
  pool: Pool,
  config: AppConfig,
  userId: number,
): Promise<TrackingResult> {
  await syncGiverShipment(pool, config, userId);
  const incomingGiverId = await getIncomingGiverId(pool, userId);
  if (incomingGiverId !== null) {
    await syncGiverShipment(pool, config, incomingGiverId);
  }
  return readTrackingResult(pool, config, userId);
}
