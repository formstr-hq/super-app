import { afterEach, describe, expect, it } from "vitest";

import { devicePlatform } from "./platform";

afterEach(() => {
  delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

describe("device platform", () => {
  it("reports the desktop app as desktop, not a web browser", () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {},
      configurable: true,
    });
    expect(devicePlatform()).toBe("desktop");
  });

  it("reports a normal browser as web", () => {
    expect(devicePlatform()).toBe("web");
  });
});
