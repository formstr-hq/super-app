import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

describe("desktop app permissions", () => {
  it("lets clicked web links open in the browser", () => {
    // Tauri's shell plugin takes over clicks on target="_blank" links and calls
    // its `open` command. Without this permission the click silently does nothing.
    const capability = JSON.parse(
      readFileSync(resolve(__dirname, "../../src-tauri/capabilities/default.json"), "utf8"),
    ) as { permissions: string[] };
    expect(capability.permissions).toContain("shell:allow-open");
  });
});
