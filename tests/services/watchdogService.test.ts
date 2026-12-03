import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MatchWatchdog } from '../../src/services/watchdogService.js';

describe('MatchWatchdog', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('fires Ready Check timeout after configured delay and cleans up handle', async () => {
    const watchdog = new MatchWatchdog();
    const onExpire = vi.fn();

    watchdog.scheduleReadyCheck('m-1', onExpire, 60_000);
    expect(watchdog.hasActiveTimer('m-1')).toBe(true);

    await vi.advanceTimersByTimeAsync(59_999);
    expect(onExpire).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(watchdog.hasActiveTimer('m-1')).toBe(false);
  });

  it('replaces an existing timer when rescheduled for the same match', async () => {
    const watchdog = new MatchWatchdog();
    const first = vi.fn();
    const second = vi.fn();

    watchdog.scheduleVetoTurn('m-2', first, 30_000);
    await vi.advanceTimersByTimeAsync(20_000);

    // Reschedule resets the 30s clock
    watchdog.scheduleVetoTurn('m-2', second, 30_000);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(15_000);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('cancels individual or all pending timers cleanly', async () => {
    const watchdog = new MatchWatchdog();
    const a = vi.fn();
    const b = vi.fn();

    watchdog.scheduleReadyCheck('m-a', a, 60_000);
    watchdog.scheduleVetoTurn('m-b', b, 30_000);

    watchdog.clear('m-a');
    expect(watchdog.hasActiveTimer('m-a')).toBe(false);
    expect(watchdog.hasActiveTimer('m-b')).toBe(true);

    watchdog.clearAll();
    expect(watchdog.hasActiveTimer('m-b')).toBe(false);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(a).not.toHaveBeenCalled();
    expect(b).not.toHaveBeenCalled();
  });
});
