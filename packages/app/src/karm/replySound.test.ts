import { afterEach, describe, expect, it, vi } from "vitest";

const originalAudioContext = window.AudioContext;

afterEach(() => {
  Object.defineProperty(window, "AudioContext", {
    value: originalAudioContext,
    configurable: true,
    writable: true,
  });
  vi.restoreAllMocks();
});

class FakeParam {
  setValueAtTime = vi.fn();
  exponentialRampToValueAtTime = vi.fn();
}
class FakeNode {
  connect = vi.fn();
}
class FakeOscillator extends FakeNode {
  type = "sine";
  frequency = new FakeParam();
  start = vi.fn();
  stop = vi.fn();
}
class FakeGain extends FakeNode {
  gain = new FakeParam();
}
function fakeAudioContext() {
  const oscillators: FakeOscillator[] = [];
  const gains: FakeGain[] = [];
  const ctx = {
    state: "running",
    currentTime: 1,
    destination: {},
    resume: vi.fn(async () => {}),
    suspend: vi.fn(async () => {}),
    createOscillator: vi.fn(() => {
      const osc = new FakeOscillator();
      oscillators.push(osc);
      return osc;
    }),
    createGain: vi.fn(() => {
      const gain = new FakeGain();
      gains.push(gain);
      return gain;
    }),
  };
  return { ctx, oscillators, gains };
}

describe("reply pop sound", () => {
  it("is silent and harmless when audio isn't available", async () => {
    Object.defineProperty(window, "AudioContext", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    vi.resetModules();
    const { playReplyPop } = await import("./replySound");
    expect(() => playReplyPop()).not.toThrow();
  });

  it("plays one soft, short pop with a gentle envelope", async () => {
    const fake = fakeAudioContext();
    Object.defineProperty(window, "AudioContext", {
      value: vi.fn(() => fake.ctx),
      configurable: true,
      writable: true,
    });
    vi.resetModules();
    const { playReplyPop } = await import("./replySound");
    playReplyPop();
    expect(fake.oscillators).toHaveLength(1);
    expect(fake.gains).toHaveLength(1);
    const osc = fake.oscillators[0];
    const gain = fake.gains[0];
    expect(osc.start).toHaveBeenCalledWith(1);
    expect(osc.stop.mock.calls[0][0]).toBeCloseTo(1.14);
    expect(osc.connect).toHaveBeenCalledWith(gain);
    expect(gain.connect).toHaveBeenCalledWith(fake.ctx.destination);
    const ramps = gain.gain.exponentialRampToValueAtTime.mock.calls;
    expect(ramps[0][0]).toBeCloseTo(0.055);
    expect(ramps[0][1]).toBeCloseTo(1.012);
    expect(ramps.at(-1)![0]).toBeCloseTo(0.0001);
    expect(ramps.at(-1)![1]).toBeCloseTo(1.13);
  });

  it("resumes a suspended context before playing", async () => {
    const fake = fakeAudioContext();
    fake.ctx.state = "suspended";
    Object.defineProperty(window, "AudioContext", {
      value: vi.fn(() => fake.ctx),
      configurable: true,
      writable: true,
    });
    vi.resetModules();
    const { playReplyPop } = await import("./replySound");
    playReplyPop();
    expect(fake.ctx.resume).toHaveBeenCalled();
  });

  it("rests when nothing plays, so Karm doesn't look like it's playing", async () => {
    vi.useFakeTimers();
    const fake = fakeAudioContext();
    Object.defineProperty(window, "AudioContext", {
      value: vi.fn(() => fake.ctx),
      configurable: true,
      writable: true,
    });
    vi.resetModules();
    const { playReplyPop, unlockReplySound } = await import("./replySound");
    unlockReplySound();
    await vi.advanceTimersByTimeAsync(600);
    expect(fake.ctx.suspend).toHaveBeenCalledTimes(1);
    playReplyPop();
    await vi.advanceTimersByTimeAsync(140);
    expect(fake.ctx.suspend).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(fake.ctx.suspend).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
