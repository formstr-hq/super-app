import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { beforeEach, describe, expect, it } from "vitest";

import {
  DEVICE_DTAG_PREFIX,
  HOME_NODE_DTAG_PREFIX,
  deviceRecordsFromEvents,
  newDirectorySlot,
  presenceFromEvents,
  recordsFromEvents,
} from "./homeNodeDirectory";
import {
  forgetHomeNode,
  listHomeNodes,
  rememberHomeNode,
  savedHomeNode,
  saveHomeNode,
  setActiveHomeNode,
} from "./homeNodeLink";
import { ACCESS_GRANT_ACTION, ACCESS_GRANT_PATH, deviceGrantTemplate } from "./nodeAccess";

const npub = () => nip19.npubEncode(getPublicKey(generateSecretKey()));

describe("several home nodes", () => {
  beforeEach(() => {
    for (const n of listHomeNodes()) forgetHomeNode(n.npub);
  });

  it("remembers computers without switching away from the one in use", () => {
    const a = npub();
    const b = npub();
    saveHomeNode({ npub: a, relays: ["wss://a.example"], name: "steam-deck", cwd: "." });
    rememberHomeNode({ npub: b, relays: ["wss://b.example"], name: "drogon", cwd: "/work" });
    expect(savedHomeNode()?.name).toBe("steam-deck");
    expect(listHomeNodes().map((n) => n.name)).toEqual(["steam-deck", "drogon"]);

    setActiveHomeNode(b);
    expect(savedHomeNode()?.name).toBe("drogon");
    expect(savedHomeNode()?.relays).toEqual(["wss://b.example"]);

    forgetHomeNode(b);
    expect(savedHomeNode()?.npub).toBe(a);
    forgetHomeNode();
    expect(savedHomeNode()).toBeNull();
    expect(listHomeNodes()).toEqual([]);
  });

  it("keeps a computer's agents and folders when it is updated", () => {
    const a = npub();
    saveHomeNode({
      npub: a,
      relays: ["ws://127.0.0.1:4578"],
      remoteRelays: ["wss://relay.example"],
      name: "steam-deck",
      cwd: "/work",
      own: true,
    });
    rememberHomeNode({
      npub: a,
      relays: ["wss://relay.example"],
      name: "steam-deck",
      cwd: "/work",
      agents: [
        { id: "claude-code", name: "Claude Code" },
        { id: "opencode", name: "opencode" },
      ],
      updatedAt: 123,
    });
    const node = listHomeNodes()[0];
    expect(node.own).toBe(true);
    expect(node.relays).toEqual(["wss://relay.example"]);
    expect(node.agents?.map((a) => a.name)).toEqual(["Claude Code", "opencode"]);
  });
});

describe("home-node directory records", () => {
  it("uses opaque d tags, never the computer's npub", () => {
    const a = newDirectorySlot();
    const b = newDirectorySlot();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(HOME_NODE_DTAG_PREFIX).toBe("karm:home-node:");
  });

  it("keeps only the newest copy of each record slot", () => {
    const slot = newDirectorySlot();
    const other = newDirectorySlot();
    const event = (created_at: number, d: string, kind = 30078) =>
      ({
        id: `${created_at}-${d}`,
        kind,
        pubkey: "aa".repeat(32),
        created_at,
        tags: [["d", d]],
        content: "",
        sig: "",
      }) as Parameters<typeof recordsFromEvents>[0][number];
    const found = recordsFromEvents([
      event(100, `${HOME_NODE_DTAG_PREFIX}${slot}`),
      event(200, `${HOME_NODE_DTAG_PREFIX}${slot}`),
      event(150, `${HOME_NODE_DTAG_PREFIX}${other}`),
      event(300, "unrelated", 1),
      event(400, HOME_NODE_DTAG_PREFIX),
    ]);
    expect(found.map((f) => f.slot)).toEqual([slot, other]);
    expect(found.find((f) => f.slot === slot)?.ev.created_at).toBe(200);
  });

  it("keeps home-node and device directory records apart", () => {
    const slot = newDirectorySlot();
    const event = (d: string) =>
      ({
        id: d,
        kind: 30078,
        pubkey: "aa".repeat(32),
        created_at: 100,
        tags: [["d", d]],
        content: "",
        sig: "",
      }) as Parameters<typeof recordsFromEvents>[0][number];
    expect(DEVICE_DTAG_PREFIX).toBe("karm:device:");
    const events = [
      event(`${HOME_NODE_DTAG_PREFIX}${slot}`),
      event(`${DEVICE_DTAG_PREFIX}${slot}`),
    ];
    expect(recordsFromEvents(events).map((r) => r.slot)).toEqual([slot]);
    expect(deviceRecordsFromEvents(events).map((r) => r.slot)).toEqual([slot]);
    expect(recordsFromEvents(events)[0].ev.tags[0][1]).toBe(`karm:home-node:${slot}`);
  });

  it("reads each home node's newest presence heartbeat", () => {
    const nodeA = npub();
    const nodeB = npub();
    const event = (node: string, created_at: number, d = "karm:home-node-presence", kind = 30078) =>
      ({
        id: `${node}-${created_at}`,
        kind,
        pubkey: nip19.decode(node).data as string,
        created_at,
        tags: [["d", d]],
        content: "",
        sig: "",
      }) as Parameters<typeof presenceFromEvents>[0][number];
    const found = presenceFromEvents([
      event(nodeA, 100),
      event(nodeA, 200),
      event(nodeB, 150),
      event(nodeB, 300, "something-else"),
      event(nodeB, 400, "karm:home-node-presence", 1),
    ]);
    expect(found).toEqual({ [nodeA]: 200_000, [nodeB]: 150_000 });
  });
});

describe("device access grant", () => {
  it("binds the signed request to the node, this device and the action", () => {
    const node = npub();
    const dev = npub();
    const template = deviceGrantTemplate(node, dev, 123);
    expect(template.kind).toBe(27235);
    expect(template.created_at).toBe(123);
    expect(template.tags).toEqual([
      ["u", ACCESS_GRANT_PATH],
      ["method", "POST"],
      ["action", ACCESS_GRANT_ACTION],
      ["p", nip19.decode(node).data],
      ["d", nip19.decode(dev).data],
    ]);
    expect(() => deviceGrantTemplate("npub1bad", dev)).toThrow();
  });
});
