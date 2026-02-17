/**
 * WebSocket Gateway - 简化版
 * 与 codex/gemini/opencode 采用统一的 type-based 协议：
 *
 * 客户端 → 服务端：
 *   { type: "session.create", id?, params: { workingDirectory? } }
 *   { type: "session.list",   id? }
 *   { type: "session.stop",   id?, sessionId }
 *   { type: "input",          sessionId, data }
 *   { type: "approve",        sessionId }
 *   { type: "deny",           sessionId }
 *
 * 服务端 → 客户端：
 *   { id, result }                          // RPC 响应
 *   { id, error }                           // RPC 错误
 *   { event: { type, sessionId, data } }    // 会话事件（output、state 等）
 */

import { WebSocketServer, WebSocket } from 'ws';
import { EventEmitter } from 'events';
import { IncomingMessage } from 'http';
import { SessionId, SessionEvent, IProviderAdapter } from '../types';
import { SessionManager } from '../core/session-manager';

interface ClientConnection {
  id: string;
  socket: WebSocket;
}

export interface WSGatewayOptions {
  port?: number;
  host?: string;
  authRequired?: boolean;
  authValidator?: (token: string) => Promise<boolean>;
  maxConnections?: number;
}

export class WSGateway extends EventEmitter {
  private wss: WebSocketServer | null = null;
  private clients = new Map<string, ClientConnection>();
  private options: Required<Omit<WSGatewayOptions, 'authValidator'>> & Pick<WSGatewayOptions, 'authValidator'>;
  private connectionSeq = 0;
  private adapter: IProviderAdapter | null = null;

  constructor(
    private sessionManager: SessionManager,
    options: WSGatewayOptions = {}
  ) {
    super();
    this.options = {
      port: options.port || 8080,
      host: options.host || '127.0.0.1',
      authRequired: options.authRequired ?? false,
      authValidator: options.authValidator,
      maxConnections: options.maxConnections || 100,
    };

    // 把 sessionManager 的事件广播给所有客户端
    this.sessionManager.on('session:event', ({ sessionId, event }: any) => {
      this.broadcast({ event: { ...event, sessionId } });
    });
  }

  setAdapter(adapter: IProviderAdapter): void {
    this.adapter = adapter;
  }

  async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        this.wss = new WebSocketServer({ port: this.options.port, host: this.options.host });

        this.wss.on('connection', (socket, request) => {
          this.handleConnection(socket, request);
        });

        this.wss.on('error', (error) => {
          console.error('WebSocket server error:', error);
          this.emit('error', error);
        });

        this.wss.on('listening', () => {
          console.log(`WebSocket server listening on ${this.options.host}:${this.options.port}`);
          this.emit('listening', { host: this.options.host, port: this.options.port });
          resolve();
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  async stop(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.wss) { resolve(); return; }
      this.clients.forEach((client) => client.socket.close(1001, 'Server shutting down'));
      this.clients.clear();
      this.wss.close(() => { this.emit('stopped'); resolve(); });
    });
  }

  getClientCount(): number {
    return this.clients.size;
  }

  // 广播给所有在线客户端
  private broadcast(data: object): void {
    const msg = JSON.stringify(data);
    this.clients.forEach((client) => {
      if (client.socket.readyState === WebSocket.OPEN) {
        client.socket.send(msg);
      }
    });
  }

  private send(client: ClientConnection, data: object): void {
    if (client.socket.readyState === WebSocket.OPEN) {
      client.socket.send(JSON.stringify(data));
    }
  }

  private async handleConnection(socket: WebSocket, request: IncomingMessage): Promise<void> {
    if (this.clients.size >= this.options.maxConnections) {
      socket.close(1008, 'Maximum connections reached');
      return;
    }

    // 可选 Bearer token 鉴权
    if (this.options.authRequired && this.options.authValidator) {
      const auth = request.headers['authorization'] || '';
      const token = auth.replace(/^Bearer\s+/i, '');
      const ok = await this.options.authValidator(token).catch(() => false);
      if (!ok) { socket.close(1008, 'Unauthorized'); return; }
    }

    const clientId = `c${++this.connectionSeq}_${Date.now()}`;
    const client: ClientConnection = { id: clientId, socket };
    this.clients.set(clientId, client);

    console.log(`[WS] Client ${clientId} connected (${this.clients.size} total)`);
    this.emit('client:connected', { clientId });

    socket.on('message', (data) => this.handleMessage(client, data.toString()));
    socket.on('close', () => {
      this.clients.delete(clientId);
      console.log(`[WS] Client ${clientId} disconnected`);
      this.emit('client:disconnected', { clientId });
    });
    socket.on('error', (err) => this.emit('client:error', { clientId, error: err }));
  }

  private async handleMessage(client: ClientConnection, raw: string): Promise<void> {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      this.send(client, { error: 'Invalid JSON' });
      return;
    }

    const { type, id, sessionId, data, params } = msg;

    try {
      switch (type) {
        case 'session.create': {
          if (!this.adapter) throw new Error('No adapter configured');
          const sid = await this.sessionManager.createSession(this.adapter, {
            workingDirectory: params?.workingDirectory || process.cwd(),
            env: params?.env,
            timeout: params?.timeout,
          });
          this.send(client, { id, result: { sessionId: sid } });
          break;
        }

        case 'session.list': {
          const sessions = this.sessionManager.listSessions();
          this.send(client, { id, result: { sessions } });
          break;
        }

        case 'session.stop': {
          if (!sessionId) throw new Error('sessionId required');
          await this.sessionManager.stopSession(sessionId);
          this.send(client, { id, result: { success: true } });
          break;
        }

        case 'input': {
          if (!sessionId) throw new Error('sessionId required');
          if (data === undefined || data === null) throw new Error('data required');
          await this.sessionManager.sendInput(sessionId, String(data));
          this.emit('input:sent', { clientId: client.id, sessionId, input: data });
          break;
        }

        case 'approve': {
          if (!sessionId) throw new Error('sessionId required');
          await this.sessionManager.approveRequest(sessionId);
          this.send(client, { id, result: { success: true } });
          break;
        }

        case 'deny': {
          if (!sessionId) throw new Error('sessionId required');
          await this.sessionManager.denyRequest(sessionId);
          this.send(client, { id, result: { success: true } });
          break;
        }

        // 兼容旧 RPC 格式 { method, params, id }
        default: {
          if (msg.method) {
            await this.handleLegacyRPC(client, msg);
          } else {
            this.send(client, { id, error: `Unknown type: ${type}` });
          }
        }
      }
    } catch (err) {
      const message = (err as Error).message;
      if (sessionId) {
        this.broadcast({ event: { type: 'error', sessionId, data: message } });
      }
      this.send(client, { id, error: message });
    }
  }

  // 兼容旧版 { method: "session.create", params, id } 格式
  private async handleLegacyRPC(client: ClientConnection, msg: any): Promise<void> {
    const { method, params, id } = msg;
    await this.handleMessage(client, JSON.stringify({ type: method, id, params, ...params }));
  }
}
