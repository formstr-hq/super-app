import type { Event } from "nostr-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MeetRoom,
  calledSecret,
  callText,
  meetLink,
  newSecret,
  linkedSecret,
  secretIn,
  type Peer,
  type Wire,
} from "./room";

/** Relays everyone is connected to. */
class Net {
  subs = new Set<{ room: string; onEvent: (e: Event) => void }>();
  sent: Event[] = [];
  wire(): Wire {
    const mine = new Set<{ room: string; onEvent: (e: Event) => void }>();
    const publish = (event: Event) => {
      this.sent.push(event);
      for (const s of this.subs)
        if (event.tags.some((t) => t[0] === "t" && t[1] === s.room)) s.onEvent(event);
    };
    return {
      ...{ publish, publishNow: publish },
      subscribe: (room, onEvent) => {
        const sub = { room, onEvent };
        mine.add(sub);
        this.subs.add(sub);
      },
      close: () => mine.forEach((s) => this.subs.delete(s)),
    };
  }
}

class FakeStream {
  addTrack() {}
}
let offers = 0;
class FakePc {
  signalingState = "stable";
  connectionState = "new";
  iceGatheringState = "complete";
  localDescription: { type: string; sdp: string } | null = null;
  onconnectionstatechange?: () => void;
  transceivers: object[] = [];
  remote = false;
  addTransceiver(kind: string) {
    const t = { receiver: { track: { kind } }, sender: { replaceTrack: async () => {} } };
    this.transceivers.push(t);
    return t;
  }
  getTransceivers = () => this.transceivers;
  async setLocalDescription() {
    if (!this.remote) offers++;
    this.localDescription = { type: "x", sdp: "sdp" };
    this.signalingState = this.remote ? "stable" : "have-local-offer";
    if (this.remote) this.connected();
  }
  async setRemoteDescription({ type }: { type: string }) {
    this.remote = type === "offer";
    if (type === "answer") {
      this.signalingState = "stable";
      this.connected();
    }
  }
  connected() {
    this.connectionState = "connected";
    this.onconnectionstatechange?.();
  }
  close() {}
}

function person(name: string) {
  const seen = { peers: [] as Peer[], chat: [] as string[] };
  const host = {
    track: () => null,
    state: () => ({ name, mic: true, cam: false, hand: false, screen: false }),
    onPeers: (peers: Peer[]) => void (seen.peers = peers),
    onChat: (from: string, text: string) => void seen.chat.push(`${from}: ${text}`),
  };
  return { seen, host };
}

const names = (p: ReturnType<typeof person>) => p.seen.peers.map((x) => x.state.name).sort();

describe("a meeting", () => {
  const rooms: MeetRoom[] = [];
  const join = async (net: Net, secret: string, p: ReturnType<typeof person>, tab = p + "") => {
    const room = await MeetRoom.join(secret, tab, p.host, net.wire());
    rooms.push(room);
    return room;
  };
  beforeEach(() => {
    offers = 0;
    vi.stubGlobal("RTCPeerConnection", FakePc);
    vi.stubGlobal("MediaStream", FakeStream);
  });
  afterEach(() => {
    rooms.splice(0).forEach((r) => r.leave());
    vi.unstubAllGlobals();
  });

  it("connects three people, each pair with one offer", async () => {
    const net = new Net();
    const [a, b, c] = [person("Ann"), person("Bob"), person("Cat")];
    await join(net, "secret-of-room", a, "1");
    await join(net, "secret-of-room", b, "2");
    await join(net, "secret-of-room", c, "3");
    await vi.waitFor(() => {
      expect(names(a)).toEqual(["Bob", "Cat"]);
      expect(names(c)).toEqual(["Ann", "Bob"]);
      for (const p of [a, b, c]) expect(p.seen.peers.every((x) => x.connected)).toBe(true);
    });
    expect(offers).toBe(3);
  });

  it("passes on messages, and says who left", async () => {
    const net = new Net();
    const [a, b] = [person("Ann"), person("Bob")];
    const ann = await join(net, "secret-of-room", a, "1");
    await join(net, "secret-of-room", b, "2");
    await vi.waitFor(() => expect(names(b)).toEqual(["Ann"]));
    ann.chat("hello");
    await vi.waitFor(() => expect(b.seen.chat).toEqual(["Ann: hello"]));
    ann.leave();
    await vi.waitFor(() => expect(names(b)).toEqual([]));
  });

  it("replaces a reloaded tab at once", async () => {
    const net = new Net();
    const [a, before, after] = [person("Ann"), person("Bob"), person("Bob again")];
    await join(net, "secret-of-room", a, "1");
    await join(net, "secret-of-room", before, "2");
    await vi.waitFor(() => expect(names(a)).toEqual(["Bob"]));
    await join(net, "secret-of-room", after, "2");
    await vi.waitFor(() => expect(names(a)).toEqual(["Bob again"]));
  });

  it("is closed to another link, and shows relays nothing", async () => {
    const net = new Net();
    const [a, b] = [person("Ann"), person("Bob")];
    await join(net, "secret-of-room", a, "1");
    await join(net, "another-secret", b, "2");
    await new Promise((r) => setTimeout(r, 50));
    expect(names(a)).toEqual([]);
    expect(JSON.stringify(net.sent)).not.toMatch(/Ann|secret-of-room/);
  });
});

describe("a meeting link", () => {
  it("is found in a message, and only if it's one", () => {
    const secret = newSecret();
    expect(secretIn(meetLink(secret))).toBe(secret);
    expect(secretIn(`Join my call: ${meetLink(secret)}`)).toBe(secret);
    expect(secretIn(`https://nostr-meet.vercel.app/?x=1#${secret}`)).toBe(secret);
    expect(secretIn(secret)).toBe(secret);
    expect(secretIn(`https://evil.example/#${secret}`)).toBeNull();
    expect(secretIn("https://nostr-meet.vercel.app/#short")).toBeNull();
    expect(secretIn("")).toBeNull();
    // In a chat, a long word is a word.
    expect(linkedSecret("congratulations")).toBeNull();
    expect(linkedSecret(`Join my call: ${meetLink(secret)}`)).toBe(secret);
  });

  it("is a call only as Call writes it", () => {
    const secret = newSecret();
    expect(calledSecret(callText(secret))).toBe(secret);
    expect(calledSecret(`Call moved to Friday 3pm: ${meetLink(secret)}`)).toBeNull();
    expect(calledSecret(`${callText(secret)} on Friday`)).toBeNull();
    expect(calledSecret(meetLink(secret))).toBeNull();
  });
});
