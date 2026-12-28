/** Scheduled tasks as the computer tells them, and what it says when one changes. */

/** What a task's agent may do without asking (home-node/src/taskAccess.ts). */
export type May = "edit" | "anything";

export interface TaskRun {
  id: string;
  at: string;
  state: "working" | "done" | "stopped" | "failed";
  /** Its conversation, unless it couldn't start or was deleted. */
  sessionId?: string;
  agent?: string;
  cwd?: string;
  problem?: string;
  /** A later time was skipped because this was still working. */
  skipped?: string;
}

export interface ScheduledTask {
  id: string;
  name: string;
  instructions: string;
  /** In the computer's local time. */
  cron: string;
  agent?: string;
  model?: string;
  projectId?: string;
  /** Unset: it asks. */
  may?: May;
  on: boolean;
  nextAt?: string;
  /** The latest first. */
  runs: TaskRun[];
}

/** Empty text clears a choice. */
export type TaskFields = Partial<Omit<ScheduledTask, "runs" | "nextAt" | "may">> & {
  id: string;
  may?: May | "";
};

/** One of these at a time (TaskNews in home-node/src/scheduled.ts). */
interface News {
  task?: Omit<ScheduledTask, "runs">;
  next?: { id: string; nextAt: string };
  run?: TaskRun;
  /** The task `run` is of. */
  of?: string;
  removed?: string;
}

const MAX_RUNS = 20;

export function applyNews(tasks: ScheduledTask[], news: Record<string, unknown>): ScheduledTask[] {
  const { task, next, run, of, removed } = news as News;
  if (removed) return tasks.filter((t) => t.id !== removed);
  if (task)
    return tasks.some((t) => t.id === task.id)
      ? tasks.map((t) => (t.id === task.id ? { ...task, runs: t.runs } : t))
      : [...tasks, { ...task, runs: [] }];
  if (next) return tasks.map((t) => (t.id === next.id ? { ...t, nextAt: next.nextAt } : t));
  if (run)
    return tasks.map((t) => {
      if (t.id !== of) return t;
      const runs = t.runs.some((r) => r.id === run.id)
        ? t.runs.map((r) => (r.id === run.id ? run : r))
        : [run, ...t.runs].slice(0, MAX_RUNS);
      return { ...t, runs };
    });
  return tasks;
}
