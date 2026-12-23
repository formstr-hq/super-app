import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.formstr.karm",
  appName: "Karm",
  webDir: "dist",
  server: {
    androidScheme: "https",
  },
  android: {
    // The home node's own relay on the local network is plain ws:// (an
    // encrypted tunnel runs inside it), which the https app page must reach.
    allowMixedContent: true,
  },
};

export default config;
