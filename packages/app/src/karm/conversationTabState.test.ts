import { beforeEach, describe, expect, it } from "vitest";

import {
  activeConversationTab,
  clearConversationTabs,
  closeTabState,
  legacySessionKey,
  loadConversationTabs,
  newConversationTab,
  openSessionTabState,
  removeTabState,
  saveConversationTabs,
  syncTabsWithSessions,
  tabForSession,
  tabTitle,
  tabsStorageKey,
  updateTabState,
  type ConversationTabsState,
} from "./conversationTabState";

const NODE = "npub1test";

beforeEach(() => localStorage.clear());

function state(...tabs: ReturnType<typeof newConversationTab>[]): ConversationTabsState {
  return { tabs, activeKey: tabs[0]?.key ?? null };
}

describe("conversation tabs", () => {
  it("migrates the old single open conversation into the first tab", () => {
    localStorage.setItem(
      legacySessionKey(NODE),
      JSON.stringify({ id: "s1", cwd: "/w", agent: "claude" }),
    );
    const loaded = loadConversationTabs(NODE)!;
    expect(loaded.tabs).toHaveLength(1);
    expect(loaded.tabs[0]).toMatchObject({
      sessionId: "s1",
      cwd: "/w",
      agent: "claude",
      draft: "",
      unread: false,
    });
    expect(loaded.activeKey).toBe(loaded.tabs[0].key);
    expect(activeConversationTab(loaded)?.sessionId).toBe("s1");
  });

  it("saves and restores tabs per computer, and keeps the old session key in sync", () => {
    const a = newConversationTab({ sessionId: "a", title: "Alpha", draft: "half typed" });
    const b = newConversationTab({ sessionId: "b", title: "Beta", unread: true });
    const saved: ConversationTabsState = { tabs: [a, b], activeKey: b.key };
    saveConversationTabs(NODE, saved);
    expect(loadConversationTabs(NODE)).toEqual(saved);
    expect(loadConversationTabs("npub1other")).toBeNull();
    expect(JSON.parse(localStorage.getItem(legacySessionKey(NODE))!)).toMatchObject({ id: "b" });

    clearConversationTabs(NODE);
    expect(loadConversationTabs(NODE)).toBeNull();
    expect(localStorage.getItem(legacySessionKey(NODE))).toBeNull();
  });

  it("ignores malformed stored values and falls back to the legacy session", () => {
    localStorage.setItem(tabsStorageKey(NODE), JSON.stringify({ tabs: [{ nope: true }] }));
    localStorage.setItem(legacySessionKey(NODE), JSON.stringify({ id: "old" }));
    expect(loadConversationTabs(NODE)?.tabs[0].sessionId).toBe("old");
    localStorage.setItem(tabsStorageKey(NODE), "not json");
    expect(loadConversationTabs(NODE)?.tabs[0].sessionId).toBe("old");
  });

  it("focuses an already-open conversation instead of duplicating it, and clears its dot", () => {
    const a = newConversationTab({ sessionId: "a", title: "Alpha", unread: true });
    const b = newConversationTab({ sessionId: "b", title: "Beta" });
    const start: ConversationTabsState = { tabs: [a, b], activeKey: b.key };
    const focused = openSessionTabState(start, { sessionId: "a" });
    expect(focused.tabs.map((t) => t.sessionId)).toEqual(["a", "b"]);
    expect(focused.activeKey).toBe(a.key);
    expect(tabForSession(focused, "a")?.unread).toBe(false);
    expect(focused.tabs[0]).not.toBe(a); // updated copy, original untouched
    expect(a.unread).toBe(true);

    const added = openSessionTabState(focused, {
      sessionId: "c",
      title: "Gamma",
      cwd: "/w",
      agent: "opencode",
    });
    expect(added.tabs).toHaveLength(3);
    expect(activeConversationTab(added)).toMatchObject({
      sessionId: "c",
      title: "Gamma",
      cwd: "/w",
      agent: "opencode",
    });
  });

  it("closes active tabs to the right, else left, and never closes the last tab", () => {
    const a = newConversationTab({ title: "A" });
    const b = newConversationTab({ title: "B" });
    const c = newConversationTab({ title: "C" });
    const start: ConversationTabsState = { tabs: [a, b, c], activeKey: b.key };

    const afterB = closeTabState(start, b.key);
    expect(afterB.tabs.map((t) => t.title)).toEqual(["A", "C"]);
    expect(afterB.activeKey).toBe(c.key);

    const afterC = closeTabState(afterB, c.key);
    expect(afterC.activeKey).toBe(a.key);
    expect(afterC.tabs.map((t) => t.title)).toEqual(["A"]);

    const last = closeTabState(afterC, a.key);
    expect(last).toBe(afterC);
    const nonActive = closeTabState(start, a.key);
    expect(nonActive.activeKey).toBe(b.key);
    expect(nonActive.tabs.map((t) => t.title)).toEqual(["B", "C"]);
  });

  it("removes the last tab when its conversation is deleted", () => {
    const a = newConversationTab({ title: "Only" });
    expect(removeTabState(state(a), a.key)).toEqual({ tabs: [], activeKey: null });
  });

  it("updates a tab only when something changed", () => {
    const a = newConversationTab({ sessionId: "a", title: "A" });
    const start = state(a);
    expect(updateTabState(start, a.key, { title: "A" })).toBe(start);
    expect(updateTabState(start, a.key, { title: "Renamed" }).tabs[0].title).toBe("Renamed");
    expect(updateTabState(start, "missing", { title: "x" })).toBe(start);
  });

  it("syncs titles, folders and agents from session/list; falls back for titles", () => {
    const a = newConversationTab({ sessionId: "a", title: "" });
    const b = newConversationTab({ sessionId: "b", title: "Keep" });
    const start: ConversationTabsState = { tabs: [a, b], activeKey: a.key };
    const synced = syncTabsWithSessions(start, [
      { sessionId: "a", cwd: "/repo", title: "Real title", agent: "opencode" },
      { sessionId: "z", cwd: "/other", title: "Not open" },
    ]);
    expect(tabForSession(synced, "a")).toMatchObject({
      title: "Real title",
      cwd: "/repo",
      agent: "opencode",
    });
    expect(tabForSession(synced, "b")?.title).toBe("Keep");
    expect(syncTabsWithSessions(start, null)).toBe(start);

    expect(tabTitle({ title: "  " }, ["", "First message", "Later"])).toBe("First message");
    expect(tabTitle({ title: "Stored" }, ["Listed"])).toBe("Stored");
    expect(tabTitle({ title: "" })).toBe("New conversation");
  });
});
