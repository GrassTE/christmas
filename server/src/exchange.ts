import type { Pool, PoolConnection } from 'mysql2/promise';
import { DateTime } from 'luxon';
import type { AppConfig } from './config.js';
import { MIN_PARTICIPANTS } from './constants.js';
import { ShippingCipher, type EncryptedShipping } from './crypto.js';
import {
  all,
  exec,
  getNowMs,
  one,
  withTransaction,
  type Db,
  type SqlValue,
} from './db.js';
import { AppError } from './errors.js';
import { generateFullShuffle, isValidFullShuffle } from './shuffle.js';
import { formatInZone } from './time.js';
import { getTrackingForUser, type UserTrackingView } from './tracking.js';
import type { ShippingInput } from './validators.js';

export type ExchangeStatus = 'collecting' | 'completed';
export type ExchangePhase = 'waiting' | 'open' | 'pending_draw' | 'blocked' | 'drawn';

export interface ExchangeSummary {
  status: ExchangeStatus;
  phase: ExchangePhase;
  deadlineAt: string | null;
  drawnAt: string | null;
  eligibleCount: number;
  registrationOpen: boolean;
}

export interface PublicConfigResponse {
  serverTime: string;
  timezone: string;
  minParticipants: number;
  exchange: ExchangeSummary;
}

export interface ShippingView extends ShippingInput {
  updatedAt: string;
}

export interface ParticipationView {
  hasShippingInfo: boolean;
  includedInDraw: boolean;
  shippingUpdatedAt: string | null;
}

export interface AssignmentView {
  recipientNickname: string;
  recipientName: string;
  recipientPhone: string;
  shippingAddress: string;
  drawnAt: string;
}

export interface UserDashboardResponse {
  serverTime: string;
  timezone: string;
  minParticipants: number;
  user: { nickname: string };
  exchange: ExchangeSummary;
  shipping: ShippingView | null;
  participation: ParticipationView;
  assignment: AssignmentView | null;
  tracking: UserTrackingView;
}

export interface AdminOverviewResponse {
  serverTime: string;
  timezone: string;
  minParticipants: number;
  admin: { username: string };
  exchange: ExchangeSummary & {
    registeredCount: number;
    incompleteCount: number;
    assignmentCount: number;
  };
  participants: Array<{
    nickname: string;
    registeredAt: string;
    hasShippingInfo: boolean;
    shippingUpdatedAt: string | null;
    includedInDraw: boolean;
  }>;
  assignments: Array<{
    giverNickname: string;
    recipientNickname: string;
    assignedAt: string;
  }> | null;
  auditLogs: Array<{
    id: number;
    actor: string;
    action: string;
    summary: string;
    createdAt: string;
  }>;
}

interface StateRow {
  id: number;
  status: ExchangeStatus;
  deadline_at: Date | string | null;
  drawn_at: Date | string | null;
}

interface InternalState {
  status: ExchangeStatus;
  deadlineAtMs: number | null;
  drawnAtMs: number | null;
}

interface ParticipantRow {
  id: number | string;
  nickname: string;
  created_at: Date | string;
  has_shipping_info: number | string;
  shipping_updated_at: Date | string | null;
}

interface AssignmentRow {
  giver_user_id: number | string;
  giver_nickname: string;
  recipient_nickname: string;
  assigned_at: Date | string;
}

interface AuditRow {
  id: number | string;
  actor: string;
  action: string;
  summary: string;
  created_at: Date | string;
}

interface ShippingRow extends EncryptedShipping {
  updated_at: Date | string;
}

interface RecipientAssignmentRow extends EncryptedShipping {
  recipient_id: number | string;
  recipient_nickname: string;
  assigned_at: Date | string;
}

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

function mapState(row: StateRow): InternalState {
  return {
    status: row.status,
    deadlineAtMs: dateMs(row.deadline_at),
    drawnAtMs: dateMs(row.drawn_at),
  };
}

async function loadState(db: Db, forUpdate = false): Promise<InternalState> {
  const sql = `SELECT id, status, deadline_at, drawn_at FROM exchange_state WHERE id = 1${
    forUpdate ? ' FOR UPDATE' : ''
  }`;
  const row = await one<StateRow>(db, sql);
  if (!row) throw new Error('exchange_state row is missing; migrations may not have run.');
  return mapState(row);
}

function derivePhase(
  state: InternalState,
  nowMs: number,
  eligibleCount: number,
): ExchangePhase {
  if (state.status === 'completed') return 'drawn';
  if (state.deadlineAtMs === null) return 'waiting';
  if (nowMs < state.deadlineAtMs) return 'open';
  return eligibleCount >= MIN_PARTICIPANTS ? 'pending_draw' : 'blocked';
}

function buildExchangeSummary(
  state: InternalState,
  nowMs: number,
  eligibleCount: number,
): ExchangeSummary {
  return {
    status: state.status,
    phase: derivePhase(state, nowMs, eligibleCount),
    deadlineAt: state.deadlineAtMs === null ? null : new Date(state.deadlineAtMs).toISOString(),
    drawnAt: state.drawnAtMs === null ? null : new Date(state.drawnAtMs).toISOString(),
    eligibleCount,
    registrationOpen: state.status === 'collecting',
  };
}

async function countProfiles(db: Db): Promise<number> {
  const row = await one<{ c: number | string }>(db, 'SELECT COUNT(*) AS c FROM shipping_profiles');
  return Number(row?.c ?? 0);
}

async function countAssignments(db: Db): Promise<number> {
  const row = await one<{ c: number | string }>(db, 'SELECT COUNT(*) AS c FROM assignments');
  return Number(row?.c ?? 0);
}

async function insertAudit(
  db: Db,
  actor: string,
  action: string,
  summary: string,
  createdAt: Date,
): Promise<void> {
  await exec(
    db,
    'INSERT INTO audit_logs (actor, action, summary, created_at) VALUES (?, ?, ?, ?)',
    [actor, action, summary, createdAt],
  );
}

function readEncryptedShipping(row: EncryptedShipping): EncryptedShipping {
  return {
    recipientNameEnc: row.recipientNameEnc,
    recipientPhoneEnc: row.recipientPhoneEnc,
    shippingAddressEnc: row.shippingAddressEnc,
  };
}

// ---------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------

export async function getPublicConfig(pool: Pool, config: AppConfig): Promise<PublicConfigResponse> {
  return withTransaction(pool, async (conn) => {
    const nowMs = await getNowMs(conn);
    const state = await loadState(conn);
    const eligibleCount =
      state.status === 'completed' ? await countAssignments(conn) : await countProfiles(conn);
    return {
      serverTime: new Date(nowMs).toISOString(),
      timezone: config.timezone,
      minParticipants: MIN_PARTICIPANTS,
      exchange: buildExchangeSummary(state, nowMs, eligibleCount),
    };
  });
}

export async function getUserDashboard(
  pool: Pool,
  config: AppConfig,
  user: { id: number; nickname: string },
  cipher: ShippingCipher,
): Promise<UserDashboardResponse> {
  return withTransaction(pool, async (conn) => {
    const nowMs = await getNowMs(conn);
    const state = await loadState(conn);
    const completed = state.status === 'completed';
    const eligibleCount = completed ? await countAssignments(conn) : await countProfiles(conn);
    const exchange = buildExchangeSummary(state, nowMs, eligibleCount);

    if (!completed) {
      const row = await one<ShippingRow>(
        conn,
        `SELECT recipient_name_enc AS recipientNameEnc,
                recipient_phone_enc AS recipientPhoneEnc,
                shipping_address_enc AS shippingAddressEnc,
                updated_at
           FROM shipping_profiles
          WHERE user_id = ?
          LIMIT 1`,
        [user.id],
      );
      let shipping: ShippingView | null = null;
      if (row) {
        const decrypted = cipher.decryptShipping(user.id, readEncryptedShipping(row));
        shipping = { ...decrypted, updatedAt: isoRequired(row.updated_at) };
      }
      return {
        serverTime: new Date(nowMs).toISOString(),
        timezone: config.timezone,
        minParticipants: MIN_PARTICIPANTS,
        user: { nickname: user.nickname },
        exchange,
        shipping,
        participation: {
          hasShippingInfo: shipping !== null,
          includedInDraw: shipping !== null,
          shippingUpdatedAt: shipping?.updatedAt ?? null,
        },
        assignment: null,
        tracking: await getTrackingForUser(conn, config, user.id),
      };
    }

    // Completed: the user's own shipping info is no longer returned. Only the
    // single recipient assigned to this giver is decrypted and exposed.
    const row = await one<RecipientAssignmentRow>(
      conn,
      `SELECT a.recipient_user_id AS recipient_id,
              r.nickname AS recipient_nickname,
              sp.recipient_name_enc AS recipientNameEnc,
              sp.recipient_phone_enc AS recipientPhoneEnc,
              sp.shipping_address_enc AS shippingAddressEnc,
              a.assigned_at
         FROM assignments a
         INNER JOIN users r ON r.id = a.recipient_user_id
         INNER JOIN shipping_profiles sp ON sp.user_id = a.recipient_user_id
        WHERE a.giver_user_id = ?
        LIMIT 1`,
      [user.id],
    );

    let assignment: AssignmentView | null = null;
    let recipientId: number | null = null;
    if (row) {
      recipientId = Number(row.recipient_id);
      const decrypted = cipher.decryptShipping(recipientId, readEncryptedShipping(row));
      const assignmentAt = isoRequired(row.assigned_at);
      assignment = {
        recipientNickname: row.recipient_nickname,
        recipientName: decrypted.recipientName,
        recipientPhone: decrypted.recipientPhone,
        shippingAddress: decrypted.shippingAddress,
        drawnAt: state.drawnAtMs === null ? assignmentAt : new Date(state.drawnAtMs).toISOString(),
      };
    }

    // The participant's own submission timestamp (not the recipient's).
    const ownProfile = await one<{ updated_at: Date | string }>(
      conn,
      'SELECT updated_at FROM shipping_profiles WHERE user_id = ? LIMIT 1',
      [user.id],
    );
    const tracking = await getTrackingForUser(conn, config, user.id);

    return {
      serverTime: new Date(nowMs).toISOString(),
      timezone: config.timezone,
      minParticipants: MIN_PARTICIPANTS,
      user: { nickname: user.nickname },
      exchange,
      shipping: null,
      participation: {
        hasShippingInfo: assignment !== null,
        includedInDraw: assignment !== null,
        shippingUpdatedAt: assignment === null || !ownProfile ? null : iso(ownProfile.updated_at),
      },
      assignment,
      tracking,
    };
  });
}

export async function getAdminOverview(
  pool: Pool,
  config: AppConfig,
  adminUsername: string,
): Promise<AdminOverviewResponse> {
  return withTransaction(pool, async (conn) => {
    const nowMs = await getNowMs(conn);
    const state = await loadState(conn);
    const completed = state.status === 'completed';

    const participantRows = await all<ParticipantRow>(
      conn,
      `SELECT u.id,
              u.nickname,
              u.created_at,
              CASE WHEN sp.user_id IS NULL THEN 0 ELSE 1 END AS has_shipping_info,
              sp.updated_at AS shipping_updated_at
         FROM users u
         LEFT JOIN shipping_profiles sp ON sp.user_id = u.id
        ORDER BY u.created_at ASC, u.id ASC`,
    );

    let assignmentRows: AssignmentRow[] = [];
    if (completed) {
      assignmentRows = await all<AssignmentRow>(
        conn,
        `SELECT a.giver_user_id,
                g.nickname AS giver_nickname,
                r.nickname AS recipient_nickname,
                a.assigned_at
           FROM assignments a
           INNER JOIN users g ON g.id = a.giver_user_id
           INNER JOIN users r ON r.id = a.recipient_user_id
          ORDER BY g.created_at ASC, g.id ASC`,
      );
    }

    const giverIds = new Set(assignmentRows.map((row) => Number(row.giver_user_id)));
    const eligibleCount = completed
      ? assignmentRows.length
      : participantRows.filter((row) => Number(row.has_shipping_info) === 1).length;

    const participants = participantRows.map((row) => {
      const hasShippingInfo = Number(row.has_shipping_info) === 1;
      return {
        nickname: row.nickname,
        registeredAt: isoRequired(row.created_at),
        hasShippingInfo,
        shippingUpdatedAt: iso(row.shipping_updated_at),
        includedInDraw: completed ? giverIds.has(Number(row.id)) : hasShippingInfo,
      };
    });

    const auditRows = await all<AuditRow>(
      conn,
      `SELECT id, actor, action, summary, created_at
         FROM audit_logs
        ORDER BY created_at DESC, id DESC
        LIMIT 20`,
    );

    return {
      serverTime: new Date(nowMs).toISOString(),
      timezone: config.timezone,
      minParticipants: MIN_PARTICIPANTS,
      admin: { username: adminUsername },
      exchange: {
        ...buildExchangeSummary(state, nowMs, eligibleCount),
        registeredCount: participantRows.length,
        incompleteCount: Math.max(0, participantRows.length - eligibleCount),
        assignmentCount: assignmentRows.length,
      },
      participants,
      assignments: completed
        ? assignmentRows.map((row) => ({
            giverNickname: row.giver_nickname,
            recipientNickname: row.recipient_nickname,
            assignedAt: isoRequired(row.assigned_at),
          }))
        : null,
      auditLogs: auditRows.map((row) => ({
        id: Number(row.id),
        actor: row.actor,
        action: row.action,
        summary: row.summary,
        createdAt: isoRequired(row.created_at),
      })),
    };
  });
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export interface UpsertShippingResult {
  shipping: ShippingView;
  participation: ParticipationView;
  serverTime: string;
}

export async function upsertShipping(
  pool: Pool,
  cipher: ShippingCipher,
  userId: number,
  input: ShippingInput,
): Promise<UpsertShippingResult> {
  return withTransaction(pool, async (conn) => {
    const state = await loadState(conn, true);
    const nowMs = await getNowMs(conn);
    if (state.status === 'completed') {
      throw new AppError(409, 'DRAW_COMPLETED', '本轮已开奖，收件信息已锁定。');
    }
    if (state.deadlineAtMs !== null && nowMs >= state.deadlineAtMs) {
      throw new AppError(409, 'DEADLINE_PASSED', '截止时间已到，收件信息已锁定。');
    }

    const now = new Date(nowMs);
    const encrypted = cipher.encryptShipping(userId, input);
    const existing = await one<{ user_id: number | string }>(
      conn,
      'SELECT user_id FROM shipping_profiles WHERE user_id = ? LIMIT 1',
      [userId],
    );
    if (existing) {
      await exec(
        conn,
        `UPDATE shipping_profiles
            SET recipient_name_enc = ?, recipient_phone_enc = ?, shipping_address_enc = ?, updated_at = ?
          WHERE user_id = ?`,
        [
          encrypted.recipientNameEnc,
          encrypted.recipientPhoneEnc,
          encrypted.shippingAddressEnc,
          now,
          userId,
        ],
      );
    } else {
      await exec(
        conn,
        `INSERT INTO shipping_profiles
           (user_id, recipient_name_enc, recipient_phone_enc, shipping_address_enc, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          userId,
          encrypted.recipientNameEnc,
          encrypted.recipientPhoneEnc,
          encrypted.shippingAddressEnc,
          now,
          now,
        ],
      );
    }

    const updatedAt = now.toISOString();
    const shipping: ShippingView = { ...input, updatedAt };
    return {
      shipping,
      participation: {
        hasShippingInfo: true,
        includedInDraw: true,
        shippingUpdatedAt: updatedAt,
      },
      serverTime: updatedAt,
    };
  });
}

export async function updateDeadline(
  pool: Pool,
  config: AppConfig,
  adminUsername: string,
  targetMs: number,
): Promise<AdminOverviewResponse> {
  await withTransaction(pool, async (conn) => {
    const state = await loadState(conn, true);
    const nowMs = await getNowMs(conn);
    if (state.status === 'completed') {
      throw new AppError(409, 'DRAW_COMPLETED', '本轮已完成开奖，截止时间不可再修改。');
    }
    if (!Number.isFinite(targetMs) || targetMs <= nowMs + 1000) {
      throw new AppError(400, 'INVALID_DEADLINE', '截止时间必须晚于当前时间。');
    }

    const now = new Date(nowMs);
    await exec(conn, 'UPDATE exchange_state SET deadline_at = ?, updated_at = ? WHERE id = 1', [
      new Date(targetMs),
      now,
    ]);
    const when = formatInZone(new Date(targetMs), config.timezone, 'yyyy-MM-dd HH:mm');
    await insertAudit(
      conn,
      adminUsername,
      'deadline_updated',
      `将截止时间设为 ${when}（${config.timezone}）`,
      now,
    );
  });
  return getAdminOverview(pool, config, adminUsername);
}

export const RESTART_MIN_MINUTES = 1;
export const RESTART_MAX_MINUTES = 10080;

/**
 * Start a new round by resetting the countdown. Destructive to the previous
 * round's derived data (assignments and submitted tracking numbers) but keeps
 * accounts, sessions, shipping profiles and the audit history.
 * Works from any phase, including after a completed draw.
 */
export async function restartCountdown(
  pool: Pool,
  config: AppConfig,
  adminUsername: string,
  durationMinutes: number,
): Promise<AdminOverviewResponse> {
  if (
    !Number.isInteger(durationMinutes) ||
    durationMinutes < RESTART_MIN_MINUTES ||
    durationMinutes > RESTART_MAX_MINUTES
  ) {
    throw new AppError(400, 'VALIDATION_ERROR', '请检查填写内容。', {
      fields: { durationMinutes: '倒计时时长必须是 1–10080 分钟的整数。' },
    });
  }

  await withTransaction(pool, async (conn) => {
    const state = await loadState(conn, true);
    const nowMs = await getNowMs(conn);
    const now = new Date(nowMs);
    const targetMs = nowMs + durationMinutes * 60_000;
    const wasDrawn = state.status === 'completed';

    // Derived data from the previous round must not leak into the new round.
    // Delete tracking first (FK -> assignments), then assignments. Accounts,
    // sessions, shipping profiles and audit history are intentionally kept.
    await exec(conn, 'DELETE FROM shipments');
    await exec(conn, 'DELETE FROM assignments');
    await exec(
      conn,
      `UPDATE exchange_state
          SET status = 'collecting', deadline_at = ?, drawn_at = NULL, updated_at = ?
        WHERE id = 1`,
      [new Date(targetMs), now],
    );

    const when = formatInZone(new Date(targetMs), config.timezone, 'yyyy-MM-dd HH:mm');
    await insertAudit(
      conn,
      adminUsername,
      'countdown_restarted',
      `${wasDrawn ? '清除上一轮开奖结果与快递单号，' : ''}重新开始倒计时：截止时间设为 ${when}（${config.timezone}），保留账号与收件信息`,
      now,
    );
  });

  return getAdminOverview(pool, config, adminUsername);
}

export interface DrawActor {
  kind: 'system' | 'admin';
  username: string;
}

/**
 * Perform a draw inside one row-locked transaction. Re-checks every business
 * rule so duplicate / concurrent calls (scheduler + admin button + multiple
 * instances) are serialized by the exchange_state row lock.
 */
export async function drawNow(
  pool: Pool,
  config: AppConfig,
  actor: DrawActor,
): Promise<{ assignmentCount: number }> {
  return withTransaction(pool, async (conn: PoolConnection) => {
    const state = await loadState(conn, true);
    const nowMs = await getNowMs(conn);

    if (state.status === 'completed') {
      throw new AppError(409, 'ALREADY_DRAWN', '本轮已经完成开奖。');
    }
    if (state.deadlineAtMs === null) {
      throw new AppError(409, 'NO_DEADLINE', '请先设置截止时间。');
    }
    if (nowMs < state.deadlineAtMs) {
      throw new AppError(409, 'DEADLINE_NOT_REACHED', '截止时间尚未到达，暂时不能开奖。');
    }

    // The state row is locked, so no shipping profile can be added, updated,
    // or registered concurrently. Lock eligible rows for extra clarity.
    const eligible = await all<{ id: number | string; nickname: string }>(
      conn,
      `SELECT u.id, u.nickname
         FROM users u
         INNER JOIN shipping_profiles sp ON sp.user_id = u.id
        ORDER BY u.id ASC
        FOR UPDATE`,
    );

    if (eligible.length < MIN_PARTICIPANTS) {
      throw new AppError(
        409,
        'INSUFFICIENT_PARTICIPANTS',
        `至少需要 ${MIN_PARTICIPANTS} 位已填写收件信息的参与者，才能完成不送自己、不互送的完全洗牌。`,
        { details: { eligibleCount: eligible.length, minParticipants: MIN_PARTICIPANTS } },
      );
    }

    const existing = await one<{ c: number | string }>(
      conn,
      'SELECT COUNT(*) AS c FROM assignments',
    );
    if (Number(existing?.c ?? 0) !== 0) {
      throw new Error('Assignments already exist while exchange is still collecting.');
    }

    const ids = eligible.map((row) => Number(row.id));
    const permutation = generateFullShuffle(ids.length);
    if (!isValidFullShuffle(permutation)) {
      throw new Error('Generated assignment failed local validation.');
    }

    const now = new Date(nowMs);
    const values: SqlValue[] = [];
    const placeholders = ids.map((giverId, index) => {
      const recipientId = ids[permutation[index]!]!;
      values.push(giverId, recipientId, now);
      return '(?, ?, ?)';
    });
    await exec(
      conn,
      `INSERT INTO assignments (giver_user_id, recipient_user_id, assigned_at) VALUES ${placeholders.join(', ')}`,
      values,
    );

    // Verify from the durable rows before committing. Any failure rolls back
    // and leaves the exchange untouched in `collecting`.
    const rows = await all<{ giver_user_id: number | string; recipient_user_id: number | string }>(
      conn,
      'SELECT giver_user_id, recipient_user_id FROM assignments',
    );
    const indexById = new Map<number, number>(ids.map((id, index) => [id, index]));
    const rebuilt = new Array<number>(ids.length).fill(-1);
    for (const row of rows) {
      const giverIndex = indexById.get(Number(row.giver_user_id));
      const recipientIndex = indexById.get(Number(row.recipient_user_id));
      if (giverIndex === undefined || recipientIndex === undefined) {
        throw new Error('Assignment references an ineligible participant.');
      }
      rebuilt[giverIndex] = recipientIndex;
    }
    if (rows.length !== ids.length || !isValidFullShuffle(rebuilt)) {
      throw new Error('Full shuffle verification failed; transaction rolled back.');
    }

    await exec(
      conn,
      `UPDATE exchange_state SET status = 'completed', drawn_at = ?, updated_at = ? WHERE id = 1`,
      [now, now],
    );
    const summary =
      actor.kind === 'system'
        ? `截止时间到达，系统自动完成开奖：${ids.length} 位参与者完成完全洗牌。`
        : `管理员完成开奖：${ids.length} 位参与者完成完全洗牌。`;
    await insertAudit(conn, actor.kind === 'system' ? 'system' : actor.username, 'draw_completed', summary, now);

    return { assignmentCount: ids.length };
  });
}

export async function applyInitialDeadline(pool: Pool, config: AppConfig): Promise<boolean> {
  if (!config.initialDeadlineAt) return false;
  const dt = DateTime.fromISO(config.initialDeadlineAt, { setZone: true });
  if (!dt.isValid) return false;
  const targetMs = dt.toUTC().toMillis();

  const applied = await withTransaction(pool, async (conn) => {
    const state = await loadState(conn, true);
    if (state.status !== 'collecting' || state.deadlineAtMs !== null) return false;
    const nowMs = await getNowMs(conn);
    if (targetMs <= nowMs + 1000) return false;

    const now = new Date(nowMs);
    await exec(conn, 'UPDATE exchange_state SET deadline_at = ?, updated_at = ? WHERE id = 1', [
      new Date(targetMs),
      now,
    ]);
    const when = formatInZone(new Date(targetMs), config.timezone, 'yyyy-MM-dd HH:mm');
    await insertAudit(
      conn,
      'system',
      'initial_deadline',
      `初始截止时间已生效：${when}（${config.timezone}）`,
      now,
    );
    return true;
  });
  if (applied) {
    const when = formatInZone(new Date(targetMs), config.timezone, 'yyyy-MM-dd HH:mm');
    console.log(`[boot] initial deadline applied: ${when} (${config.timezone})`);
  }
  return applied;
}
