/**
 * OpenCode CLI Adapter
 * Wraps the OpenCode CLI process with PTY support and manages session lifecycle
 * Supports: opencode, and MiniMax Code Plan
 */

import { spawn, ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import * as pty from 'node-pty';
import { v4 as uuidv4 } from 'uuid';
import {
  IProviderAdapter,
  SessionId,
  SessionOptions,
  SessionStatus,
  SessionState,
  OutputCallback,
  EventCallback,
  SessionEvent,
  EventType,
} from '../types';

interface OpenCodeProcess {
  process: ChildProcess | pty.IPty;
  sessionId: SessionId;
  state: SessionState;
  thinking: boolean;
  abortController: AbortController;
  outputCallbacks: Set<OutputCallback>;
  eventCallbacks: Set<EventCallback>;
  startTime: number;
  lastActivity: number;
  keepAliveInterval?: NodeJS.Timeout;
  usePty: boolean;
}

export class OpenCodeAdapter implements IProviderAdapter {
  private sessions = new Map<SessionId, OpenCodeProcess>();
  private eventEmitter = new EventEmitter();

  constructor(
    private opencodePath: string = 'opencode',
    private defaultUsePty: boolean = true
  ) {}

  async startSession(opts: SessionOptions): Promise<SessionId> {
    const sessionId = uuidv4();
    const abortController = new AbortController();

    // OpenCode uses --continue flag to resume context
    const args: string[] = ['--continue'];

    const env = {
      ...process.env,
      ...opts.env,
    };

    const usePty = this.defaultUsePty && process.platform !== 'win32';

    let childProcess: ChildProcess | pty.IPty;

    const cliCommands = [this.opencodePath, 'opencode'];
    let spawnError: Error | null = null;

    for (const cmd of cliCommands) {
      try {
        if (usePty) {
          childProcess = pty.spawn(cmd, args, {
            name: 'xterm-256color',
            cols: 80,
            rows: 30,
            cwd: opts.workingDirectory || process.cwd(),
            env: env as any,
          });
        } else {
          childProcess = spawn(cmd, args, {
            stdio: ['pipe', 'pipe', 'pipe'],
            env,
            cwd: opts.workingDirectory,
            signal: abortController.signal,
          });
        }
        spawnError = null;
        break;
      } catch (error) {
        spawnError = error as Error;
      }
    }

    if (spawnError || !childProcess!) {
      throw new Error(
        `OpenCode CLI not found. Tried: ${cliCommands.join(', ')}. ` +
        `Please install OpenCode and ensure it's in your PATH.`
      );
    }

    const session: OpenCodeProcess = {
      process: childProcess!,
      sessionId,
      state: SessionState.INIT,
      thinking: false,
      abortController,
      outputCallbacks: new Set(),
      eventCallbacks: new Set(),
      startTime: Date.now(),
      lastActivity: Date.now(),
      usePty,
    };

    this.sessions.set(sessionId, session);
    this.setupOutputHandlers(session);
    this.setupExitHandler(session);
    this.startKeepAlive(session);
    this.updateState(session, SessionState.AUTH_CHECK);

    await new Promise(resolve => setTimeout(resolve, 500));

    if (session.state !== SessionState.ERROR && session.state !== SessionState.EXITED) {
      this.updateState(session, SessionState.RUNNING);
    }

    return sessionId;
  }

  async sendInput(sessionId: SessionId, input: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      await new Promise(resolve => setTimeout(resolve, 100));
      const retrySession = this.sessions.get(sessionId);
      if (!retrySession) throw new Error(`Session ${sessionId} not found`);
      return this.sendInput(sessionId, input);
    }

    if (session.state === SessionState.EXITED || session.state === SessionState.ERROR) {
      throw new Error(`Session ${sessionId} is not active`);
    }

    try {
      if (session.usePty && 'write' in session.process) {
        session.process.write(input + '\n');
      } else if ('stdin' in session.process && session.process.stdin) {
        session.process.stdin.write(input + '\n');
      }

      session.lastActivity = Date.now();

      this.emitEvent(session, {
        type: EventType.INPUT,
        sessionId,
        data: input,
        timestamp: Date.now(),
      });
    } catch (error) {
      throw new Error(`Failed to send input to session ${sessionId}: ${error}`);
    }
  }

  onOutput(sessionId: SessionId, callback: OutputCallback): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      setTimeout(() => {
        const retrySession = this.sessions.get(sessionId);
        if (retrySession) retrySession.outputCallbacks.add(callback);
      }, 100);
      return;
    }
    session.outputCallbacks.add(callback);
  }

  onEvent(sessionId: SessionId, callback: EventCallback): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      setTimeout(() => {
        const retrySession = this.sessions.get(sessionId);
        if (retrySession) retrySession.eventCallbacks.add(callback);
      }, 100);
      return;
    }
    session.eventCallbacks.add(callback);
  }

  async interrupt(sessionId: SessionId): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found`);

    try {
      if (session.usePty && 'write' in session.process) {
        session.process.write('\x03');
      } else if ('kill' in session.process) {
        session.process.kill('SIGINT');
      }
      session.lastActivity = Date.now();
    } catch (error) {
      throw new Error(`Failed to interrupt session ${sessionId}: ${error}`);
    }
  }

  async stop(sessionId: SessionId): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    try {
      if (session.keepAliveInterval) clearInterval(session.keepAliveInterval);
      session.abortController.abort();

      if ('kill' in session.process) {
        session.process.kill('SIGTERM');
        setTimeout(() => {
          if ('kill' in session.process) session.process.kill('SIGKILL');
        }, 5000);
      }

      this.updateState(session, SessionState.EXITED);
      this.sessions.delete(sessionId);
    } catch (error) {
      console.error(`Error stopping session ${sessionId}:`, error);
    }
  }

  getStatus(sessionId: SessionId): SessionStatus | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    return {
      id: sessionId,
      state: session.state,
      startTime: session.startTime,
      lastActivity: session.lastActivity,
    };
  }

  async approve(sessionId: SessionId): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found`);
    if (session.state !== SessionState.WAITING_APPROVAL) {
      throw new Error(`Session ${sessionId} is not waiting for approval`);
    }
    await this.sendInput(sessionId, 'y');
    this.updateState(session, SessionState.RUNNING);
  }

  async deny(sessionId: SessionId): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found`);
    if (session.state !== SessionState.WAITING_APPROVAL) {
      throw new Error(`Session ${sessionId} is not waiting for approval`);
    }
    await this.sendInput(sessionId, 'n');
    this.updateState(session, SessionState.RUNNING);
  }

  private setupOutputHandlers(session: OpenCodeProcess): void {
    if (session.usePty && 'onData' in session.process) {
      session.process.onData((data: string) => {
        this.handleOutput(session, data);
      });
    } else if ('stdout' in session.process && session.process.stdout) {
      session.process.stdout.on('data', (chunk: Buffer) => {
        this.handleOutput(session, chunk.toString());
      });
      if (session.process.stderr) {
        session.process.stderr.on('data', (chunk: Buffer) => {
          this.handleOutput(session, chunk.toString());
        });
      }
    }
  }

  private setupExitHandler(session: OpenCodeProcess): void {
    const onExit = (code: number | null) => {
      console.log(`⚠️  OpenCode process exited with code ${code} for session ${session.sessionId.substring(0, 8)}`);

      if (session.keepAliveInterval) clearInterval(session.keepAliveInterval);

      if (code === 0) {
        this.updateState(session, SessionState.EXITED);
      } else {
        this.updateState(session, SessionState.ERROR);
        if (code !== null) {
          console.error(`❌ OpenCode process crashed with exit code ${code}.`);
        }
      }

      this.sessions.delete(session.sessionId);
    };

    if (session.usePty && 'onExit' in session.process) {
      session.process.onExit(({ exitCode }) => onExit(exitCode));
    } else if ('on' in session.process) {
      session.process.on('exit', onExit);
    }
  }

  private handleOutput(session: OpenCodeProcess, data: string): void {
    session.lastActivity = Date.now();

    session.outputCallbacks.forEach((callback) => {
      try { callback(data); } catch (error) { console.error('Output callback error:', error); }
    });

    this.emitEvent(session, {
      type: EventType.OUTPUT_DELTA,
      sessionId: session.sessionId,
      data,
      timestamp: Date.now(),
    });

    this.checkStateFromOutput(session, data);
  }

  private checkStateFromOutput(session: OpenCodeProcess, output: string): void {
    const approvalPatterns = [
      /\(y\/n\)/i,
      /continue\?/i,
      /proceed\?/i,
      /approve\?/i,
    ];

    for (const pattern of approvalPatterns) {
      if (pattern.test(output)) {
        if (session.state !== SessionState.WAITING_APPROVAL) {
          this.updateState(session, SessionState.WAITING_APPROVAL);
          this.emitEvent(session, {
            type: EventType.APPROVAL_REQUEST,
            sessionId: session.sessionId,
            message: output.trim(),
            timestamp: Date.now(),
          });
        }
        return;
      }
    }

    if (session.state === SessionState.WAITING_APPROVAL) {
      this.updateState(session, SessionState.RUNNING);
    }
    if (session.state === SessionState.AUTH_CHECK) {
      this.updateState(session, SessionState.RUNNING);
    }
  }

  private updateState(session: OpenCodeProcess, newState: SessionState): void {
    const previousState = session.state;
    session.state = newState;
    this.emitEvent(session, {
      type: EventType.SESSION_STATE,
      sessionId: session.sessionId,
      state: newState,
      previousState,
      timestamp: Date.now(),
    });
  }

  private emitEvent(session: OpenCodeProcess, event: SessionEvent): void {
    session.eventCallbacks.forEach((callback) => {
      try { callback(event); } catch (error) { console.error('Event callback error:', error); }
    });
  }

  private startKeepAlive(session: OpenCodeProcess): void {
    session.keepAliveInterval = setInterval(() => {
      const status = this.getStatus(session.sessionId);
      this.eventEmitter.emit('keepalive', status);
    }, 2000);
  }
}
