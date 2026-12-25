import { render, screen } from "@testing-library/react";
import { SnackbarProvider } from "notistack";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  desktop: true,
  phone: false,
  busy: false as boolean | undefined,
  nodeDown: false,
  offline: false,
  download: undefined as undefined | Promise<void>,
  info: { version: "0.1.5", supported: true, asksFirst: false },
  latest: "0.1.6" as string | null,
  calls: [] as string[],
  active: undefined as undefined | ((s: { isActive: boolean }) => void),
}));
async function command(name: string) {
  native.calls.push(name);
  if (name === "check" && native.offline) throw new Error("offline");
  if (name === "download") await native.download;
  if (name === "info") return native.info;
  if (name === "check") return native.latest;
}
vi.mock("./platform", () => ({
  isDesktopApp: () => native.desktop,
  isPhoneApp: () => native.phone,
}));
vi.mock("./desktopNode", () => ({
  adminApi: async () => {
    if (native.nodeDown) throw new Error("down");
    return { busy: native.busy };
  },
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (name: string) =>
    command(
      { update_info: "info", update_check: "check", update_prepare: "download" }[name] ?? "apply",
    ),
}));
vi.mock("@capacitor/core", () => ({
  registerPlugin: () => ({
    info: () => command("info"),
    check: async () => ({ version: await command("check") }),
    download: () => command("download"),
    apply: () => command("apply"),
  }),
}));
vi.mock("@capacitor/app", () => ({
  App: {
    addListener: async (_: string, fn: typeof native.active) => {
      native.active = fn;
      return { remove() {} };
    },
  },
}));

import { UpdateBar } from "./UpdateBar";
import type * as UpdatesModule from "./updates";

const MINUTE = 60_000;
let stop = () => {};
let updates: typeof UpdatesModule;

async function start() {
  stop = await updates.startUpdates();
  await vi.advanceTimersByTimeAsync(0);
}
const applied = () => native.calls.filter((c) => c === "apply").length;

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  document.body.innerHTML = "";
  Object.assign(native, {
    desktop: true,
    phone: false,
    busy: false,
    nodeDown: false,
    offline: false,
    download: undefined,
    info: { version: "0.1.5", supported: true, asksFirst: false },
    latest: "0.1.6",
    calls: [],
  });
  updates = await import("./updates");
  updates.useUpdatesStore.setState(updates.useUpdatesStore.getInitialState(), true);
});
afterEach(() => {
  stop();
  stop = () => {};
  vi.useRealTimers();
});

describe("updating by itself", () => {
  it("is on by default: downloads at launch, restarts once the person is away", async () => {
    await start();
    expect(updates.useUpdatesStore.getState()).toMatchObject({ state: "ready", version: "0.1.6" });
    expect(native.calls).toEqual(["info", "check", "download"]);
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    expect(applied()).toBe(0);
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(applied()).toBeGreaterThan(0);
  });

  it("waits while the person is using Karm", async () => {
    await start();
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(2 * MINUTE);
      window.dispatchEvent(new Event("keydown"));
    }
    expect(applied()).toBe(0);
  });

  it.each([
    ["an agent is working", { busy: true }],
    ["the home node can't say", { nodeDown: true }],
  ])("never restarts while %s", async (_, set) => {
    Object.assign(native, set);
    await start();
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(applied()).toBe(0);
  });

  it("doesn't throw away a half-written message", async () => {
    document.body.innerHTML = "<textarea></textarea>";
    const box = document.querySelector("textarea")!;
    box.value = "Dear";
    await start();
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(applied()).toBe(0);
    box.value = "";
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(applied()).toBeGreaterThan(0);
  });

  it("isn't held up by a dialog nobody typed in (sign-in opens itself)", async () => {
    document.body.innerHTML = '<div role="dialog"><input type="text"></div>';
    await start();
    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    expect(applied()).toBeGreaterThan(0);
  });

  it("does nothing by itself when turned off, and the choice is remembered", async () => {
    updates.useUpdatesStore.getState().setAuto(false);
    expect(localStorage.getItem("formstr:auto-update")).toBe("false");
    await start();
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE);
    expect(native.calls).toEqual(["info"]);
    // "Check now" only looks; nothing is downloaded until Update is pressed.
    await updates.useUpdatesStore.getState().check();
    expect(updates.useUpdatesStore.getState().state).toBe("ready");
    expect(native.calls).toEqual(["info", "check"]);
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(applied()).toBe(0);
  });

  it("stops a waiting update when turned off after it was downloaded", async () => {
    await start();
    updates.useUpdatesStore.getState().setAuto(false);
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(applied()).toBe(0);
  });

  it("leaves installs that ask for a password to the person", async () => {
    native.info.asksFirst = true;
    await start();
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(native.calls).toEqual(["info", "check"]);
    await updates.useUpdatesStore.getState().apply();
    expect(applied()).toBe(1);
  });

  it("does nothing in a test build", async () => {
    native.info.supported = false;
    await start();
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE);
    expect(native.calls).toEqual(["info"]);
  });

  it("looks again every few hours", async () => {
    native.latest = null;
    await start();
    expect(updates.useUpdatesStore.getState().state).toBe("idle");
    await vi.advanceTimersByTimeAsync(9 * 60 * MINUTE);
    expect(native.calls.filter((c) => c === "check")).toHaveLength(3);
  });
});

describe("offline at launch", () => {
  it("looks again within minutes, not hours", async () => {
    native.offline = true;
    await start();
    native.offline = false;
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    expect(updates.useUpdatesStore.getState().version).toBe("0.1.6");
    expect(native.calls.filter((c) => c === "check")).toHaveLength(2);
  });
});

describe("on the phone", () => {
  beforeEach(() => Object.assign(native, { desktop: false, phone: true }));

  it("installs after the person leaves the app, not when they glance away", async () => {
    await start();
    native.active!({ isActive: false });
    await vi.advanceTimersByTimeAsync(2_000);
    native.active!({ isActive: true });
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(applied()).toBe(0);
    native.active!({ isActive: false });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(applied()).toBe(1);
  });

  it("installs when the download finishes after the person left", async () => {
    let finish = () => {};
    native.download = new Promise((r) => (finish = r));
    await start();
    native.active!({ isActive: false });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(applied()).toBe(0);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(applied()).toBe(1);
  });

  it("downloads but waits for a tap until Android allows quiet installs", async () => {
    native.info.asksFirst = true;
    await start();
    expect(native.calls).toContain("download");
    native.active!({ isActive: false });
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(applied()).toBe(0);
  });
});

describe("the update line", () => {
  const bar = () =>
    render(
      <SnackbarProvider>
        <UpdateBar />
      </SnackbarProvider>,
    );

  it("is hidden until an update is ready", () => {
    bar();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("names the version and offers to restart now", () => {
    updates.useUpdatesStore.setState({ info: native.info, state: "ready", version: "0.1.6" });
    bar();
    expect(screen.getByRole("status")).toHaveTextContent("Karm 0.1.6 is ready.");
    expect(screen.getByRole("button", { name: "Restart now" })).toBeEnabled();
  });

  it("says so once after an update", async () => {
    localStorage.setItem("karm:last-version", "0.1.4");
    native.latest = null;
    await start();
    bar();
    expect(screen.getByText("Karm was updated to 0.1.5")).toBeInTheDocument();
  });
});
