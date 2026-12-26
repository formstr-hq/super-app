import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { addresses, watchWake } from "./wake.js";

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

it("ignores networks between containers", () => {
  const at = (address: string) => [{ address, internal: false }] as never;
  expect(
    addresses({
      enp4s0: at("192.168.1.5"),
      br0: at("10.1.0.2"),
      docker0: at("172.17.0.1"),
      "br-fef1a9ab21ec": at("172.31.0.1"),
      vetha691975: at("fe80::1"),
    }),
  ).toBe("10.1.0.2 192.168.1.5");
});
