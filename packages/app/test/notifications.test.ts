/** Notifications from the computer reach the app, live and after being away. */
import { describe, expect, it } from "vitest";

import { until } from "../../transport/test/localRelay";

import { connected, ready, state } from "./computer";

describe("agent notifications", () => {
  it("shows live ones, and catches up on ones missed while away without repeating", async () => {
    const { computer } = await connected();
    const notices = await import("../src/karm/notifications");
    await until(() => notices.notificationsReady(computer.npub), 5000);

    const live: string[] = [];
    const stop = notices.subscribeNotificationToasts((n) => live.push(n.title));
    computer.hub!.notify({ title: "Task finished", body: "All green", kind: "agent" });
    await until(() => live.includes("Task finished"), 5000);
    stop();

    state().disconnect({ keepSession: true });
    await until(() => computer.hub!.live().length === 0, 5000);
    computer.hub!.notify({ title: "While away", body: "Missed one", kind: "agent" });

    const missed: string[] = [];
    const stopReopened = notices.subscribeNotificationToasts((n) => missed.push(n.title));
    void state().connect();
    await ready();
    await until(() => missed.includes("While away"), 5000);
    expect(missed).not.toContain("Task finished");
    stopReopened();
  }, 20_000);
});
