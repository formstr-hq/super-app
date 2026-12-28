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
});
