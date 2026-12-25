import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ phone: false, desktop: false, android: false }));

vi.mock("../karm/platform", () => ({
  isPhoneApp: () => env.phone,
  isDesktopApp: () => env.desktop,
}));
vi.mock("./appSigner", () => ({
  appSigner: { nip55WebSupport: () => ({ visible: /Android/.test(navigator.userAgent) }) },
  get isAndroidApp() {
    return env.android;
  },
}));

import { signInMethods } from "./signInMethods";

const ANDROID = "Mozilla/5.0 (Linux; Android 15; K) Chrome/140.0 Mobile Safari/537.36";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0 Safari/537.36";

const on = (userAgent: string, extensionFound = false) => {
  vi.stubGlobal("navigator", { userAgent });
  const m = signInMethods(extensionFound);
  return { extension: m.extension, apps: m.signerApps, appsWeb: m.signerAppsWeb.visible };
};

beforeEach(() => Object.assign(env, { phone: false, desktop: false, android: false }));
afterEach(() => vi.unstubAllGlobals());

describe("signInMethods", () => {
  it("Android app: signer apps, never an extension", () => {
    Object.assign(env, { phone: true, android: true });
    expect(on(ANDROID, true)).toEqual({ extension: false, apps: true, appsWeb: false });
  });

  it("desktop app: neither", () => {
    env.desktop = true;
    expect(on(LINUX)).toEqual({ extension: false, apps: false, appsWeb: false });
  });

  it("a computer's browser: the extension", () => {
    expect(on(LINUX)).toEqual({ extension: true, apps: false, appsWeb: false });
  });

  it("a phone's browser: signer apps, and an extension only if there is one", () => {
    expect(on(ANDROID)).toEqual({ extension: false, apps: false, appsWeb: true });
    expect(on(ANDROID, true).extension).toBe(true);
  });
});
