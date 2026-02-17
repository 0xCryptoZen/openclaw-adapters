/**
 * Codex CLI Adapter
 * Wraps the Codex CLI process with PTY support and manages session lifecycle
 * Based on patterns from slopus/happy repository and ClaudeAdapter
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

interface CodexProcess {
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

export class CodexAdapter implements IProviderAdapter {
  private sessions = new Map<SessionId, CodexProcess>();
  private eventEmitter = new EventEmitter();

  constructor(
    private codexPath: string = 'codex',
    private defaultUsePty: boolean = true
  ) {}

  async startSession(opts: SessionOptions): Promise<SessionId> {
    const sessionId = uuidv4();
    const abortController = new AbortController();

    const args: string[] = [];

    // Note: working directory is set via spawn options, not CLI args

    // Merge environment variables
    const env = {
      ...process.env,
      ...opts.env,
    };

    // Remove CODEXCODE to allow nested sessions
    delete env.CODEXCODE;

    // Determine if we should use PTY
    const usePty = this.defaultUsePty && process.platform !== 'win32';

    let childProcess: ChildProcess | pty.IPty;

    try {
      if (usePty) {
        // Use PTY for better terminal emulation
        childProcess = pty.spawn(this.codexPath, args, {
          name: 'xterm-256color',
          cols: 80,
          rows: 30,
          cwd: opts.workingDirectory || process.cwd(),
          env: env as any,
        });
      } else {
        // Use regular spawn with custom fd for thinking state (Happy pattern)
        childProcess = spawn(this.codexPath, args, {
          stdio: ['pipe', 'pipe', 'pipe', 'pipe'], // fd 3 for thinking state
          env,
          cwd: opts.workingDirectory,
          signal: abortController.signal,
        });
      }
    } catch (error) {
      const err = error as any;
      if (err.code === 'ENOENT') {
        throw new Error(
          `Codex CLI not found at "${this.codexPath}". ` +
          `Please install Codex and ensure it's in your PATH.`
        );
      }
      if (err.code === 'EACCES') {
        throw new Error(
          `Permission denied when executing Codex CLI at "${this.codexPath}". ` +
          `Ensure the file is executable (chmod +x).`
        );
      }
      throw new Error(`Failed to spawn Codex process: ${error}`);
    }

    const session: CodexProcess = {
      process: childProcess,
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

    // Setup output handlers
    this.setupOutputHandlers(session);

    // Setup thinking state handler (fd 3) for non-PTY mode
    // NOTE: Thinking state (fd 3) not yet supported by Codex CLI
    // Uncomment when/if Codex adds support:
    // if (!usePty && childProcess instanceof ChildProcess) {
    //   this.setupThinkingStateHandler(session, childProcess);
    // }

    // Setup process exit handler
    this.setupExitHandler(session);

    // Start keep-alive (every 2 seconds, Happy pattern)
    this.startKeepAlive(session);

    // Transition to AUTH_CHECK state
    this.updateState(session, SessionState.AUTH_CHECK);

    // Give the process a moment to start
    await new Promise(resolve => setTimeout(resolve, 500));

    // If process is still running, assume it's ready
    if (session.state !== SessionState.ERROR && session.state !== SessionState.EXITED) {
      this.updateState(session, SessionState.RUNNING);
    }

    return sessionId;
  }

  async sendInput(sessionId: SessionId, input: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      // Wait a bit and retry once
      await new Promise(resolve => setTimeout(resolve, 100));
      const retrySession = this.sessions.get(sessionId);
      if (!retrySession) {
        throw new Error(`Session ${sessionId} not found`);
      }
      return this.sendInput(sessionId, input);
    }

    if (session.state === SessionState.EXITED || session.state === SessionState.ERROR) {
      throw new Error(`Session ${sessionId} is not active`);
    }

    try {
      if (session.usePty && 'write' in session.process) {
        // PTY mode: write directly
        session.process.write(input + '\n');
      } else if ('stdin' in session.process && session.process.stdin) {
        // Non-PTY mode: write to stdin
        session.process.stdin.write(input + '\n');
      }

      session.lastActivity = Date.now();

      // Emit input event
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
      // Session might be starting, retry in a moment
      setTimeout(() => {
        const retrySession = this.sessions.get(sessionId);
        if (retrySession) {
          retrySession.outputCallbacks.add(callback);
        }
      }, 100);
      return;
    }

    session.outputCallbacks.add(callback);
  }

  onEvent(sessionId: SessionId, callback: EventCallback): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      // Session might be starting, retry in a moment
      setTimeout(() => {
        const retrySession = this.sessions.get(sessionId);
        if (retrySession) {
          retrySession.eventCallbacks.add(callback);
        }
      }, 100);
      return;
    }

    session.eventCallbacks.add(callback);
  }

  async interrupt(sessionId: SessionId): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    try {
      // Send Ctrl+C (SIGINT)
      if (session.usePty && 'write' in session.process) {
        session.process.write('\x03'); // Ctrl+C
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
    if (!session) {
      return; // Already stopped
    }

    try {
      // Stop keep-alive
      if (session.keepAliveInterval) {
        clearInterval(session.keepAliveInterval);
      }

      // Abort the process
      session.abortController.abort();

      // Kill the process
      if ('kill' in session.process) {
        session.process.kill('SIGTERM');

        // Force kill after timeout
        setTimeout(() => {
          if ('kill' in session.process) {
            session.process.kill('SIGKILL');
          }
        }, 5000);
      }

      // Update state
      this.updateState(session, SessionState.EXITED);

      // Cleanup
      this.sessions.delete(sessionId);
    } catch (error) {
      console.error(`Error stopping session ${sessionId}:`, error);
    }
  }

  getStatus(sessionId: SessionId): SessionStatus | null {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return null;
    }

    return {
      id: sessionId,
      state: session.state,
      startTime: session.startTime,
      lastActivity: session.lastActivity,
    };
  }

  async approve(sessionId: SessionId): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    if (session.state !== SessionState.WAITING_APPROVAL) {
      throw new Error(`Session ${sessionId} is not waiting for approval`);
    }

    // Send 'y' to approve
    await this.sendInput(sessionId, 'y');

    // Transition back to RUNNING state
    this.updateState(session, SessionState.RUNNING);
  }

  async deny(sessionId: SessionId): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    if (session.state !== SessionState.WAITING_APPROVAL) {
      throw new Error(`Session ${sessionId} is not waiting for approval`);
    }

    // Send 'n' to deny
    await this.sendInput(sessionId, 'n');

    // Transition back to RUNNING state
    this.updateState(session, SessionState.RUNNING);
  }

  private setupOutputHandlers(session: CodexProcess): void {
    if (session.usePty && 'onData' in session.process) {
      // PTY mode: use onData
      session.process.onData((data: string) => {
        this.handleOutput(session, data);
      });
    } else if ('stdout' in session.process && session.process.stdout) {
      // Non-PTY mode: use stdout
      session.process.stdout.on('data', (chunk: Buffer) => {
        this.handleOutput(session, chunk.toString());
      });

      // Also capture stderr
      if (session.process.stderr) {
        session.process.stderr.on('data', (chunk: Buffer) => {
          this.handleOutput(session, chunk.toString());
        });
      }
    }
  }

  private setupThinkingStateHandler(session: CodexProcess, process: ChildProcess): void {
    // Happy pattern: use fd 3 for thinking state signals
    // NOTE: Thinking state (fd 3) not yet supported by Codex CLI
    // This method is kept for future implementation if Codex adds support
    const fd3 = process.stdio[3];
    if (fd3 && 'on' in fd3) {
      fd3.on('data', (chunk: Buffer) => {
        try {
          const message = JSON.parse(chunk.toString());

          if (message.type === 'fetch-start') {
            session.thinking = true;
          } else if (message.type === 'fetch-end') {
            session.thinking = false;
          }

          session.lastActivity = Date.now();
        } catch (error) {
          console.error('Failed to parse thinking state message:', error);
        }
      });
    }
  }

  private setupExitHandler(session: CodexProcess): void {
    const onExit = (code: number | null) => {
      console.log(`⚠️  Codex process exited with code ${code} for session ${session.sessionId.substring(0, 8)}`);

      // Stop keep-alive
      if (session.keepAliveInterval) {
        clearInterval(session.keepAliveInterval);
      }

      // Update state
      if (code === 0) {
        this.updateState(session, SessionState.EXITED);
      } else {
        this.updateState(session, SessionState.ERROR);
        if (code !== null) {
          console.error(
            `❌ Codex process crashed with exit code ${code}. ` +
            `Check Codex CLI installation and permissions.`
          );
        }
      }

      // Cleanup
      this.sessions.delete(session.sessionId);
    };

    if (session.usePty && 'onExit' in session.process) {
      session.process.onExit(({ exitCode }) => onExit(exitCode));
    } else if ('on' in session.process) {
      session.process.on('exit', onExit);
    }
  }

  private handleOutput(session: CodexProcess, data: string): void {
    session.lastActivity = Date.now();

    // Emit to output callbacks
    session.outputCallbacks.forEach((callback) => {
      try {
        callback(data);
      } catch (error) {
        console.error('Output callback error:', error);
      }
    });

    // Emit output event
    this.emitEvent(session, {
      type: EventType.OUTPUT_DELTA,
      sessionId: session.sessionId,
      data,
      timestamp: Date.now(),
    });

    // Check if we need to update state based on output
    this.checkStateFromOutput(session, data);
  }

  private checkStateFromOutput(session: CodexProcess, output: string): void {
    // Detect approval requests (will be enhanced by approval-detector)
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

          // Emit approval request event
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

    // If we were waiting for approval and got more output, we're running again
    if (session.state === SessionState.WAITING_APPROVAL) {
      this.updateState(session, SessionState.RUNNING);
    }

    // If we're in AUTH_CHECK and got output, we're likely authenticated
    if (session.state === SessionState.AUTH_CHECK) {
      this.updateState(session, SessionState.RUNNING);
    }
  }

  private updateState(session: CodexProcess, newState: SessionState): void {
    const previousState = session.state;
    session.state = newState;

    // Emit state change event
    this.emitEvent(session, {
      type: EventType.SESSION_STATE,
      sessionId: session.sessionId,
      state: newState,
      previousState,
      timestamp: Date.now(),
    });
  }

  private emitEvent(session: CodexProcess, event: SessionEvent): void {
    session.eventCallbacks.forEach((callback) => {
      try {
        callback(event);
      } catch (error) {
        console.error('Event callback error:', error);
      }
    });
  }

  private startKeepAlive(session: CodexProcess): void {
    // Happy pattern: keep-alive every 2 seconds
    session.keepAliveInterval = setInterval(() => {
      // Update last activity to keep session alive
      // In a full implementation, this would notify the API server
      const status = this.getStatus(session.sessionId);
      this.eventEmitter.emit('keepalive', status);
    }, 2000);
  }

}
