import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const far = vi.hoisted(() => ({ karm: vi.fn() }));
// The other computer. How it's really reached is in test/scheduled.test.ts.
vi.mock("./nodeAccess", () => ({ ensureNodeAccess: async () => {}, rememberNodeAccess() {} }));
vi.mock("../ai/acp/homeNode", () => ({
  connectHomeNode: async () => ({ closed: new Promise(() => {}) }),
  getTransportRuntime: vi.fn(),
  homeNodeRelays: () => [],
}));
vi.mock("../ai/acp/acpClient", () => ({
  AcpClient: class {
    karm = far.karm;
    close = async () => {};
  },
}));

import { useSettingsStore } from "../stores/settingsStore";

import * as store from "./agentStore";
import type { Project } from "./projects";
import type { ScheduledTask } from "./scheduled";
import { ScheduledPage } from "./ScheduledPage";
import { cronOf, describeTimes, otherTime, timesOf } from "./scheduleTimes";
import { applyNews } from "./taskNews";

const pick = async (label: string, option: string) => {
  fireEvent.mouseDown(await screen.findByRole("combobox", { name: label }));
  fireEvent.click(within(screen.getByRole("listbox")).getByText(option));
};
const type = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const send = vi.spyOn(store, "karmRequest");
const openConversation = vi.fn();
const task: ScheduledTask = {
  ...{
    id: "t",
    name: "News",
    instructions: "Sum up the news",
    cron: "30 9 * * *",
    agent: "claude",
  },
  ...{ on: true, nextAt: "2027-01-04T09:30:00Z" },
  runs: [
    { id: "r2", at: "2027-01-03T09:30:00Z", state: "failed", problem: "Not signed in" },
    {
      id: "r1",
      at: "2027-01-02T09:30:00Z",
      state: "done",
      sessionId: "s1",
      agent: "claude",
      cwd: "/w",
    },
  ],
};
const AGENTS: Record<string, object[]> = {
  here: [
    { id: "claude", name: "Claude", default: true, models: [{ id: "opus", name: "Opus 5.6" }] },
    { id: "codex", name: "Codex", models: [] },
  ],
  far: [{ id: "goose", name: "Goose", default: true, models: [] }],
};
const answer = (where: string, tasks: ScheduledTask[]) => async (method: string) =>
  method === "agents"
    ? { agents: AGENTS[where] }
    : method === "projects/list"
      ? { projects: where === "here" ? [{ id: "p", name: "Launch" }] : [] }
      : { tasks };
const show = (scheduled: ScheduledTask[] | false, names = ["studio-pc"]) => {
  const homeNodes = names.map((name, i) => ({
    ...{ npub: `n${i}`, name, relays: [], cwd: "." },
    agents: i ? [{ id: "goose", name: "Goose" }] : [{ id: "claude", name: "Claude" }],
  }));
  store.useAgentStore.setState({ scheduledZone: undefined });
  useSettingsStore.setState({ homeNodes, activeHomeNodeNpub: "n0", homeNodeEnabled: true });
  store.useAgentStore.setState({
    ...{ scheduled, live: [], openConversation, connect: async () => {}, status: "ready" },
    agents: [{ id: "claude", name: "Claude", default: true }],
    projects: [{ id: "p", name: "Launch" } as Project],
  });
  render(
    <MemoryRouter>
      <ScheduledPage />
    </MemoryRouter>,
  );
};
const calls = (fn: { mock: { calls: unknown[][] } }, method: string) =>
  fn.mock.calls.filter(([m]) => m === method).map(([, params]) => params);
beforeEach(() => {
  send.mockReset().mockImplementation(answer("here", [task]) as typeof store.karmRequest);
  far.karm.mockReset().mockImplementation(answer("far", []));
  openConversation.mockReset();
});

describe("the times of a task", () => {
  it.each([
    ["5 * * * *", "every hour at :05"],
    ["30 9 * * *", "every day at 9:30 AM"],
    ["0 18 * * 1-5", "every weekday at 6:00 PM"],
    ["0 9 * * 0", "every Sunday at 9:00 AM"],
    ["0 9 1 * *", "at set times (0 9 1 * *)"],
    ["*/15 * * * *", "at set times (*/15 * * * *)"],
    ["0 * * * 1", "at set times (0 * * * 1)"],
  ])("%s is %s, and stays the same when it's opened and saved", (cron, words) => {
    expect(describeTimes(cron)).toBe(words);
    expect(cronOf(timesOf(cron))).toBe(cron);
  });
});

describe("another computer's time", () => {
  const at = "2027-01-04T09:30:00Z";
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // Neither can be this device's.
  const [there] = ["Asia/Tokyo", "America/New_York"].filter((z) => otherTime(z, at) !== undefined);

  it("is only named when its clock shows something else", () => {
    expect(otherTime(here, at)).toBeUndefined();
    expect(otherTime(undefined, at)).toBeUndefined();
    expect(otherTime("Mars/Olympus_Mons", at)).toBeUndefined();
    expect(otherTime(there, at)).toMatch(/^(Tokyo|New York) time$/);
  });

  it("is said with the times, next to this device's", () => {
    show([task]);
    act(() => store.useAgentStore.setState({ scheduledZone: there }));
    expect(screen.getByText(/Every day at 9:30 AM, (Tokyo|New York) time/)).toBeTruthy();
    fireEvent.click(screen.getByText("News"));
    expect(screen.getByText(/Next: .* there, .* here/)).toBeTruthy();
  });
});

describe("news of a change", () => {
  it("changes only what it's about", () => {
    const { runs, ...rest } = task;
    const other = { ...task, id: "u" };
    const all = [task, other];
    expect(applyNews(all, { task: { ...rest, on: false, nextAt: undefined } })[0]).toEqual({
      ...{ ...rest, on: false, nextAt: undefined, runs },
    });
    expect(applyNews(all, { task: { ...rest, id: "v" } })[2].runs).toEqual([]);
    expect(applyNews(all, { next: { id: "u", nextAt: "later" } })[1].nextAt).toBe("later");
    const run = { ...runs[1], state: "working" as const };
    expect(applyNews(all, { run, of: "t" })[0].runs).toEqual([runs[0], run]);
    const many = Array.from({ length: 25 }).reduce<ScheduledTask[]>(
      (ts, _, i) => applyNews(ts, { run: { ...run, id: `n${i}` }, of: "u" }),
      all,
    );
    expect(many[0]).toBe(task);
    expect(many[1].runs).toHaveLength(20);
    expect(many[1].runs[0].id).toBe("n24");
    expect(applyNews(all, { removed: "t" })).toEqual([other]);
  });
});

describe("scheduled tasks", () => {
  it("are made with plain choices, and stay open to say why they weren't saved", async () => {
    show([]);
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    type(/^Name/, "Digest");
    type(/^What should/, "Write the digest");
    await pick("How often", "Every week");
    await pick("Day", "Friday");
    type(/^Time/, "16:45");
    await pick("Project", "Launch");
    await pick("Model", "Opus 5.6");
    expect(screen.queryByRole("combobox", { name: "Computer" })).toBeNull(); // only one
    send.mockRejectedValueOnce(new Error("That's too often."));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("That's too often.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const saved = {
      ...{ id: expect.any(String), name: "Digest", instructions: "Write the digest" },
      ...{ cron: "45 16 * * 5", agent: "claude", model: "opus", projectId: "p", may: "" },
    };
    const saves = calls(send, "scheduled/save") as Array<{ task: { id: string } }>;
    expect(saves.at(-1)).toMatchObject({ task: saved });
    // Trying again is the same task, not a second one.
    expect(saves).toHaveLength(2);
    expect(saves[0].task.id).toBe(saves[1].task.id);
  });

  it("can be turned off from the list", async () => {
    show([task]);
    fireEvent.click(screen.getByRole("checkbox", { name: "News is on" }));
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith("scheduled/save", { task: { id: "t", on: false } }),
    );
  });

  it("show their runs, open a run's conversation, and start now", async () => {
    show([task]);
    fireEvent.click(screen.getByText("News"));
    expect(screen.getByText("Failed · Not signed in")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Run now" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("scheduled/run", { id: "t" }));
    // Only the run that has one.
    fireEvent.click(screen.getByRole("button", { name: "Open conversation" }));
    await waitFor(() => expect(openConversation).toHaveBeenCalled());
    expect(openConversation).toHaveBeenCalledWith("s1", "/w", "claude");
  });

  it("are shown from every computer, and can be made on another with its agent", async () => {
    far.karm.mockImplementation(
      answer("far", [{ ...task, id: "u", name: "Backup", agent: "goose" }]),
    );
    show([task], ["studio-pc", "steam-deck"]);
    expect(await screen.findByText(/Goose on steam-deck/)).toBeTruthy();
    expect(screen.getByText(/Claude on studio-pc/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    type(/^Name/, "Digest");
    type(/^What should/, "Write the digest");
    await pick("Agent", "Codex");
    await pick("Computer", "steam-deck");
    await screen.findByText("Goose");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls(far.karm, "scheduled/save")).toHaveLength(1));
    expect(calls(far.karm, "scheduled/save")[0]).toMatchObject({
      task: { name: "Digest", agent: "goose", model: "", projectId: "" },
    });
    expect(calls(send, "scheduled/save")).toEqual([]);
  });

  it("move to another computer: saved there first, then taken off this one", async () => {
    show([{ ...task, on: false }], ["studio-pc", "steam-deck"]);
    fireEvent.click(screen.getByText("News"));
    fireEvent.click(screen.getByRole("button", { name: "Edit task" }));
    await waitFor(() => expect(calls(far.karm, "scheduled/list")).toHaveLength(1));
    await pick("Computer", "steam-deck");
    await screen.findByText("Goose");
    far.karm.mockRejectedValueOnce(new Error("Couldn't write"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Couldn't write");
    expect(calls(send, "scheduled/delete")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls(send, "scheduled/delete")).toEqual([{ id: "t" }]));
    expect(calls(far.karm, "scheduled/save").at(-1)).toMatchObject({
      task: { id: "t", on: false, agent: "goose" },
    });
  });

  it("ask about everything unless more is allowed, and say what is", async () => {
    show([{ ...task, may: "edit" }]);
    fireEvent.click(screen.getByText("News"));
    expect(screen.getByText("Changes files in its folder without asking")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit task" }));
    await pick("Without asking, it may do", "Anything");
    expect(screen.getByText(/any command and change any file on studio-pc/)).toBeTruthy();
    await screen.findByRole("combobox", { name: "Agent" });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls(send, "scheduled/save")).toMatchObject([{ task: { may: "anything" } }]),
    );
  });

  it("say when the computer's Karm is too old", () => {
    show(false);
    expect(screen.getByText(/need the latest Karm/)).toBeTruthy();
  });
});
