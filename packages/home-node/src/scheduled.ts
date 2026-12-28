/**
 * Scheduled tasks: something an agent does at set times, by itself.
 *
 * Each run is an ordinary conversation, started here with the task's
 * instructions as its first message. A task can be about a project, and then
 * works in its folder with its tools; nothing is put on the project's board.
 *
 * Kept in `scheduled.json` on this computer. Times are its local time.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { Cron } from "croner";

import type { Said, Started, TurnEnd } from "./cardWork.js";
import type { Project } from "./projects.js";
import { MAY, type May } from "./taskAccess.js";

export interface Run {
  id: string;
  at: string;
  state: "working" | "done" | "stopped" | "failed";
  /** Its conversation, unless it couldn't start or the conversation was deleted. */
  sessionId?: string;
  agent?: string;
  cwd?: string;
  /** Why it stopped or failed. */
  problem?: string;
  /** A later time came while it was still working, and was skipped. */
  skipped?: string;
}

export interface Task {
  id: string;
  name: string;
  /** What the agent is told to do. */
  instructions: string;
  /** Minute, hour, day of month, month, day of week. */
  cron: string;
  /** The default agent if not given. */
  agent?: string;
  model?: string;
  projectId?: string;
  /** What it may do without asking. Asks about everything if not given. */
  may?: May;
  on: boolean;
  /** Not there while it's off. */
  nextAt?: string;
  /** The latest first. */
  runs: Run[];
  createdAt: string;
}

/**
 * What changed, for devices that have the list. Only that: a device may be a
 * phone on relays, and tasks are long.
 */
export type TaskNews =
  /** Made or changed; its runs are as they were. */
  | { task: Omit<Task, "runs"> }
  | { next: { id: string; nextAt: string } }
  /** Started or changed. */
  | { run: Run; of: string }
  | { removed: string };

/** What scheduled tasks need from the hub. */
export interface TaskTalk {
  start(
    agentId: string | undefined,
    cwd: string | undefined,
    projectId: string | undefined,
    model?: string,
  ): Promise<Started & { cwd: string }>;
  say(sessionId: string, blocks: Said[]): void;
  project(id: string): Project;
  /** Get rid of a conversation that was started for nothing. */
  discard(sessionId: string): Promise<void>;
  changed(news: TaskNews): void;
  /** Tell the person on their devices that a run couldn't even start. */
  notify?(input: { title: string; body?: string; kind?: string }): void;
}

type Params = Record<string, unknown>;

const MAX = { name: 200, instructions: 20_000 } as const;
const MAX_TASKS = 200;
const MAX_RUNS = 20;
/** "* 9 * * *" is every minute from 9 to 10, and rarely what someone meant. */
const MIN_GAP_MS = 5 * 60_000;
const CHECKED_RUNS = 100;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** When it's next due after `from`. Throws in plain words if the times make no sense. */
export function nextRun(cron: string, from: Date): Date {
  let runs: Date[] = [];
  // Croner also takes seconds and years; five fields is what people know as cron.
  if (cron.split(" ").length === 5)
    try {
      runs = new Cron(cron, { paused: true }).nextRuns(CHECKED_RUNS, from);
    } catch {
      /* said below */
    }
  if (!runs.length)
    throw new Error("Those times don't make sense. Use five parts, like 0 9 * * 1-5.");
  if (runs.some((r, i) => i > 0 && r.getTime() - runs[i - 1].getTime() < MIN_GAP_MS))
    throw new Error("That's too often. Leave at least 5 minutes between runs.");
  return runs[0];
}

export class ScheduledTasks {
  private tasks: Task[] = [];
  private checking = false;
  private closed = false;

  constructor(
    private readonly talk: TaskTalk,
    /** Without a file they're remembered until Karm stops. */
    private readonly file?: string,
    private readonly startLimitMs = 60_000,
  ) {
    if (!file || !existsSync(file)) return;
    // An unreadable file stops here rather than being overwritten by the next save.
    const { tasks = [] } = JSON.parse(readFileSync(file, "utf8")) as { tasks?: Task[] };
    this.tasks = tasks.map((t) => ({
      ...t,
      runs: t.runs.map((r) => (r.state === "working" ? { ...r, ...CLOSED } : r)),
    }));
  }

  list(): Task[] {
    return this.tasks;
  }

  /** `_karm/scheduled/*`, from a device. Only `list` answers with them; changes are announced. */
  async request(method: string, params: Params): Promise<Task[] | undefined> {
    switch (method) {
      case "_karm/scheduled/list":
        return this.tasks;
      case "_karm/scheduled/save":
        this.save((params.task ?? {}) as Params);
        break;
      case "_karm/scheduled/delete":
        this.write(
          this.tasks.filter((t) => t.id !== params.id),
          { removed: String(params.id) },
        );
        break;
      case "_karm/scheduled/run": {
        const task = this.find(params.id);
        if (working(task)) throw new Error("It's already working on this.");
        await this.run(task.id);
        break;
      }
      default:
        throw new Error("This computer's Karm doesn't know how to do that. Update it there.");
    }
    return undefined;
  }

  /** Karm is closing: runs end here, and nothing new starts. */
  stop(): void {
    this.closed = true;
    for (const r of this.runs()) if (r.state === "working") this.patchRun(r.id, CLOSED);
  }

  /** What the run in a conversation may do without asking, while it works. */
  mayIn(sessionId: string): May | undefined {
    return this.tasks.find((t) =>
      t.runs.some((r) => r.sessionId === sessionId && r.state === "working"),
    )?.may;
  }

  /**
   * Start what's due. Times missed while the computer was off or asleep are
   * made up for once, however many there were.
   */
  async runDue(now = new Date()): Promise<void> {
    if (this.checking || this.closed) return;
    this.checking = true;
    try {
      const due = this.tasks.filter((t) => t.nextAt && Date.parse(t.nextAt) <= now.getTime());
      for (const { id } of due) {
        const task = this.tasks.find((t) => t.id === id);
        // Turned off or deleted while another one was starting.
        if (!task?.nextAt || this.closed) continue;
        // First, so whatever goes wrong isn't tried again until the next time.
        const nextAt = nextRun(task.cron, now).toISOString();
        this.write(
          this.tasks.map((t) => (t === task ? { ...t, nextAt } : t)),
          { next: { id, nextAt } },
        );
        const busy = working(task);
        if (busy) this.patchRun(busy.id, { skipped: now.toISOString() });
        else await this.run(id);
      }
    } finally {
      this.checking = false;
    }
  }

  /** An agent has nothing more to do in a conversation. */
  turnEnded(sessionId: string, end: TurnEnd): void {
    // Only the run itself: the person may go on talking there afterwards.
    const run = this.runs().find((r) => r.sessionId === sessionId && r.state === "working");
    if (!run) return;
    if (end.error)
      this.patchRun(run.id, { state: "failed", problem: end.error.message.slice(0, 1000) });
    else if (end.stopReason && end.stopReason !== "end_turn")
      this.patchRun(run.id, {
        state: "stopped",
        problem: end.stopReason === "cancelled" ? undefined : "The agent stopped early.",
      });
    else this.patchRun(run.id, { state: "done" });
  }

  forgetConversation(sessionId: string): void {
    for (const r of this.runs().filter((x) => x.sessionId === sessionId))
      this.patchRun(r.id, { sessionId: undefined });
  }

  /** Make a task, or change the fields given of one there is. */
  private save(input: Params): void {
    const existing = this.tasks.find((t) => t.id === input.id);
    if (!existing && this.tasks.length >= MAX_TASKS)
      throw new Error("There are too many scheduled tasks. Delete some first.");
    const text = (key: keyof typeof MAX) => {
      const v = input[key] === undefined ? (existing?.[key] ?? "") : String(input[key]).trim();
      if (v.length > MAX[key]) throw new Error(`The ${key} can't be that long.`);
      return v;
    };
    /** Empty clears it. */
    const optional = (key: "agent" | "model" | "projectId") =>
      input[key] === undefined ? existing?.[key] : String(input[key] ?? "") || undefined;
    const cron = String(input.cron ?? existing?.cron ?? "")
      .trim()
      .replace(/\s+/g, " ");
    const on = typeof input.on === "boolean" ? input.on : (existing?.on ?? true);
    const next = nextRun(cron, new Date()).toISOString();
    // Changing something else doesn't skip a time that's about to come.
    const same = existing?.on && existing.cron === cron;
    const task: Task = {
      // From the device, so trying again doesn't make a second one.
      id: existing?.id ?? (UUID.test(String(input.id)) ? String(input.id) : randomUUID()),
      name: text("name"),
      instructions: text("instructions"),
      cron,
      agent: optional("agent"),
      model: optional("model"),
      projectId: optional("projectId"),
      may: input.may === undefined ? existing?.may : mayOf(input.may),
      on,
      nextAt: on ? (same ? existing.nextAt : next) : undefined,
      runs: existing?.runs ?? [],
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    };
    if (!task.name) throw new Error("Give the task a name.");
    if (!task.instructions) throw new Error("Write what the agent should do.");
    if (input.projectId && task.projectId) this.talk.project(task.projectId);
    const { runs: _same, ...rest } = task;
    this.write(
      existing ? this.tasks.map((t) => (t === existing ? task : t)) : [...this.tasks, task],
      { task: rest },
    );
  }

  /** Start a run. What goes wrong is kept with it. */
  private async run(id: string): Promise<void> {
    const task = this.find(id);
    const run: Run = { id: randomUUID(), at: new Date().toISOString(), state: "working" };
    this.write(
      this.tasks.map((t) => (t === task ? { ...t, runs: [run, ...t.runs].slice(0, MAX_RUNS) } : t)),
      { run, of: id },
    );
    const still = () => this.runs().some((r) => r.id === run.id && r.state === "working");
    try {
      const project = task.projectId ? this.talk.project(task.projectId) : undefined;
      const { sessionId, agent, cwd } = await this.inTime(
        this.talk.start(task.agent, project?.folder, project?.id, task.model),
      );
      // Deleted, or Karm closing, while the agent was starting.
      if (!still()) return this.drop(sessionId);
      this.patchRun(run.id, { sessionId, agent, cwd });
      this.talk.say(sessionId, [
        { type: "text", text: task.instructions },
        { type: "text", text: briefing(task, project) },
      ]);
    } catch (e) {
      if (still()) {
        const problem = (e as Error).message.slice(0, 1000);
        this.patchRun(run.id, { state: "failed", problem });
        this.talk.notify?.({
          title: `Scheduled task failed: ${task.name}`,
          body: problem,
          kind: "scheduled",
        });
      }
    }
  }

  /** Its agent isn't started again for this while Karm is closing. */
  private drop(sessionId: string): void {
    if (!this.closed) void this.talk.discard(sessionId);
  }

  /** An agent that hangs while starting mustn't hold up the other tasks. */
  private inTime<T extends Started>(starting: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("The agent took too long to start."));
        // It may yet, for nobody.
        starting.then(
          (s) => this.drop(s.sessionId),
          () => {},
        );
      }, this.startLimitMs);
    });
    return Promise.race([starting, late]).finally(() => clearTimeout(timer));
  }

  private find(id: unknown): Task {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) throw new Error("That task no longer exists.");
    return task;
  }

  private runs(): Run[] {
    return this.tasks.flatMap((t) => t.runs);
  }

  private patchRun(id: string, change: Partial<Run>): void {
    const task = this.tasks.find((t) => t.runs.some((r) => r.id === id));
    const before = task?.runs.find((r) => r.id === id);
    if (!task || !before) return;
    const run = { ...before, ...change };
    const runs = task.runs.map((r) => (r === before ? run : r));
    this.write(
      this.tasks.map((t) => (t === task ? { ...t, runs } : t)),
      { run, of: task.id },
    );
  }

  private write(tasks: Task[], news: TaskNews): void {
    if (this.file) {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify({ tasks }, null, 2) + "\n", { mode: 0o600 });
      renameSync(tmp, this.file);
    }
    this.tasks = tasks;
    this.talk.changed(news);
  }
}

const CLOSED = { state: "stopped", problem: "Karm was closed." } as const;

function mayOf(value: unknown): May | undefined {
  if (!value) return undefined;
  if (!MAY.includes(value as May)) throw new Error("That isn't something a task can be allowed.");
  return value as May;
}

const working = (task: Task) => task.runs.find((r) => r.state === "working");

/** What the agent also needs to know. The tag keeps it out of the chat. */
function briefing(task: Task, p?: Project): string {
  return [
    "<karm-project>",
    `This is a run of the scheduled task "${task.name}". It started by itself and nobody may be ` +
      "watching: do as much as you can without asking, and end with a short report of what you did " +
      "and found.",
    p && `It's about the project "${p.name}".`,
    p?.goal && `What done looks like for the project: ${p.goal}`,
    p?.status && `Where it stands: ${p.status}`,
    p?.folder && p.context && `Before starting, read ${p.context} for context.`,
    p && "Leave the project's board alone unless the task asks for changes to it.",
    "If you have the notify_user tool, notify the person with a short result when you finish, " +
      "and use it sooner if something needs their attention.",
    "</karm-project>",
  ]
    .filter(Boolean)
    .join("\n");
}
