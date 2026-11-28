/**
 * In-memory companion timer (Decision D4):
 * Tracks elapsed active seconds for the current session only; never persisted to disk/storage.
 * Pauses automatically when the web document becomes hidden.
 */
export class SessionTimer {
  private readonly clock: () => number;
  private accumulatedMs = 0;
  private runningSinceMs: number | null = null;

  constructor(clock: () => number = () => performance.now()) {
    this.clock = clock;
    this.runningSinceMs = this.clock();
  }

  get isRunning(): boolean {
    return this.runningSinceMs !== null;
  }

  pause(): void {
    if (this.runningSinceMs === null) return;
    const now = this.clock();
    if (now > this.runningSinceMs) {
      this.accumulatedMs += now - this.runningSinceMs;
    }
    this.runningSinceMs = null;
  }

  resume(): void {
    if (this.runningSinceMs !== null) return;
    this.runningSinceMs = this.clock();
  }

  getElapsedSeconds(): number {
    let totalMs = this.accumulatedMs;
    if (this.runningSinceMs !== null) {
      const now = this.clock();
      if (now > this.runningSinceMs) {
        totalMs += now - this.runningSinceMs;
      }
    }
    return Math.floor(totalMs / 1000);
  }
}
