/**
 * WebSocket Gateway
 * Handles real-time bidirectional communication between clients and sessions
 * Based on patterns from slopus/happy repository
 */

import { WebSocketServer, WebSocket } from 'ws';
import { EventEmitter } from 'events';
import { IncomingMessage } from 'http';
import {
  SessionId,
  SessionEvent,
  WSMessage,
  WSEventMessage,
  IProviderAdapter,
} from '../types';
import { SessionManager } from '../core/session-manager';

interface ClientConnection {
  id: string;
  socket: WebSocket;
  sessionId?: SessionId;
  authenticated: boolean;
  metadata: Record<string, any>;
  subscriptions: Set<SessionId>;
}

interface RPCHandler {
  method: string;
  handler: (params: any, client: ClientConnection) => Promise<any>;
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
  private rpcHandlers = new Map<string, RPCHandler>();
  private options: Required<Omit<WSGatewayOptions, 'authValidator'>> & Pick<WSGatewayOptions, 'authValidator'>;
  private connectionSeq = 0;
  private adapter: IProviderAdapter | null = null;

  constructor(
    private sessionManager: SessionManager,
    options: WSGatewayOptions = {}
  ) {
    super();
    this.options = {
      port: options.port || 7000,
      host: options.host || '127.0.0.1',
      authRequired: options.authRequired ?? false,
      authValidator: options.authValidator,
      maxConnections: options.maxConnections || 100,
    };

    this.setupSessionManagerListeners();
    this.registerDefaultRPCHandlers();
  }

  /**
   * Start WebSocket server
   */
  async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        this.wss = new WebSocketServer({
          port: this.options.port,
          host: this.options.host,
        });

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

  /**
   * Stop WebSocket server
   */
  async stop(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.wss) {
        resolve();
        return;
      }

      // Close all client connections
      this.clients.forEach((client) => {
        client.socket.close(1001, 'Server shutting down');
      });
      this.clients.clear();

      // Close server
      this.wss.close(() => {
        console.log('WebSocket server stopped');
        this.emit('stopped');
        resolve();
      });
    });
  }

  /**
   * Set the provider adapter for session creation
   */
  setAdapter(adapter: IProviderAdapter): void {
    this.adapter = adapter;
  }

  /**
   * Register RPC handler
   */
  registerRPCHandler(method: string, handler: (params: any, client: ClientConnection) => Promise<any>): void {
    this.rpcHandlers.set(method, { method, handler });
    this.emit('rpc:registered', { method });
  }

  /**
   * Broadcast event to all clients subscribed to a session
   */
  broadcastToSession(sessionId: SessionId, event: SessionEvent): void {
    const message: WSEventMessage = {
      type: 'event',
      sessionId,
      event,
    };

    const messageStr = JSON.stringify(message);

    this.clients.forEach((client) => {
      if (client.subscriptions.has(sessionId) && client.socket.readyState === WebSocket.OPEN) {
        client.socket.send(messageStr);
      }
    });
  }

  /**
   * Send message to specific client
   */
  sendToClient(clientId: string, message: WSMessage): void {
    const client = this.clients.get(clientId);
    if (!client || client.socket.readyState !== WebSocket.OPEN) {
      return;
    }

    client.socket.send(JSON.stringify(message));
  }

  /**
   * Get connected clients count
   */
  getClientCount(): number {
    return this.clients.size;
  }

  /**
   * Get clients subscribed to a session
   */
  getSessionSubscribers(sessionId: SessionId): string[] {
    const subscribers: string[] = [];

    this.clients.forEach((client, clientId) => {
      if (client.subscriptions.has(sessionId)) {
        subscribers.push(clientId);
      }
    });

    return subscribers;
  }

  /**
   * Handle new WebSocket connection
   */
  private async handleConnection(socket: WebSocket, request: IncomingMessage): Promise<void> {
    // Check max connections
    if (this.clients.size >= this.options.maxConnections) {
      socket.close(1008, 'Maximum connections reached');
      return;
    }

    const clientId = `client_${++this.connectionSeq}_${Date.now()}`;

    const client: ClientConnection = {
      id: clientId,
      socket,
      authenticated: !this.options.authRequired,
      metadata: {},
      subscriptions: new Set(),
    };

    this.clients.set(clientId, client);

    console.log(`Client ${clientId} connected (${this.clients.size} total)`);
    this.emit('client:connected', { clientId });

    // Handle authentication if required
    if (this.options.authRequired) {
      const authHeader = request.headers['authorization'];
      if (!authHeader || !this.options.authValidator) {
        socket.close(1008, 'Authentication required');
        this.clients.delete(clientId);
        return;
      }

      const token = authHeader.replace(/^Bearer\s+/i, '');
      const isValid = await this.options.authValidator(token);

      if (!isValid) {
        socket.close(1008, 'Invalid authentication token');
        this.clients.delete(clientId);
        return;
      }

      client.authenticated = true;
    }

    // Setup event handlers
    socket.on('message', (data: Buffer | string) => this.handleMessage(clientId, data));
    socket.on('close', () => this.handleDisconnect(clientId));
    socket.on('error', (error) => this.handleError(clientId, error));

    // Send welcome message
    this.sendToClient(clientId, {
      type: 'subscribe',
      data: {
        clientId,
        message: 'Connected to OpenClaw Claude Adapter',
      },
    });
  }

  /**
   * Handle incoming WebSocket message
   */
  private async handleMessage(clientId: string, data: Buffer | string): Promise<void> {
    const client = this.clients.get(clientId);
    if (!client) {
      return;
    }

    try {
      const message: WSMessage = JSON.parse(data.toString());

      switch (message.type) {
        case 'subscribe':
          await this.handleSubscribe(client, message);
          break;

        case 'unsubscribe':
          await this.handleUnsubscribe(client, message);
          break;

        case 'input':
          await this.handleInput(client, message);
          break;

        case 'approve':
          await this.handleApprove(client, message);
          break;

        case 'deny':
          await this.handleDeny(client, message);
          break;

        default:
          // Check if it's an RPC call
          if ('method' in message && 'params' in message) {
            await this.handleRPC(client, message as any);
          } else {
            console.warn(`Unknown message type from client ${clientId}:`, message.type);
          }
      }
    } catch (error) {
      console.error(`Error handling message from client ${clientId}:`, error);
      this.sendToClient(clientId, {
        type: 'subscribe',
        data: { error: 'Invalid message format' },
      });
    }
  }

  /**
   * Handle session subscription
   */
  private async handleSubscribe(client: ClientConnection, message: WSMessage): Promise<void> {
    const sessionId = message.sessionId;
    if (!sessionId) {
      this.sendToClient(client.id, {
        type: 'subscribe',
        data: { error: 'Session ID required' },
      });
      return;
    }

    // Verify session exists
    const session = this.sessionManager.getSession(sessionId);
    if (!session) {
      this.sendToClient(client.id, {
        type: 'subscribe',
        data: { error: 'Session not found' },
      });
      return;
    }

    // Add subscription
    client.subscriptions.add(sessionId);
    client.sessionId = sessionId;

    console.log(`Client ${client.id} subscribed to session ${sessionId}`);
    this.emit('client:subscribed', { clientId: client.id, sessionId });

    // Send confirmation
    this.sendToClient(client.id, {
      type: 'subscribe',
      sessionId,
      data: { status: 'subscribed', session },
    });
  }

  /**
   * Handle session unsubscribe
   */
  private async handleUnsubscribe(client: ClientConnection, message: WSMessage): Promise<void> {
    const sessionId = message.sessionId;
    if (!sessionId) {
      return;
    }

    client.subscriptions.delete(sessionId);

    console.log(`Client ${client.id} unsubscribed from session ${sessionId}`);
    this.emit('client:unsubscribed', { clientId: client.id, sessionId });

    this.sendToClient(client.id, {
      type: 'unsubscribe',
      sessionId,
      data: { status: 'unsubscribed' },
    });
  }

  /**
   * Handle input message
   */
  private async handleInput(client: ClientConnection, message: WSMessage): Promise<void> {
    const sessionId = message.sessionId;
    const input = message.data as string;

    if (!sessionId || !input) {
      this.sendToClient(client.id, {
        type: 'input',
        data: { error: 'Session ID and input required' },
      });
      return;
    }

    try {
      await this.sessionManager.sendInput(sessionId, input);
      this.emit('input:sent', { clientId: client.id, sessionId, input });
    } catch (error) {
      const err = error as Error;
      this.sendToClient(client.id, {
        type: 'input',
        sessionId,
        data: { error: err.message },
      });
    }
  }

  /**
   * Handle approval
   */
  private async handleApprove(client: ClientConnection, message: WSMessage): Promise<void> {
    const sessionId = message.sessionId;
    if (!sessionId) {
      return;
    }

    try {
      await this.sessionManager.approveRequest(sessionId);
      this.emit('approval:granted', { clientId: client.id, sessionId });
    } catch (error) {
      const err = error as Error;
      this.sendToClient(client.id, {
        type: 'approve',
        sessionId,
        data: { error: err.message },
      });
    }
  }

  /**
   * Handle denial
   */
  private async handleDeny(client: ClientConnection, message: WSMessage): Promise<void> {
    const sessionId = message.sessionId;
    if (!sessionId) {
      return;
    }

    try {
      await this.sessionManager.denyRequest(sessionId);
      this.emit('approval:denied', { clientId: client.id, sessionId });
    } catch (error) {
      const err = error as Error;
      this.sendToClient(client.id, {
        type: 'deny',
        sessionId,
        data: { error: err.message },
      });
    }
  }

  /**
   * Handle RPC call
   */
  private async handleRPC(client: ClientConnection, message: any): Promise<void> {
    const { method, params, id } = message;

    const handler = this.rpcHandlers.get(method);
    if (!handler) {
      this.sendToClient(client.id, {
        type: 'subscribe',
        data: { id, error: `Method ${method} not found` },
      });
      return;
    }

    try {
      const result = await handler.handler(params, client);
      this.sendToClient(client.id, {
        type: 'subscribe',
        data: { id, result },
      });
    } catch (error) {
      const err = error as Error;
      this.sendToClient(client.id, {
        type: 'subscribe',
        data: { id, error: err.message },
      });
    }
  }

  /**
   * Handle client disconnect
   */
  private handleDisconnect(clientId: string): void {
    const client = this.clients.get(clientId);
    if (!client) {
      return;
    }

    console.log(`Client ${clientId} disconnected`);
    this.emit('client:disconnected', { clientId });

    this.clients.delete(clientId);
  }

  /**
   * Handle client error
   */
  private handleError(clientId: string, error: Error): void {
    console.error(`Client ${clientId} error:`, error);
    this.emit('client:error', { clientId, error });
  }

  /**
   * Setup session manager event listeners
   */
  private setupSessionManagerListeners(): void {
    // Forward all session events to subscribed clients
    this.sessionManager.on('session:event', ({ sessionId, event }) => {
      this.broadcastToSession(sessionId, event);
    });

    // Forward approval requests
    this.sessionManager.on('session:approval-needed', ({ sessionId, message }) => {
      this.broadcastToSession(sessionId, {
        type: 'approval_request' as any,
        sessionId,
        message,
        timestamp: Date.now(),
      } as any);
    });
  }

  /**
   * Register default RPC handlers
   */
  private registerDefaultRPCHandlers(): void {
    // Create session
    this.registerRPCHandler('session.create', async (params, _client) => {
      if (!this.adapter) {
        throw new Error('No adapter configured. Call setAdapter() first.');
      }
      const sessionId = await this.sessionManager.createSession(
        this.adapter,
        {
          workingDirectory: params?.workingDirectory || process.cwd(),
          env: params?.env || process.env,
          timeout: params?.timeout,
        }
      );
      return { sessionId };
    });

    // Abort session
    this.registerRPCHandler('session.abort', async (params, _client) => {
      const { sessionId } = params;
      await this.sessionManager.interruptSession(sessionId);
      return { status: 'aborted' };
    });

    // Switch mode
    this.registerRPCHandler('session.switch', async (params, _client) => {
      const { sessionId } = params;
      const newMode = await this.sessionManager.switchMode(sessionId);
      return { status: 'switched', mode: newMode };
    });

    // List sessions
    this.registerRPCHandler('session.list', async (_params, _client) => {
      const sessions = this.sessionManager.listSessions();
      return { sessions };
    });

    // Get session status
    this.registerRPCHandler('session.status', async (params, _client) => {
      const { sessionId } = params;
      const status = this.sessionManager.getSession(sessionId);
      return { status };
    });
  }
}
