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

  it("may listen with the screen off, with a notification to turn it off", () => {
    const manifest = read("AndroidManifest.xml");
    expect(manifest).toContain("android.permission.FOREGROUND_SERVICE_MICROPHONE");
    expect(manifest).toMatch(
      /android:name="\.KarmListeningService"[^>]*android:foregroundServiceType="microphone"/,
    );
    const plugin = read("java/com/formstr/karm/KarmNotificationsPlugin.java");
    expect(plugin).toContain("void setListening(");
    expect(plugin).toContain('"listeningTurnedOff"');
    expect(read("java/com/formstr/karm/KarmListeningService.java")).toContain("TURN_OFF");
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

  it("may reach the others on the same Wi-Fi in a call", () => {
    expect(read("AndroidManifest.xml")).toContain("android.permission.ACCESS_LOCAL_NETWORK");
    expect(read("java/com/formstr/karm/KarmNotificationsPlugin.java")).toContain(
      "void allowLocalNetwork(",
    );
  });

  it("looks for chat messages while closed, and lets a call be declined", () => {
    expect(read("AndroidManifest.xml")).toMatch(
      /android:name="\.KarmDeclineReceiver" android:exported="false"/,
    );
    const plugin = read("java/com/formstr/karm/KarmNotificationsPlugin.java");
    expect(plugin).toContain("void watchChats(");
    expect(plugin).toContain('"callDeclined"');
    expect(read("java/com/formstr/karm/KarmChatWorker.java")).toContain("15, TimeUnit.MINUTES");
  });
});
