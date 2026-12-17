import type { ScreenSnapshot } from '../shared/types.js';

/** 内存快照：SSE 首帧与 REST 查询共用同一份数据，避免 N+1 请求打第三方 */
export class SnapshotStore {
  private snapshot: ScreenSnapshot | null = null;
  private lastSuccessAt: string | null = null;
  private lastError: string | null = null;
  private polls = 0;

  get(): ScreenSnapshot | null { return this.snapshot; }
  set(s: ScreenSnapshot): void {
    this.snapshot = s;
    this.lastSuccessAt = new Date().toISOString();
    this.lastError = null;
    this.polls += 1;
  }
  fail(message: string): void { this.lastError = message; }
  status() {
    return {
      ready: this.snapshot !== null,
      lastSuccessAt: this.lastSuccessAt,
      lastError: this.lastError,
      polls: this.polls,
      subscribers: 0,
    };
  }
}
