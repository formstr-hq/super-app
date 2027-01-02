import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, vi } from "vitest";

import { BoardStore } from "./boards.js";
import { ConnectionStore } from "./connections.js";
import type { Drive } from "./driveFiles.js";
import { ForOthers } from "./forOthers.js";
import { AgentHub, type RpcMessage } from "./hub.js";
import { ProjectStore } from "./projects.js";

const folder = () => mkdtempSync(join(tmpdir(), "karm-others-"));

it("remembers them after a restart, with those an older version kept with the connections", () => {
  const file = join(folder(), "for-others.json");
  new ForOthers(file, ["old"]).add("new");
  const later = new ForOthers(file, undefined);
  expect(["old", "new", "mine"].map(later.has)).toEqual([true, true, false]);
});

it("takes every earlier conversation for somebody else's when it can't know", () => {
  const file = join(folder(), "for-others.json");
  // Neither this nor the connections are readable.
  const first = new ForOthers(file, undefined);
  first.add("theirs");
  first.mine("mine");
  expect(["before", "theirs", "mine"].map(first.has)).toEqual([true, true, false]);
  expect(new ForOthers(file, undefined).has("before")).toBe(true);
  // The connections were repaired: now it knows.
  const repaired = new ForOthers(file, ["old"]);
  expect(["before", "theirs", "old"].map(repaired.has)).toEqual([false, true, true]);

  writeFileSync(file, "{");
  const log = vi.fn();
  const damaged = new ForOthers(file, ["old"], log);
  damaged.add("next");
  expect(["before", "old", "next"].map(damaged.has)).toEqual([true, true, true]);
  expect(log).toHaveBeenCalledOnce();
  expect(readFileSync(file, "utf8")).toBe("{");
});

/** A real hub with a card, started for its person or somebody else. */
function setup(dir: string, connections: boolean) {
  const projects = new ProjectStore(join(dir, "projects.json"));
  const boards = new BoardStore(join(dir, "boards"));
  const list = vi.fn(async () => []);
  const tokens: string[] = [];
  let toHub: (m: RpcMessage) => void = () => {};
  let n = 0;
  const hub = new AgentHub({
    projects,
    boards,
    ...(connections && {
      connections: new ConnectionStore(join(dir, "connections.json"), async () => ({}) as never),
    }),
    forOthers: new ForOthers(join(dir, "for-others.json"), []),
    drive: { list } as unknown as Drive,
    mcpUrl: "http://127.0.0.1:1/mcp",
    workFolder: () => dir,
    agents: () => [
      {
        id: "claude",
        name: "Claude",
        start: () => ({
          pid: 1,
          onMessage: (f) => (toHub = f),
          onExit() {},
          stop() {},
          send(m) {
            if (m.method === "session/new" || m.method === "session/load")
              tokens.push(m.params.mcpServers[0].headers[0].value.replace("Bearer ", ""));
            const result =
              m.method === "initialize"
                ? { agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } }
                : m.method === "session/new"
                  ? { sessionId: `s${++n}` }
                  : {};
            queueMicrotask(() => toHub({ jsonrpc: "2.0", id: m.id, result }));
          },
        }),
      },
    ],
  });
  const inside = hub as unknown as {
    startFor(...a: unknown[]): Promise<{ sessionId: string }>;
    openFor(id: string, agent: string): Promise<void>;
    cards: { talk: { forOther(id: string): boolean } };
  };
  const drive = async () => {
    const params = { name: "list_drive_files", arguments: {} };
    const ask = hub.mcp(tokens.at(-1)!, { jsonrpc: "2.0", id: 1, method: "tools/call", params });
    // With nobody there to ask, one that's allowed waits or says that.
    const answer = await Promise.race([ask, new Promise((r) => setTimeout(r, 50))]);
    return JSON.stringify(answer ?? "waits");
  };
  return { inside, drive, list };
}

it.each([true, false])("keeps Drive and own work out of them, connections: %s", async (has) => {
  const dir = folder();
  const t = setup(dir, has);
  const own = await t.inside.startFor("claude", undefined, undefined);
  expect(t.inside.cards.talk.forOther(own.sessionId)).toBe(false);
  expect(await t.drive()).not.toContain("stays closed");
  const other = await t.inside.startFor("claude", undefined, undefined, undefined, true);
  expect(t.inside.cards.talk.forOther(other.sessionId)).toBe(true);
  expect(await t.drive()).toContain("stays closed");
  expect(existsSync(join(dir, "connections.json"))).toBe(has);

  // Also after a restart.
  const later = setup(dir, has);
  await later.inside.openFor(other.sessionId, "claude");
  expect(later.inside.cards.talk.forOther(other.sessionId)).toBe(true);
  expect(await later.drive()).toContain("stays closed");
  expect(later.list).not.toHaveBeenCalled();
});
