import { describe, expect, it } from "vitest";

import { fewWords, minutes, typing } from "./meanwhile";

describe("while the agent works", () => {
  it("types quietly", () => {
    const sound = typing(24_000, 3);
    const peak = sound.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(sound).toHaveLength(72_000);
    expect(peak).toBeGreaterThan(0.02);
    expect(peak).toBeLessThan(0.2);
  });

  it("doesn't repeat itself, and says how long it's been", () => {
    expect(fewWords(0, 20)).not.toBe(fewWords(1, 40));
    expect(fewWords(3, 250)).toMatch(/about four minutes so far/);
    expect(minutes(20)).toBe("less than a minute");
    expect(minutes(60 * 14)).toBe("about 14 minutes");
  });
});
