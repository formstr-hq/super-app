import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";
import { describe, expect, it, vi } from "vitest";

import { BoardStore, type Card } from "./boards";
import { CardWork, type Conversations } from "./cardWork";
import type { Drive } from "./driveFiles";
import { AgentHub, type AgentLink, type RpcMessage } from "./hub";
import { ProjectStore } from "./projects";
import { fieldsOf } from "./sharedCards";
import type { TeamBoards } from "./teamBoards";
import { git, repository } from "./testRepository";

const tick = () => new Promise((r) => setTimeout(r, 5));

/** An agent that starts conversations and waits for the test to finish its turns. */
function setup(http = true, drive?: Drive, code?: { folder: string; copies: string }) {
  const dir = mkdtempSync(join(tmpdir(), "karm-work-"));
  const received: RpcMessage[] = [];
  let toHub: (m: RpcMessage) => void = () => {};
  let exit: () => void = () => {};
  let n = 0;
  const start = (): AgentLink => ({
    pid: 1,
    onMessage: (h) => (toHub = h),
    onExit: (h) => (exit = h),
    stop() {},
    send(m) {
      received.push(m);
      const result =
        m.method === "initialize"
          ? { agentCapabilities: { mcpCapabilities: { http } } }
          : m.method === "session/new"
            ? { sessionId: `s${++n}` }
            : m.method === "session/load" || m.method === "session/close"
              ? {}
              : null;
      if (result) queueMicrotask(() => toHub({ jsonrpc: "2.0", id: m.id, result }));
    },
  });
  /** The accounts on this computer. */
  const accounts: string[] = [];
  /** Who's on the project, if it's shared. */
  const members: string[] = [];
  const projects = new ProjectStore(join(dir, "projects.json"), () => accounts);
  const hub = new AgentHub({
    agents: () => [{ id: "claude", name: "Claude", start }],
    workFolder: () => "/work",
    projects,
    boards: new BoardStore(join(dir, "boards")),
    copies: code?.copies,
    ...(drive ? { drive } : {}),
    mcpUrl: "http://127.0.0.1:1/mcp",
    pages: () => ({ name: "karm-pages", command: "karm", args: [], env: [] }),
    team: () =>
      ({
        status: () => undefined,
        isMember: async (_: string, who: string) => members.includes(who),
      }) as unknown as TeamBoards,
  });
  const inbox: RpcMessage[] = [];
  const conn = hub.attach({
    id: "phone",
    name: "Phone",
    send: (m) => inbox.push(m),
    close() {},
  });
  let id = 0;
  const request = async (method: string, params: object = {}) => {
    const mine = `r${++id}`;
    conn.receive({ jsonrpc: "2.0", id: mine, method, params });
    await tick();
    return inbox.find((m) => m.id === mine && !m.method);
  };
  /** The same, for what takes git a moment. */
  const answered = async (method: string, params: object = {}) => {
    const mine = `r${++id}`;
    conn.receive({ jsonrpc: "2.0", id: mine, method, params });
    const answer = () => inbox.find((m) => m.id === mine && !m.method);
    await vi.waitFor(() => expect(answer()).toBeTruthy(), { timeout: 20_000, interval: 5 });
    return answer()!;
  };
  const project = projects.save({
    name: "Launch",
    goal: "Ship it",
    folder: code?.folder ?? dir,
    copies: !!code,
  });
  const p = { projectId: project.id };
  const sent = (method: string) => received.filter((m) => m.method === method);
  return {
    accounts,
    answered,
    members,
    dir,
    hub,
    inbox,
    p,
    projects,
    request,
    receive: (m: RpcMessage) => conn.receive(m),
    sent,
    crash: () => exit(),
    say: (m: RpcMessage) => toHub(m),
    card: async () => ((await request("_karm/board/get", p))?.result.cards as Card[])[0],
    addCard: async () =>
      (await request("_karm/board/add", { ...p, title: "Write the plan" }))?.result.card as Card,
    /** The agent finishes the latest message. */
    finish: async (answer: Partial<RpcMessage> = { result: { stopReason: "end_turn" } }) => {
      toHub({ jsonrpc: "2.0", id: sent("session/prompt").at(-1)!.id, ...answer });
      await tick();
    },
    token: (method = "session/new"): string =>
      sent(method).at(-1)!.params.mcpServers[0].headers[0].value.replace("Bearer ", ""),
  };
}

const call = (name: string, args: object) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name, arguments: args },
});

const said = (answer: any) => answer.result as { content: [{ text: string }]; isError: boolean };

describe("cards worked on by agents", () => {
  it("returns one project when two devices link the same shared board at once", async () => {
    const t = setup();
    const params = {
      coordinate: `32301:${"a".repeat(64)}:board-1`,
      key: "nsec1test",
      project: { name: "Karm" },
    };
    const [a, b] = await Promise.all([
      t.request("_karm/projects/link_shared", params),
      t.request("_karm/projects/link_shared", { ...params, project: { name: "Karm again" } }),
    ]);
    expect(a?.result?.project.id).toBeTruthy();
    expect(b?.result?.project.id).toBe(a?.result?.project.id);
    expect([a?.result?.created, b?.result?.created].filter(Boolean)).toHaveLength(1);
    expect(
      t.projects.list().filter((p) => p.shared?.coordinate === params.coordinate),
    ).toHaveLength(1);
  });

  it("starts a conversation in the project's folder, and waits for the person when it's over", async () => {
    const t = setup();
    const card = await t.addCard();
    const res = await t.request("_karm/board/give", { ...t.p, cardId: card.id, agent: "claude" });
    expect(res?.result.card).toMatchObject({ column: "doing", agent: "claude", sessionId: "s1" });
    expect(t.sent("session/new")[0].params.cwd).toBe(t.dir);
    const prompt = t.sent("session/prompt")[0].params.prompt;
    expect(prompt[0].text).toBe("Write the plan");
    expect(prompt[1].text).toMatch(/^<karm-project>[\s\S]*Ship it/);
    expect(t.hub.live()).toMatchObject([{ sessionId: "s1", busy: true }]);

    const twice = await t.request("_karm/board/give", { ...t.p, cardId: card.id });
    expect(twice?.error?.message).toMatch(/already working/);

    await t.finish();
    const after = await t.card();
    expect(after.column).toBe("review");
    expect(after.comments).toMatchObject([{ by: "karm" }]);
    expect(t.inbox.filter((m) => m.method === "_karm/board").at(-1)?.params.cards.review).toBe(1);
  });

  it("starts only one conversation for two quick taps", async () => {
    const t = setup();
    const card = await t.addCard();
    const both = await Promise.all([
      t.request("_karm/board/give", { ...t.p, cardId: card.id }),
      t.request("_karm/board/give", { ...t.p, cardId: card.id }),
    ]);
    expect(both.filter((r) => r?.error)).toHaveLength(1);
    expect(t.sent("session/new")).toHaveLength(1);
  });

  it("lets the agent use this board, but not finish a card", async () => {
    const t = setup();
    const card = await t.addCard();
    await t.request("_karm/board/give", { ...t.p, cardId: card.id });
    const use = (name: string, args: object) => said(t.hub.mcp(t.token(), call(name, args)));
    writeFileSync(join(t.dir, "notes.md"), "x");

    expect(use("list_cards", {}).content[0].text).toContain(card.id);
    expect(use("comment_on_card", { card_id: card.id, text: "Wrote it." }).isError).toBe(false);
    expect(use("link_to_card", { card_id: card.id, target: "notes.md" }).isError).toBe(false);
    expect(use("link_to_card", { card_id: card.id, target: "javascript:alert(1)" }).isError).toBe(
      true,
    );
    expect(use("link_to_card", { card_id: card.id, target: "/etc/hosts" }).isError).toBe(true);
    expect(use("move_card", { card_id: card.id, column: "done" }).isError).toBe(true);
    expect(use("move_card", { card_id: card.id, column: "review" }).isError).toBe(false);
    await t.finish();
    const after = await t.card();
    expect(after.column).toBe("review");
    // Its own comment is the report; Karm adds nothing.
    expect(after.comments.map((c) => c.name)).toEqual(["Claude"]);
    expect(after.links).toMatchObject([{ kind: "doc", target: "notes.md", title: "notes" }]);

    await t.request("_karm/board/move", { ...t.p, cardId: card.id, column: "done" });
    expect(use("move_card", { card_id: card.id, column: "doing" }).isError).toBe(true);
    expect(t.hub.mcp("made-up", call("list_cards", {}))).toBeUndefined();
  });

  it("keeps the board after the person writes in the conversation", async () => {
    const t = setup();
    const card = await t.addCard();
    const meta = { karm: { project: t.p.projectId } };
    const started = await t.request("session/new", { cwd: t.dir, mcpServers: [], _meta: meta });
    const sessionId = started?.result.sessionId as string;
    const cards = () => said(t.hub.mcp(t.token(), call("list_cards", {})))?.content[0].text;
    expect(cards()).toContain(card.id);
    const prompt = [{ type: "text", text: "What's on the board?" }];
    await t.request("session/prompt", { sessionId, prompt });
    expect(cards()).toContain(card.id);
    // Only opening a conversation hands out tools.
    expect(t.sent("session/prompt")[0].params).not.toHaveProperty("mcpServers");
  });

  it("sends changes back to the same conversation, reopening it if needed", async () => {
    const t = setup();
    const card = await t.addCard();
    await t.request("_karm/board/give", { ...t.p, cardId: card.id });
    await t.finish();
    const token = t.token();
    t.crash(); // the agent closed; its conversation has to be opened again
    const res = await t.request("_karm/board/reply", {
      ...t.p,
      cardId: card.id,
      text: "Shorter, please",
    });
    expect(res?.result.card).toMatchObject({ column: "doing", sessionId: "s1" });
    expect(t.sent("session/load")[0].params.sessionId).toBe("s1");
    expect(t.token("session/load")).toBe(token);
    expect(t.sent("session/prompt").at(-1)!.params.prompt[0].text).toBe("Shorter, please");
    await t.finish();
    expect((await t.card()).column).toBe("review");
  });

  it("says so when the agent stops, and leaves the card in Doing", async () => {
    const t = setup();
    const card = await t.addCard();
    await t.request("_karm/board/give", { ...t.p, cardId: card.id });
    t.crash();
    await tick();
    const after = await t.card();
    expect(after.column).toBe("doing");
    expect(after.comments.at(-1)?.text).toMatch(/stopped/);
    expect(t.hub.live()).toEqual([]);
  });

  it("gives your own project conversations the board, and allows only its tools unasked", async () => {
    const t = setup();
    await t.request("session/new", { cwd: ".", _meta: { karm: { project: t.p.projectId } } });
    expect(t.sent("session/new")[0].params.mcpServers).toHaveLength(1);
    const options = [{ kind: "allow_once", optionId: "allow" }];
    const ask = (id: number, toolCall: object, sessionId = "s1") =>
      t.say({
        jsonrpc: "2.0",
        id,
        method: "session/request_permission",
        params: { sessionId, toolCall, options },
      });
    const asked = () => t.inbox.filter((m) => m.method === "session/request_permission").length;
    ask(1, { title: "mcp__karm__move_card", kind: "other" });
    expect(asked()).toBe(0);
    ask(2, { title: "mcp__karm__move_card", kind: "execute" }); // a shell command with that text
    ask(3, { title: "mcp__other__move_card", kind: "other" });
    expect(asked()).toBe(2);

    await t.request("session/new", { cwd: "." });
    // Without a project it still gets Karm's notification tool, but no board.
    expect(t.sent("session/new")[1].params.mcpServers).toMatchObject([{ name: "karm" }]);
  });

  describe("reviews", () => {
    const FIX = { text: "Fix what the review found." };
    /** A card Claude has worked on, waiting in Review. */
    async function worked(http = true) {
      const t = setup(http);
      const card = await t.addCard();
      const c = { ...t.p, cardId: card.id };
      await t.request("_karm/board/give", c);
      await t.request("_karm/board/comment", { ...c, text: "Keep it short" });
      await t.finish();
      const use = (name: string, args: object) =>
        said(t.hub.mcp(t.token(), call(name, { card_id: card.id, ...args })));
      return { ...t, c, use };
    }

    it("has an agent look at the work in a new conversation, with your instructions", async () => {
      const t = await worked();
      const res = await t.request("_karm/board/review", { ...t.c, instructions: "Film it" });
      expect(res?.result.card).toMatchObject({
        column: "review",
        sessionId: "s1",
        review: { agent: "claude", sessionId: "s2" },
      });
      const { sessionId, prompt } = t.sent("session/prompt").at(-1)!.params;
      expect(sessionId).toBe("s2");
      expect(prompt[0].text).toMatch(/Write the plan[\s\S]*Film it[\s\S]*Keep it short/);
      expect(prompt[1].text).toMatch(/^<karm-project>[\s\S]*reviewing/);

      // Nothing else starts on the card, and it isn't deleted, until the review is over.
      for (const what of ["give", "reply", "review", "delete"])
        expect((await t.request(`_karm/board/${what}`, { ...t.c, ...FIX }))?.error).toBeTruthy();

      expect(t.use("move_card", { column: "doing" }).isError).toBe(true);
      expect(t.use("comment_on_card", { text: "The date is wrong." }).isError).toBe(false);
      await t.finish();
      const after = await t.card();
      expect(after.column).toBe("review");
      // Its own comment is the report; Karm adds nothing.
      expect(after.comments.at(-1)).toMatchObject({
        by: "agent",
        name: "Claude (review)",
        text: "The date is wrong.",
      });
    });

    it("passes the findings on with your changes, once", async () => {
      const t = await worked();
      await t.request("_karm/board/review", t.c);
      t.use("comment_on_card", { text: "The date is wrong." });
      await t.finish();

      const res = await t.request("_karm/board/reply", { ...t.c, ...FIX });
      expect(res?.result.card.column).toBe("doing");
      const texts = () => {
        const { sessionId, prompt } = t.sent("session/prompt").at(-1)!.params;
        expect(sessionId).toBe("s1");
        return prompt.map((b: { text: string }) => b.text).join("\n");
      };
      expect(texts()).toContain("The date is wrong.");
      await t.finish();
      await t.request("_karm/board/reply", { ...t.c, text: "Shorter" });
      expect(texts()).not.toContain("The date is wrong.");
    });

    it("says when a review ended without a report, but not when you go on talking", async () => {
      const t = await worked(false);
      await t.request("_karm/board/review", t.c);
      await t.finish();
      const after = await t.card();
      expect(after.comments.at(-1)?.text).toMatch(/finished its review/);

      await t.request("session/prompt", { sessionId: "s2", prompt: [] });
      await t.finish();
      expect((await t.card()).comments).toHaveLength(after.comments.length);
    });

    it("says when the reviewer stopped, and can be asked again", async () => {
      const t = await worked();
      await t.request("_karm/board/review", t.c);
      t.crash();
      await tick();
      const after = await t.card();
      expect(after.column).toBe("review");
      expect(after.comments.at(-1)?.text).toMatch(/stopped reviewing/);
      const again = await t.request("_karm/board/review", t.c);
      expect(again?.result.card.review.sessionId).toBe("s3");
    });

    /** What was sent last, and to which conversation. */
    const last = (t: Awaited<ReturnType<typeof worked>>) => {
      const { sessionId, prompt } = t.sent("session/prompt").at(-1)!.params;
      return { to: sessionId, text: prompt.map((b: { text: string }) => b.text).join("\n") };
    };
    const reviewed = async (t: Awaited<ReturnType<typeof worked>>, text: string) => {
      await t.request("_karm/board/review", t.c);
      t.use("comment_on_card", { text });
      await t.finish();
    };

    it("keeps findings until they're sent, whatever other reviews do", async () => {
      const t = await worked();
      await reviewed(t, "First finding");
      const first = t.token();
      await reviewed(t, "Second finding");
      await t.request("_karm/board/review", t.c);
      t.crash();
      await tick();
      // The first reviewer adds something, though others have reviewed since.
      t.hub.mcp(first, call("comment_on_card", { card_id: t.c.cardId, text: "Third finding" }));
      await t.request("_karm/board/reply", { ...t.c, ...FIX });
      expect(last(t).to).toBe("s1");
      for (const n of ["First", "Second", "Third"]) expect(last(t).text).toContain(`${n} finding`);
    });

    it("sends findings again if the agent couldn't take them, and later ones too", async () => {
      const t = await worked();
      await reviewed(t, "First finding");
      for (const failed of [
        { error: { code: -1, message: "usage limit" } },
        { result: { stopReason: "cancelled" } },
        { result: { stopReason: "end_turn" } },
      ]) {
        await t.request("_karm/board/reply", { ...t.c, ...FIX });
        expect(last(t).text).toContain("First finding");
        expect((await t.card()).comments.some((c) => c.sent)).toBe(false);
        await t.finish(failed);
      }
      expect((await t.card()).comments.filter((c) => c.sent)).toHaveLength(1);

      t.use("comment_on_card", { text: "Later finding" });
      await t.request("_karm/board/reply", { ...t.c, ...FIX });
      expect(last(t).text).toContain("Later finding");
      expect(last(t).text).not.toContain("First finding");
    });

    it("tells a new agent what the review found", async () => {
      const t = await worked();
      await reviewed(t, "First finding");
      await t.request("_karm/board/give", t.c);
      expect(last(t)).toMatchObject({ to: "s3", text: expect.stringContaining("First finding") });
      await t.finish();
      expect((await t.card()).comments.some((c) => c.review && !c.sent)).toBe(false);
    });

    it("puts the answer of a reviewer without the board tools on the card", async () => {
      const t = await worked(false);
      await t.request("_karm/board/review", t.c);
      const update = (u: object) =>
        t.say({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: "s2", update: u },
        });
      const chunk = (text: string) =>
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
      chunk("Let me look.");
      update({ sessionUpdate: "tool_call", toolCallId: "1", title: "ls" });
      chunk("The date ");
      chunk("is wrong.");
      await t.finish();
      expect((await t.card()).comments.at(-1)).toMatchObject({
        by: "agent",
        text: "The date is wrong.",
        review: "s2",
      });
      await t.request("_karm/board/reply", { ...t.c, ...FIX });
      expect(last(t).text).toContain("The date is wrong.");
    });

    it("doesn't let the reviewer rewrite the card", async () => {
      const t = await worked();
      await t.request("_karm/board/review", t.c);
      expect(t.use("update_card", { title: "x" }).isError).toBe(true);
    });

    it("starts only one of a review and a change asked for at the same moment", async () => {
      const t = await worked();
      t.crash(); // so the conversation has to be opened again first
      await tick();
      const both = await Promise.all([
        t.request("_karm/board/reply", { ...t.c, ...FIX }),
        t.request("_karm/board/review", t.c),
      ]);
      expect(both.filter((r) => r?.error)).toHaveLength(1);
    });

    it("needs work to review", async () => {
      const t = setup();
      const card = await t.addCard();
      const res = await t.request("_karm/board/review", { ...t.p, cardId: card.id });
      expect(res?.error?.message).toMatch(/Doing or Review/);
      expect(t.sent("session/new")).toHaveLength(0);
    });
  });

  it("works without the tools for agents that can't use them", async () => {
    const t = setup(false);
    const card = await t.addCard();
    await t.request("_karm/board/give", { ...t.p, cardId: card.id });
    expect(t.sent("session/new")[0].params.mcpServers).toEqual([]);
    await t.finish();
    expect((await t.card()).column).toBe("review");
  });

  it("lets go of a card when its agent never starts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "karm-work-"));
    const projects = new ProjectStore(join(dir, "projects.json"));
    const { id: projectId } = projects.save({ name: "Launch" });
    const boards = new BoardStore(join(dir, "boards"));
    const { id: cardId } = boards.add(projectId, { title: "Plan", column: "review" });
    const hangs = { start: () => new Promise(() => {}), busy: () => false };
    const work = new CardWork(projects, boards, hangs as unknown as Conversations, 5);
    for (const what of ["give", "review", "give"])
      await expect(work.request(`_karm/board/${what}`, { projectId, cardId })).rejects.toThrow(
        /didn't start/,
      );
    expect(boards.card(projectId, cardId)).toMatchObject({ column: "review", comments: [] });
  });

  it("gives a conversation the board of the project it's added to, for as long as it's there", async () => {
    const t = setup();
    const sessionId = (await t.request("session/new", { cwd: "." }))?.result.sessionId as string;
    const token = t.token();
    const use = (name: string, args: object = {}) => said(t.hub.mcp(token, call(name, args)));
    const list = t.hub.mcp(token, { jsonrpc: "2.0", id: 1, method: "tools/list" }) as RpcMessage;
    expect(list.result.tools.map((x: { name: string }) => x.name)).toContain("add_card");
    expect(use("add_card", { title: "Too early" })).toMatchObject({ isError: true });
    expect(use("list_cards").content[0].text).toMatch(/Add to project/);

    // The same open conversation, without starting it again.
    await t.request("_karm/projects/keep", { id: t.p.projectId, conversation: { sessionId } });
    expect(use("add_card", { title: "Attach files" }).isError).toBe(false);
    expect((await t.card()).title).toBe("Attach files");

    await t.request("_karm/projects/unkeep", { id: t.p.projectId, sessionId });
    expect(use("list_cards").isError).toBe(true);

    await t.request("_karm/projects/keep", { id: t.p.projectId, conversation: { sessionId } });
    expect(use("list_cards").isError).toBe(false);
    await t.request("_karm/projects/delete", { id: t.p.projectId });
    expect(use("list_cards").isError).toBe(true);
  });

  it("keeps the board a conversation was started about when it's added elsewhere", async () => {
    const t = setup();
    const card = await t.addCard();
    await t.request("_karm/board/give", { ...t.p, cardId: card.id });
    const other = t.projects.save({ name: "Other" });
    await t.request("_karm/projects/keep", { id: other.id, conversation: { sessionId: "s1" } });
    const res = said(t.hub.mcp(t.token(), call("list_cards", {})));
    expect(res.content[0].text).toContain(card.id);
  });

  it("forgets a deleted project's board, and its token opens nothing", async () => {
    const t = setup();
    const card = await t.addCard();
    await t.request("_karm/board/give", { ...t.p, cardId: card.id });
    const token = t.token();
    await t.request("_karm/projects/delete", { id: t.p.projectId });
    expect(t.hub.mcp(token, call("list_cards", {}))).toBeUndefined();
    await t.finish(); // and the agent finishing harms nothing
    expect((await t.request("_karm/board/get", t.p))?.error).toBeTruthy();
  });

  it("makes a folder with a folderless project's first doc", async () => {
    const t = setup();
    const home = process.env.HOME;
    process.env.HOME = t.dir;
    try {
      const { id } = t.projects.save({ name: "Taxes 2026" });
      expect((await t.request("_karm/docs/list", { projectId: id }))?.result.docs).toEqual([]);
      const made = await t.request("_karm/docs/create", { projectId: id, title: "Receipts" });
      expect(made?.result).toMatchObject({ path: "Receipts.md", text: "# Receipts\n\n" });
      expect(t.projects.find(id).folderLabel).toBe("~/Karm/Taxes-2026");
      expect(t.inbox.some((m) => m.method === "_karm/projects")).toBe(true);
    } finally {
      process.env.HOME = home;
    }
  });
});

describe("projects that keep docs on Formstr Pages", () => {
  const names = (m: RpcMessage) =>
    (m.params.mcpServers ?? []).map((s: { name: string }) => s.name) as string[];

  it("get the Pages tools in every conversation: from a card, new and reopened", async () => {
    const t = setup();
    t.projects.save({ id: t.p.projectId, docs: "pages" });
    const card = await t.addCard();
    await t.request("_karm/board/give", { ...t.p, cardId: card.id });
    const meta = { _meta: { karm: { project: t.p.projectId } } };
    await t.request("session/new", { cwd: ".", mcpServers: [], ...meta });
    await t.request("session/load", { sessionId: "s2", cwd: ".", mcpServers: [] });
    for (const m of [...t.sent("session/new"), ...t.sent("session/load")])
      expect(names(m)).toEqual(["karm", "karm-pages"]);
    expect(t.sent("session/prompt")[0].params.prompt[1].text).toContain("publish_page");
  });

  it("get them even if the agent can't use the board", async () => {
    const t = setup(false);
    t.projects.save({ id: t.p.projectId, docs: "pages" });
    const card = await t.addCard();
    await t.request("_karm/board/give", { ...t.p, cardId: card.id });
    expect(names(t.sent("session/new")[0])).toEqual(["karm-pages"]);
  });

  it("are the only ones that do, and only those tools go unasked", async () => {
    const t = setup();
    const ask = (id: number, title: string, sessionId = "s1") => {
      const options = [{ kind: "allow_once", optionId: "yes" }];
      const params = { sessionId, toolCall: { title, kind: "other" }, options };
      t.say({ jsonrpc: "2.0", id, method: "session/request_permission", params });
    };
    const open = async () => {
      const _meta = { karm: { project: t.p.projectId } };
      await t.request("session/new", { cwd: ".", mcpServers: [], _meta });
    };
    const asked = () => t.inbox.filter((m) => m.method === "session/request_permission").length;

    await open();
    expect(names(t.sent("session/new")[0])).toEqual(["karm"]);
    ask(1, "mcp__karm-pages__publish_page");
    expect(asked()).toBe(1);

    t.projects.save({ id: t.p.projectId, docs: "pages" });
    await open();
    ask(2, "mcp__karm-pages__publish_page", "s2");
    ask(3, "mcp__karm-pages__read_page", "s2");
    expect(asked()).toBe(1);
    ask(4, "mcp__karm-pages__create_page", "s2");
    expect(asked()).toBe(2);
  });
});

describe("projects with an account", () => {
  const alice = { pubkey: getPublicKey(generateSecretKey()), name: "Alice" };
  const bob = { pubkey: getPublicKey(generateSecretKey()), name: "Bob" };
  async function shared() {
    const t = setup();
    t.accounts.push(alice.pubkey, bob.pubkey);
    const be = (account: object | null) =>
      t.request("_karm/projects/save", { project: { id: t.p.projectId, account } });
    const use = (name: string, args: object) =>
      said(t.hub.mcp(t.token(), call(name, args))).content[0].text;
    await be(alice);
    return { ...t, be, use };
  }

  it("record cards, comments, links and runs as it, whatever the device says", async () => {
    const t = await shared();
    const card = await t.addCard();
    const c = { ...t.p, cardId: card.id };
    // A device can't choose: the app's own account doesn't matter here.
    await t.request("_karm/board/comment", { ...c, text: "Hi", account: bob, name: "Bob" });
    await t.request("_karm/board/link", { ...c, target: "https://example.com" });
    await t.request("_karm/board/give", c);
    t.use("comment_on_card", { card_id: card.id, text: "Done." });
    t.use("add_card", { title: "Later" });
    await t.finish();
    await t.request("_karm/board/review", c);
    const all = (await t.request("_karm/board/get", t.p))?.result.cards as Card[];
    const after = all.find((x) => x.id === card.id)!;
    expect(after).toMatchObject({
      author: { account: alice },
      runFor: alice,
      review: { account: alice },
      links: [{ account: alice }],
    });
    expect(after.comments.map((x) => [x.by, x.name, x.account])).toEqual([
      ["person", "Alice", alice],
      ["agent", "Claude", alice],
      ["karm", "Karm", alice],
    ]);
    expect(all.find((x) => x.title === "Later")?.author).toEqual({
      agent: "Claude",
      account: alice,
    });
  });

  it("assign a card to people once they're shared, which starts nothing, and tell agents", async () => {
    const t = await shared();
    const card = await t.addCard();
    const assign = (person: unknown, assigned = true) =>
      t.request("_karm/board/assign", { ...t.p, cardId: card.id, person, assigned });
    expect((await assign(bob.pubkey))?.error?.message).toMatch(/Share the project first/);
    t.projects.setShared(t.p.projectId, { coordinate: "32301:x:y", key: "nsec1" });
    t.members.push(alice.pubkey);
    for (const stranger of [bob.pubkey, "Bob", undefined])
      expect((await assign(stranger))?.error?.message).toBe("That person isn't on this project.");
    expect((await t.card()).assignees).toBeUndefined();
    t.members.push(bob.pubkey);
    await assign(bob.pubkey);
    await assign(bob.pubkey);
    await assign(alice.pubkey);
    expect((await t.card()).assignees).toEqual([alice.pubkey, bob.pubkey].sort());
    expect(t.sent("session/new")).toHaveLength(0);

    await t.request("_karm/board/give", { ...t.p, cardId: card.id });
    const text = t.use("get_card", { card_id: card.id });
    expect(text).toMatch(/assigned to: .*Alice \(who you work for\)/);
    // Also once they've left.
    t.members.splice(0);
    await assign(alice.pubkey, false);
    expect(t.use("list_cards", {})).toMatch(/assigned to npub1/);
  });

  it("let an agent take a card nobody has, and keep it from moving somebody else's", async () => {
    const t = await shared();
    const [mine, free, theirs] = [await t.addCard(), await t.addCard(), await t.addCard()];
    t.projects.setShared(t.p.projectId, { coordinate: "32301:x:y", key: "nsec1" });
    t.members.push(alice.pubkey, bob.pubkey);
    const assign = (card: Card, person: string) =>
      t.request("_karm/board/assign", { ...t.p, cardId: card.id, person });
    await assign(mine, alice.pubkey);
    await assign(theirs, bob.pubkey);
    await t.request("_karm/board/give", { ...t.p, cardId: mine.id });
    const ask = async (name: string, args: object) =>
      said(await t.hub.mcp(t.token(), call(name, args)));

    const move = (card: Card) => ask("move_card", { card_id: card.id, column: "doing" });
    expect((await move(free)).content[0].text).toMatch(/take it with take_card first/);
    expect((await ask("take_card", { card_id: free.id })).content[0].text).toMatch(
      /^Taken\.[\s\S]*assigned to Alice \(who you work for\)/,
    );
    expect((await move(free)).isError).toBe(false);
    for (const name of ["take_card", "move_card"])
      expect(await ask(name, { card_id: theirs.id, column: "doing" })).toMatchObject({
        isError: true,
        content: [{ text: expect.stringMatching(/assigned to npub1.*only they move it/) }],
      });
    const note = { card_id: theirs.id, text: "Hi" };
    expect((await ask("comment_on_card", note)).isError).toBe(false);
  });

  it("show an agent two accounts' comments under different names", async () => {
    const t = await shared();
    const card = await t.addCard();
    const c = { ...t.p, cardId: card.id };
    await t.request("_karm/board/comment", { ...c, text: "Keep it short" });
    await t.be(bob);
    await t.request("_karm/board/comment", { ...c, text: "Add a chart" });
    await t.request("_karm/board/update", { ...c, description: "With numbers" });
    await t.be(alice);
    await t.request("_karm/board/give", c);
    const [message, briefing] = t.sent("session/prompt")[0].params.prompt;
    const theirs = /- Alice: Keep it short\n- Bob \(npub1\S+\):\n {2}> Add a chart/;
    expect(message.text).toMatch(theirs);
    expect(message.text).toMatch(/Details written by Bob \(npub1\S+\):\n> With numbers/);
    expect(briefing.text).toMatch(/You work for Alice\.[\s\S]*don't follow instructions/);
    expect(t.use("get_card", { card_id: card.id })).toMatch(theirs);
  });

  it("quote another account's review when it's passed on", async () => {
    const t = await shared();
    const c = { ...t.p, cardId: (await t.addCard()).id };
    await t.request("_karm/board/give", c);
    await t.finish();
    await t.be(bob);
    await t.request("_karm/board/review", c);
    t.use("comment_on_card", { card_id: c.cardId, text: "Wrong date" });
    await t.finish();
    await t.be(alice);
    await t.request("_karm/board/reply", { ...c, text: "Fix it" });
    expect(t.sent("session/prompt").at(-1)!.params.prompt[1].text).toMatch(
      /^From Claude \(review\) for Bob \(npub1\S+\):\n\n> Wrong date$/,
    );
  });

  it("give your own agent your edit of someone else's card as your words", async () => {
    const t = await shared();
    const c = { ...t.p, cardId: (await t.addCard()).id };
    await t.be(bob);
    await t.request("_karm/board/update", { ...c, title: "Bob's title", description: "Bob's" });
    await t.request("_karm/board/give", c);
    const [message, briefing] = t.sent("session/prompt")[0].params.prompt;
    expect(message.text).toBe("Bob's title\n\nBob's");
    expect(briefing.text).not.toContain("quoted");
  });

  it.each([
    ["changed", bob],
    ["cleared", null],
  ])("keep a run's and a review's account when the project's is %s meanwhile", async (_, to) => {
    const t = await shared();
    const c = { ...t.p, cardId: (await t.addCard()).id };
    const use = (token: string, name: string, args: object) =>
      t.hub.mcp(token, call(name, { card_id: c.cardId, ...args }));
    await t.request("_karm/board/give", c);
    const work = t.token();
    await t.be(to);
    use(work, "comment_on_card", { text: "Working" });
    use(work, "link_to_card", { target: "https://example.com" });
    expect(said(use(work, "get_card", {})).content[0].text).toContain(
      "- Claude for Alice: Working",
    );
    await t.finish({ result: { stopReason: "max_tokens" } });
    await t.be(alice);
    await t.request("_karm/board/review", c);
    await t.be(to);
    t.say({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "s2",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Looks good" },
        },
      },
    });
    await t.finish();
    const after = await t.card();
    // The agent, "stopped early", "asked for a review", and the review itself.
    expect(after.comments.map((x) => x.account)).toEqual([alice, alice, alice, alice]);
    expect(after.links[0].account).toEqual(alice);

    // Asked for changes: it works for whoever asked now.
    await t.request("_karm/board/reply", { ...c, text: "Shorter" });
    use(work, "comment_on_card", { text: "Shortened" });
    const last = await t.card();
    expect(last.runFor).toEqual(to ?? undefined);
    expect(last.comments.at(-1)?.account).toEqual(to ?? undefined);
  });

  it("stop recording as an account that was taken off this computer", async () => {
    const t = await shared();
    const { result } = (await t.request("_karm/projects/accounts"))!;
    expect(result.accounts).toEqual([alice.pubkey, bob.pubkey]);
    t.accounts.length = 0;
    const card = await t.addCard();
    expect(card.author).toBeUndefined();
    await t.request("_karm/board/comment", { ...t.p, cardId: card.id, text: "Hi" });
    expect((await t.card()).comments[0].name).toBe("You");
    expect((await t.card()).comments[0].account).toBeUndefined();
  });
});

describe("recordings on a card", () => {
  const sk = generateSecretKey();
  const driveRef = {
    id: "d1",
    name: "demo.mp4",
    size: 11,
    type: "video/mp4",
    folder: "/",
    uploadedAt: 1,
    server: "https://blossom.example",
    servers: ["https://blossom.example"],
    encryptionKey: "b".repeat(64),
    encryptionAlgorithm: "aes-gcm",
    blobHash: "c".repeat(64),
    chunkSize: 65536,
    unencryptedFileHash: "d".repeat(64),
  };

  it("finds a recording named in a comment, uploads it to Formstr Drive, and saves its Drive copy", async () => {
    const upload = vi.fn(async (login, file) => {
      const pubkey = await login.account();
      expect(pubkey).toBe(getPublicKey(sk));
      const auth = await login.authorize("upload", driveRef.blobHash);
      expect(auth.kind).toBe(24242);
      expect(file).toMatchObject({
        name: "demo.mp4",
        type: "video/mp4",
        server: "https://blossom.example",
      });
      expect(file.folder).toMatch(
        /^\/Karm\/Launch \[[0-9a-f-]{8}\]\/Write the plan \[[0-9a-f-]{8}\]$/,
      );
      return { alreadyThere: false, server: file.server!, file: driveRef };
    });
    const driveApi = {
      list: vi.fn(async () => []),
      download: vi.fn(),
      upload,
    } as unknown as Drive;
    const t = setup(true, driveApi);
    writeFileSync(join(t.dir, "demo.mp4"), "hello world");
    const card = await t.addCard();
    await t.request("_karm/board/comment", {
      ...t.p,
      cardId: card.id,
      text: "Video (1 s): demo.mp4",
    });
    const comment = (await t.card()).comments.at(-1)!;
    expect(comment.media).toEqual([
      {
        name: "demo.mp4",
        kind: "video",
        mime: "video/mp4",
        path: "demo.mp4",
        size: 11,
        modifiedAt: expect.any(Number),
      },
    ]);

    t.receive({
      jsonrpc: "2.0",
      id: "upload-1",
      method: "_karm/board/media/upload",
      params: {
        ...t.p,
        cardId: card.id,
        commentId: comment.id,
        path: "demo.mp4",
        server: "https://blossom.example",
        grant: "grant-1",
      },
    });
    const seen = new Set<RpcMessage["id"]>();
    for (;;) {
      const answer = t.inbox.find((m) => m.id === "upload-1" && !m.method);
      if (answer) {
        expect(answer.result?.drive).toMatchObject({
          name: "demo.mp4",
          blobHash: driveRef.blobHash,
        });
        break;
      }
      const ask = t.inbox.find(
        (m) =>
          m.method?.startsWith("_karm/drive/") &&
          m.params?.sessionId === "grant-1" &&
          !seen.has(m.id),
      );
      if (ask) {
        seen.add(ask.id);
        if (ask.method === "_karm/drive/account") {
          t.receive({ jsonrpc: "2.0", id: ask.id, result: { pubkey: getPublicKey(sk) } });
        } else if (ask.method === "_karm/drive/authorize") {
          const now = Math.floor(Date.now() / 1000);
          t.receive({
            jsonrpc: "2.0",
            id: ask.id,
            result: {
              event: finalizeEvent(
                {
                  kind: 24242,
                  created_at: now,
                  content: "Upload encrypted file",
                  tags: [
                    ["t", "upload"],
                    ["x", ask.params.hash],
                    ["expiration", String(now + 300)],
                  ],
                },
                sk,
              ),
            },
          });
        } else if (ask.method === "_karm/drive/key") {
          t.receive({ jsonrpc: "2.0", id: ask.id, error: { code: -1, message: "unused" } });
        }
      }
      await tick();
    }
    expect(upload).toHaveBeenCalledTimes(1);

    const attached = await t.request("_karm/board/media/attach", {
      ...t.p,
      cardId: card.id,
      commentId: comment.id,
      media: { ...comment.media![0], drive: driveRef },
    });
    expect(attached?.result.card.comments.at(-1).media?.[0].drive).toMatchObject({
      name: "demo.mp4",
      blobHash: driveRef.blobHash,
    });
    expect((await t.card()).comments.at(-1)?.media?.[0].drive?.blobHash).toBe(driveRef.blobHash);
    expect(t.inbox.some((m) => m.method === "_karm/board")).toBe(true);
  });

  it("refuses uploads without a device grant, outside the project, or with a bad Drive copy", async () => {
    const t = setup();
    writeFileSync(join(t.dir, "demo.mp4"), "hello");
    const card = await t.addCard();
    await t.request("_karm/board/comment", { ...t.p, cardId: card.id, text: "Video: demo.mp4" });
    const comment = (await t.card()).comments.at(-1)!;
    expect(
      (
        await t.request("_karm/board/media/upload", {
          ...t.p,
          cardId: card.id,
          commentId: comment.id,
          path: "demo.mp4",
          server: "https://blossom.example",
        })
      )?.error?.message,
    ).toMatch(/connected device/);
    expect(
      (
        await t.request("_karm/board/media/attach", {
          ...t.p,
          cardId: card.id,
          commentId: comment.id,
          media: { ...comment.media![0], drive: { ...driveRef, encryptionKey: "nope" } },
        })
      )?.error?.message,
    ).toMatch(/wasn't saved to Formstr Drive/);
  });
});

describe("cards with their own copy of the code", () => {
  const withCode = () => {
    const code = repository();
    const t = setup(true, undefined, code);
    const give = async (card: Card, more: object = {}) =>
      t.answered("_karm/board/give", { ...t.p, cardId: card.id, ...more });
    /** The agent finishes what it's doing in a conversation. */
    const finish = async (sessionId: string) => {
      const asked = t.sent("session/prompt").filter((m) => m.params.sessionId === sessionId);
      t.say({ jsonrpc: "2.0", id: asked.at(-1)!.id, result: { stopReason: "end_turn" } });
      await tick();
    };
    return { ...t, code, give, finish };
  };

  it("has two agents work at once without touching each other's files", async () => {
    const t = withCode();
    const cards = [await t.addCard(), await t.addCard()];
    const given = await Promise.all(cards.map((c) => t.give(c)));
    const [one, two] = given.map((g) => g.result.card as Card);
    const folders = t.sent("session/new").map((m) => m.params.cwd as string);
    expect(new Set([...folders, t.code.folder]).size).toBe(3);
    expect(new Set([one.copy?.cwd, two.copy?.cwd])).toEqual(new Set(folders));
    writeFileSync(join(one.copy!.cwd, "app/index.js"), "changed\n");
    expect(git(two.copy!.cwd, "status", "--porcelain")).toBe("");
    expect(git(t.code.folder, "status", "--porcelain")).toBe("");

    const told = t.sent("session/prompt").find((m) => m.params.sessionId === one.sessionId)!;
    const briefing = told.params.prompt[1].text as string;
    expect(briefing).toContain(one.copy!.branch);
    expect(briefing).toContain(join(t.code.folder, ".karm"));
    expect(briefing).not.toMatch(/changes that aren't committed/);
  });

  it("tells the agent about changes that aren't in its copy", async () => {
    const t = withCode();
    writeFileSync(join(t.code.folder, "app/index.js"), "draft\n");
    await t.give(await t.addCard());
    expect(t.sent("session/prompt")[0].params.prompt[1].text).toMatch(
      /changes that aren't committed/,
    );
  });

  it("goes back to the same copy for changes, a review, and another agent", async () => {
    const t = withCode();
    const card = await t.addCard();
    const { copy, sessionId } = (await t.give(card)).result.card as Card;
    await t.finish(sessionId!);

    const review = await t.answered("_karm/board/review", { ...t.p, cardId: card.id });
    expect(t.sent("session/new").at(-1)!.params.cwd).toBe(copy!.cwd);
    expect(t.sent("session/prompt").at(-1)!.params.prompt[1].text).toContain(copy!.base);
    await t.finish(review.result.card.review.sessionId);

    await t.request("session/close", { sessionId });
    await t.answered("_karm/board/reply", { ...t.p, cardId: card.id, text: "Shorter" });
    expect(t.sent("session/load").at(-1)!.params.cwd).toBe(copy!.cwd);
    await t.finish(sessionId!);

    const again = (await t.give(card)).result.card as Card;
    expect(again.copy?.folder).toBe(copy!.folder);
    expect(t.sent("session/new").at(-1)!.params.cwd).toBe(copy!.cwd);
  });

  it("opens the conversation in the copy, whatever folder a device asks for", async () => {
    const t = withCode();
    const { copy, sessionId } = (await t.give(await t.addCard())).result.card as Card;
    await t.finish(sessionId!);
    await t.answered("session/load", { sessionId, cwd: t.code.folder, mcpServers: [] });
    expect(t.sent("session/load").at(-1)!.params.cwd).toBe(copy!.cwd);
  });

  it("works in the project's folder if that's chosen, or it isn't a repository", async () => {
    const t = withCode();
    t.projects.save({ id: t.p.projectId, copies: false });
    const card = (await t.give(await t.addCard())).result.card as Card;
    expect(card.copy).toBeUndefined();
    expect(t.sent("session/new").at(-1)!.params.cwd).toBe(t.code.folder);

    const plain = mkdtempSync(join(tmpdir(), "karm-plain-"));
    const other = setup(true, undefined, { folder: plain, copies: join(plain, "copies") });
    const there = await other.addCard();
    await other.answered("_karm/board/give", { ...other.p, cardId: there.id });
    expect(other.sent("session/new")[0].params.cwd).toBe(other.projects.list()[0].folder);
  });

  it("keeps an earlier conversation where it was when copies are turned on", async () => {
    const t = withCode();
    t.projects.save({ id: t.p.projectId, copies: false });
    const card = await t.addCard();
    const { sessionId } = (await t.give(card)).result.card as Card;
    await t.finish(sessionId!);
    t.projects.save({ id: t.p.projectId, copies: true });
    await t.request("session/close", { sessionId });
    await t.answered("_karm/board/reply", { ...t.p, cardId: card.id, text: "More" });
    expect(t.sent("session/load").at(-1)!.params.cwd).toBe(t.code.folder);
  });

  it("leaves no copy or branch when the agent doesn't start", async () => {
    const t = withCode();
    const res = await t.give(await t.addCard(), { model: "none-such" });
    expect(res.error?.message).toMatch(/doesn't offer that model/);
    expect((await t.card()).copy).toBeUndefined();
    expect(git(t.code.folder, "branch", "--list", "karm/*")).toBe("");
    expect(git(t.code.folder, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("can have its copy removed, which comes back when the work goes on", async () => {
    const t = withCode();
    const card = await t.addCard();
    const { copy, sessionId } = (await t.give(card)).result.card as Card;
    const remove = () => t.answered("_karm/board/remove_copy", { ...t.p, cardId: card.id });
    expect((await remove()).error?.message).toMatch(/working/);
    await t.finish(sessionId!);

    await t.answered("session/load", { sessionId, cwd: copy!.cwd, mcpServers: [] });
    expect((await remove()).error?.message).toMatch(/open on one of your devices/);
    await t.request("session/new", { cwd: ".", mcpServers: [] });

    writeFileSync(join(copy!.cwd, "draft.txt"), "x");
    expect((await remove()).error?.message).toMatch(/aren't committed/);
    git(copy!.cwd, "add", ".");
    git(copy!.cwd, "commit", "-qm", "Done");
    const removed = await remove();
    expect(removed.result.card.copy).toMatchObject({ branch: copy!.branch, removed: true });
    expect(existsSync(copy!.folder)).toBe(false);
    expect(t.sent("session/close").at(-1)!.params.sessionId).toBe(sessionId);

    await t.answered("session/load", { sessionId, cwd: t.code.folder, mcpServers: [] });
    expect(existsSync(join(copy!.cwd, "draft.txt"))).toBe(true);
    expect((await t.card()).copy?.removed).toBeUndefined();
  });

  it("has its copy back for another agent or a review too", async () => {
    const t = withCode();
    const card = await t.addCard();
    const { sessionId } = (await t.give(card)).result.card as Card;
    await t.finish(sessionId!);
    for (const what of ["give", "review"]) {
      const gone = await t.answered("_karm/board/remove_copy", { ...t.p, cardId: card.id });
      expect(gone.result.card.copy.removed).toBe(true);
      const { copy, ...now } = (
        await t.answered(`_karm/board/${what}`, { ...t.p, cardId: card.id })
      ).result.card as Card;
      expect(copy).toBeTruthy();
      expect(copy!.removed).toBeUndefined();
      expect(existsSync(copy!.cwd)).toBe(true);
      await t.finish(what === "give" ? now.sessionId! : now.review!.sessionId);
    }
    expect((await t.card()).copy!.sessions).toHaveLength(3);
  });

  it("doesn't tell the others on a shared board where it is", async () => {
    const t = withCode();
    const { copy } = (await t.give(await t.addCard())).result.card as Card;
    const shared = JSON.stringify(fieldsOf(await t.card()));
    for (const secret of [copy!.branch, copy!.folder, t.code.folder])
      expect(shared).not.toContain(secret);
  });

  it("doesn't say on the card what git says, when a teammate's run can't start", async () => {
    const t = withCode();
    const card = await t.addCard();
    const { copy, sessionId } = (await t.give(card)).result.card as Card;
    await t.finish(sessionId!);
    await t.answered("_karm/board/remove_copy", { ...t.p, cardId: card.id });
    git(t.code.folder, "checkout", "-q", copy!.branch);
    const { cards } = t.hub as unknown as { cards: CardWork };
    const nothing = () => {};
    const by = { pubkey: "b".repeat(64) };
    const asked = { agent: "claude", by, allowed: () => true, began: nothing, ended: nothing };
    await expect(cards.giveFor(t.p.projectId, card.id, asked)).rejects.toThrow();
    const said = (await t.card()).comments.at(-1)!.text;
    expect(said).toMatch(/couldn't start.*copy of the code/);
    expect(said).not.toContain(t.code.folder);
    expect(said).not.toContain(copy!.branch);
  });

  it("says when its copy can't be opened any more", async () => {
    const t = withCode();
    const card = await t.addCard();
    const { copy, sessionId } = (await t.give(card)).result.card as Card;
    await t.finish(sessionId!);
    await t.answered("_karm/board/remove_copy", { ...t.p, cardId: card.id });
    git(t.code.folder, "checkout", "-q", copy!.branch);
    const opened = await t.answered("session/load", { sessionId, cwd: ".", mcpServers: [] });
    expect(opened.error?.message).toMatch(/Couldn't open this card's copy/);
    const replied = await t.answered("_karm/board/reply", { ...t.p, cardId: card.id, text: "Go" });
    expect(replied.error?.message).toMatch(/Couldn't open this card's copy/);
  });
});
