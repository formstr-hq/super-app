import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { saveHomeNode, type HomeNodeLink } from "./homeNodeLink";
import {
  deliverNotification,
  hasSeenNotification,
  initializeNotificationSeen,
  notificationsReady,
  readBackgroundNotificationsEnabled,
  readNotificationsEnabled,
  rememberNotification,
  setBackgroundNotificationsEnabled,
  setNotificationsEnabled,
  subscribeNotificationToasts,
} from "./notifications";

const notification = (overrides: Record<string, unknown> = {}) => ({
  id: "n1",
  title: "Claude finished",
  body: "All tests pass",
  at: 1000,
  kind: "turn_done",
  sessionId: "s1",
  ...overrides,
});

let shown: Array<{ title: string; body?: string }> = [];

beforeEach(() => {
  localStorage.clear();
  shown = [];
  vi.stubGlobal(
    "Notification",
    class {
      static permission = "granted";
      static requestPermission = vi.fn(async () => "granted");
      onclick: (() => void) | null = null;
      constructor(
        public title: string,
        public options?: NotificationOptions,
      ) {
        shown.push({ title, body: options?.body });
      }
      close() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("notification settings", () => {
  it("is on by default and can be turned off on this device", () => {
    expect(readNotificationsEnabled()).toBe(true);
    setNotificationsEnabled(false);
    expect(readNotificationsEnabled()).toBe(false);
    setNotificationsEnabled(true);
    expect(readNotificationsEnabled()).toBe(true);
  });

  it("has a separate background switch for Android, on by itself only with a computer", () => {
    expect(readBackgroundNotificationsEnabled()).toBe(false);
    saveHomeNode({ npub: "npub1computer", secret: "s", relays: [] } as unknown as HomeNodeLink);
    expect(readBackgroundNotificationsEnabled()).toBe(true);
    setBackgroundNotificationsEnabled(false);
    expect(readBackgroundNotificationsEnabled()).toBe(false);
    setBackgroundNotificationsEnabled(true);
    expect(readBackgroundNotificationsEnabled()).toBe(true);
  });

  it("remembers which notifications this device has seen, per computer", () => {
    expect(hasSeenNotification("node-a", "n1")).toBe(false);
    rememberNotification("node-a", "n1");
    expect(hasSeenNotification("node-a", "n1")).toBe(true);
    expect(hasSeenNotification("node-b", "n1")).toBe(false);
    expect(notificationsReady("node-a")).toBe(false);

    initializeNotificationSeen("node-a", ["n0", "n1"]);
    expect(notificationsReady("node-a")).toBe(true);
    expect(hasSeenNotification("node-a", "n0")).toBe(true);
    expect(hasSeenNotification("node-a", "n1")).toBe(true);
  });
});

describe("showing notifications", () => {
  it("shows a toast, and a system notification unless the person is looking at the conversation", async () => {
    const toasts: string[] = [];
    const stop = subscribeNotificationToasts((n) => toasts.push(n.title));
    await deliverNotification(notification(), { viewing: true });
    expect(toasts).toEqual([]); // already shown live in the conversation

    await deliverNotification(notification({ kind: "agent", id: "n2", title: "Needs you" }), {
      viewing: true,
    });
    expect(toasts).toEqual(["Needs you"]);
    expect(shown).toEqual([]);

    await deliverNotification(notification({ id: "n3", title: "Background done" }), {
      viewing: false,
    });
    expect(toasts).toEqual(["Needs you", "Background done"]);
    expect(shown).toEqual([{ title: "Background done", body: "All tests pass" }]);
    stop();

    setNotificationsEnabled(false);
    await deliverNotification(notification({ id: "n4", title: "Off" }), { viewing: false });
    expect(toasts).toEqual(["Needs you", "Background done"]);
    expect(shown).toEqual([{ title: "Background done", body: "All tests pass" }]);
  });

  it("lets a visible tab toast a notification another tab already claimed for the system", async () => {
    const toasts: string[] = [];
    const stop = subscribeNotificationToasts((n) => toasts.push(n.title));
    await deliverNotification(
      notification({ kind: "agent", id: "n5", title: "From another tab" }),
      {
        viewing: false,
        allowSystem: false,
      },
    );
    expect(toasts).toEqual(["From another tab"]);
    expect(shown).toEqual([]);
    stop();
  });

  it("shows catch-up as one toast when visible, or one system note when hidden", async () => {
    const toasts: string[] = [];
    const stop = subscribeNotificationToasts((n) => toasts.push(n.title));
    await deliverNotification(
      notification({ id: "sum", title: "20 updates while you were away", kind: "catch_up" }),
      { viewing: false, hideSystemWhenVisible: true },
    );
    expect(toasts).toEqual(["20 updates while you were away"]);
    expect(shown).toEqual([]);

    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await deliverNotification(
      notification({ id: "sum2", title: "5 updates while you were away", kind: "catch_up" }),
      { viewing: false, hideSystemWhenVisible: true },
    );
    expect(shown).toEqual([{ title: "5 updates while you were away", body: "All tests pass" }]);
    stop();
  });
});
