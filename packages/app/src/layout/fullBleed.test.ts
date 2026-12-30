import { describe, it, expect } from "vitest";

import { isFullBleedRoute } from "./fullBleed";

describe("isFullBleedRoute", () => {
  it("treats Karm's main routes as full-bleed", () => {
    expect(isFullBleedRoute("/overview")).toBe(true);
    expect(isFullBleedRoute("/agent")).toBe(true);
    expect(isFullBleedRoute("/projects")).toBe(true);
    expect(isFullBleedRoute("/projects/p1/board")).toBe(true);
    expect(isFullBleedRoute("/scheduled")).toBe(true);
    expect(isFullBleedRoute("/files")).toBe(true);
    expect(isFullBleedRoute("/connections")).toBe(true);
  });

  it("no longer treats the removed standalone app routes as full-bleed", () => {
    for (const path of ["/forms", "/calendar", "/kanban", "/drive", "/pages", "/polls"])
      expect(isFullBleedRoute(path)).toBe(false);
  });

  it("keeps other routes in the centered container", () => {
    expect(isFullBleedRoute("/")).toBe(false);
    expect(isFullBleedRoute("/settings")).toBe(false);
    expect(isFullBleedRoute("/devices")).toBe(false);
  });
});
