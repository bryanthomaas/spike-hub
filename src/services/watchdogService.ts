import { READY_CHECK_TIMEOUT_MS, VETO_TURN_TIMEOUT_MS } from '../domain/constants.js';

export type WatchdogCallback = () => Promise<void> | void;

/**
 * Manages per-match AFK timers for Ready Check (60s) and Map Veto turns (30s).
 * Scheduling a new timer for a match automatically clears any previous timer for that match.
 */
export class MatchWatchdog {
  private readonly timers = new Map<string, NodeJS.Timeout>();

  scheduleReadyCheck(
    matchId: string,
    onExpire: WatchdogCallback,
    delayMs: number = READY_CHECK_TIMEOUT_MS,
  ): void {
    this.schedule(matchId, onExpire, delayMs);
  }

  scheduleVetoTurn(
    matchId: string,
    onExpire: WatchdogCallback,
    delayMs: number = VETO_TURN_TIMEOUT_MS,
  ): void {
    this.schedule(matchId, onExpire, delayMs);
  }

  clear(matchId: string): void {
    const existing = this.timers.get(matchId);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(matchId);
    }
  }

  clearAll(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }

  hasActiveTimer(matchId: string): boolean {
    return this.timers.has(matchId);
  }

  private schedule(matchId: string, callback: WatchdogCallback, delayMs: number): void {
    this.clear(matchId);
    const handle = setTimeout(() => {
      this.timers.delete(matchId);
      void Promise.resolve(callback()).catch((error) => {
        console.error(`[Watchdog] Timeout handler failed for match ${matchId}:`, error);
      });
    }, delayMs);
    // Allow Node process to exit cleanly if shutdown runs
    handle.unref?.();
    this.timers.set(matchId, handle);
  }
}
