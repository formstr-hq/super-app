import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.formstr.karm",
  appName: "Karm",
  webDir: "dist",
  server: {
    androidScheme: "https",
  },
};

export default config;
