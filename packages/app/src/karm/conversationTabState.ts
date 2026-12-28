/**
 * The conversations open as tabs in the Conversations screen. Tabs are only
 * the working set: the full conversation list (chat icon) still holds every
 * conversation, and closing a tab never deletes or stops a conversation.
 *
 * Tabs are remembered per computer, like the single open conversation used to
 * be (`karm:session`). The old value is migrated into the first tab.
 */
import type { SessionSummary } from "../ai/acp/acpClient";
import { uuid } from "../lib/uuid";

export interface ConversationTab {
  /** Local, stable identity (survives before a new conversation gets its session id). */
  key: string;
  sessionId: string | null;
  title: string;
  cwd?: string;
  agent?: string;
  /** Unsent composer text, kept when switching tabs. */
  draft: string;
  /** A reply finished while this tab was in the background. */
  unread: boolean;
}

export interface ConversationTabsState {
  tabs: ConversationTab[];
  activeKey: string | null;
}

export const TABS_PREFIX = "karm:tabs";
const LEGACY_SESSION_PREFIX = "karm:session";

export function tabsStorageKey(nodeNpub: string | null | undefined): string {
  return nodeNpub ? `${TABS_PREFIX}:${nodeNpub}` : TABS_PREFIX;
}

export function legacySessionKey(nodeNpub: string | null | undefined): string {
  return nodeNpub ? `${LEGACY_SESSION_PREFIX}:${nodeNpub}` : LEGACY_SESSION_PREFIX;
}

export function newConversationTab(input: Partial<ConversationTab> = {}): ConversationTab {
  return {
    key: uuid(),
    sessionId: null,
    title: "New conversation",
    draft: "",
    unread: false,
    ...input,
  };
}

export function activeConversationTab(state: ConversationTabsState): ConversationTab | null {
  return state.tabs.find((t) => t.key === state.activeKey) ?? state.tabs[0] ?? null;
}

export function tabForSession(
  state: ConversationTabsState,
  sessionId: string,
): ConversationTab | null {
  return state.tabs.find((t) => t.sessionId === sessionId) ?? null;
}

/** Focus a tab and clear its ready dot. */
export function selectTabState(state: ConversationTabsState, key: string): ConversationTabsState {
  if (!state.tabs.some((t) => t.key === key)) return state;
  const tabs = state.tabs.map((t) => (t.key === key && t.unread ? { ...t, unread: false } : t));
  return { tabs, activeKey: key };
}

/**
 * Open a conversation from the list: focus its tab if already open, else add
 * one and make it active.
 */
export function openSessionTabState(
  state: ConversationTabsState,
  session: { sessionId: string; title?: string; cwd?: string; agent?: string },
): ConversationTabsState {
  const existing = tabForSession(state, session.sessionId);
  if (existing) return selectTabState(state, existing.key);
  const tab = newConversationTab({
    sessionId: session.sessionId,
    title: session.title ?? "",
    cwd: session.cwd,
    agent: session.agent,
  });
  return { tabs: [...state.tabs, tab], activeKey: tab.key };
}

/**
 * Close a tab view. The last tab stays (no close button is offered for it);
 * closing the active tab selects the neighbour to the right, else the left.
 */
export function closeTabState(state: ConversationTabsState, key: string): ConversationTabsState {
  if (state.tabs.length <= 1) return state;
  const index = state.tabs.findIndex((t) => t.key === key);
  if (index === -1) return state;
  const tabs = state.tabs.filter((t) => t.key !== key);
  if (state.activeKey !== key) return { tabs, activeKey: state.activeKey };
  const next = tabs[Math.min(index, tabs.length - 1)];
  return { tabs, activeKey: next.key };
}

/** Remove a tab even if it is the last one (used when its conversation is deleted). */
export function removeTabState(state: ConversationTabsState, key: string): ConversationTabsState {
  const index = state.tabs.findIndex((t) => t.key === key);
  if (index === -1) return state;
  const tabs = state.tabs.filter((t) => t.key !== key);
  if (state.activeKey !== key)
    return {
      tabs,
      activeKey: tabs.some((t) => t.key === state.activeKey) ? state.activeKey : null,
    };
  const next = tabs[Math.min(index, tabs.length - 1)] ?? null;
  return { tabs, activeKey: next?.key ?? null };
}

export function updateTabState(
  state: ConversationTabsState,
  key: string,
  patch: Partial<Omit<ConversationTab, "key">>,
): ConversationTabsState {
  let changed = false;
  const tabs = state.tabs.map((t) => {
    if (t.key !== key) return t;
    const next = { ...t, ...patch };
    if (
      next.sessionId === t.sessionId &&
      next.title === t.title &&
      next.cwd === t.cwd &&
      next.agent === t.agent &&
      next.draft === t.draft &&
      next.unread === t.unread
    )
      return t;
    changed = true;
    return next;
  });
  return changed ? { tabs, activeKey: state.activeKey } : state;
}

/** Keep titles/folders/agents of open tabs fresh from `session/list`. */
export function syncTabsWithSessions(
  state: ConversationTabsState,
  sessions: SessionSummary[] | null | undefined,
): ConversationTabsState {
  if (!sessions?.length) return state;
  let next = state;
  for (const s of sessions) {
    const tab = tabForSession(next, s.sessionId);
    if (!tab) continue;
    const patch: Partial<Omit<ConversationTab, "key">> = {};
    if (s.title && s.title !== tab.title) patch.title = s.title;
    if (s.cwd && s.cwd !== tab.cwd) patch.cwd = s.cwd;
    if (s.agent && s.agent !== tab.agent) patch.agent = s.agent;
    if (Object.keys(patch).length) next = updateTabState(next, tab.key, patch);
  }
  return next;
}

/** What the tab (and the conversation header) calls this conversation. */
export function tabTitle(
  tab: Pick<ConversationTab, "title">,
  fallbacks: Array<string | null | undefined> = [],
): string {
  const candidates = [tab.title, ...fallbacks];
  for (const c of candidates) {
    const text = c?.trim();
    if (text) return text;
  }
  return "New conversation";
}

/** Read the saved tabs for one computer, migrating the old single session. */
export function loadConversationTabs(
  nodeNpub: string | null | undefined,
  storage: Storage = localStorage,
): ConversationTabsState | null {
  try {
    const raw = storage.getItem(tabsStorageKey(nodeNpub));
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (
        parsed &&
        typeof parsed === "object" &&
        Array.isArray((parsed as { tabs?: unknown }).tabs)
      ) {
        const seen = new Set<string>();
        const tabs: ConversationTab[] = [];
        for (const item of (parsed as { tabs: unknown[] }).tabs) {
          if (!item || typeof item !== "object") continue;
          const t = item as Partial<ConversationTab>;
          if (typeof t.key !== "string" || !t.key || seen.has(t.key)) continue;
          seen.add(t.key);
          tabs.push({
            key: t.key,
            sessionId: typeof t.sessionId === "string" && t.sessionId ? t.sessionId : null,
            title: typeof t.title === "string" ? t.title : "",
            cwd: typeof t.cwd === "string" ? t.cwd : undefined,
            agent: typeof t.agent === "string" ? t.agent : undefined,
            draft: typeof t.draft === "string" ? t.draft : "",
            unread: t.unread === true,
          });
        }
        if (tabs.length) {
          const activeKey =
            typeof (parsed as { activeKey?: unknown }).activeKey === "string" &&
            tabs.some((t) => t.key === (parsed as { activeKey: string }).activeKey)
              ? (parsed as { activeKey: string }).activeKey
              : tabs[0].key;
          return { tabs, activeKey };
        }
      }
    }
  } catch {
    /* fall through to the legacy value */
  }

  // Migrate the one conversation remembered before tabs existed.
  try {
    const legacy = JSON.parse(storage.getItem(legacySessionKey(nodeNpub)) ?? "null") as {
      id?: unknown;
      cwd?: unknown;
      agent?: unknown;
    } | null;
    if (legacy && typeof legacy.id === "string" && legacy.id) {
      const tab = newConversationTab({
        key: `legacy:${legacy.id}`,
        sessionId: legacy.id,
        title: "",
        cwd: typeof legacy.cwd === "string" ? legacy.cwd : undefined,
        agent: typeof legacy.agent === "string" ? legacy.agent : undefined,
      });
      return { tabs: [tab], activeKey: tab.key };
    }
  } catch {
    /* no legacy value */
  }
  return null;
}

export function saveConversationTabs(
  nodeNpub: string | null | undefined,
  state: ConversationTabsState,
  storage: Storage = localStorage,
): void {
  try {
    storage.setItem(
      tabsStorageKey(nodeNpub),
      JSON.stringify({
        tabs: state.tabs.map((t) => ({
          key: t.key,
          sessionId: t.sessionId,
          title: t.title,
          cwd: t.cwd,
          agent: t.agent,
          draft: t.draft,
          unread: t.unread,
        })),
        activeKey: state.activeKey,
      }),
    );
    const active = activeConversationTab(state);
    if (active?.sessionId)
      storage.setItem(
        legacySessionKey(nodeNpub),
        JSON.stringify({ id: active.sessionId, cwd: active.cwd, agent: active.agent }),
      );
    else storage.removeItem(legacySessionKey(nodeNpub));
  } catch {
    /* storage full or unavailable: tabs work for this run only */
  }
}

export function clearConversationTabs(
  nodeNpub: string | null | undefined,
  storage: Storage = localStorage,
): void {
  try {
    storage.removeItem(tabsStorageKey(nodeNpub));
    storage.removeItem(legacySessionKey(nodeNpub));
  } catch {
    /* ignore */
  }
}
