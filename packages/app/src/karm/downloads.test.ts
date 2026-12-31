import { expect, it } from "vitest";

import { newest, RELEASES_URL, systemOf } from "./downloads";

const release = (version: string, names: string[], more = {}) => ({
  tag_name: `karm-v${version}`,
  assets: names.map((name) => ({
    name,
    size: 210_400_000,
    browser_download_url: `${RELEASES_URL}/download/karm-v${version}/${name}`,
  })),
  ...more,
});

it("finds the newest of each installer, also when a release lacks one", () => {
  const found = newest([
    release("0.1.9", ["Karm_0.1.9_x64-setup.exe", "Karm_0.1.9_aarch64.dmg", "Karm_0.1.9_x64.dmg"]),
    release("0.1.10", ["Karm_0.1.10_x64-setup.exe", "Karm_0.1.10_x64-setup.exe.sig"]),
    release("0.1.11", ["Karm_0.1.11_x64-setup.exe"], { draft: true }),
    { tag_name: "karm-updates", assets: [{ name: "x_x64-setup.exe", browser_download_url: "x" }] },
  ]);
  expect(found.windows).toEqual({
    url: `${RELEASES_URL}/download/karm-v0.1.10/Karm_0.1.10_x64-setup.exe`,
    version: "0.1.10",
    size: 210,
  });
  expect(found["mac-arm"]?.version).toBe("0.1.9");
  expect(found["mac-intel"]?.url).toMatch(/_x64\.dmg$/);
  expect(found.deb).toBeUndefined();
});

it("offers nothing from somewhere else", () => {
  const [bad] = [release("0.2.0", ["Karm_0.2.0_x64-setup.exe"])];
  bad.assets[0].browser_download_url = "https://evil.example/Karm_x64-setup.exe";
  expect(newest([bad])).toEqual({});
});

it("knows what it runs on", () => {
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
  expect(systemOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", 10)).toBe("windows");
  expect(systemOf(mac, 0)).toBe("mac");
  expect(systemOf(mac, 5)).toBe("phone");
  expect(systemOf("Mozilla/5.0 (Linux; Android 15; Pixel 9)", 5)).toBe("phone");
  expect(systemOf("Mozilla/5.0 (X11; Linux x86_64)", 0)).toBe("linux");
  expect(systemOf("Mozilla/5.0 (X11; CrOS x86_64)", 0)).toBe("unknown");
});
