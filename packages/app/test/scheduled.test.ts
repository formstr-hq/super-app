/** Scheduled tasks on a computer this device isn't switched to. */
import { expect, it } from "vitest";

import { until } from "../../transport/test/localRelay";

import { another, connected, state } from "./computer";

it("puts a task on another computer, runs it there, and opens the run", async () => {
  const { computer: here } = await connected();
  const { computer: there, link } = await another("steam-deck");
  const { askComputer, openRun, moveTask, runTask, saveTask, watchComputer } =
    await import("../src/karm/scheduled");
  const { savedHomeNode } = await import("../src/karm/homeNodeLink");
  const id = "11111111-2222-3333-4444-555555555555";
  const task = { id, name: "News", instructions: "Sum up the news", cron: "0 9 * * *" };
  const on = (c: typeof here) => c.hub!.scheduled!.list();

  await expect(saveTask(there.npub, task)).rejects.toThrow("steam-deck can't be reached");
  const stop = watchComputer(link);
  await until(() => there.hub!.agentPid !== null, 8000);
  let agents: { agents: unknown[] } | undefined;
  await until(() => {
    void askComputer<{ agents: unknown[] }>(there.npub, "agents").then(
      (a) => (agents = a),
      () => {},
    );
    return !!agents;
  }, 8000);
  expect(agents!.agents).toMatchObject([{ id: "claude" }]);

  await saveTask(here.npub, task);
  await moveTask(here.npub, there.npub, { ...task, agent: "claude" });
  expect(on(here)).toEqual([]);
  await runTask(there.npub, id);
  await until(() => on(there)[0].runs[0].state === "done");
  expect(there.prompts).toEqual(["Sum up the news"]);
  // This device is still where it was.
  expect(savedHomeNode()?.npub).toBe(here.npub);
  expect(state().status).toBe("ready");

  stop();
  const [run] = on(there)[0].runs;
  await openRun(there.npub, run);
  expect(savedHomeNode()?.npub).toBe(there.npub);
  expect(state().sessionId).toBe(run.sessionId);
  await until(() => state().items.some((i) => i.kind === "agent"));
}, 30_000);
