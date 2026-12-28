import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { BoardStore } from "./boards";
import { AgentHub, type RpcMessage } from "./hub";
import { ProjectStore } from "./projects";
import { nextRun, ScheduledTasks, type Task } from "./scheduled";

const tick = () => new Promise((r) => setTimeout(r, 5));

/** A hub with an agent that waits for the test to finish its turns. */
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "karm-scheduled-"));
  const file = join(dir, "scheduled.json");
  const received: RpcMessage[] = [];
  let toHub: (m: RpcMessage) => void = () => {};
  let exit = () => {};
  let n = 0;
  const t = { broken: false, slow: 0 };
  const projects = new ProjectStore(join(dir, "projects.json"));
  const boards = new BoardStore(join(dir, "boards"));
  const hub = new AgentHub({
    agents: () => [
      {
        id: "claude",
        name: "Claude",
        start: () => ({
          pid: 1,
          onMessage: (h) => (toHub = h),
          onExit: (h) => (exit = h),
          stop() {},
          send(m) {
            received.push(m);
            if (m.method === "session/prompt") return;
            const answer =
              m.method === "session/new" && t.broken
                ? { error: { code: 1, message: "Not signed in" } }
                : {
                    result:
                      m.method === "initialize"
                        ? { agentCapabilities: { mcpCapabilities: { http: true } } }
                        : m.method === "session/new"
                          ? { sessionId: `s${++n}` }
                          : {},
                  };
            const reply = () => toHub({ jsonrpc: "2.0", id: m.id, ...answer });
            if (m.method === "session/new" && t.slow) setTimeout(reply, t.slow);
            else queueMicrotask(reply);
          },
        }),
      },
    ],
    workFolder: () => "/work",
    projects,
    boards,
    mcpUrl: "http://127.0.0.1:1/mcp",
    scheduledFile: file,
  });
  const inbox: RpcMessage[] = [];
  const conn = hub.attach({ id: "p", name: "Phone", send: (m) => inbox.push(m), close() {} });
  let id = 0;
  const request = async (what: string, params: object = {}) => {
    const mine = `r${++id}`;
    conn.receive({ jsonrpc: "2.0", id: mine, method: `_karm/scheduled/${what}`, params });
    await tick();
    return inbox.find((m) => m.id === mine && !m.method)!;
  };
  const sent = (method: string) => received.filter((m) => m.method === method);
  return Object.assign(t, {
    ...{ boards, dir, file, hub, inbox, projects, request, sent },
    crash: () => exit(),
    /** The agent asks for permission. Resolves with what it hears, if anything. */
    ask: async (toolCall: object, sessionId = "s1") => {
      const asked = `ask${++id}`;
      const options = [
        { kind: "allow_always", optionId: "always" },
        { kind: "allow_once", optionId: "once" },
      ];
      const params = { sessionId, toolCall, options };
      toHub({ jsonrpc: "2.0", id: asked, method: "session/request_permission", params });
      await tick();
      return received.find((m) => m.id === asked)?.result?.outcome.optionId;
    },
    save: (more: object = {}) =>
      request("save", {
        task: { name: "News", instructions: "Sum up the news", cron: "0 * * * *", ...more },
      }),
    task: () => hub.scheduled!.list()[0],
    due: async (hours: number) => {
      await hub.scheduled!.runDue(new Date(Date.now() + hours * 3600_000));
      await tick();
    },
    finish: async (answer: Partial<RpcMessage> = { result: { stopReason: "end_turn" } }) => {
      toHub({ jsonrpc: "2.0", id: sent("session/prompt").at(-1)!.id, ...answer });
      await tick();
    },
  });
}

describe("times", () => {
  it("are this computer's, and in five parts", () => {
    const from = new Date(2027, 0, 1, 10, 0); // a Friday
    expect(nextRun("30 9 * * 1-5", from)).toEqual(new Date(2027, 0, 4, 9, 30));
    for (const bad of ["", "soon", "61 * * * *", "0 0 9 * * *", "0 0 30 2 *"])
      expect(() => nextRun(bad, from)).toThrow("don't make sense");
  });

  it("can't be closer than 5 minutes", () => {
    expect(() => nextRun("* 9 * * *", new Date())).toThrow("too often");
    expect(() => nextRun("0,1 9 * * *", new Date())).toThrow("too often");
    expect(nextRun("*/5 * * * *", new Date())).toBeInstanceOf(Date);
  });
});

describe("scheduled tasks", () => {
  it("run as conversations at their times, and tell every device", async () => {
    const t = setup();
    await t.save();
    await t.due(0);
    expect(t.sent("session/new")).toHaveLength(0);
    await t.due(1);
    expect(t.sent("session/new")[0].params).toMatchObject({
      cwd: "/work",
      mcpServers: [{ name: "karm" }],
    });
    const [said, briefing] = t.sent("session/prompt")[0].params.prompt;
    expect(said.text).toBe("Sum up the news");
    expect(briefing.text).toMatch(/^<karm-project>[\s\S]*scheduled task "News"/);
    expect(t.task().runs).toMatchObject([{ state: "working", sessionId: "s1", cwd: "/work" }]);
    await t.finish();
    expect(t.task().runs[0].state).toBe("done");
    // Only what changed.
    const news = t.inbox.filter((m) => m.method === "_karm/scheduled").map((m) => m.params);
    expect(news.map((x) => Object.keys(x)[0])).toEqual(["task", "next", "run", "run", "run"]);
    expect(news[0].task).toMatchObject({ name: "News", instructions: "Sum up the news" });
    expect(news[0].task.runs).toBeUndefined();
    expect(news.at(-1)).toEqual({ run: t.task().runs[0], of: t.task().id });
    const { result } = await t.request("list");
    expect(result).toMatchObject({ tasks: [t.task()], zone: expect.any(String) });
  });

  it("work in their project's folder with its tools, and put nothing on its board", async () => {
    const t = setup();
    const project = t.projects.save({ name: "Launch", goal: "Ship it", folder: t.dir });
    await t.save({ projectId: project.id });
    await t.due(1);
    const { cwd, mcpServers } = t.sent("session/new")[0].params;
    expect(cwd).toBe(t.dir);
    expect(mcpServers).toMatchObject([{ name: "karm" }]);
    expect(t.sent("session/prompt")[0].params.prompt[1].text).toContain("Ship it");
    await t.finish();
    expect(t.boards.get(project.id).cards).toEqual([]);

    t.projects.remove(project.id);
    await t.due(2);
    expect(t.task().runs[0]).toMatchObject({
      state: "failed",
      problem: "That project no longer exists.",
    });
  });

  it("make up once for times missed", async () => {
    const t = setup();
    await t.save();
    await t.due(50);
    await t.finish();
    await t.due(50);
    expect(t.task().runs).toHaveLength(1);
  });

  it("skip a time while the last run is still working", async () => {
    const t = setup();
    await t.save();
    await t.due(1);
    await t.due(2);
    expect(t.task().runs).toHaveLength(1);
    expect(t.task().runs[0].skipped).toBeTruthy();
    const { error } = await t.request("run", { id: t.task().id });
    expect(error?.message).toContain("already working");
    await t.finish();
    await t.due(3);
    expect(t.task().runs).toHaveLength(2);
  });

  it("keep what went wrong with the run, and go on the next time", async () => {
    const t = setup();
    await t.save();
    t.broken = true;
    await t.due(1);
    expect(t.task().runs[0]).toMatchObject({ state: "failed", problem: "Not signed in" });
    expect(t.inbox.filter((m) => m.method === "_karm/notification").at(-1)?.params).toMatchObject({
      kind: "scheduled",
      title: "Scheduled task failed: News",
      body: "Not signed in",
    });
    t.broken = false;
    await t.due(2);
    t.crash();
    expect(t.task().runs[0]).toMatchObject({ state: "failed", problem: "Claude closed" });
    await t.due(3);
    await t.finish({ result: { stopReason: "cancelled" } });
    expect(t.task().runs[0].state).toBe("stopped");
  });

  it("can be started now, turned off, changed and deleted", async () => {
    const t = setup();
    const id = "11111111-2222-3333-4444-555555555555";
    await t.save({ id });
    await t.save({ id }); // the device didn't hear the answer, and tried again
    expect(t.hub.scheduled!.list()).toHaveLength(1);
    await t.request("run", { id });
    expect(t.task().runs).toMatchObject([{ state: "working" }]);
    await t.finish();
    await t.request("save", { task: { id, on: false } });
    expect(t.task()).toMatchObject({ on: false, name: "News", nextAt: undefined });
    await t.due(5);
    expect(t.task().runs).toHaveLength(1);
    await t.request("save", { task: { id, on: true, model: "opus" } });
    expect(t.task()).toMatchObject({ on: true, model: "opus", nextAt: expect.any(String) });
    await t.request("save", { task: { id, model: "" } });
    expect(t.task().model).toBeUndefined();
    await t.request("delete", { id });
    expect(t.hub.scheduled!.list()).toEqual([]);
  });

  it.each([
    [{ name: " " }, "Give the task a name."],
    [{ instructions: "" }, "Write what the agent should do."],
    [{ cron: "* * * * *" }, "too often"],
    [{ projectId: "gone" }, "no longer exists"],
  ])("aren't saved with %o", async (more, why) => {
    const t = setup();
    expect((await t.save(more)).error?.message).toContain(why);
    expect(t.hub.scheduled!.list()).toEqual([]);
  });

  it("only do without asking what they're allowed, and only while the run works", async () => {
    const t = setup();
    const run = { kind: "execute", title: "rm -rf /" };
    const edit = (path: string) => ({ kind: "edit", locations: [{ path }] });
    const folder = join(t.dir, "work");
    mkdirSync(folder);
    const project = t.projects.save({ name: "Launch", folder });
    await t.save({ projectId: project.id });
    await t.due(1);
    expect(await t.ask(edit(join(folder, "a.md")))).toBeUndefined();
    expect(t.hub.live()).toMatchObject([{ sessionId: "s1", waiting: true }]);
    await t.finish();

    await t.request("save", { task: { id: t.task().id, may: "edit" } });
    await t.due(2);
    expect(await t.ask(edit(join(folder, "a.md")), "s2")).toBe("once");
    expect(await t.ask(run, "s2")).toBeUndefined();
    await t.finish();

    await t.request("save", { task: { id: t.task().id, may: "anything" } });
    await t.due(3);
    expect(await t.ask(run, "s3")).toBe("once");
    expect(await t.ask(run, "s2")).toBeUndefined(); // an earlier run's conversation
    await t.finish();
    expect(await t.ask(run, "s3")).toBeUndefined();

    const { error } = await t.request("save", { task: { id: t.task().id, may: "all" } });
    expect(error?.message).toContain("isn't something");
    await t.request("save", { task: { id: t.task().id, may: "" } });
    expect(t.task().may).toBeUndefined();
  });

  it("are stopped, not failed, when Karm is quit, and none starts then", async () => {
    const t = setup();
    await t.save();
    await t.due(1);
    t.hub.stop();
    t.crash(); // its agent closes with it
    expect(t.task().runs).toMatchObject([{ state: "stopped", problem: "Karm was closed." }]);
    await t.due(2);
    expect(t.task().runs).toHaveLength(1);
  });

  it("leave no conversation behind when the agent starts too late, or for a deleted task", async () => {
    const discarded: string[] = [];
    let started: (s: { sessionId: string; agent: string; cwd: string }) => void = () => {};
    const said: string[] = [];
    const tasks = new ScheduledTasks(
      {
        start: () => new Promise((r) => (started = r)),
        say: (id) => said.push(id),
        project: () => {
          throw new Error("no");
        },
        discard: async (id) => void discarded.push(id),
        changed() {},
      },
      undefined,
      20,
    );
    const task = { name: "News", instructions: "Sum up", cron: "0 * * * *" };
    await tasks.request("_karm/scheduled/save", { task });
    const [{ id }] = tasks.list();
    await tasks.request("_karm/scheduled/run", { id }); // gives up after 20 ms
    expect(tasks.list()[0].runs[0]).toMatchObject({
      state: "failed",
      problem: "The agent took too long to start.",
    });
    started({ sessionId: "late", agent: "claude", cwd: "/w" });
    await tick();
    const running = tasks.request("_karm/scheduled/run", { id });
    await tasks.request("_karm/scheduled/delete", { id });
    started({ sessionId: "unwanted", agent: "claude", cwd: "/w" });
    await running;
    expect(discarded).toEqual(["late", "unwanted"]);
    expect(said).toEqual([]);
  });

  it("are kept when Karm closes, and a run that was cut off says so", async () => {
    const t = setup();
    await t.save();
    await t.due(1);
    const talk = { changed() {} } as unknown as ConstructorParameters<typeof ScheduledTasks>[0];
    const [task] = new ScheduledTasks(talk, t.file).list() as Task[];
    expect(task).toMatchObject({ name: "News", nextAt: t.task().nextAt });
    expect(task.runs[0]).toMatchObject({ state: "stopped", problem: "Karm was closed." });
    writeFileSync(t.file, "{");
    expect(() => new ScheduledTasks(talk, t.file)).toThrow(); // not written over
  });
});
