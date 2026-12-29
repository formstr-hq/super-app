import { finalizeEvent, generateSecretKey, getPublicKey, nip44 } from "nostr-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { current, store } = vi.hoisted(() => {
  type State = Record<string, unknown>;
  const listeners = new Set<(s: State, before: State) => void>();
  let state: State = {};
  return {
    current: { signer: null as unknown },
    store: {
      getState: () => state,
      set(next: State) {
        const before = state;
        state = { ...state, ...next };
        for (const l of [...listeners]) l(state, before);
      },
      subscribe(l: (s: State, before: State) => void) {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    },
  };
});
vi.mock("@formstr/core", () => ({
  signerManager: { getSignerIfAvailable: () => current.signer },
}));
vi.mock("../stores/authStore", () => ({ useAuthStore: store }));

import { allowDrive, driveLogin } from "./driveLogin";

const secret = generateSecretKey();
const me = getPublicKey(secret);
const self = nip44.v2.utils.getConversationKey(secret, me);
const signer = {
  getPublicKey: async () => me,
  signEvent: vi.fn(async (t: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(t, secret)),
  nip44Decrypt: vi.fn(async (_: string, text: string) => nip44.v2.decrypt(text, self)),
};
const keyEvent = (d = `0:${me}`, kind = 34578, by = secret) =>
  finalizeEvent(
    { kind, created_at: 1, tags: [["d", d]], content: nip44.v2.encrypt("the key", self) },
    by,
  );
const HASH = "a".repeat(64);
let n = 0;
let s = "";

beforeEach(() => {
  s = `conversation-${++n}`;
  current.signer = signer;
  store.set({ pubkey: null });
  store.set({ pubkey: me, isLoggedIn: true, locked: false, authModalOpen: false });
  store.set({
    openAuthModal: (mode: string) => store.set({ authModalOpen: true, authModalMode: mode }),
  });
  signer.signEvent.mockClear();
  signer.nip44Decrypt.mockClear();
});

describe("lending this device's login for Drive", () => {
  it("only answers for a conversation allowed here", async () => {
    await expect(driveLogin("account", { sessionId: s })).rejects.toThrow("Not allowed here");
    allowDrive("another", true);
    await expect(driveLogin("key", { sessionId: s, event: keyEvent() })).rejects.toThrow();
    allowDrive(s, false);
    expect(await driveLogin("account", { sessionId: s })).toEqual({ pubkey: me });
    vi.useFakeTimers({ now: Date.now() + 20 * 60_000 });
    await expect(driveLogin("account", { sessionId: s })).rejects.toThrow("Not allowed here");
    vi.useRealTimers();
  });

  it("opens the Drive Key and nothing else", async () => {
    allowDrive(s, true);
    const ask = (event: unknown) => driveLogin("key", { sessionId: s, event });
    const good = keyEvent();
    for (const bad of [
      null,
      keyEvent("something else"),
      keyEvent(undefined, 4),
      keyEvent(undefined, 34578, generateSecretKey()),
      { ...good, content: nip44.v2.encrypt("a private message", self) },
      { ...keyEvent("something else"), tags: [["d", `0:${me}`]] },
    ])
      await expect(ask(bad)).rejects.toThrow(/isn't this account's Drive Key/);
    expect(signer.nip44Decrypt).not.toHaveBeenCalled();
    expect(await ask(good)).toEqual({ key: "the key" });
    await ask(good);
    expect(signer.nip44Decrypt).toHaveBeenCalledTimes(1);
    store.set({ locked: true });
    store.set({ locked: false });
    await ask(good);
    expect(signer.nip44Decrypt).toHaveBeenCalledTimes(2);
  });

  it("signs only for storing or fetching one file, soon", async () => {
    allowDrive(s, true);
    for (const bad of [
      { verb: "delete", hash: HASH },
      { verb: "upload", hash: "x" },
      { verb: "list" },
      { template: { kind: 1 } },
    ])
      await expect(driveLogin("authorize", { sessionId: s, ...bad })).rejects.toThrow();
    expect(signer.signEvent).not.toHaveBeenCalled();
    const { event } = (await driveLogin("authorize", {
      sessionId: s,
      verb: "upload",
      hash: HASH,
      kind: 1,
      content: "hi",
    })) as { event: ReturnType<typeof keyEvent> };
    expect(event).toMatchObject({ kind: 24242, pubkey: me, content: "Upload encrypted file" });
    expect(event.tags).toEqual([
      ["t", "upload"],
      ["expiration", String(event.created_at + 300)],
      ["x", HASH],
    ]);
  });

  it("asks you to sign in or unlock, and stops if you close that", async () => {
    current.signer = null;
    store.set({ locked: true });
    allowDrive(s, false);
    const closed = driveLogin("account", { sessionId: s });
    await vi.waitFor(() => expect(store.getState().authModalMode).toBe("unlock"));
    store.set({ authModalOpen: false });
    await expect(closed).rejects.toThrow("Sign-in was closed");

    store.set({ pubkey: null, isLoggedIn: false, locked: false });
    allowDrive(s, false);
    const waiting = driveLogin("account", { sessionId: s });
    await vi.waitFor(() => expect(store.getState().authModalMode).toBe("login"));
    current.signer = signer;
    store.set({ pubkey: me, isLoggedIn: true, authModalOpen: false });
    expect(await waiting).toEqual({ pubkey: me });
    // Signing in to answer keeps the yes for the rest of that request.
    expect(await driveLogin("account", { sessionId: s })).toEqual({ pubkey: me });
  });

  it("forgets what you allowed when you sign out or switch account", async () => {
    allowDrive(s, true);
    store.set({ pubkey: getPublicKey(generateSecretKey()) });
    store.set({ pubkey: me });
    await expect(driveLogin("account", { sessionId: s })).rejects.toThrow("Not allowed here");
  });
});
