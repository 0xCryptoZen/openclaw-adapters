/**
 * OpenClaw Adapters
 * Unified multi-provider adapter supporting Claude, Codex, Gemini, and OpenCode
 */

// Types
export * from './types';

// Adapters
export { ClaudeAdapter } from './adapters/claude-adapter';
export { CodexAdapter } from './adapters/codex-adapter';
export { GeminiAdapter } from './adapters/gemini-adapter';
export { OpenCodeAdapter } from './adapters/opencode-adapter';

// Core modules
export { SessionManager } from './core/session-manager';
export {
  ApprovalDetector,
  StatefulApprovalDetector,
  ApprovalPattern,
  ApprovalDetection,
} from './core/approval-detector';
export {
  ProviderRegistry,
  ProviderAdapterFactory,
  createDefaultRegistry,
} from './core/provider-registry';

// Network
export { WSGateway, WSGatewayOptions } from './network/ws-gateway';

// Security
export {
  SecurityManager,
  EncryptionManager,
  ACLManager,
  AuditLogger,
  CommandWhitelist,
  DirectoryIsolation,
} from './security/security';

// Observability
export { ActivityTracker, DashboardServer, ActivityRecord, AdapterInfo } from './observability';

// ─── Factory ──────────────────────────────────────────────────────────────────

import { ClaudeAdapter } from './adapters/claude-adapter';
import { CodexAdapter } from './adapters/codex-adapter';
import { GeminiAdapter } from './adapters/gemini-adapter';
import { OpenCodeAdapter } from './adapters/opencode-adapter';
import { SessionManager } from './core/session-manager';
import { WSGateway } from './network/ws-gateway';
import { SecurityManager } from './security/security';
import { createDefaultRegistry, ProviderAdapterFactory } from './core/provider-registry';
import { ProviderType, SessionOptions, EventType, IProviderAdapter } from './types';
import { ActivityTracker } from './observability/activity-tracker';
import { DashboardServer } from './observability/dashboard-server';

export type ProviderName = 'claude' | 'codex' | 'gemini' | 'opencode';

export interface OpenClawAdapterConfig {
  /** Which provider to use. Default: 'claude' */
  provider?: ProviderName;
  /** Path to the CLI binary (optional, uses PATH by default) */
  cliPath?: string;
  /** WebSocket port. Default: provider-specific (8080/8081/8082/8083) */
  wsPort?: number;
  wsHost?: string;
  /** Dashboard HTTP port. Default: wsPort + 2000 */
  dashboardPort?: number;
  auditLogPath?: string;
  workingDirectory?: string;
  maxSessions?: number;
}

/** Default ports per provider */
const DEFAULT_PORTS: Record<ProviderName, number> = {
  claude: 8080,
  opencode: 8081,
  codex: 8082,
  gemini: 8083,
};

export class OpenClawAdapter {
  public adapter: IProviderAdapter;
  public sessionManager: SessionManager;
  public wsGateway: WSGateway;
  public security: SecurityManager;
  public tracker: ActivityTracker;
  public dashboard: DashboardServer;
  public registry: any;
  public factory: any;
  private startedAt = Date.now();
  private dashboardPort: number;

  constructor(config: OpenClawAdapterConfig = {}) {
    const providerName: ProviderName = config.provider || 'claude';
    const wsPort = config.wsPort || DEFAULT_PORTS[providerName];

    this.security = new SecurityManager({
      auditLogPath: config.auditLogPath || './audit-logs',
      workingDirectoryIsolation: true,
    });

    // Create adapter based on provider
    this.adapter = this.createProviderAdapter(providerName, config.cliPath);

    this.sessionManager = new SessionManager({
      defaultMode: 'local',
      auditLogEnabled: true,
      auditLogPath: config.auditLogPath,
      maxSessions: config.maxSessions || 10,
    });

    this.wsGateway = new WSGateway(this.sessionManager, {
      port: wsPort,
      host: config.wsHost || '127.0.0.1',
      authRequired: false,
    });

    this.wsGateway.setAdapter(this.adapter);

    this.registry = createDefaultRegistry();
    this.factory = new ProviderAdapterFactory(this.registry);

    this.registry.register(this.getProviderType(providerName), this.adapter, {
      name: this.getProviderDisplayName(providerName),
      version: '1.0.0',
      cliCommand: config.cliPath || providerName,
      features: ['code', 'terminal', 'files', 'tools'],
    });

    if (config.workingDirectory) {
      this.security.directoryIsolation.allow(config.workingDirectory);
    } else {
      this.security.directoryIsolation.allow(process.cwd());
    }

    this.dashboardPort = config.dashboardPort || wsPort + 2000;
    this.tracker = new ActivityTracker(50);
    this.dashboard = new DashboardServer(this.tracker, () => ({
      name: this.getProviderDisplayName(providerName),
      version: '1.0.0',
      wsPort,
      dashboardPort: this.dashboardPort,
      startedAt: this.startedAt,
      activeSessions: this.sessionManager.listSessions().length,
      totalRecords: this.tracker.getStats().total,
    }));

    this.setupActivityTracking();
  }

  private createProviderAdapter(provider: ProviderName, cliPath?: string): IProviderAdapter {
    switch (provider) {
      case 'codex':
        return new CodexAdapter(cliPath || 'codex');
      case 'gemini':
        return new GeminiAdapter(cliPath || 'gemini');
      case 'opencode':
        return new OpenCodeAdapter(cliPath || 'opencode');
      case 'claude':
      default:
        return new ClaudeAdapter(cliPath || 'claude');
    }
  }

  private getProviderType(provider: ProviderName): ProviderType {
    const map: Record<ProviderName, ProviderType> = {
      claude: ProviderType.CLAUDE,
      codex: ProviderType.CODEX,
      gemini: ProviderType.GEMINI,
      opencode: ProviderType.OPENCODE,
    };
    return map[provider];
  }

  private getProviderDisplayName(provider: ProviderName): string {
    const names: Record<ProviderName, string> = {
      claude: 'Claude Adapter',
      codex: 'Codex Adapter',
      gemini: 'Gemini Adapter',
      opencode: 'OpenCode Adapter',
    };
    return names[provider];
  }

  private setupActivityTracking(): void {
    this.sessionManager.on('session:created', ({ sessionId }: any) => {
      this.tracker.track({
        timestamp: Date.now(),
        sessionId: sessionId || 'unknown',
        action: 'session_create',
        status: 'ok',
      });
    });

    this.sessionManager.on('session:event', ({ sessionId, event }: any) => {
      if (event.type === EventType.OUTPUT_DELTA) {
        this.tracker.track({
          timestamp: Date.now(),
          sessionId,
          action: 'output',
          outputSnippet: String(event.data || '').substring(0, 200),
          status: 'ok',
        });
      }
    });

    this.wsGateway.on('input:sent', ({ sessionId, input }: any) => {
      this.tracker.track({
        timestamp: Date.now(),
        sessionId,
        action: 'input',
        inputSnippet: String(input || '').substring(0, 200),
        status: 'ok',
      });
    });

    this.sessionManager.on('session:stopped', ({ sessionId }: any) => {
      this.tracker.track({
        timestamp: Date.now(),
        sessionId: sessionId || 'unknown',
        action: 'session_end',
        status: 'ok',
      });
      this.tracker.clearSessionThrottle(sessionId);
    });

    this.sessionManager.on('session:error', ({ sessionId, error }: any) => {
      this.tracker.track({
        timestamp: Date.now(),
        sessionId: sessionId || 'unknown',
        action: 'error',
        outputSnippet: error?.message?.substring(0, 200),
        status: 'error',
      });
    });

    this.sessionManager.on('session:approval-needed', ({ sessionId, message }: any) => {
      this.tracker.track({
        timestamp: Date.now(),
        sessionId: sessionId || 'unknown',
        action: 'approval',
        outputSnippet: String(message || '').substring(0, 200),
        status: 'pending',
      });
    });
  }

  async start(): Promise<void> {
    await this.wsGateway.start();
    await this.dashboard.start(this.dashboardPort);
    console.log(`OpenClaw Adapter started [provider=${this.registry.getStats().providers[0]?.name}]`);
  }

  async stop(): Promise<void> {
    await this.dashboard.stop();
    await this.wsGateway.stop();
    await this.sessionManager.shutdown();
    await this.security.shutdown();
    console.log('OpenClaw Adapter stopped');
  }

  async createSession(opts: SessionOptions = {}): Promise<string> {
    return this.sessionManager.createSession(this.adapter, opts);
  }

  async sendInput(sessionId: string, input: string): Promise<void> {
    return this.sessionManager.sendInput(sessionId, input);
  }

  getSession(sessionId: string) {
    return this.sessionManager.getSession(sessionId);
  }

  listSessions() {
    return this.sessionManager.listSessions();
  }

  async stopSession(sessionId: string): Promise<void> {
    return this.sessionManager.stopSession(sessionId);
  }
}

/**
 * Create a new OpenClaw adapter instance
 */
export function createAdapter(config: OpenClawAdapterConfig = {}): OpenClawAdapter {
  return new OpenClawAdapter(config);
}
