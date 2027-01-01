import { defineConfig } from "vitest/config";

// Many of these run several people and computers over a real relay, signing everything.
export default defineConfig({ test: { testTimeout: 60_000, hookTimeout: 30_000 } });
