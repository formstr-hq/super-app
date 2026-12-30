import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const mainDir = resolve(process.cwd(), "android/app/src/main");
const read = (path: string) => readFileSync(resolve(mainDir, path), "utf8");

describe("Android conversation mode", () => {
  it("may use the microphone", () => {
    const manifest = read("AndroidManifest.xml");
    expect(manifest).toContain("android.permission.RECORD_AUDIO");
    expect(manifest).toContain("android.permission.MODIFY_AUDIO_SETTINGS");
  });
});

describe("Android notifications", () => {
  it("registers the notification plugin and keeps a foreground connection in the background", () => {
    const manifest = read("AndroidManifest.xml");
    expect(manifest).toContain("POST_NOTIFICATIONS");
    expect(manifest).toContain("FOREGROUND_SERVICE_SPECIAL_USE");
    expect(manifest).toContain("WAKE_LOCK");
    expect(manifest).toMatch(/android:name="\.KarmBackgroundService"/);
    expect(manifest).toContain('android:foregroundServiceType="specialUse"');
    expect(read("java/com/formstr/karm/MainActivity.java")).toContain(
      "registerPlugin(KarmNotificationsPlugin.class)",
    );
    const plugin = read("java/com/formstr/karm/KarmNotificationsPlugin.java");
    expect(plugin).toContain("void setBackground(");
    expect(plugin).toContain("KarmBackgroundService.class");
    const service = read("java/com/formstr/karm/KarmBackgroundService.java");
    expect(service).toContain("startForeground(");
    expect(service).toContain("PARTIAL_WAKE_LOCK");
    expect(service).toContain("START_NOT_STICKY");
    expect(plugin).toContain("areNotificationsEnabled()");
    expect(plugin).toContain("firstTime(tap)");
  });
});
