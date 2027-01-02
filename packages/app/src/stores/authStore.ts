import { fetchProfile, type NostrProfile } from "@formstr/agent/services/profile";
import type { NostrSigner, SignerMethod } from "@formstr/core";
import { nostrRuntime, relayManager, signerManager, signerPool } from "@formstr/core";
import { type AndroidSignerAppInfo, type StoredAccount } from "@formstr/signer";
import { create } from "zustand";

import { appSigner } from "../auth/appSigner";
import {
  clearLegacySession,
  legacyNeedsMigration,
  readLegacySession,
  type LegacySession,
} from "../auth/legacySession";
import { mapMethod } from "../auth/methodMap";
import { lockKey, unlockKey } from "../auth/recoveryKey";
import {
  resetSignerApprovals,
  trackSignerApproval,
  trackSignerApprovals,
} from "../auth/signerApproval";
import { toNostrSigner } from "../auth/toNostrSigner";
import { notifySignedOut } from "../karm/signOut";
import { retargetLiveSync } from "../lib/live/controller";
import { isLocalRelayEnabled } from "../lib/localRelay/install";
import { purgeAccountCache } from "../lib/localRelay/purge";
import { startLocalRelaySession, type LocalRelaySession } from "../lib/localRelay/session";
import { rememberProfile } from "../lib/profileCache";

export interface AccountView {
  pubkey: string;
  npub: string;
  method: SignerMethod;
  locked: boolean;
}

/** What the app's sign-in dialogs can show (`AuthDialogs`). */
export type AuthModalMode = "login" | "unlock" | "recovery" | "signout";

interface AuthStore {
  accounts: AccountView[];
  pubkey: string | null;
  method: SignerMethod | null;
  isLoggedIn: boolean;
  locked: boolean;
  isLoading: boolean;
  legacyMigration: LegacySession | null;
  authModalOpen: boolean;
  authModalMode: AuthModalMode;
  /** Kind-0 profile of the active account (best-effort; null when logged out). */
  profile: NostrProfile | null;

  init(): Promise<void>;
  loginWithExtension(): Promise<void>;
  /** Start using a new recovery key (`newRecoveryKey`). Only call it once the person has saved it. */
  createAccount(recoveryKey: string, password: string, name?: string): Promise<void>;
  /** Sign in with a recovery key. The password protects the copy kept on this device. */
  importKey(input: string, password: string): Promise<void>;
  /** The active account's recovery key, if this device keeps it. */
  readRecoveryKey(password: string): string;
  loginWithBunkerUri(uri: string): Promise<void>;
  loginWithNostrConnect(opts: { relays: string[]; onUri: (uri: string) => void }): Promise<void>;
  /** Browser-only NIP-55: pair with an installed Android signer app. */
  loginWithNip55Web(): Promise<void>;
  /** Native Android only: installed NIP-55 signer apps (Amber, …). */
  listAndroidSignerApps(): Promise<AndroidSignerAppInfo[]>;
  /** Native Android only: sign in through an installed NIP-55 signer app. */
  loginWithAndroidSigner(packageName?: string): Promise<void>;
  switchAccount(pubkey: string): Promise<void>;
  unlock(pubkey: string, passphrase: string): Promise<void>;
  logout(pubkey?: string): Promise<void>;
  completeLegacyMigration(passphrase: string): Promise<void>;
  dismissLegacyMigration(): void;
  openAuthModal(mode: AuthModalMode): void;
  closeAuthModal(): void;
  /** Re-read the active account's kind-0. Best-effort; leaves the old one on failure. */
  refreshProfile(): Promise<void>;
}

// Resolvers for blocking signerManager.getSigner() calls waiting on an unlock.
let pendingResolvers: Array<(signer: NostrSigner) => void> = [];

export const useAuthStore = create<AuthStore>((set, get) => {
  let profileLoadedFor: string | null = null;
  /** Last active account, so signing out can disconnect the home-node device. */
  let lastActive: string | null = null;
  /** The local relay session, and whose account it caches for. */
  let session: LocalRelaySession | null = null;
  let sessionFor: string | null = null;

  /**
   * Point the app's network runtime at `pubkey`'s local relay.
   *
   * One session per account, because each has its own cache database: switching
   * accounts tears the worker down and spawns another rather than sharing one.
   * Signing out closes it, which restores the SimplePool runtime.
   */
  function retargetSession(pubkey: string | null): void {
    if (pubkey === sessionFor) return;
    const previous = sessionFor;
    session?.close();
    session = null;
    sessionFor = null;
    // Signing out clears that account's cache; switching accounts does not, so
    // the one being left keeps its warm store for the next switch back.
    if (!pubkey && previous) purgeAccountCache(previous);
    if (!pubkey || !isLocalRelayEnabled()) return;
    session = startLocalRelaySession(pubkey);
    sessionFor = pubkey;
  }

  /** Push appSigner's current account/signer state into the store + signerManager. */
  function sync(): void {
    // Requests left on the previous signer must not keep the app-wide notice up.
    resetSignerApprovals();
    const active = appSigner.getActiveAccount();
    const activeSigner = appSigner.getActiveSigner();
    const wasActive = lastActive;
    lastActive = active?.pubkey ?? null;
    const accounts: AccountView[] = appSigner.listAccounts().map((a: StoredAccount) => ({
      pubkey: a.pubkey,
      npub: a.npub,
      method: mapMethod(a.method),
      locked: !(active && a.pubkey === active.pubkey && activeSigner !== null),
    }));

    if (active) {
      // A locked account must not run background signing work: no local relay
      // session, no live sync. Both stay off until the signer is actually
      // unlocked, so Karm's conversations and projects open without a prompt.
      if (activeSigner) {
        retargetSession(active.pubkey);
        // Outside retargetSession, and outside its kill switch: live sync rides on
        // the runtime contract, which both network backends implement.
        retargetLiveSync(active.pubkey);
      } else {
        // Close without purging: the account's cache should still be warm when
        // it is unlocked again. Purging is only for signing out.
        session?.close();
        session = null;
        sessionFor = null;
        retargetLiveSync(null);
      }
      const method = mapMethod(active.method);
      if (activeSigner) {
        const adapted = trackSignerApprovals(toNostrSigner(activeSigner), method);
        signerManager.setActiveSigner(adapted, method, active.pubkey);
        const waiters = pendingResolvers;
        pendingResolvers = [];
        waiters.forEach((r) => r(adapted));
      } else {
        // Locked: show the account, but signing routes to the unlock modal.
        signerManager.setActiveSigner(null, method, active.pubkey);
      }
      set({
        accounts,
        pubkey: active.pubkey,
        method,
        isLoggedIn: true,
        locked: activeSigner === null,
        authModalOpen: activeSigner === null ? get().authModalOpen : false,
      });
      if (active.pubkey !== profileLoadedFor) {
        profileLoadedFor = active.pubkey;
        // Another account's name mustn't stay on screen.
        set({ profile: null });
        void fetchProfile(active.pubkey)
          .then((profile) => {
            // A new account's name may not be on the relays yet; keep what we have.
            if (profile && get().pubkey === active.pubkey) set({ profile });
          })
          .catch(() => {});
      }
    } else {
      retargetSession(null);
      retargetLiveSync(null);
      signerManager.logout();
      profileLoadedFor = null;
      set({
        accounts,
        pubkey: null,
        method: null,
        isLoggedIn: false,
        locked: false,
        profile: null,
      });
      if (wasActive) notifySignedOut();
    }
  }

  return {
    accounts: [],
    pubkey: null,
    method: null,
    isLoggedIn: false,
    locked: false,
    isLoading: false,
    legacyMigration: null,
    authModalOpen: false,
    authModalMode: "login",
    profile: null,

    async init() {
      appSigner.onChange(() => sync());
      // Blocking write/read paths call signerManager.getSigner(); when locked,
      // open the unlock/login modal and resolve once a signer becomes available.
      signerManager.registerLoginModal(
        () =>
          new Promise<NostrSigner>((resolve) => {
            const existing = signerManager.getSignerIfAvailable();
            if (existing) {
              resolve(existing);
              return;
            }
            pendingResolvers.push(resolve);
            set({ authModalOpen: true, authModalMode: get().pubkey ? "unlock" : "login" });
          }),
      );

      const legacy = readLegacySession();
      if (legacyNeedsMigration(legacy)) {
        // Surface a one-time prompt; completeLegacyMigration() finishes it. The
        // secret is captured in state here, before sync()/logout wipes localStorage.
        set({ legacyMigration: legacy });
      } else if (legacy) {
        // nip07 / nothing to encrypt — drop the old keys; user re-logs in.
        clearLegacySession();
      }

      sync();
      // Background auto-unlock for methods that don't need a passphrase.
      // Every one of these is silent: Karm's screens never prompt on load, and
      // the first operation that actually signs is what asks the user (or
      // their signer app / extension).
      const active = appSigner.getActiveAccount();
      if (active && !appSigner.getActiveSigner()) {
        try {
          if (active.method === "nip46" && active.nip46) {
            // Rebuild the BunkerSigner from persisted state via the shared relay
            // pool. Never replay nip46.uri through loginWithBunkerUri — a QR
            // (nostrconnect://) login stores a non-bunker URI, and the connect
            // request would prompt for approval again.
            await appSigner.unlock({ pool: signerPool });
          } else if (
            active.method === "extension" ||
            active.method === "android" ||
            active.method === "nip55-web"
          ) {
            // Cached-pubkey resume; no extension prompt or signer app opened
            // until the first sign/encrypt call.
            await appSigner.unlock();
          }
        } catch {
          // Stay locked; the user can unlock manually.
        }
      }
    },

    async loginWithExtension() {
      await trackSignerApproval("extension", () => appSigner.loginWithExtension());
    },

    async createAccount(recoveryKey: string, password: string, name = "") {
      await appSigner.loginWithNcryptsec(lockKey(recoveryKey, password), password);
      const pubkey = get().pubkey;
      const signer = appSigner.getActiveSigner();
      if (!name.trim() || !pubkey || !signer) return;
      const event = {
        kind: 0,
        created_at: Math.floor(Date.now() / 1000),
        tags: [],
        content: JSON.stringify({ name: name.trim(), display_name: name.trim() }),
      };
      const profile = {
        pubkey,
        name: name.trim(),
        displayName: name.trim(),
        createdAt: event.created_at,
      };
      rememberProfile(profile);
      set({ profile });
      // The account works without it, so signing up doesn't wait for the relays.
      void signer
        .signEvent(event)
        .then((signed) => nostrRuntime.publish(relayManager.getAllRelays(), signed))
        .catch(() => {});
    },

    async importKey(input: string, password: string) {
      const locked = lockKey(input, password);
      try {
        await appSigner.loginWithNcryptsec(locked, password);
      } catch {
        throw new Error("That password doesn’t open this key, or part of the key is missing.");
      }
    },

    readRecoveryKey(password: string) {
      const locked = appSigner.getActiveAccount()?.ncryptsec;
      if (!locked) throw new Error("This account’s key isn’t kept in Karm.");
      return unlockKey(locked, password);
    },

    async loginWithBunkerUri(uri: string) {
      await trackSignerApproval("remote", () =>
        appSigner.loginWithBunkerUri(uri, { pool: signerPool }),
      );
    },

    async loginWithNostrConnect(opts) {
      await appSigner.loginWithNostrConnect({
        relays: opts.relays,
        onUri: opts.onUri,
        pool: signerPool,
      });
    },

    async loginWithNip55Web() {
      await trackSignerApproval("signer-app", () => appSigner.loginWithNip55Web());
    },

    async listAndroidSignerApps() {
      return appSigner.listAndroidSignerApps();
    },

    async loginWithAndroidSigner(packageName?: string) {
      await trackSignerApproval("signer-app", () =>
        appSigner.loginWithAndroidSigner({ packageName }),
      );
    },

    async switchAccount(pubkey: string) {
      await appSigner.switchAccount(pubkey);
    },

    async unlock(pubkey: string, passphrase: string) {
      const account = appSigner.listAccounts().find((a) => a.pubkey === pubkey);
      if (!account) throw new Error("Account not found");
      if (appSigner.getActiveAccount()?.pubkey !== pubkey) {
        await appSigner.switchAccount(pubkey);
      }
      if (account.method === "ncryptsec" && account.ncryptsec) {
        try {
          await appSigner.loginWithNcryptsec(account.ncryptsec, passphrase);
        } catch {
          throw new Error("Wrong password.");
        }
      } else if (account.method === "extension") {
        // Silent wrapper; the extension itself prompts only when an operation
        // actually needs a signature.
        await appSigner.unlock();
      } else if (account.method === "nip46" && account.nip46) {
        // Silent resume via the shared relay pool — see init()'s auto-unlock note.
        await appSigner.unlock({ pool: signerPool });
      } else if (account.method === "nip55-web" || account.method === "android") {
        // Cached-pubkey resume; no signer app is opened here.
        await appSigner.unlock();
      }
    },

    async logout(pubkey?: string) {
      await appSigner.logout(pubkey);
    },

    async completeLegacyMigration(passphrase: string) {
      const legacy = get().legacyMigration;
      if (!legacy?.secretHex) return;
      const ncryptsec = lockKey(legacy.secretHex, passphrase);
      await appSigner.loginWithNcryptsec(ncryptsec, passphrase);
      clearLegacySession();
      set({ legacyMigration: null });
    },

    dismissLegacyMigration() {
      clearLegacySession();
      set({ legacyMigration: null });
    },

    openAuthModal(mode) {
      set({ authModalOpen: true, authModalMode: mode });
    },

    closeAuthModal() {
      set({ authModalOpen: false });
    },

    async refreshProfile() {
      const pubkey = get().pubkey;
      if (!pubkey) return;
      try {
        const profile = await fetchProfile(pubkey);
        // The account can change while the read is in flight; writing then would
        // show one account's name over another's session.
        if (get().pubkey === pubkey) set({ profile });
      } catch {
        // Best-effort. Keeping the profile already on screen beats blanking it.
      }
    },
  };
});
