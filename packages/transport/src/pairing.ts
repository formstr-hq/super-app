/**
 * Pairing a device (phone, laptop) with a home node, so nobody ever copies an
 * npub.
 *
 * 1. The home node makes a one-time **pair link**: its npub, relays to reach it
 *    on, and a secret. The desktop shows it as a QR code.
 * 2. The device sends a **pair request** to the node over Nostr (encrypted to
 *    the node), carrying the secret and a device name.
 * 3. Both sides show the same **three pictures**, derived from the secret and
 *    both keys. The person confirms on the computer that they match; only then
 *    does the node allowlist the device and send back the result.
 *
 * The pictures stop someone who photographed the QR code from pairing their
 * own device: their key gives different pictures.
 */
import { nip44Decrypt, nip44Encrypt } from "@formstr/core";
import type { NostrSigner } from "@formstr/core";
import { nip19, type Event, type EventTemplate } from "nostr-tools";

import type { TransportRuntime } from "./types";

/** Ephemeral kind for pair requests and results (relays don't store it). */
export const PAIR_KIND = 20052;

export interface PairLink {
  /** Home node pubkey, hex. */
  pubkey: string;
  /** Relays the device should use to reach the node. */
  relays: string[];
  /** One-time secret. */
  secret: string;
}

const SCHEME = "karm://pair";

/** `karm://pair?n=<npub>&s=<secret>&r=<relay>&r=<relay>`: what the QR code holds. */
export function buildPairLink(link: PairLink): string {
  const q = new URLSearchParams();
  q.set("n", nip19.npubEncode(link.pubkey));
  q.set("s", link.secret);
  for (const r of link.relays) q.append("r", r);
  return `${SCHEME}?${q.toString()}`;
}

/** Parse a pair link (as scanned or pasted). Returns null if it isn't one. */
export function parsePairLink(text: string): PairLink | null {
  const t = text.trim();
  const i = t.indexOf("?");
  if (i < 0 || !/^(karm:\/\/pair|https?:\/\/[^/]+\/pair)/.test(t)) return null;
  const q = new URLSearchParams(t.slice(i + 1));
  const n = q.get("n");
  const s = q.get("s");
  const relays = q.getAll("r").filter((r) => /^wss?:\/\//.test(r));
  if (!n || !s || relays.length === 0) return null;
  try {
    const d = nip19.decode(n);
    if (d.type !== "npub") return null;
    return { pubkey: d.data as string, relays, secret: s };
  } catch {
    return null;
  }
}

/** A fresh one-time secret (16 random bytes, base64url). */
export function newPairSecret(): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return globalThis.btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 64 easy-to-name pictures. Order matters: both sides index into it. */
export const PAIR_PICTURES: ReadonlyArray<readonly [string, string]> = [
  ["🦊", "Fox"],
  ["🌵", "Cactus"],
  ["🚲", "Bike"],
  ["🐙", "Octopus"],
  ["🍋", "Lemon"],
  ["🎸", "Guitar"],
  ["🌙", "Moon"],
  ["⚓", "Anchor"],
  ["🐢", "Turtle"],
  ["🍄", "Mushroom"],
  ["🎈", "Balloon"],
  ["🔑", "Key"],
  ["🐝", "Bee"],
  ["🌻", "Sunflower"],
  ["🚀", "Rocket"],
  ["🧲", "Magnet"],
  ["🐧", "Penguin"],
  ["🍉", "Melon"],
  ["⛵", "Boat"],
  ["🎲", "Dice"],
  ["🦉", "Owl"],
  ["🌈", "Rainbow"],
  ["🍪", "Cookie"],
  ["🔔", "Bell"],
  ["🐳", "Whale"],
  ["🍒", "Cherry"],
  ["🏀", "Ball"],
  ["⌛", "Hourglass"],
  ["🦋", "Butterfly"],
  ["🌲", "Tree"],
  ["🍕", "Pizza"],
  ["🎩", "Hat"],
  ["🐘", "Elephant"],
  ["🔥", "Fire"],
  ["🍩", "Donut"],
  ["📚", "Books"],
  ["🦀", "Crab"],
  ["❄️", "Snowflake"],
  ["🥕", "Carrot"],
  ["🎯", "Target"],
  ["🐞", "Ladybug"],
  ["🌋", "Volcano"],
  ["🍍", "Pineapple"],
  ["🎁", "Gift"],
  ["🦒", "Giraffe"],
  ["⭐", "Star"],
  ["🥑", "Avocado"],
  ["🧭", "Compass"],
  ["🐸", "Frog"],
  ["☂️", "Umbrella"],
  ["🍓", "Strawberry"],
  ["🏆", "Trophy"],
  ["🦁", "Lion"],
  ["🌊", "Wave"],
  ["🍔", "Burger"],
  ["💡", "Bulb"],
  ["🐼", "Panda"],
  ["🌍", "Globe"],
  ["🥨", "Pretzel"],
  ["🎺", "Trumpet"],
  ["🦜", "Parrot"],
  ["🍇", "Grapes"],
  ["🔭", "Telescope"],
  ["🦔", "Hedgehog"],
];

/** The three pictures both screens show. Same inputs, same pictures. */
export async function pairPictures(
  secret: string,
  devicePubkey: string,
  nodePubkey: string,
): Promise<Array<{ emoji: string; name: string }>> {
  const data = new TextEncoder().encode(`karm-pair:${secret}:${devicePubkey}:${nodePubkey}`);
  const hash = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", data));
  // Three different pictures: on a repeat, step to the next unused one. Both
  // sides run the same steps, so they still agree.
  const picked: number[] = [];
  for (let i = 0; picked.length < 3; i++) {
    let n = hash[i] % PAIR_PICTURES.length;
    while (picked.includes(n)) n = (n + 1) % PAIR_PICTURES.length;
    picked.push(n);
  }
  return picked.map((n) => ({ emoji: PAIR_PICTURES[n][0], name: PAIR_PICTURES[n][1] }));
}

export interface PairRequest {
  type: "pair-request";
  secret: string;
  /** Shown on the computer, e.g. "Pixel 9". */
  name: string;
  platform?: string;
}

export interface PairResult {
  type: "pair-result";
  ok: boolean;
  /** The computer's name, shown on the device. */
  nodeName?: string;
  /** The computer's default work folder (absolute); agent sessions start there. */
  cwd?: string;
  /** Agents the computer exposes (Claude Code, opencode, …). */
  agents?: Array<{ id: string; name: string }>;
  reason?: string;
}

/**
 * A device that is signed in as an account the computer already trusts asks to
 * connect without a QR code: the account signs a short-lived grant bound to
 * this device's transport key and the node, and the node allows the device.
 */
export interface DeviceAccessRequest {
  type: "access-request";
  /** Shown on the computer, e.g. "Pixel 9". */
  name: string;
  platform?: string;
  /** Kind 27235, signed by the owner account. */
  grant: Event;
}

export interface DeviceAccessResult {
  type: "access-result";
  ok: boolean;
  nodeName?: string;
  cwd?: string;
  agents?: Array<{ id: string; name: string }>;
  reason?: string;
}

export type PairMessage = PairRequest | PairResult | DeviceAccessRequest | DeviceAccessResult;

const MESSAGE_TYPES = new Set(["pair-request", "pair-result", "access-request", "access-result"]);

const nowSec = () => Math.floor(Date.now() / 1000);

async function sealed(signer: NostrSigner, peer: string, body: PairMessage): Promise<Event> {
  const template: EventTemplate = {
    kind: PAIR_KIND,
    created_at: nowSec(),
    tags: [["p", peer]],
    content: await nip44Encrypt(signer, peer, JSON.stringify(body)),
  };
  return signer.signEvent(template);
}

/** Decrypt a pair event addressed to us. Returns null if it isn't a valid one. */
export async function openPairEvent<T extends PairRequest | PairResult>(
  signer: NostrSigner,
  event: Event,
  type: T["type"],
): Promise<T | null> {
  try {
    const body = JSON.parse(await nip44Decrypt(signer, event.pubkey, event.content)) as T;
    return body?.type === type ? body : null;
  } catch {
    return null;
  }
}

/** Decrypt any pairing or device-access message addressed to us. */
export async function openPairMessage(
  signer: NostrSigner,
  event: Event,
): Promise<PairMessage | null> {
  try {
    const body = JSON.parse(await nip44Decrypt(signer, event.pubkey, event.content)) as PairMessage;
    return body && MESSAGE_TYPES.has(body.type) ? body : null;
  } catch {
    return null;
  }
}

/** Node side: send the result of a pair request back to the device. */
export async function sendPairResult(
  opts: { runtime: TransportRuntime; signer: NostrSigner; relays: string[] },
  devicePubkey: string,
  result: Omit<PairResult, "type">,
): Promise<void> {
  const event = await sealed(opts.signer, devicePubkey, { type: "pair-result", ...result });
  await opts.runtime.publish(opts.relays, event);
}

/** Node side: answer a device's access request. */
export async function sendDeviceAccessResult(
  opts: { runtime: TransportRuntime; signer: NostrSigner; relays: string[] },
  devicePubkey: string,
  result: Omit<DeviceAccessResult, "type">,
): Promise<void> {
  const event = await sealed(opts.signer, devicePubkey, { type: "access-result", ...result });
  await opts.runtime.publish(opts.relays, event);
}

/**
 * Device side: ask the node in `link` to allow this device because an account
 * it trusts signed `grant`. Resends every few seconds until answered (relays
 * may drop ephemeral events). No QR code and no one at the computer needed.
 */
export async function requestDeviceAccess(opts: {
  runtime: TransportRuntime;
  signer: NostrSigner;
  link: { pubkey: string; relays: string[] };
  grant: Event;
  name: string;
  platform?: string;
  timeoutMs?: number;
}): Promise<DeviceAccessResult> {
  const { runtime, signer, link } = opts;
  const me = await signer.getPublicKey();
  const request = () =>
    sealed(signer, link.pubkey, {
      type: "access-request",
      name: opts.name,
      platform: opts.platform,
      grant: opts.grant,
    });
  return new Promise<DeviceAccessResult>((resolve) => {
    let done = false;
    const finish = (r: DeviceAccessResult) => {
      if (done) return;
      done = true;
      clearInterval(resend);
      clearTimeout(timer);
      handle.unsub();
      resolve(r);
    };
    const handle = runtime.subscribe(
      link.relays,
      [{ kinds: [PAIR_KIND], authors: [link.pubkey], "#p": [me] }],
      {
        onEvent: (event) => {
          void openPairMessage(signer, event).then((r) => r?.type === "access-result" && finish(r));
        },
      },
    );
    const send = () =>
      void request()
        .then((event) => runtime.publish(link.relays, event))
        .catch(() => {});
    send();
    const resend = setInterval(send, 4000);
    const timer = setTimeout(
      () => finish({ type: "access-result", ok: false, reason: "timeout" }),
      opts.timeoutMs ?? 10_000,
    );
  });
}

/**
 * Device side: ask the node in `link` to pair with this device, and wait for
 * the person to confirm on the computer. Resend the request every few seconds
 * until answered (relays may drop ephemeral events). `onWaiting` gets the
 * three pictures to show while waiting.
 */
export async function requestPairing(opts: {
  runtime: TransportRuntime;
  signer: NostrSigner;
  link: PairLink;
  name: string;
  platform?: string;
  onWaiting?: (pictures: Array<{ emoji: string; name: string }>) => void;
  /** Give up after this long. Default 3 minutes. */
  timeoutMs?: number;
}): Promise<PairResult> {
  const { runtime, signer, link } = opts;
  const me = await signer.getPublicKey();
  opts.onWaiting?.(await pairPictures(link.secret, me, link.pubkey));
  // A new event each time: relays and the computer drop one they've seen
  // before, so resending the same one could never bring back a lost answer.
  const request = () =>
    sealed(signer, link.pubkey, {
      type: "pair-request",
      secret: link.secret,
      name: opts.name,
      platform: opts.platform,
    });

  return new Promise<PairResult>((resolve) => {
    let done = false;
    const finish = (r: PairResult) => {
      if (done) return;
      done = true;
      clearInterval(resend);
      clearTimeout(timer);
      handle.unsub();
      resolve(r);
    };
    const handle = runtime.subscribe(
      link.relays,
      // No `since`: the computer's clock may be behind this device's.
      [{ kinds: [PAIR_KIND], authors: [link.pubkey], "#p": [me] }],
      {
        onEvent: (event) => {
          void openPairEvent<PairResult>(signer, event, "pair-result").then((r) => r && finish(r));
        },
      },
    );
    const send = () =>
      void request()
        .then((event) => runtime.publish(link.relays, event))
        .catch(() => {});
    send();
    const resend = setInterval(send, 4000);
    const timer = setTimeout(
      () => finish({ type: "pair-result", ok: false, reason: "timeout" }),
      opts.timeoutMs ?? 180_000,
    );
  });
}
