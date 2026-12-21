/**
 * Shared API contract types for 交换礼物.
 * Mirrors docs/API.md; the client never invents fields the server does not send.
 */

export type ExchangeStatus = 'collecting' | 'completed';
export type ExchangePhase = 'waiting' | 'open' | 'pending_draw' | 'blocked' | 'drawn';

export interface ExchangeInfo {
  status: ExchangeStatus;
  phase: ExchangePhase;
  deadlineAt: string | null;
  drawnAt: string | null;
  eligibleCount: number;
  registrationOpen: boolean;
}

export interface AdminExchangeInfo extends ExchangeInfo {
  registeredCount: number;
  incompleteCount: number;
  assignmentCount: number;
}

export interface PublicConfig {
  serverTime: string;
  timezone: string;
  minParticipants: number;
  exchange: ExchangeInfo;
}

export interface UserInfo {
  nickname: string;
}

export interface AdminInfo {
  username: string;
}

export interface SessionInfo {
  user: UserInfo | null;
  admin: AdminInfo | null;
}

export interface ShippingInfo {
  recipientName: string;
  recipientPhone: string;
  shippingAddress: string;
  updatedAt: string;
}

export interface ParticipationInfo {
  hasShippingInfo: boolean;
  includedInDraw: boolean;
  shippingUpdatedAt: string | null;
}

export interface AssignmentInfo {
  recipientNickname: string;
  recipientName: string;
  recipientPhone: string;
  shippingAddress: string;
  drawnAt: string;
}

export interface TrackingEvent {
  time: string;
  context: string;
  location: string | null;
}

export interface TrackingProgress {
  available: boolean;
  stateCode: string | null;
  stateLabel: string;
  description: string;
  events: TrackingEvent[];
  syncedAt: string | null;
  source: string | null;
  message: string | null;
}

export interface TrackingInfo {
  carrierCode: string;
  carrierName: string;
  trackingNumber: string;
  submittedAt: string;
  updatedAt: string;
  progress: TrackingProgress;
}

export interface UserTrackingInfo {
  outgoing: TrackingInfo | null;
  incoming: TrackingInfo | null;
}

export interface MeInfo extends PublicConfig {
  user: UserInfo;
  shipping: ShippingInfo | null;
  participation: ParticipationInfo;
  assignment: AssignmentInfo | null;
  tracking: UserTrackingInfo;
}

export interface AdminParticipant {
  nickname: string;
  registeredAt: string;
  hasShippingInfo: boolean;
  shippingUpdatedAt: string | null;
  includedInDraw: boolean;
}

export interface AdminAssignment {
  giverNickname: string;
  recipientNickname: string;
  assignedAt: string | null;
}

export interface AuditLogEntry {
  id: number | string;
  actor: string;
  action: string;
  summary: string;
  createdAt: string;
}

export interface AdminOverview extends PublicConfig {
  admin: AdminInfo;
  exchange: AdminExchangeInfo;
  participants: AdminParticipant[];
  assignments: AdminAssignment[] | null;
  auditLogs: AuditLogEntry[];
}

export interface ShippingPayload {
  recipientName: string;
  recipientPhone: string;
  shippingAddress: string;
}

export interface ShippingSaveResult {
  shipping: ShippingInfo;
  participation: ParticipationInfo;
  serverTime: string;
}

export interface TrackingPayload {
  carrierCode: string;
  trackingNumber: string;
}

export interface TrackingSaveResult {
  tracking: UserTrackingInfo;
  serverTime: string;
}

export interface CredentialsPayload {
  nickname: string;
  password: string;
}

export interface AdminCredentialsPayload {
  username: string;
  password: string;
}
