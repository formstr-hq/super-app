/**
 * This device's login, used for an agent's Drive request that was allowed here.
 *
 * The computer has no key of the account's. After you say yes it asks this app
 * for three things, and only for the conversation you said yes in:
 * - which account it is (asking you to sign in or unlock, if needed);
 * - your Drive Key, from an event we check is exactly that;
 * - permission to store or fetch one encrypted file, which we write ourselves.
 * So neither an agent nor the computer can have anything else signed or decrypted.
 */
import { signerManager, type NostrSigner } from "@formstr/core";
import { verifyEvent, type Event } from "nostr-tools";

import { useAuthStore } from "../stores/authStore";

const DRIVE_KIND = 34578;
const BLOSSOM_AUTH_KIND = 24242;
const AUTH_SECONDS = 300;
/** "Allow once" is for one request, which is over well within this. */
const ONCE_MS = 15 * 60_000;

/** Conversations allowed on this device, and until when. Not kept when Karm restarts. */
const allowed = new Map<string, number>();
/** The Drive Key, so a signer app isn't asked each time. Only while this account is signed in. */
let opened: { account: string; eventId: string; key: string } | null = null;

useAuthStore.subscribe((s, before) => {
  if (opened && (s.locked || s.pubkey !== opened.account)) opened = null;
  // What you allowed was for the account you were using. (Signing in to answer is fine.)
  if (before.pubkey && s.pubkey !== before.pubkey) allowed.clear();
});

/** You answered yes to an agent's Drive question here. */
export function allowDrive(sessionId: string, always: boolean): void {
  const until = always ? Infinity : Date.now() + ONCE_MS;
  allowed.set(sessionId, Math.max(until, allowed.get(sessionId) ?? 0));
}

/** One recording is saved: the computer may not use this device's login any more. */
export function revokeDrive(sessionId: string): void {
  allowed.delete(sessionId);
}

/** Answer the computer's `_karm/drive/<what>`. */
export async function driveLogin(
  what: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  // The computer asks you again when it hears this ("not allowed here").
  if ((allowed.get(String(params.sessionId)) ?? 0) < Date.now())
    throw new Error("Not allowed here.");
  const signer = await signedIn();
  const account = await signer.getPublicKey();
  if (what === "account") return { pubkey: account };
  if (what === "key") return { key: await openDriveKey(signer, account, params.event) };
  if (what === "authorize")
    return { event: await authorize(signer, String(params.verb), String(params.hash)) };
  throw new Error("Unknown request.");
}

async function openDriveKey(signer: NostrSigner, account: string, raw: unknown): Promise<string> {
  const event = raw as Event;
  const isDriveKey =
    event?.kind === DRIVE_KIND &&
    event.pubkey === account &&
    Array.isArray(event.tags) &&
    event.tags.some((t) => t[0] === "d" && t[1] === `0:${account}`) &&
    // A plain copy: a "verified" mark on the object we were sent means nothing.
    verifyEvent(JSON.parse(JSON.stringify(event)) as Event);
  if (!isDriveKey) throw new Error("That isn't this account's Drive Key.");
  if (opened?.account === account && opened.eventId === event.id) return opened.key;
  if (!signer.nip44Decrypt) throw new Error("This way of signing in can't open Formstr Drive.");
  const key = await signer.nip44Decrypt(account, event.content);
  // Signed out or switched while the signer was thinking?
  if (useAuthStore.getState().pubkey !== account) throw new Error("The account changed.");
  opened = { account, eventId: event.id, key };
  return key;
}

function authorize(signer: NostrSigner, verb: string, hash: string): Promise<Event> {
  if ((verb !== "upload" && verb !== "get") || !/^[0-9a-f]{64}$/.test(hash))
    throw new Error("Karm doesn't sign that for agents.");
  const now = Math.floor(Date.now() / 1000);
  return signer.signEvent({
    kind: BLOSSOM_AUTH_KIND,
    created_at: now,
    content: verb === "upload" ? "Upload encrypted file" : "Download encrypted file",
    tags: [
      ["t", verb],
      ["expiration", String(now + AUTH_SECONDS)],
      ["x", hash],
    ],
  });
}

/** The account's signer. If there's none now, show sign-in (or unlock) and wait for it. */
function signedIn(): Promise<NostrSigner> {
  const now = signerManager.getSignerIfAvailable();
  if (now) return Promise.resolve(now);
  const { openAuthModal, pubkey } = useAuthStore.getState();
  return new Promise((resolve, reject) => {
    const stop = useAuthStore.subscribe((s) => {
      const signer = signerManager.getSignerIfAvailable();
      if (signer) {
        stop();
        resolve(signer);
      } else if (!s.authModalOpen) {
        stop();
        reject(new Error("Sign-in was closed, so Karm can't open the Drive."));
      }
    });
    openAuthModal(pubkey ? "unlock" : "login");
  });
}
