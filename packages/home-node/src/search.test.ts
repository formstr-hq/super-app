import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { BoardStore } from "./boards";
import { AgentHub, type RpcMessage } from "./hub";
import { ProjectStore } from "./projects";
import { around, ClaudeMessages, searchCards, wordsOf } from "./search";

const temp = () => mkdtempSync(join(tmpdir(), "karm-search-"));

describe("the words to look for", () => {
  it("needs at least two letters", () => {
    expect(wordsOf(" a ")).toEqual([]);
    expect(wordsOf(undefined)).toEqual([]);
    expect(wordsOf(" Fix  the ")).toEqual(["fix", "the"]);
  });

  it("shows what's around the first", () => {
    expect(around(`${"x ".repeat(100)}found\nhere`, ["found"])).toMatch(/^….* found here$/);
  });
});

function boards() {
  const dir = temp();
  const projects = new ProjectStore(join(dir, "projects.json"), () => []);
  const store = new BoardStore(join(dir, "boards"));
  const { id } = projects.save({ name: "Garden" });
  store.add(id, { title: "Order seeds", description: "Tomatoes and basil" });
  store.add(id, { title: "Tomatoes need water" });
  return { projects, store, id };
}

describe("searchCards", () => {
  it("looks in titles first, then in what's on the card", () => {
    const { projects, store, id } = boards();
    const found = searchCards(projects.list(), store, ["tomatoes"]);
    expect(found.map((c) => [c.title, c.text])).toEqual([
      ["Tomatoes need water", undefined],
      ["Order seeds", "Tomatoes and basil"],
    ]);
    expect(found[0].projectId).toBe(id);
    // Words can be in different places of a card.
    expect(searchCards(projects.list(), store, ["seeds", "basil"])).toHaveLength(1);
    expect(searchCards(projects.list(), store, ["roses"])).toEqual([]);
    expect(searchCards(projects.list(), store, [])).toEqual([]);
  });
});

const ID = "185ff9a3-118a-4d8f-b053-14fe5f462c3e";
const line = (type: string, content: unknown, more = {}) =>
  JSON.stringify({ type, cwd: "/home/me/app", message: { content }, ...more }) + "\n";
function transcript(...lines: string[]) {
  const dir = temp();
  mkdirSync(join(dir, "-home-me-app"));
  const file = join(dir, "-home-me-app", `${ID}.jsonl`);
  writeFileSync(file, lines.join(""));
  return { file, messages: new ClaudeMessages(dir) };
}

describe("ClaudeMessages", () => {
  it("finds what was said, not what tools answered or Karm added", async () => {
    const { messages } = transcript(
      line("user", "<karm-project>About secretword</karm-project>Paint the café door"),
      line("assistant", [{ type: "thinking", thinking: "secretword" }]),
      line("user", [{ type: "tool_result", content: "secretword" }]),
      line("user", "secretword", { isMeta: true }),
      "not json\n",
      line("assistant", [{ type: "text", text: "Painted the door green" }]),
    );
    expect(await messages.search(["door"])).toEqual([
      { sessionId: ID, cwd: "/home/me/app", text: "Painted the door green" },
    ]);
    expect((await messages.search(["café", "paint"]))[0].text).toBe("Paint the café door");
    expect(await messages.search(["secretword"])).toEqual([]);
  });

  it("reads what's added, waits for whole lines, and forgets what's gone", async () => {
    const { file, messages } = transcript(line("user", "first"));
    expect(await messages.search(["first"])).toHaveLength(1);
    const next = line("user", "second");
    appendFileSync(file, next.slice(0, 20));
    expect(await messages.search(["second"])).toEqual([]);
    await new Promise((r) => setTimeout(r, 15));
    appendFileSync(file, next.slice(20));
    expect(await messages.search(["second"])).toHaveLength(1);
    expect(await messages.search(["first"])).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 15));
    writeFileSync(file, line("user", "anew"));
    expect(await messages.search(["second"])).toEqual([]);
    rmSync(file);
    expect(await messages.search(["anew"])).toEqual([]);
  });
});

const link = { pid: 1, onMessage() {}, onExit() {}, stop() {}, send() {} };

it("answers a device", async () => {
  const { projects, store } = boards();
  const hub = new AgentHub({
    agents: () => [{ id: "claude-code", name: "Claude Code", start: () => link }],
    workFolder: () => "/w",
    projects,
    boards: store,
    messages: transcript(line("user", "Water the tomatoes")).messages,
  });
  const inbox: RpcMessage[] = [];
  const device = { id: "phone", name: "Phone", send: (m: RpcMessage) => inbox.push(m), close() {} };
  hub.attach(device).receive({
    ...{ jsonrpc: "2.0", id: 1, method: "_karm/search", params: { query: "tomatoes" } },
  });
  await expect.poll(() => inbox.find((m) => m.id === 1)?.result).toBeTruthy();
  const { cards, messages } = inbox.find((m) => m.id === 1)!.result;
  expect(cards).toHaveLength(2);
  expect(messages).toMatchObject([{ sessionId: ID, agent: "claude-code" }]);
});
