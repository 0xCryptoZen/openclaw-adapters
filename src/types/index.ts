/**
 * Core type definitions for OpenClaw Adapters
 * Supports: Claude, Codex, Gemini, OpenCode
 */

export type SessionId = string;

export enum SessionState {
  INIT = 'INIT',
  AUTH_CHECK = 'AUTH_CHECK',
  RUNNING = 'RUNNING',
  WAITING_APPROVAL = 'WAITING_APPROVAL',
  IDLE = 'IDLE',
  EXITED = 'EXITED',
  ERROR = 'ERROR'
}

export enum EventType {
  OUTPUT_DELTA = 'output_delta',
  INPUT = 'input',
  APPROVAL_REQUEST = 'approval_request',
  SESSION_STATE = 'session_state',
  ERROR = 'error'
}

export interface SessionOptions {
  workingDirectory?: string;
  env?: NodeJS.ProcessEnv;
  timeout?: number;
  autoApprove?: boolean;
}

export interface SessionStatus {
  id: SessionId;
  state: SessionState;
  startTime: number;
  lastActivity: number;
  error?: Error;
}

export interface OutputEvent {
  type: EventType.OUTPUT_DELTA;
  sessionId: SessionId;
  data: string;
  timestamp: number;
}

export interface InputEvent {
  type: EventType.INPUT;
  sessionId: SessionId;
  data: string;
  timestamp: number;
}

export interface ApprovalRequestEvent {
  type: EventType.APPROVAL_REQUEST;
  sessionId: SessionId;
  message: string;
  timestamp: number;
}

export interface SessionStateEvent {
  type: EventType.SESSION_STATE;
  sessionId: SessionId;
  state: SessionState;
  previousState: SessionState;
  timestamp: number;
}

export interface ErrorEvent {
  type: EventType.ERROR;
  sessionId: SessionId;
  error: Error;
  timestamp: number;
}

export type SessionEvent =
  | OutputEvent
  | InputEvent
  | ApprovalRequestEvent
  | SessionStateEvent
  | ErrorEvent;

export type OutputCallback = (data: string) => void;
export type EventCallback = (event: SessionEvent) => void;

/**
 * Unified provider adapter interface
 */
export interface IProviderAdapter {
  startSession(opts: SessionOptions): Promise<SessionId>;
  sendInput(sessionId: SessionId, input: string): Promise<void>;
  onOutput(sessionId: SessionId, callback: OutputCallback): void;
  onEvent(sessionId: SessionId, callback: EventCallback): void;
  interrupt(sessionId: SessionId): Promise<void>;
  stop(sessionId: SessionId): Promise<void>;
  getStatus(sessionId: SessionId): SessionStatus | null;
  approve(sessionId: SessionId): Promise<void>;
  deny(sessionId: SessionId): Promise<void>;
}

/**
 * Security and audit types
 */
export interface AuditLogEntry {
  timestamp: number;
  sessionId: SessionId;
  user: string;
  action: string;
  input?: string;
  state?: SessionState;
  metadata?: Record<string, unknown>;
}

export interface SecurityConfig {
  commandWhitelist?: string[];
  workingDirectoryIsolation?: boolean;
  requireApproval?: boolean;
  auditLogPath?: string;
}

/**
 * WebSocket message protocol
 */
export interface WSMessage {
  type: 'subscribe' | 'unsubscribe' | 'input' | 'approve' | 'deny' | 'event';
  sessionId?: SessionId;
  data?: unknown;
}

export interface WSEventMessage extends WSMessage {
  type: 'event';
  event: SessionEvent;
}

/**
 * Provider registry types
 */
export enum ProviderType {
  CLAUDE = 'claude',
  CODEX = 'codex',
  GEMINI = 'gemini',
  OPENCODE = 'opencode',
}

export interface ProviderMetadata {
  name: string;
  version: string;
  cliCommand: string;
  features: string[];
}

export interface IProviderRegistry {
  register(type: ProviderType, adapter: IProviderAdapter, metadata: ProviderMetadata): void;
  get(type: ProviderType): IProviderAdapter | null;
  list(): Map<ProviderType, ProviderMetadata>;
}
