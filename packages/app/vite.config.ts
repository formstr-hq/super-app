import path from "path";

import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** The speech runtime is in public/voice (scripts/voice-files.mjs); its package adds a second, unused 14 MB copy. */
const oneSpeechRuntime = (): Plugin => ({
  name: "one-speech-runtime",
  generateBundle(_, bundle) {
    for (const name of Object.keys(bundle))
      if (/ort-wasm-simd-threaded.*\.wasm$/.test(name)) delete bundle[name];
  },
});

export default defineConfig({
  plugins: [react(), oneSpeechRuntime()],
  worker: { plugins: () => [oneSpeechRuntime()] },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    port: 5173,
  },
});
