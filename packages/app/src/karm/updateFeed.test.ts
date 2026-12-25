import { describe, expect, it } from "vitest";

// @ts-expect-error a plain script, used by the release workflow
import { updateFeed } from "../../../../scripts/update-feed.mjs";
import conf from "../../src-tauri/tauri.conf.json";

describe("update feed", () => {
  it("writes one file per signed installer, under the names the app asks for", () => {
    const feed = updateFeed(
      {
        "Karm_0.1.17_amd64.AppImage": "s1",
        "Karm_0.1.17_amd64.deb": "s2",
        "Karm-0.1.17-1.x86_64.rpm": "s3",
        "Karm_0.1.17_x64-setup.exe": "s4",
        "Karm_0.1.17_x64_en-US.msi": "s5",
        "Karm_0.1.17_aarch64.app.tar.gz": "s6",
        "Karm_0.1.17_x64.app.tar.gz": "s7",
        "Karm_0.1.17_x64.dmg": null,
        "Karm_0.1.17_android-debug.apk": null,
      },
      "0.1.17",
      "karm-v0.1.17",
      { android: true },
    );
    expect(Object.keys(feed).sort()).toEqual([
      "android.json",
      "darwin-aarch64-app.json",
      "darwin-x86_64-app.json",
      "linux-x86_64-appimage.json",
      "linux-x86_64-deb.json",
      "linux-x86_64-rpm.json",
      "windows-x86_64-msi.json",
      "windows-x86_64-nsis.json",
    ]);
    expect(feed["linux-x86_64-appimage.json"]).toEqual({
      version: "0.1.17",
      url: "https://github.com/formstr-hq/super-app/releases/download/karm-v0.1.17/Karm_0.1.17_amd64.AppImage",
      signature: "s1",
    });
    expect(feed["android.json"]).toMatchObject({ version: "0.1.17", versionCode: 17 });
  });

  it("offers nothing for unsigned builds", () => {
    expect(updateFeed({ "a_amd64.deb": null, "a.apk": null }, "0.1.1", "t")).toEqual({});
  });

  it("is where the desktop app looks", () => {
    expect(conf.plugins.updater.endpoints).toEqual([
      "https://github.com/formstr-hq/super-app/releases/download/karm-updates/{{target}}-{{arch}}-{{bundle_type}}.json",
    ]);
  });
});
