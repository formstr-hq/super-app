/**
 * One Formstr Meet room, spoken exactly as the standalone app does
 * (formstr-hq/nostr-meet, MIT), so people with and without Karm meet in the same call.
 *
 * The link's secret gives the room's id and its key. Everyone has a throwaway
 * Nostr key and sends encrypted, unstored events; sound and picture then go
 * directly between the people in the call (WebRTC, everyone to everyone).
 */
import { finalizeEvent, generateSecretKey, getPublicKey, type Event } from "nostr-tools";
import { SimplePool } from "nostr-tools/pool";

import { keepListening } from "../keepListening";

const EVENT_KIND = 25050;
/** The standalone app's. Both have to use the same ones to find each other. */
const RELAYS = ["wss://relay.damus.io", "wss://nos.lol", "wss://relay.primal.net"];
const ICE: RTCConfiguration = {
  iceServers: [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }],
};
const HELLO_MS = 4_000;
const OFFER_RETRY_MS = 8_000;
/** Silent and not connected. */
const QUIET_MS = 12_000;
/** Silent, even if the connection still looks alive. */
const GONE_MS = 30_000;

const MEET_URL = (
  (import.meta.env.VITE_MEET_URL as string | undefined) ?? "https://nostr-meet.vercel.app"
).replace(/\/+$/, "");

export const newSecret = () => crypto.randomUUID().replaceAll("-", "");
/** Opens in any browser, with or without Karm. */
export const meetLink = (secret: string) => `${MEET_URL}/#${secret}`;
/** The room in a text that has a Meet link. */
export function linkedSecret(text: string): string | null {
  const at = text.indexOf(`${MEET_URL}/`);
  const [, secret] =
    (at >= 0 && /^[^\s#]*#([\w-]{10,128})/.exec(text.slice(at + MEET_URL.length))) || [];
  return secret ?? null;
}
/** What Call writes in a chat. Only this rings: other messages may have a link too. */
export const callText = (secret: string) => `Join my call: ${meetLink(secret)}`;
export function calledSecret(text: string): string | null {
  const secret = linkedSecret(text);
  return secret && text === callText(secret) ? secret : null;
}
/** A Meet link's room, or the text is just the code after its #. Any long word could be one. */
export function secretIn(text: string): string | null {
  return linkedSecret(text) ?? (/^[\w-]{10,128}$/.test(text.trim()) ? text.trim() : null);
}

export interface PersonState {
  name: string;
  mic: boolean;
  cam: boolean;
  hand: boolean;
  screen: boolean;
}

export interface Peer {
  id: string;
  state: PersonState;
  stream: MediaStream;
  connected: boolean;
}

type Message = { to?: string } & (
  | { type: "hello"; state: PersonState; client?: string }
  | { type: "offer" | "answer"; sdp: string }
  | { type: "chat"; text: string }
  | { type: "bye" }
);

/** How a room's events travel. */
export interface Wire {
  publish(event: Event): void;
  /** For a page that is closing: nothing may be waited for. */
  publishNow(event: Event): void;
  subscribe(roomId: string, onEvent: (event: Event) => void): void;
  close(): void;
}

export function relayWire(): Wire {
  const pool = new SimplePool({ enablePing: true });
  let stop = () => {};
  return {
    publish: (event) => pool.publish(RELAYS, event).forEach((p) => void p.catch(() => {})),
    publishNow: (event) => {
      const { relays } = pool as unknown as { relays: Map<string, { ws?: WebSocket }> };
      for (const { ws } of relays.values())
        if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(["EVENT", event]));
    },
    subscribe: (roomId, onEvent) => {
      // Each relay passes on the same event; answering an offer twice would break the call.
      const seen = new Set<string>();
      stop = keepListening(pool, RELAYS, {
        filter: () => ({ kinds: [EVENT_KIND], "#t": [roomId] }),
        onEvent: (event) => {
          if (seen.has(event.id)) return;
          seen.add(event.id);
          onEvent(event);
        },
      });
    },
    close: () => {
      stop();
      pool.destroy();
    },
  };
}

const enc = new TextEncoder();
const sha = (text: string) => crypto.subtle.digest("SHA-256", enc.encode(text));

async function roomKeys(secret: string) {
  const id = [...new Uint8Array(await sha(`room:${secret}`))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
  const key = await crypto.subtle.importKey("raw", await sha(`key:${secret}`), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
  return { id, key };
}

interface Connection extends Peer {
  pc: RTCPeerConnection | null;
  seen: number;
  offeredAt: number;
  client?: string;
}

export interface RoomHost {
  /** What this person sends right now. */
  track(kind: "audio" | "video"): MediaStreamTrack | null;
  state(): PersonState;
  onPeers(peers: Peer[]): void;
  onChat(name: string, text: string): void;
}

/** Others in the call wrote this, so nothing in it is taken as it comes. */
const personState = (raw: unknown): PersonState => {
  const s = (raw ?? {}) as Partial<Record<keyof PersonState, unknown>>;
  const name = typeof s.name === "string" ? s.name.trim().slice(0, 60) : "";
  return {
    ...{ name: name || "Guest", mic: s.mic === true, cam: s.cam === true },
    ...{ hand: s.hand === true, screen: s.screen === true },
  };
};

export class MeetRoom {
  private readonly secretKey = generateSecretKey();
  readonly me = getPublicKey(this.secretKey);
  private readonly peers = new Map<string, Connection>();
  private readonly gone = new Set<string>();
  private timer?: ReturnType<typeof setInterval>;
  private goodbye: Event | null = null;
  private closed = false;

  private constructor(
    private readonly id: string,
    private readonly key: CryptoKey,
    private readonly client: string,
    private readonly host: RoomHost,
    private readonly wire: Wire,
  ) {}

  /** Join. `client` is this tab across reloads, so its old entry is replaced at once. */
  static async join(
    secret: string,
    client: string,
    host: RoomHost,
    wire = relayWire(),
  ): Promise<MeetRoom> {
    const { id, key } = await roomKeys(secret);
    const room = new MeetRoom(id, key, client, host, wire);
    wire.subscribe(id, (event) => void room.receive(event));
    room.goodbye = await room.seal({ type: "bye" });
    room.hello();
    room.timer = setInterval(() => room.tick(), HELLO_MS);
    return room;
  }

  /** Tell the others about a change of name, microphone, camera or hand. */
  hello(): void {
    this.send({ type: "hello", state: this.host.state(), client: this.client });
  }

  chat(text: string): void {
    this.send({ type: "chat", text });
  }

  replaceTrack(kind: "audio" | "video"): void {
    for (const { pc } of this.peers.values())
      void pc
        ?.getTransceivers()
        .find((t) => t.receiver.track.kind === kind)
        ?.sender.replaceTrack(this.host.track(kind))
        .catch(() => {});
  }

  /** `now` when the page is closing. */
  leave(now = false): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    if (this.goodbye) this.wire[now ? "publishNow" : "publish"](this.goodbye);
    for (const p of this.peers.values()) p.pc?.close();
    this.peers.clear();
    // Time for the goodbye to go out.
    setTimeout(() => this.wire.close(), 1_500);
  }

  private tick(): void {
    this.hello();
    // Relays refuse an unstored event that is too old, so there's always a fresh one.
    void this.seal({ type: "bye" }).then((e) => (this.goodbye = e));
    for (const p of [...this.peers.values()]) {
      const quiet = Date.now() - p.seen;
      if (quiet > GONE_MS || (quiet > QUIET_MS && !p.connected)) this.drop(p.id);
    }
  }

  private async seal(message: Message): Promise<Event> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        this.key,
        enc.encode(JSON.stringify(message)),
      ),
    );
    let content = "";
    for (const b of [...iv, ...data]) content += String.fromCharCode(b);
    return finalizeEvent(
      {
        kind: EVENT_KIND,
        created_at: Math.floor(Date.now() / 1000),
        tags: [["t", this.id]],
        content: btoa(content),
      },
      this.secretKey,
    );
  }

  private send(message: Message): void {
    void this.seal(message).then((event) => {
      if (!this.closed) this.wire.publish(event);
    });
  }

  private async open(event: Event): Promise<Message | null> {
    try {
      const raw = Uint8Array.from(atob(event.content), (c) => c.charCodeAt(0));
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: raw.slice(0, 12) },
        this.key,
        raw.slice(12),
      );
      return JSON.parse(new TextDecoder().decode(plain)) as Message;
    } catch {
      return null; // not from someone with the link
    }
  }

  private async receive(event: Event): Promise<void> {
    const from = event.pubkey;
    if (from === this.me) return;
    const message = await this.open(event);
    if (!message || this.closed || this.gone.has(from)) return;
    if (message.to && message.to !== this.me) return;
    if (message.type === "bye") {
      this.gone.add(from);
      return this.drop(from);
    }
    let peer = this.peers.get(from);
    if (!peer) {
      peer = {
        ...{ id: from, state: personState(null), stream: new MediaStream(), connected: false },
        ...{ pc: null, seen: 0, offeredAt: 0 },
      };
      this.peers.set(from, peer);
      this.hello();
    }
    peer.seen = Date.now();
    if (message.type === "hello") {
      peer.state = personState(message.state);
      peer.client = typeof message.client === "string" ? message.client : undefined;
      // The same tab, reloaded.
      for (const other of [...this.peers.values()])
        if (other !== peer && peer.client && other.client === peer.client) {
          this.gone.add(other.id);
          this.drop(other.id);
        }
      this.changed();
      await this.maybeOffer(peer).catch(() => this.reset(peer));
    } else if (message.type === "offer") {
      await this.answer(peer, String(message.sdp)).catch(() => this.reset(peer));
    } else if (message.type === "answer") {
      if (peer.pc?.signalingState === "have-local-offer")
        await peer.pc
          .setRemoteDescription({ type: "answer", sdp: String(message.sdp) })
          .catch(() => {});
    } else if (message.type === "chat" && typeof message.text === "string") {
      this.host.onChat(peer.state.name, message.text.slice(0, 4_000));
    }
  }

  private changed(): void {
    if (this.closed) return;
    this.host.onPeers(
      [...this.peers.values()].map(({ id, state, stream, connected }) => ({
        ...{ id, state, stream, connected },
      })),
    );
  }

  private drop(id: string): void {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    peer.pc?.close();
    this.changed();
  }

  /** Start over with this one: the next hello makes a new offer. */
  private reset(peer: Connection): void {
    peer.pc?.close();
    peer.pc = null;
    peer.connected = false;
    this.changed();
  }

  private connect(peer: Connection): RTCPeerConnection {
    peer.pc?.close();
    peer.connected = false;
    const pc = new RTCPeerConnection(ICE);
    const stream = new MediaStream();
    peer.pc = pc;
    peer.stream = stream;
    pc.ontrack = (e) => {
      stream.addTrack(e.track);
      this.changed();
    };
    pc.onconnectionstatechange = () => {
      if (peer.pc !== pc) return;
      if (pc.connectionState === "failed") return this.reset(peer);
      peer.connected = pc.connectionState === "connected";
      this.changed();
    };
    return pc;
  }

  /** Of each two people, the one with the smaller key makes the offer. */
  private async maybeOffer(peer: Connection): Promise<void> {
    const stale =
      peer.pc?.signalingState === "have-local-offer" &&
      Date.now() - peer.offeredAt > OFFER_RETRY_MS;
    if (this.me > peer.id || (peer.pc && !stale)) return;
    const pc = this.connect(peer);
    peer.offeredAt = Date.now();
    for (const kind of ["audio", "video"] as const)
      await pc.addTransceiver(kind).sender.replaceTrack(this.host.track(kind));
    await pc.setLocalDescription();
    await this.sendLocal(peer, pc, "offer");
  }

  private async answer(peer: Connection, sdp: string): Promise<void> {
    const pc = this.connect(peer);
    await pc.setRemoteDescription({ type: "offer", sdp });
    for (const t of pc.getTransceivers()) {
      t.direction = "sendrecv";
      await t.sender.replaceTrack(this.host.track(t.receiver.track.kind as "audio" | "video"));
    }
    await pc.setLocalDescription();
    await this.sendLocal(peer, pc, "answer");
  }

  /** Addresses travel inside the offer or answer, which keeps relay traffic low. */
  private async sendLocal(
    peer: Connection,
    pc: RTCPeerConnection,
    type: "offer" | "answer",
  ): Promise<void> {
    await new Promise<void>((done) => {
      if (pc.iceGatheringState === "complete") return done();
      pc.addEventListener("icegatheringstatechange", () => {
        if (pc.iceGatheringState === "complete") done();
      });
      setTimeout(done, 2_500);
    });
    if (peer.pc === pc && pc.localDescription)
      this.send({ type, to: peer.id, sdp: pc.localDescription.sdp });
  }
}
