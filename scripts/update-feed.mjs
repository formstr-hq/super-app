#!/usr/bin/env node
/**
 * Writes the files Karm's apps read to find a new version: one per platform and
 * installer, so a platform whose build failed keeps pointing at its last good one.
 *
 *   node scripts/update-feed.mjs <folder with the builds> <version> <release tag> <output folder>
 *
 * Desktop files come from the `.sig` that `tauri build` puts next to each
 * installer. `android.json` is written for a signed `.apk` (ANDROID_UPDATES=1).
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

const RELEASES = "https://github.com/formstr-hq/super-app/releases/download";

/** File name ending → the name the app asks for ({{target}}-{{arch}}-{{bundle_type}}). */
const PLATFORMS = [
  [/_amd64\.AppImage$/, "linux-x86_64-appimage"],
  [/_amd64\.deb$/, "linux-x86_64-deb"],
  [/\.x86_64\.rpm$/, "linux-x86_64-rpm"],
  [/_x64-setup\.exe$/, "windows-x86_64-nsis"],
  [/_x64_[a-zA-Z-]+\.msi$/, "windows-x86_64-msi"],
  [/_aarch64\.app\.tar\.gz$/, "darwin-aarch64-app"],
  [/_x64\.app\.tar\.gz$/, "darwin-x86_64-app"],
];

/** `files`: name → signature (null for a file that has none). */
export function updateFeed(files, version, tag, { android = false } = {}) {
  const feed = {};
  for (const [name, signature] of Object.entries(files)) {
    const url = `${RELEASES}/${tag}/${encodeURIComponent(name)}`;
    if (android && name.endsWith(".apk")) {
      feed["android.json"] = { version, versionCode: Number(version.split(".")[2]), url };
    }
    if (!signature) continue;
    const platform = PLATFORMS.find(([ending]) => ending.test(name))?.[1];
    if (!platform) throw new Error(`Signed file for an unknown platform: ${name}`);
    feed[`${platform}.json`] = { version, url, signature };
  }
  return feed;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [from, version, tag, to] = process.argv.slice(2);
  const paths = readdirSync(from, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath ?? e.path, e.name));
  const files = {};
  for (const path of paths) {
    if (path.endsWith(".sig")) continue;
    const signature = paths.includes(`${path}.sig`)
      ? readFileSync(`${path}.sig`, "utf8").trim()
      : null;
    files[basename(path)] = signature;
  }
  const feed = updateFeed(files, version, tag, { android: process.env.ANDROID_UPDATES === "1" });
  mkdirSync(to, { recursive: true });
  for (const [name, content] of Object.entries(feed)) {
    writeFileSync(join(to, name), JSON.stringify(content, null, 2) + "\n");
    console.log(name);
  }
}
