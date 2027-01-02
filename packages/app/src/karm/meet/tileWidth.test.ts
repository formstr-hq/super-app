import { describe, expect, it } from "vitest";

import { GAP, tileWidth } from "./tileWidth";

describe("sizing the pictures in a call", () => {
  it.each([1, 2, 3, 4, 6, 9])("fits %i people without scrolling", (count) => {
    for (const [width, height] of [
      [930, 540],
      [610, 540],
      [1250, 620],
    ]) {
      const tile = tileWidth(count, width, height);
      const columns = Math.floor((width + GAP) / (tile + GAP));
      const rows = Math.ceil(count / columns);
      expect((rows * tile) / 1.6 + (rows - 1) * GAP).toBeLessThanOrEqual(height);
    }
  });

  it("scrolls rather than making them tiny", () => {
    expect(tileWidth(9, 300, 200)).toBe(150);
    expect(tileWidth(2, 0, 0)).toBe(0);
  });
});
