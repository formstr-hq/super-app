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

    // Several missed ones become one summary, not a pile.
    state().disconnect({ keepSession: true });
    await until(() => computer.hub!.live().length === 0, 5000);
    for (let i = 1; i <= 20; i++)
      computer.hub!.notify({
        title: `Update ${i} of 20`,
        body: "Something the agent said",
        kind: "agent",
      });
    const summary: string[] = [];
    const stopSummary = notices.subscribeNotificationToasts((n) => summary.push(n.title));
    void state().connect();
    await ready();
    await until(() => summary.length > 0, 5000);
    expect(summary).toEqual(["20 updates while you were away"]);
    stopSummary();
  }, 30_000);

  it("notifies on another page even when the conversation is still the last opened", async () => {
    const { computer } = await connected();
    const notices = await import("../src/karm/notifications");
    await until(() => notices.notificationsReady(computer.npub), 5000);
    const sessionId = state().sessionId!;
    const titles: string[] = [];
    const stop = notices.subscribeNotificationToasts((n) => titles.push(n.title));

    window.history.replaceState({}, "", "/agent");
    computer.hub!.notify({ title: "While on conversations", sessionId, kind: "turn_done" });
    await new Promise((r) => setTimeout(r, 300));
    expect(titles).not.toContain("While on conversations");

    window.history.replaceState({}, "", "/calendar");
    computer.hub!.notify({ title: "While on calendar", sessionId, kind: "turn_done" });
    await until(() => titles.includes("While on calendar"), 5000);
    expect(titles).toEqual(["While on calendar"]);
    stop();
  }, 20_000);
});
