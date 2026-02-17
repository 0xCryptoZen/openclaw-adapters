/**
 * Provider Registry
 * Unified registration for multiple AI providers (Claude, Codex, Gemini, OpenCode)
 */

import { EventEmitter } from 'events';
import {
  IProviderAdapter,
  IProviderRegistry,
  ProviderType,
  ProviderMetadata,
} from '../types';

interface RegisteredProvider {
  adapter: IProviderAdapter;
  metadata: ProviderMetadata;
  registeredAt: number;
  active: boolean;
}

interface ProviderVersionCheck {
  minVersion?: string;
  maxVersion?: string;
  compatibleVersions?: string[];
}

export class ProviderRegistry extends EventEmitter implements IProviderRegistry {
  private providers = new Map<ProviderType, RegisteredProvider>();
  private versionChecks = new Map<ProviderType, ProviderVersionCheck>();

  register(
    type: ProviderType,
    adapter: IProviderAdapter,
    metadata: ProviderMetadata
  ): void {
    if (this.providers.has(type)) {
      console.warn(`Provider ${type} is already registered. Replacing...`);
    }

    const versionCheck = this.versionChecks.get(type);
    if (versionCheck) {
      const isCompatible = this.checkVersionCompatibility(metadata.version, versionCheck);
      if (!isCompatible) {
        throw new Error(`Provider ${type} version ${metadata.version} is not compatible`);
      }
    }

    const provider: RegisteredProvider = {
      adapter,
      metadata,
      registeredAt: Date.now(),
      active: true,
    };

    this.providers.set(type, provider);
    console.log(`Provider ${type} registered: ${metadata.name} v${metadata.version}`);
    this.emit('provider:registered', { type, metadata });
  }

  get(type: ProviderType): IProviderAdapter | null {
    const provider = this.providers.get(type);
    return provider && provider.active ? provider.adapter : null;
  }

  unregister(type: ProviderType): boolean {
    const provider = this.providers.get(type);
    if (!provider) return false;

    provider.active = false;
    this.providers.delete(type);

    console.log(`Provider ${type} unregistered`);
    this.emit('provider:unregistered', { type });
    return true;
  }

  list(): Map<ProviderType, ProviderMetadata> {
    const result = new Map<ProviderType, ProviderMetadata>();
    this.providers.forEach((provider: any, type) => {
      if (provider.active) result.set(type, provider.metadata);
    });
    return result;
  }

  getMetadata(type: ProviderType): ProviderMetadata | null {
    const provider = this.providers.get(type);
    return provider ? { ...provider.metadata } : null;
  }

  has(type: ProviderType): boolean {
    const provider = this.providers.get(type);
    return provider !== undefined && provider.active;
  }

  setVersionRequirement(type: ProviderType, check: ProviderVersionCheck): void {
    this.versionChecks.set(type, check);
  }

  checkVersionCompatibility(version: string, check: ProviderVersionCheck): boolean {
    if (check.compatibleVersions) {
      return check.compatibleVersions.includes(version);
    }
    if (check.minVersion) {
      if (this.compareVersions(version, check.minVersion) < 0) return false;
    }
    if (check.maxVersion) {
      if (this.compareVersions(version, check.maxVersion) > 0) return false;
    }
    return true;
  }

  private compareVersions(v1: string, v2: string): number {
    const parts1 = v1.split('.').map(Number);
    const parts2 = v2.split('.').map(Number);

    for (let i = 0; i < Math.max(parts1.length, parts2.length); i++) {
      const p1 = parts1[i] || 0;
      const p2 = parts2[i] || 0;
      if (p1 < p2) return -1;
      if (p1 > p2) return 1;
    }
    return 0;
  }

  getStats() {
    const stats = {
      totalProviders: this.providers.size,
      activeProviders: 0,
      providers: [] as Array<{
        type: ProviderType;
        name: string;
        version: string;
        registeredAt: number;
        active: boolean;
      }>,
    };

    this.providers.forEach((provider: any, type) => {
      if (provider.active) stats.activeProviders++;
      stats.providers.push({
        type,
        name: provider.metadata.name,
        version: provider.metadata.version,
        registeredAt: provider.registeredAt,
        active: provider.active,
      });
    });

    return stats;
  }

  async detectProviders(): Promise<Map<ProviderType, string>> {
    const detected = new Map<ProviderType, string>();
    const { spawn } = await import('child_process');

    await Promise.all([
      this.checkCLIAvailable('claude', ProviderType.CLAUDE, detected, spawn),
      this.checkCLIAvailable('codex', ProviderType.CODEX, detected, spawn),
      this.checkCLIAvailable('gemini', ProviderType.GEMINI, detected, spawn),
      this.checkCLIAvailable('opencode', ProviderType.OPENCODE, detected, spawn),
    ]);

    console.log('Detected providers:', Array.from(detected.entries()));
    this.emit('providers:detected', { providers: detected });
    return detected;
  }

  private checkCLIAvailable(
    command: string,
    type: ProviderType,
    detected: Map<ProviderType, string>,
    spawn: any
  ): Promise<void> {
    return new Promise((resolve) => {
      const child = spawn(command, ['--version'], { stdio: 'pipe', shell: true });
      let output = '';

      child.stdout?.on('data', (data: Buffer) => { output += data.toString(); });

      child.on('close', (code: number) => {
        if (code === 0) {
          const version = this.extractVersion(output);
          detected.set(type, version);
        }
        resolve();
      });

      child.on('error', () => resolve());
      setTimeout(() => { child.kill(); resolve(); }, 5000);
    });
  }

  private extractVersion(output: string): string {
    const match = output.match(/(\d+\.\d+\.\d+)/);
    return match ? match[1] : 'unknown';
  }

  clear(): void {
    this.providers.forEach((_provider: any, type) => this.unregister(type));
  }
}

export class ProviderAdapterFactory {
  private registry: ProviderRegistry;

  constructor(registry: ProviderRegistry) {
    this.registry = registry;
  }

  async create(type: ProviderType, _options: any = {}): Promise<IProviderAdapter> {
    const adapter = this.registry.get(type);
    if (!adapter) throw new Error(`Provider ${type} is not registered`);
    return adapter;
  }

  async createAuto(preferredType?: ProviderType): Promise<IProviderAdapter> {
    if (preferredType) {
      const adapter = this.registry.get(preferredType);
      if (adapter) return adapter;
    }

    // Try providers in order: Claude -> Codex -> Gemini -> OpenCode
    const types = [
      ProviderType.CLAUDE,
      ProviderType.CODEX,
      ProviderType.GEMINI,
      ProviderType.OPENCODE,
    ];

    for (const type of types) {
      const adapter = this.registry.get(type);
      if (adapter) {
        console.log(`Auto-selected provider: ${type}`);
        return adapter;
      }
    }

    throw new Error('No providers available');
  }
}

export function createDefaultRegistry(): ProviderRegistry {
  const registry = new ProviderRegistry();

  registry.setVersionRequirement(ProviderType.CLAUDE, {
    minVersion: '2.0.0',
    compatibleVersions: ['2.0.14', '2.0.15', '2.1.0'],
  });

  registry.setVersionRequirement(ProviderType.CODEX, {
    minVersion: '1.0.0',
  });

  return registry;
}
