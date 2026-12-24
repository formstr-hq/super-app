import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { watchWake } from "./wake.js";

describe("watchWake", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("notices sleep and network changes, and nothing else", () => {
    let addresses = "192.168.1.5";
    const woke: string[] = [];
    const stop = watchWake(
      (why) => woke.push(why),
      () => addresses,
    );
    vi.advanceTimersByTime(60_000);
    expect(woke).toEqual([]);

    // Asleep: the clock moves on, timers don't.
    vi.setSystemTime(Date.now() + 60 * 60_000);
    vi.advanceTimersByTime(5_000);
    expect(woke).toEqual(["sleep"]);
    vi.advanceTimersByTime(5_000);
    expect(woke).toEqual(["sleep"]);

    addresses = "10.0.0.7";
    vi.advanceTimersByTime(5_000);
    expect(woke).toEqual(["sleep", "network"]);

    stop();
    addresses = "";
    vi.advanceTimersByTime(60_000);
    expect(woke).toHaveLength(2);
  });
});
