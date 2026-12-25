import type { ConnectionStatus } from "@capacitor/network";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  phone: false,
  desktop: false,
  active: undefined as undefined | ((s: { isActive: boolean }) => void),
  network: undefined as undefined | ((s: ConnectionStatus) => void),
  status: { connected: true, connectionType: "wifi" } as ConnectionStatus,
}));
vi.mock("./platform", () => ({
  isDesktopApp: () => native.desktop,
  isPhoneApp: () => native.phone,
}));
vi.mock("@capacitor/app", () => ({
  App: {
    addListener: async (_: string, fn: typeof native.active) => {
      native.active = fn;
      return { remove() {} };
    },
  },
}));
vi.mock("@capacitor/network", () => ({
  Network: {
    getStatus: async () => native.status,
    addListener: async (_: string, fn: typeof native.network) => {
      native.network = fn;
      return { remove() {} };
    },
  },
}));

import { hasNetwork, onScreen, watchComebacks } from "./comeback";

let stop = () => {};
let visible = "visible";
const opened = vi.fn();
const networkChanged = vi.fn();

async function watch(as: "phone" | "browser" | "desktop") {
  native.phone = as === "phone";
  native.desktop = as === "desktop";
  stop = watchComebacks({ opened, networkChanged });
  await vi.advanceTimersByTimeAsync(0);
}
const see = (is: boolean) => {
  visible = is ? "visible" : "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
};
const wifi: ConnectionStatus = { connected: true, connectionType: "wifi" };
const mobile: ConnectionStatus = { connected: true, connectionType: "cellular" };

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  visible = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visible as DocumentVisibilityState,
  );
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("coming back", () => {
  it("notices a page that's visible again, not one that's hidden", async () => {
    await watch("browser");
    see(false);
    expect(opened).not.toHaveBeenCalled();
    expect(onScreen()).toBe(false);
    see(true);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("counts opening the phone app once, though Android says it twice", async () => {
    await watch("phone");
    native.active!({ isActive: false });
    expect(onScreen()).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    native.active!({ isActive: true });
    see(true);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("the desktop app always counts as on screen: its computer is right here", async () => {
    await watch("desktop");
    see(false);
    expect(onScreen()).toBe(true);
  });
});

describe("network changes", () => {
  it("in a browser", async () => {
    await watch("browser");
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
    expect(networkChanged).toHaveBeenCalledTimes(2);
  });

  it("on the phone: Wi-Fi to mobile data and back, each time", async () => {
    await watch("phone");
    native.network!(mobile);
    native.network!(wifi);
    expect(networkChanged).toHaveBeenCalledTimes(2);
  });

  it("a VPN looks like the same network, so that counts too, but not every signal change", async () => {
    await watch("phone");
    native.network!(wifi);
    expect(networkChanged).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 9; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      native.network!(wifi);
    }
    expect(networkChanged).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    native.network!(wifi);
    expect(networkChanged).toHaveBeenCalledTimes(2);
  });

  it("tells no network from Wi-Fi without internet", async () => {
    await watch("phone");
    native.network!({ connected: false, connectionType: "wifi" });
    expect(hasNetwork()).toBe(true);
    native.network!({ connected: false, connectionType: "none" });
    expect(hasNetwork()).toBe(false);
  });
});
