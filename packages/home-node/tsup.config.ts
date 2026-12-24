import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["cjs"],
  target: "node20",
  platform: "node",
  bundle: true,
  // Bundle everything (incl. @formstr/core, whose dist uses bundler-style
  // directory imports that plain Node ESM can't resolve).
  // Except the system keychain library of @formstr/mcp: it's native, and only
  // loaded for a stored account, which the Pages tools never use.
  noExternal: [/^(?!@napi-rs\/keyring)/],
  external: ["@napi-rs/keyring"],
  banner: { js: "#!/usr/bin/env node" },
  dts: false,
  clean: true,
  sourcemap: true,
});
