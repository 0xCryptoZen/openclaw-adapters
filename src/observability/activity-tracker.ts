/**
 * Activity Tracker - 环形缓冲区记录适配器活动
 */

export interface ActivityRecord {
  id: string;
  timestamp: number;
  sessionId: string;
  action: 'session_create' | 'input' | 'output' | 'session_end' | 'error' | 'approval';
  inputSnippet?: string;
  outputSnippet?: string;
  status: 'ok' | 'error' | 'pending';
  durationMs?: number;
  metadata?: Record<string, any>;
}

export interface AdapterInfo {
  name: string;
  version: string;
  wsPort: number;
  dashboardPort: number;
  startedAt: number;
  activeSessions: number;
  totalRecords: number;
}

export class ActivityTracker {
  private records: ActivityRecord[] = [];
  private maxRecords: number;
  private counter = 0;
  private outputThrottle = new Map<string, number>();
  private static readonly THROTTLE_MS = 2000;

  constructor(maxRecords = 50) {
    this.maxRecords = maxRecords;
  }

  track(record: Omit<ActivityRecord, 'id'>): ActivityRecord {
    // 对 output 类型做节流，每个 session 每2秒最多记录1条
    if (record.action === 'output') {
      const lastTime = this.outputThrottle.get(record.sessionId) || 0;
      if (Date.now() - lastTime < ActivityTracker.THROTTLE_MS) {
        return { ...record, id: '' } as ActivityRecord;
      }
      this.outputThrottle.set(record.sessionId, Date.now());
    }

    const fullRecord: ActivityRecord = {
      ...record,
      id: String(++this.counter),
    };

    this.records.push(fullRecord);
    if (this.records.length > this.maxRecords) {
      this.records.shift();
    }

    return fullRecord;
  }

  getRecords(limit?: number): ActivityRecord[] {
    const reversed = [...this.records].reverse();
    return limit ? reversed.slice(0, limit) : reversed;
  }

  getBySession(sessionId: string): ActivityRecord[] {
    return this.records.filter(r => r.sessionId === sessionId).reverse();
  }

  getStats(): { total: number; byAction: Record<string, number>; byStatus: Record<string, number> } {
    const byAction: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    for (const r of this.records) {
      byAction[r.action] = (byAction[r.action] || 0) + 1;
      byStatus[r.status] = (byStatus[r.status] || 0) + 1;
    }
    return { total: this.counter, byAction, byStatus };
  }

  clearSessionThrottle(sessionId: string): void {
    this.outputThrottle.delete(sessionId);
  }
}
