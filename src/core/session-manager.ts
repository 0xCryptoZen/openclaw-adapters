/**
 * Session Manager
 * Manages multiple Claude CLI sessions with state machine and lifecycle control
 * Based on patterns from slopus/happy repository
 */

import { EventEmitter } from 'events';
import {
  SessionId,
  SessionState,
  SessionStatus,
  SessionEvent,
  EventType,
  IProviderAdapter,
  SessionOptions,
  AuditLogEntry,
} from '../types';

export type SessionMode = 'local' | 'remote';

interface ManagedSession {
  id: SessionId;
  adapter: IProviderAdapter;
  mode: SessionMode;
  state: SessionState;
  thinking: boolean;
  startTime: number;
  lastActivity: number;
  metadata: Record<string, any>;
  error?: Error;
}

interface MessageQueueItem {
  message: string;
  mode: SessionMode;
  isolate?: boolean;
}

export interface SessionManagerOptions {
  defaultMode?: SessionMode;
  auditLogEnabled?: boolean;
  auditLogPath?: string;
  maxSessions?: number;
}

export class SessionManager extends EventEmitter {
  private sessions = new Map<SessionId, ManagedSession>();
  private messageQueues = new Map<SessionId, MessageQueueItem[]>();
  private options: Required<SessionManagerOptions>;

  constructor(options: SessionManagerOptions = {}) {
    super();
    this.options = {
      defaultMode: options.defaultMode || 'local',
      auditLogEnabled: options.auditLogEnabled ?? true,
      auditLogPath: options.auditLogPath || './audit-logs',
      maxSessions: options.maxSessions || 10,
    };
  }

  /**
   * Create a new session
   */
  async createSession(
    adapter: IProviderAdapter,
    opts: SessionOptions,
    mode: SessionMode = this.options.defaultMode
  ): Promise<SessionId> {
    // Check max sessions limit
    if (this.sessions.size >= this.options.maxSessions) {
      throw new Error(`Maximum number of sessions (${this.options.maxSessions}) reached`);
    }

    try {
      // Start the session via adapter
      const sessionId = await adapter.startSession(opts);

      // Create managed session
      const session: ManagedSession = {
        id: sessionId,
        adapter,
        mode,
        state: SessionState.INIT,
        thinking: false,
        startTime: Date.now(),
        lastActivity: Date.now(),
        metadata: {},
      };

      this.sessions.set(sessionId, session);
      this.messageQueues.set(sessionId, []);

      // Subscribe to adapter events
      adapter.onEvent(sessionId, (event) => this.handleAdapterEvent(sessionId, event));

      // Log session creation
      this.auditLog(sessionId, 'session_created', { mode, opts });

      // Emit session created event
      this.emit('session:created', { sessionId, mode });

      return sessionId;
    } catch (error) {
      const err = error as Error;
      this.emit('session:error', { error: err });
      throw err;
    }
  }

  /**
   * Get session status
   */
  getSession(sessionId: SessionId): SessionStatus | null {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return null;
    }

    return {
      id: session.id,
      state: session.state,
      startTime: session.startTime,
      lastActivity: session.lastActivity,
      error: session.error,
    };
  }

  /**
   * List all active sessions
   */
  listSessions(): SessionStatus[] {
    return Array.from(this.sessions.values()).map((session) => ({
      id: session.id,
      state: session.state,
      startTime: session.startTime,
      lastActivity: session.lastActivity,
      error: session.error,
    }));
  }

  /**
   * Send input to a session
   */
  async sendInput(sessionId: SessionId, input: string, isolate: boolean = false): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }
    if (session.state === SessionState.EXITED || session.state === SessionState.ERROR) {
      throw new Error(`Session ${sessionId} has already exited`);
    }

    // Add to message queue
    this.enqueueMessage(sessionId, input, session.mode, isolate);

    // Process the queue
    await this.processMessageQueue(sessionId);

    // Update activity timestamp
    session.lastActivity = Date.now();

    // Log input
    this.auditLog(sessionId, 'input_sent', { input });
  }

  /**
   * Switch session mode (local ↔ remote)
   * Based on Happy's mode switching pattern
   */
  async switchMode(sessionId: SessionId): Promise<SessionMode> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    const previousMode = session.mode;
    const newMode = previousMode === 'local' ? 'remote' : 'local';

    // Enqueue isolated switch command
    this.enqueueMessage(sessionId, '/switch', previousMode, true);

    // Update mode
    session.mode = newMode;
    session.lastActivity = Date.now();

    // Log mode switch
    this.auditLog(sessionId, 'mode_switched', { previousMode, newMode });

    // Emit mode switch event
    this.emit('session:mode-switched', { sessionId, previousMode, newMode });

    return newMode;
  }

  /**
   * Interrupt session (send Ctrl+C)
   */
  async interruptSession(sessionId: SessionId): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    await session.adapter.interrupt(sessionId);

    session.lastActivity = Date.now();
    this.auditLog(sessionId, 'session_interrupted', {});

    this.emit('session:interrupted', { sessionId });
  }

  /**
   * Stop and cleanup session
   */
  async stopSession(sessionId: SessionId): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return; // Already stopped
    }

    try {
      // Stop the adapter
      await session.adapter.stop(sessionId);

      // Clear message queue
      this.messageQueues.delete(sessionId);

      // Update state
      session.state = SessionState.EXITED;
      session.lastActivity = Date.now();

      // Log session stop
      this.auditLog(sessionId, 'session_stopped', {});

      // Emit stopped event
      this.emit('session:stopped', { sessionId });

      // Cleanup
      this.sessions.delete(sessionId);
    } catch (error) {
      console.error(`Error stopping session ${sessionId}:`, error);
      this.emit('session:error', { sessionId, error });
    }
  }

  /**
   * Approve pending request
   */
  async approveRequest(sessionId: SessionId): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    if (session.state !== SessionState.WAITING_APPROVAL) {
      throw new Error(`Session ${sessionId} is not waiting for approval`);
    }

    await session.adapter.approve(sessionId);

    session.lastActivity = Date.now();
    this.auditLog(sessionId, 'request_approved', {});

    this.emit('session:approved', { sessionId });
  }

  /**
   * Deny pending request
   */
  async denyRequest(sessionId: SessionId): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    if (session.state !== SessionState.WAITING_APPROVAL) {
      throw new Error(`Session ${sessionId} is not waiting for approval`);
    }

    await session.adapter.deny(sessionId);

    session.lastActivity = Date.now();
    this.auditLog(sessionId, 'request_denied', {});

    this.emit('session:denied', { sessionId });
  }

  /**
   * Update session metadata
   */
  updateMetadata(sessionId: SessionId, metadata: Record<string, any>): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    session.metadata = { ...session.metadata, ...metadata };
    session.lastActivity = Date.now();

    this.emit('session:metadata-updated', { sessionId, metadata });
  }

  /**
   * Get session metadata
   */
  getMetadata(sessionId: SessionId): Record<string, any> | null {
    const session = this.sessions.get(sessionId);
    return session ? { ...session.metadata } : null;
  }

  /**
   * Cleanup idle sessions
   */
  cleanupIdleSessions(idleTimeout: number = 3600000): number {
    const now = Date.now();
    let cleaned = 0;

    for (const [sessionId, session] of this.sessions.entries()) {
      const idleTime = now - session.lastActivity;

      if (idleTime > idleTimeout && session.state === SessionState.IDLE) {
        this.stopSession(sessionId).catch((error) => {
          console.error(`Error cleaning up session ${sessionId}:`, error);
        });
        cleaned++;
      }
    }

    return cleaned;
  }

  /**
   * Handle events from adapter
   */
  private handleAdapterEvent(sessionId: SessionId, event: SessionEvent): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }

    session.lastActivity = Date.now();

    // Update session state
    switch (event.type) {
      case EventType.SESSION_STATE:
        session.state = event.state;
        this.auditLog(sessionId, 'state_changed', {
          previousState: event.previousState,
          newState: event.state,
        });
        // 进程退出时同步清理 SessionManager 中的记录
        if (event.state === SessionState.EXITED || event.state === SessionState.ERROR) {
          this.messageQueues.delete(sessionId);
          this.sessions.delete(sessionId);
          this.emit('session:stopped', { sessionId });
        }
        break;

      case EventType.APPROVAL_REQUEST:
        this.emit('session:approval-needed', {
          sessionId,
          message: event.message,
        });
        break;

      case EventType.ERROR:
        session.error = event.error;
        this.emit('session:error', { sessionId, error: event.error });
        break;

      case EventType.OUTPUT_DELTA:
        // Check for critical events in output
        this.detectCriticalEvents(sessionId, event.data);
        break;
    }

    // Forward event to external listeners
    this.emit('session:event', { sessionId, event });
  }

  /**
   * Detect critical events from output
   */
  private detectCriticalEvents(sessionId: SessionId, output: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }

    // Token exhaustion detection
    if (/token.*exhausted|quota.*exceeded|rate.*limit/i.test(output)) {
      this.emit('session:token-exhausted', { sessionId });
      this.auditLog(sessionId, 'token_exhausted', { output });
    }

    // Network error detection
    if (/network.*error|connection.*failed|timeout/i.test(output)) {
      this.emit('session:network-error', { sessionId });
      this.auditLog(sessionId, 'network_error', { output });
    }

    // Authentication error detection
    if (/auth.*failed|unauthorized|invalid.*credentials/i.test(output)) {
      this.emit('session:auth-error', { sessionId });
      this.auditLog(sessionId, 'auth_error', { output });
    }
  }

  /**
   * Message queue management (Happy pattern)
   */
  private enqueueMessage(
    sessionId: SessionId,
    message: string,
    mode: SessionMode,
    isolate: boolean = false
  ): void {
    const queue = this.messageQueues.get(sessionId);
    if (!queue) {
      throw new Error(`Message queue for session ${sessionId} not found`);
    }

    queue.push({ message, mode, isolate });
  }

  /**
   * Process message queue with batching
   * Based on Happy's MessageQueue2 implementation
   */
  private async processMessageQueue(sessionId: SessionId): Promise<void> {
    const session = this.sessions.get(sessionId);
    const queue = this.messageQueues.get(sessionId);

    if (!session || !queue || queue.length === 0) {
      return;
    }

    // Collect batch of same-mode messages
    const batch: MessageQueueItem[] = [];
    const currentMode = queue[0].mode;

    while (queue.length > 0 && queue[0].mode === currentMode) {
      const item = queue.shift()!;
      batch.push(item);

      // Stop if we hit an isolated message
      if (item.isolate) {
        break;
      }
    }

    // Send batched messages
    const batchedInput = batch.map((item) => item.message).join('\n');

    try {
      await session.adapter.sendInput(sessionId, batchedInput);
    } catch (error) {
      console.error(`Error processing message queue for ${sessionId}:`, error);
      this.emit('session:error', { sessionId, error });
    }
  }

  /**
   * Audit logging
   */
  private auditLog(sessionId: SessionId, action: string, metadata: Record<string, any>): void {
    if (!this.options.auditLogEnabled) {
      return;
    }

    const entry: AuditLogEntry = {
      timestamp: Date.now(),
      sessionId,
      user: process.env.USER || 'unknown',
      action,
      metadata,
    };

    // Emit audit log entry
    this.emit('audit:log', entry);

    // In a full implementation, this would write to file or database
    // For now, we just emit the event
  }

  /**
   * Shutdown all sessions
   */
  async shutdown(): Promise<void> {
    const sessionIds = Array.from(this.sessions.keys());

    await Promise.all(
      sessionIds.map((sessionId) =>
        this.stopSession(sessionId).catch((error) => {
          console.error(`Error stopping session ${sessionId} during shutdown:`, error);
        })
      )
    );

    this.sessions.clear();
    this.messageQueues.clear();
    this.removeAllListeners();
  }
}
