/** Karm's installers, from its releases on GitHub. */
const REPO = "formstr-hq/super-app";
/** All of them, if the newest can't be looked up. */
export const RELEASES_URL = `https://github.com/${REPO}/releases`;

export type System = "windows" | "mac" | "linux" | "phone" | "unknown";

export const INSTALLERS = [
  { id: "windows", system: "windows", name: "Windows", ends: "_x64-setup.exe" },
  { id: "mac-arm", system: "mac", name: "Mac with Apple chip", ends: "_aarch64.dmg" },
  { id: "mac-intel", system: "mac", name: "Mac with Intel chip", ends: "_x64.dmg" },
  { id: "deb", system: "linux", name: "Ubuntu or Debian (.deb)", ends: "_amd64.deb" },
  { id: "rpm", system: "linux", name: "Fedora (.rpm)", ends: ".x86_64.rpm" },
  { id: "appimage", system: "linux", name: "Any Linux (.AppImage)", ends: "_amd64.AppImage" },
  { id: "android", system: "phone", name: "Android (test build)", ends: "_android-debug.apk" },
] as const;
export type InstallerId = (typeof INSTALLERS)[number]["id"];

export interface Download {
  url: string;
  version: string;
  /** In MB. */
  size: number;
}

interface Release {
  tag_name?: string;
  draft?: boolean;
  assets?: Array<{ name?: string; browser_download_url?: string; size?: number }>;
}

/** The newest of each. A release can lack one that didn't build that time. */
export function newest(releases: Release[]): Partial<Record<InstallerId, Download>> {
  const found: Partial<Record<InstallerId, Download>> = {};
  const versions = releases
    .flatMap((r) => {
      const version = /^karm-v(\d+(?:\.\d+)*)$/.exec(r.tag_name ?? "")?.[1];
      return version && !r.draft ? [{ version, assets: r.assets ?? [] }] : [];
    })
    .sort((a, b) => b.version.localeCompare(a.version, "en", { numeric: true }));
  for (const { version, assets } of versions)
    for (const { id, ends } of INSTALLERS) {
      const file = assets.find((a) => a.name?.endsWith(ends));
      const url = file?.browser_download_url;
      if (found[id] || !url?.startsWith(`${RELEASES_URL}/download/`)) continue;
      found[id] = { url, version, size: Math.round((file?.size ?? 0) / 1e6) };
    }
  return found;
}

export async function findDownloads(): Promise<ReturnType<typeof newest>> {
  const answer = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=20`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!answer.ok) throw new Error(`GitHub answered ${answer.status}`);
  return newest((await answer.json()) as Release[]);
}

/** What this browser runs on. iPads say they're a Mac, but Macs have no touch screen. */
export function systemOf(ua = navigator.userAgent, touch = navigator.maxTouchPoints): System {
  if (/Android|iPhone|iPad|iPod/.test(ua) || (/Mac OS X/.test(ua) && touch > 1)) return "phone";
  if (/Windows/.test(ua)) return "windows";
  if (/Mac OS X/.test(ua)) return "mac";
  if (/Linux/.test(ua) && !/CrOS/.test(ua)) return "linux";
  return "unknown";
}
