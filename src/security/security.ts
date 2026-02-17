/**
 * Security Module
 * Handles encryption, ACL, audit logging, command whitelist, and directory isolation
 * Based on patterns from slopus/happy repository
 */

import * as crypto from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { SessionId, AuditLogEntry, SecurityConfig } from '../types';

/**
 * Encryption utilities based on Happy's encryption patterns
 */
export class EncryptionManager {
  private algorithm = 'aes-256-gcm';
  private keyLength = 32; // 256 bits
  private ivLength = 12; // 96 bits for GCM
  private tagLength = 16; // 128 bits

  /**
   * Generate a random encryption key
   */
  generateKey(): Buffer {
    return crypto.randomBytes(this.keyLength);
  }

  /**
   * Encrypt data with AES-256-GCM (Happy's DataKey variant pattern)
   */
  encrypt(plaintext: string | Buffer, key: Buffer): Buffer {
    const iv = crypto.randomBytes(this.ivLength);
    const cipher: any = crypto.createCipheriv(this.algorithm, key, iv);

    const plaintextBuffer = Buffer.isBuffer(plaintext)
      ? plaintext
      : Buffer.from(plaintext, 'utf8');

    const encrypted = Buffer.concat([cipher.update(plaintextBuffer), cipher.final()]);
    const tag = cipher.getAuthTag();

    // Format: [iv(12) | ciphertext | tag(16)]
    return Buffer.concat([iv, encrypted, tag]);
  }

  /**
   * Decrypt data with AES-256-GCM
   */
  decrypt(ciphertext: Buffer, key: Buffer): Buffer {
    // Extract components
    const iv = ciphertext.slice(0, this.ivLength);
    const tag = ciphertext.slice(-this.tagLength);
    const encrypted = ciphertext.slice(this.ivLength, -this.tagLength);

    const decipher: any = crypto.createDecipheriv(this.algorithm, key, iv);
    decipher.setAuthTag(tag);

    return Buffer.concat([decipher.update(encrypted), decipher.final()]);
  }

  /**
   * Encrypt string and return base64
   */
  encryptString(plaintext: string, key: Buffer): string {
    const encrypted = this.encrypt(plaintext, key);
    return encrypted.toString('base64');
  }

  /**
   * Decrypt base64 string
   */
  decryptString(ciphertext: string, key: Buffer): string {
    const buffer = Buffer.from(ciphertext, 'base64');
    const decrypted = this.decrypt(buffer, key);
    return decrypted.toString('utf8');
  }

  /**
   * Generate authentication challenge (Happy pattern)
   */
  generateAuthChallenge(): { challenge: Buffer; signature: Buffer } {
    const challenge = crypto.randomBytes(32);
    const keypair = crypto.generateKeyPairSync('ed25519');

    const signature = crypto.sign(null, challenge, keypair.privateKey);

    return { challenge, signature };
  }

  /**
   * Hash data with SHA-256
   */
  hash(data: string | Buffer): Buffer {
    return crypto.createHash('sha256').update(data).digest();
  }

  /**
   * HMAC with SHA-512
   */
  hmac(data: string | Buffer, key: Buffer): Buffer {
    return crypto.createHmac('sha512', key).update(data).digest();
  }
}

/**
 * Access Control List (ACL) Manager
 */
export class ACLManager {
  private sessionACLs = new Map<SessionId, Set<string>>();
  private globalPermissions = new Set<string>();

  /**
   * Grant permission to a session
   */
  grant(sessionId: SessionId, permission: string): void {
    if (!this.sessionACLs.has(sessionId)) {
      this.sessionACLs.set(sessionId, new Set());
    }
    this.sessionACLs.get(sessionId)!.add(permission);
  }

  /**
   * Revoke permission from a session
   */
  revoke(sessionId: SessionId, permission: string): void {
    const acl = this.sessionACLs.get(sessionId);
    if (acl) {
      acl.delete(permission);
    }
  }

  /**
   * Check if session has permission
   */
  hasPermission(sessionId: SessionId, permission: string): boolean {
    // Check global permissions
    if (this.globalPermissions.has(permission)) {
      return true;
    }

    // Check session-specific permissions
    const acl = this.sessionACLs.get(sessionId);
    return acl ? acl.has(permission) : false;
  }

  /**
   * Get all permissions for a session
   */
  getPermissions(sessionId: SessionId): string[] {
    const acl = this.sessionACLs.get(sessionId);
    return acl ? Array.from(acl) : [];
  }

  /**
   * Clear all permissions for a session
   */
  clearSession(sessionId: SessionId): void {
    this.sessionACLs.delete(sessionId);
  }

  /**
   * Add global permission
   */
  addGlobalPermission(permission: string): void {
    this.globalPermissions.add(permission);
  }

  /**
   * Remove global permission
   */
  removeGlobalPermission(permission: string): void {
    this.globalPermissions.delete(permission);
  }
}

/**
 * Audit Logger
 */
export class AuditLogger {
  private logPath: string;
  private buffer: AuditLogEntry[] = [];
  private flushInterval: NodeJS.Timeout | null = null;
  private bufferSize = 100;
  private flushIntervalMs = 5000; // 5 seconds

  constructor(logPath: string = './audit-logs') {
    this.logPath = logPath;
    this.startAutoFlush();
  }

  /**
   * Log an audit entry
   */
  async log(entry: AuditLogEntry): Promise<void> {
    this.buffer.push(entry);

    // Flush if buffer is full
    if (this.buffer.length >= this.bufferSize) {
      await this.flush();
    }
  }

  /**
   * Flush buffer to disk
   */
  async flush(): Promise<void> {
    if (this.buffer.length === 0) {
      return;
    }

    try {
      // Ensure log directory exists
      await fs.mkdir(this.logPath, { recursive: true });

      // Create log file name with date
      const date = new Date().toISOString().split('T')[0];
      const logFile = path.join(this.logPath, `audit-${date}.jsonl`);

      // Convert entries to JSONL format
      const lines = this.buffer.map((entry) => JSON.stringify(entry)).join('\n') + '\n';

      // Append to log file
      await fs.appendFile(logFile, lines, 'utf8');

      // Clear buffer
      this.buffer = [];
    } catch (error) {
      console.error('Failed to flush audit log:', error);
    }
  }

  /**
   * Query audit logs
   */
  async query(filters: {
    sessionId?: SessionId;
    user?: string;
    action?: string;
    startTime?: number;
    endTime?: number;
  }): Promise<AuditLogEntry[]> {
    const results: AuditLogEntry[] = [];

    try {
      // Read all log files
      const files = await fs.readdir(this.logPath);

      for (const file of files) {
        if (!file.endsWith('.jsonl')) {
          continue;
        }

        const filePath = path.join(this.logPath, file);
        const content = await fs.readFile(filePath, 'utf8');
        const lines = content.split('\n').filter((line) => line.trim());

        for (const line of lines) {
          try {
            const entry: AuditLogEntry = JSON.parse(line);

            // Apply filters
            if (filters.sessionId && entry.sessionId !== filters.sessionId) continue;
            if (filters.user && entry.user !== filters.user) continue;
            if (filters.action && entry.action !== filters.action) continue;
            if (filters.startTime && entry.timestamp < filters.startTime) continue;
            if (filters.endTime && entry.timestamp > filters.endTime) continue;

            results.push(entry);
          } catch (error) {
            console.error('Failed to parse audit log entry:', error);
          }
        }
      }
    } catch (error) {
      console.error('Failed to query audit logs:', error);
    }

    return results.sort((a, b) => a.timestamp - b.timestamp);
  }

  /**
   * Start auto-flush
   */
  private startAutoFlush(): void {
    this.flushInterval = setInterval(() => {
      this.flush().catch((error) => {
        console.error('Auto-flush failed:', error);
      });
    }, this.flushIntervalMs);
  }

  /**
   * Stop auto-flush and flush remaining entries
   */
  async stop(): Promise<void> {
    if (this.flushInterval) {
      clearInterval(this.flushInterval);
      this.flushInterval = null;
    }

    await this.flush();
  }
}

/**
 * Command Whitelist Manager
 */
export class CommandWhitelist {
  private whitelist = new Set<string>();
  private patterns: RegExp[] = [];

  /**
   * Add command to whitelist
   */
  add(command: string): void {
    this.whitelist.add(command);
  }

  /**
   * Add pattern to whitelist
   */
  addPattern(pattern: string | RegExp): void {
    const regex = typeof pattern === 'string' ? new RegExp(pattern) : pattern;
    this.patterns.push(regex);
  }

  /**
   * Check if command is allowed
   */
  isAllowed(command: string): boolean {
    // Check exact match
    if (this.whitelist.has(command)) {
      return true;
    }

    // Check patterns
    for (const pattern of this.patterns) {
      if (pattern.test(command)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Remove command from whitelist
   */
  remove(command: string): void {
    this.whitelist.delete(command);
  }

  /**
   * Clear whitelist
   */
  clear(): void {
    this.whitelist.clear();
    this.patterns = [];
  }

  /**
   * Get all whitelisted commands
   */
  getCommands(): string[] {
    return Array.from(this.whitelist);
  }
}

/**
 * Working Directory Isolation Manager
 */
export class DirectoryIsolation {
  private allowedDirectories = new Set<string>();
  private strictMode = true;

  constructor(strictMode: boolean = true) {
    this.strictMode = strictMode;
  }

  /**
   * Add allowed directory
   */
  allow(directory: string): void {
    const resolved = path.resolve(directory);
    this.allowedDirectories.add(resolved);
  }

  /**
   * Check if path is allowed
   */
  isAllowed(targetPath: string): boolean {
    const resolved = path.resolve(targetPath);

    // In non-strict mode, allow everything
    if (!this.strictMode) {
      return true;
    }

    // Check if path is within any allowed directory
    for (const allowedDir of this.allowedDirectories) {
      if (resolved.startsWith(allowedDir)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Validate and resolve path
   */
  validatePath(targetPath: string): string {
    const resolved = path.resolve(targetPath);

    if (!this.isAllowed(resolved)) {
      throw new Error(`Path ${resolved} is not within allowed directories`);
    }

    return resolved;
  }

  /**
   * Get allowed directories
   */
  getAllowedDirectories(): string[] {
    return Array.from(this.allowedDirectories);
  }
}

/**
 * Unified Security Manager
 */
export class SecurityManager {
  public encryption: EncryptionManager;
  public acl: ACLManager;
  public audit: AuditLogger;
  public commandWhitelist: CommandWhitelist;
  public directoryIsolation: DirectoryIsolation;

  constructor(config: SecurityConfig = {}) {
    this.encryption = new EncryptionManager();
    this.acl = new ACLManager();
    this.audit = new AuditLogger(config.auditLogPath);
    this.commandWhitelist = new CommandWhitelist();
    this.directoryIsolation = new DirectoryIsolation(config.workingDirectoryIsolation);

    // Initialize command whitelist
    if (config.commandWhitelist) {
      config.commandWhitelist.forEach((cmd) => this.commandWhitelist.add(cmd));
    }
  }

  /**
   * Shutdown security manager
   */
  async shutdown(): Promise<void> {
    await this.audit.stop();
  }
}
