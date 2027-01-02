/** Conversation tabs with everything between the app and a real hub. */
import { describe, expect, it } from "vitest";

import { until } from "../../transport/test/localRelay";

import { connected, openApp, ready, said, state } from "./computer";

function fakeAudio() {
  const starts: number[] = [];
  class Param {
    setValueAtTime() {}
    exponentialRampToValueAtTime() {}
  }
  class Osc {
    type = "sine";
    frequency = new Param();
    connect() {}
    start() {
      starts.push(1);
    }
    stop() {}
  }
  class Gain {
    gain = new Param();
    connect() {}
  }
  Object.defineProperty(window, "AudioContext", {
    configurable: true,
    writable: true,
    value: class {
      state = "running";
      currentTime = 0;
      destination = {};
      resume = async () => {};
      suspend = async () => {};
      createOscillator = () => new Osc();
      createGain = () => new Gain();
    },
  });
  return starts;
}

describe("conversation tabs", () => {
  it("keeps background conversations working and marks the finished reply ready", async () => {
    const pops = fakeAudio();
    const { computer } = await connected();
    computer.busy = true;
    state().send("slow job");
    await until(() => computer.prompts.length === 1);
    await until(() => state().live.some((l) => l.sessionId === "s1" && l.busy));
    const firstKey = state().tabs.find((t) => t.sessionId === "s1")!.key;
    expect(state().tabs).toHaveLength(1);
    expect(state().tabs[0].title).toBe("slow job");

    await state().newConversation();
    await until(() => state().sessionId === "s2", 5000);
    expect(state().tabs).toHaveLength(2);
    const secondKey = state().tabs.find((t) => t.sessionId === "s2")!.key;
    expect(state().activeTabKey).toBe(secondKey);
    // The first conversation is still running on the computer.
    await until(() => state().live.some((l) => l.sessionId === "s1" && l.busy));

    expect(pops).toEqual([]);
    computer.finishTurn("s1");
    await until(() => state().tabs.find((t) => t.key === firstKey)?.unread === true, 5000);
    expect(state().tabs.find((t) => t.key === firstKey)?.unread).toBe(true);
    expect(state().tabs.find((t) => t.key === secondKey)?.unread).toBe(false);
    // One soft pop for the finished reply.
    expect(pops).toHaveLength(1);
    // The background turn ending did not overwrite the active conversation's state.
    expect(state().sessionId).toBe("s2");

    await state().selectTab(firstKey);
    await until(() => state().sessionId === "s1", 5000);
    expect(state().tabs.find((t) => t.key === firstKey)?.unread).toBe(false);
    await until(() => said().some((m) => m.text === "slow job"), 5000);
  });

  it("keeps drafts per tab, focuses existing tabs from the list, and only closes the view", async () => {
    const { computer } = await connected();
    state().setDraft("first draft");
    const firstKey = state().activeTabKey!;
    await state().newConversation();
    await until(() => state().sessionId === "s2", 5000);
    const secondKey = state().activeTabKey!;
    state().setDraft("second draft");

    await state().selectTab(firstKey);
    await until(() => state().sessionId === "s1", 5000);
    expect(state().tabs.find((t) => t.key === firstKey)?.draft).toBe("first draft");
    expect(state().tabs.find((t) => t.key === secondKey)?.draft).toBe("second draft");

    await state().openConversation("s2", "/w", "claude");
    await until(() => state().sessionId === "s2", 5000);
    expect(state().tabs).toHaveLength(2);
    expect(state().activeTabKey).toBe(secondKey);

    await state().selectTab(firstKey);
    await until(() => state().sessionId === "s1", 5000);
    await state().closeTab(firstKey);
    await until(() => state().sessionId === "s2", 5000);
    expect(state().tabs.map((t) => t.sessionId)).toEqual(["s2"]);

    // Closing a tab never deletes the conversation, and the last tab stays.
    expect(computer.transcripts.has("s1")).toBe(true);
    await state().closeTab(secondKey);
    expect(state().tabs).toHaveLength(1);
  });

  it("restores open tabs, active tab and drafts after reopening Karm", async () => {
    const { phone } = await connected();
    state().setDraft("saved draft");
    const firstKey = state().activeTabKey!;
    await state().newConversation();
    await until(() => state().sessionId === "s2", 5000);
    const secondKey = state().activeTabKey!;
    state().setDraft("draft two");
    phone.close();

    await openApp();
    void state().connect();
    await ready();
    expect(state().tabs.map((t) => t.sessionId)).toEqual(["s1", "s2"]);
    expect(state().activeTabKey).toBe(secondKey);
    expect(state().tabs.find((t) => t.key === firstKey)?.draft).toBe("saved draft");
    expect(state().tabs.find((t) => t.key === secondKey)?.draft).toBe("draft two");
    expect(state().sessionId).toBe("s2");
  });

  it("remembers replies in conversations that aren't open as tabs, also over a restart", async () => {
    const { computer, phone } = await connected();
    computer.busy = true;
    state().send("slow job");
    await until(() => computer.prompts.length === 1);
    await state().newConversation();
    await until(() => state().sessionId === "s2", 5000);
    await state().closeTab(state().tabs.find((t) => t.sessionId === "s1")!.key);
    expect(state().replied).toEqual([]);
    computer.finishTurn("s1");
    await until(() => state().replied.length === 1, 5000);
    expect(state().replied).toEqual([{ sessionId: "s1", agent: "claude" }]);

    phone.close();
    await openApp();
    expect(state().replied.map((r) => r.sessionId)).toEqual(["s1"]);
    void state().connect();
    await ready();
    // Opening it is reading it.
    await state().openConversation("s1", undefined, "claude");
    expect(state().replied).toEqual([]);
    expect(state().tabs.some((t) => t.unread)).toBe(false);
  });

  it("knows of replies from while Karm was closed, and marks them read", async () => {
    const { computer } = await connected();
    const { notificationsReady } = await import("../src/karm/notifications");
    await until(() => notificationsReady(computer.npub), 5000);
    state().disconnect({ keepSession: true });
    await until(() => computer.hub!.live().length === 0, 5000);
    for (const sessionId of ["s7", "s8"])
      computer.hub!.notify({ title: "Claude finished", kind: "turn_done", sessionId });
    computer.hub!.notify({ title: "Needs your approval", kind: "permission", sessionId: "s9" });
    void state().connect();
    await until(() => state().replied.length === 2, 10_000);
    expect(state().replied.map((r) => r.sessionId)).toEqual(["s8", "s7"]);
    state().markRead(["s8"]);
    expect(state().replied.map((r) => r.sessionId)).toEqual(["s7"]);
    state().markRead();
    expect(state().replied).toEqual([]);
  });

  it("counts a reply in the open conversation as unseen while you're on another page", async () => {
    const { computer } = await connected();
    computer.busy = true;
    const ask = async (n: number) => {
      state().send("job");
      await until(() => computer.prompts.length === n);
      computer.finishTurn();
      await until(() => state().live.every((l) => !l.busy), 5000);
    };
    window.history.pushState({}, "", "/agent");
    await ask(1);
    expect(state().tabs[0].unread).toBe(false);
    window.history.pushState({}, "", "/overview");
    await ask(2);
    await until(() => state().tabs[0].unread, 5000);
    window.history.pushState({}, "", "/");
  });
});
