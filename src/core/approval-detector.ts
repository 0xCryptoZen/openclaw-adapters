/**
 * Approval Detector
 * Pattern matching system to detect approval/permission requests from Claude CLI output
 * Based on patterns from slopus/happy repository
 */

export interface ApprovalPattern {
  name: string;
  pattern: RegExp;
  priority: number;
  extractContext?: (match: RegExpMatchArray, fullOutput: string) => string;
}

export interface ApprovalDetection {
  detected: boolean;
  patternName?: string;
  context?: string;
  confidence: number;
}

export class ApprovalDetector {
  private patterns: ApprovalPattern[] = [];
  private outputBuffer: string = '';
  private bufferMaxSize: number = 10000;

  constructor() {
    this.registerDefaultPatterns();
  }

  /**
   * Register an approval detection pattern
   */
  registerPattern(pattern: ApprovalPattern): void {
    this.patterns.push(pattern);
    // Sort by priority (higher priority first)
    this.patterns.sort((a, b) => b.priority - a.priority);
  }

  /**
   * Analyze output chunk for approval requests
   */
  analyze(output: string): ApprovalDetection {
    // Add to buffer
    this.outputBuffer += output;

    // Trim buffer if too large
    if (this.outputBuffer.length > this.bufferMaxSize) {
      this.outputBuffer = this.outputBuffer.slice(-this.bufferMaxSize);
    }

    // Check each pattern
    for (const pattern of this.patterns) {
      const match = this.outputBuffer.match(pattern.pattern);
      if (match) {
        const context = pattern.extractContext
          ? pattern.extractContext(match, this.outputBuffer)
          : this.extractDefaultContext(match, this.outputBuffer);

        return {
          detected: true,
          patternName: pattern.name,
          context,
          confidence: this.calculateConfidence(pattern, match),
        };
      }
    }

    return {
      detected: false,
      confidence: 0,
    };
  }

  /**
   * Clear the output buffer
   */
  clearBuffer(): void {
    this.outputBuffer = '';
  }

  /**
   * Get current buffer content
   */
  getBuffer(): string {
    return this.outputBuffer;
  }

  /**
   * Register default approval detection patterns
   */
  private registerDefaultPatterns(): void {
    // Yes/No prompts
    this.registerPattern({
      name: 'yes_no_prompt',
      pattern: /\(y\/n\)|yes\/no|confirm\s*\(y\/n\)/i,
      priority: 100,
      extractContext: (match, output) => {
        // Extract the line containing the prompt
        const lines = output.split('\n');
        const matchIndex = lines.findIndex((line) => match[0] && line.includes(match[0]));
        if (matchIndex >= 0) {
          // Include previous line for context
          const start = Math.max(0, matchIndex - 1);
          return lines.slice(start, matchIndex + 1).join('\n');
        }
        return match[0] || '';
      },
    });

    // Continue prompts
    this.registerPattern({
      name: 'continue_prompt',
      pattern: /continue\?|proceed\?|press.*to continue|press.*any.*key/i,
      priority: 90,
    });

    // Approval prompts
    this.registerPattern({
      name: 'approval_prompt',
      pattern: /approve\?|allow\?|permit\?|grant.*permission/i,
      priority: 85,
    });

    // Tool execution approval
    this.registerPattern({
      name: 'tool_approval',
      pattern: /execute.*tool|run.*command|allow.*operation|approve.*action/i,
      priority: 80,
    });

    // File operation confirmation
    this.registerPattern({
      name: 'file_operation',
      pattern: /delete.*file|overwrite.*file|modify.*file|remove.*file/i,
      priority: 75,
    });

    // Dangerous operation warning
    this.registerPattern({
      name: 'dangerous_operation',
      pattern: /warning.*dangerous|caution.*irreversible|cannot.*be.*undone/i,
      priority: 95,
    });

    // Git operations
    this.registerPattern({
      name: 'git_operation',
      pattern: /push.*to.*remote|force.*push|delete.*branch|rebase/i,
      priority: 70,
    });

    // Package management
    this.registerPattern({
      name: 'package_operation',
      pattern: /install.*package|uninstall.*package|update.*dependencies/i,
      priority: 65,
    });

    // Permission modes (Claude-specific)
    this.registerPattern({
      name: 'permission_mode',
      pattern: /permission.*mode|accept.*edits|bypass.*permissions/i,
      priority: 85,
    });

    // Generic confirmation
    this.registerPattern({
      name: 'generic_confirmation',
      pattern: /are.*you.*sure|confirm|verify|check.*before.*proceeding/i,
      priority: 50,
    });
  }

  /**
   * Extract default context from match
   */
  private extractDefaultContext(match: RegExpMatchArray, output: string): string {
    const matchText = match[0] || '';
    const matchIndex = output.lastIndexOf(matchText);

    if (matchIndex === -1) {
      return matchText;
    }

    // Extract surrounding lines (2 before, current, 1 after)
    const before = output.slice(Math.max(0, matchIndex - 200), matchIndex);
    const after = output.slice(matchIndex + matchText.length, matchIndex + matchText.length + 100);

    const beforeLines = before.split('\n').slice(-2);
    const afterLines = after.split('\n').slice(0, 1);

    return [...beforeLines, matchText, ...afterLines].join('\n').trim();
  }

  /**
   * Calculate confidence score for a match
   */
  private calculateConfidence(pattern: ApprovalPattern, match: RegExpMatchArray): number {
    // Base confidence from priority
    let confidence = pattern.priority / 100;

    // Boost confidence if match is near end of buffer (more recent)
    const matchText = match[0] || '';
    const matchIndex = this.outputBuffer.lastIndexOf(matchText);
    const bufferLength = this.outputBuffer.length;

    if (matchIndex !== -1) {
      const recencyFactor = matchIndex / bufferLength;
      confidence *= 0.8 + recencyFactor * 0.2; // Boost up to 20% for recent matches
    }

    return Math.min(1.0, confidence);
  }
}

/**
 * Advanced approval detector with state tracking
 */
export class StatefulApprovalDetector extends ApprovalDetector {
  private lastDetection: ApprovalDetection | null = null;
  private detectionCount: number = 0;
  private detectionTimestamps: number[] = [];

  /**
   * Analyze with state tracking
   */
  analyzeWithState(output: string): ApprovalDetection {
    const detection = this.analyze(output);

    if (detection.detected) {
      this.lastDetection = detection;
      this.detectionCount++;
      this.detectionTimestamps.push(Date.now());

      // Keep only recent detections (last 10)
      if (this.detectionTimestamps.length > 10) {
        this.detectionTimestamps.shift();
      }
    }

    return detection;
  }

  /**
   * Get detection statistics
   */
  getStats() {
    return {
      totalDetections: this.detectionCount,
      lastDetection: this.lastDetection,
      recentDetections: this.detectionTimestamps.length,
      averageDetectionInterval: this.calculateAverageInterval(),
    };
  }

  /**
   * Reset state
   */
  resetState(): void {
    this.lastDetection = null;
    this.detectionCount = 0;
    this.detectionTimestamps = [];
    this.clearBuffer();
  }

  /**
   * Calculate average time between detections
   */
  private calculateAverageInterval(): number {
    if (this.detectionTimestamps.length < 2) {
      return 0;
    }

    let totalInterval = 0;
    for (let i = 1; i < this.detectionTimestamps.length; i++) {
      totalInterval += this.detectionTimestamps[i] - this.detectionTimestamps[i - 1];
    }

    return totalInterval / (this.detectionTimestamps.length - 1);
  }
}
