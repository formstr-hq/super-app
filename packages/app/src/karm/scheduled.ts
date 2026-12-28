/**
 * Scheduled tasks: what an agent does at set times, by itself. Each computer
 * keeps and runs its own (home-node/src/scheduled.ts).
 *
 * The connected computer's are in the agent store. While they're on screen the
 * other known computers are connected to as well, so a task can be seen and
 * put on any of them without switching this device over.
 */
import { useEffect, useMemo } from "react";
import { create } from "zustand";

import { AcpClient, type LiveSession } from "../ai/acp/acpClient";
import { connectHomeNode } from "../ai/acp/homeNode";
import { ConnectionLost, JsonRpcError } from "../ai/acp/jsonrpc";
import { useSettingsStore } from "../stores/settingsStore";

import { karmRequest, useAgentStore } from "./agentStore";
import { listHomeNodes, savedHomeNode, type HomeNodeLink } from "./homeNodeLink";
import { ensureNodeAccess } from "./nodeAccess";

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
  on: boolean;
  nextAt?: string;
  /** The latest first. */
  runs: TaskRun[];
}

export type TaskFields = Partial<Omit<ScheduledTask, "runs" | "nextAt">> & { id: string };

/** What's known of a computer's tasks. "old": its Karm can't do them. */
interface Known {
  state: "connecting" | "ready" | "away" | "old";
  tasks: ScheduledTask[];
  live: LiveSession[];
}

export interface TaskComputer extends Known {
  npub: string;
  name: string;
  agents: Array<{ id: string; name: string }>;
}

interface Answer {
  tasks: ScheduledTask[];
  live?: LiveSession[];
}

const NOTHING: Known = { state: "connecting", tasks: [], live: [] };
const RETRY_MS = 15_000;

/** The computers this device isn't connected to otherwise. */
const useOthers = create<Record<string, Known>>(() => ({}));
const clients = new Map<string, AcpClient>();
const know = (npub: string, change: Partial<Known>) =>
  useOthers.setState((s) => ({ [npub]: { ...NOTHING, ...s[npub], ...change } }));

/** Stay connected to another computer until the returned function is called. */
export function watchComputer(node: HomeNodeLink): () => void {
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hangUp = () => {};
  const go = async () => {
    try {
      await ensureNodeAccess(node);
      if (over) return;
      const duplex = await connectHomeNode({ npub: node.npub, relays: node.relays });
      const client = new AcpClient(duplex, {
        onScheduled: (tasks) => !over && know(node.npub, { tasks: tasks as ScheduledTask[] }),
        onLive: (live) => !over && know(node.npub, { live }),
      });
      hangUp = () => void client.close().catch(() => {});
      if (over) return hangUp();
      const { tasks, live = [] } = await client.karm<Answer>("scheduled/list");
      if (over) return;
      clients.set(node.npub, client);
      know(node.npub, { state: "ready", tasks, live });
      await duplex.closed;
    } catch (e) {
      hangUp();
      // It answered, so trying again won't help.
      if (e instanceof JsonRpcError) return void (over || know(node.npub, { state: "old" }));
    }
    if (over) return;
    clients.delete(node.npub);
    know(node.npub, { state: "away" });
    timer = setTimeout(() => void go(), RETRY_MS);
  };
  know(node.npub, { state: "connecting" });
  void go();
  return () => {
    over = true;
    clearTimeout(timer);
    clients.delete(node.npub);
    hangUp();
  };
}

/** Every computer this device knows, with its tasks; the connected one first. */
export function useTaskComputers(): TaskComputer[] {
  const nodes = useSettingsStore((s) => s.homeNodes);
  const active = useSettingsStore((s) => s.activeHomeNodeNpub);
  const others = useOthers();
  const { scheduled, live, status, agents } = useAgentStore();
  // Only which ones there are: their names and agents change while connecting.
  const watched = nodes
    .map((n) => n.npub)
    .filter((n) => n !== active)
    .join(" ");
  useEffect(() => {
    const stops = listHomeNodes()
      .filter((n) => watched.split(" ").includes(n.npub))
      .map(watchComputer);
    return () => stops.forEach((stop) => stop());
  }, [watched]);

  return useMemo(() => {
    const here: Known = {
      state: scheduled
        ? "ready"
        : scheduled === false
          ? "old"
          : status === "offline"
            ? "away"
            : "connecting",
      tasks: scheduled || [],
      live,
    };
    return nodes
      .map((n) => ({
        ...(n.npub === active ? here : (others[n.npub] ?? NOTHING)),
        ...{ npub: n.npub, name: n.name },
        agents: n.npub === active && agents.length ? agents : (n.agents ?? []),
      }))
      .sort((a, b) => Number(b.npub === active) - Number(a.npub === active));
  }, [nodes, active, others, scheduled, live, status, agents]);
}

/** Ask one of the computers something about Karm itself. */
export function askComputer<T>(
  npub: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  if (npub === savedHomeNode()?.npub) return karmRequest<T>(method, params);
  const client = clients.get(npub);
  const name = listHomeNodes().find((n) => n.npub === npub)?.name ?? "That computer";
  return client
    ? client.karm<T>(method, params)
    : Promise.reject(new ConnectionLost(`${name} can't be reached right now.`));
}

async function change(npub: string, what: string, params: Record<string, unknown>): Promise<void> {
  const { tasks } = await askComputer<Answer>(npub, `scheduled/${what}`, params);
  if (npub === savedHomeNode()?.npub) useAgentStore.setState({ scheduled: tasks });
  else know(npub, { tasks });
}

/** Make a task (with a new id), or change the fields given. Empty text clears a choice. */
export const saveTask = (npub: string, task: TaskFields) => change(npub, "save", { task });
export const deleteTask = (npub: string, id: string) => change(npub, "delete", { id });
/** Start it now as well, whatever its times. */
export const runTask = (npub: string, id: string) => change(npub, "run", { id });

/** Put a task on another computer. Its earlier runs stay behind: their conversations are there. */
export async function moveTask(from: string, to: string, task: TaskFields): Promise<void> {
  await saveTask(to, task);
  try {
    await deleteTask(from, task.id);
  } catch (e) {
    throw new Error(`It's on both computers now. Save again to finish. (${(e as Error).message})`);
  }
}

/** Open a run's conversation, on the computer it's on. */
export async function openRun(npub: string, run: TaskRun): Promise<void> {
  const store = useAgentStore.getState();
  if (npub !== savedHomeNode()?.npub) await store.switchNode(npub);
  if (npub !== savedHomeNode()?.npub || !run.sessionId) return;
  await store.openConversation(run.sessionId, run.cwd, run.agent);
}
