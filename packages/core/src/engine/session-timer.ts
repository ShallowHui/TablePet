/**
 * In-memory companion timer (Decision D4):
 * Tracks elapsed seconds continuously since the page/app session started; never persisted to disk/storage.
 */
export class SessionTimer {
  private readonly clock: () => number;
  private readonly startedAtMs: number;

  constructor(clock: () => number = () => performance.now()) {
    this.clock = clock;
    this.startedAtMs = this.clock();
  }

  getElapsedSeconds(): number {
    const elapsedMs = this.clock() - this.startedAtMs;
    if (elapsedMs <= 0) return 0;
    return Math.floor(elapsedMs / 1000);
  }
}
