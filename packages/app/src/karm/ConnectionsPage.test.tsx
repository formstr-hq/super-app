import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

import { useSettingsStore } from "../stores/settingsStore";

import * as store from "./agentStore";
import type { Connection } from "./connections";
import { ConnectionsPage } from "./ConnectionsPage";

const send = vi.spyOn(store, "karmRequest");
let there: Connection[] = [];
let tried: Connection["checked"];
const saves = () =>
  send.mock.calls.filter(([m]) => m === "connections/save").map(([, p]) => p?.connection);

beforeEach(() => {
  there = [];
  tried = { at: "2026-12-29T10:00:00Z", tools: [{ name: "find_threads", description: "Finds" }] };
  send.mockReset().mockImplementation((async (method: string, params: Record<string, never>) => {
    if (method === "connections/save") {
      const { env, headers, projects, ...c } = params.connection as Record<string, object>;
      const before = there.find((x) => x.id === (c as { id?: unknown }).id);
      const next = {
        ...{ on: true, ...before, ...c },
        ...(env && { env: Object.keys(env) }),
        ...(headers && { headers: Object.keys(headers) }),
        ...(projects && { projects }),
      } as unknown as Connection;
      there = [...there.filter((x) => x !== before), next];
    }
    if (method === "connections/check") there = there.map((c) => ({ ...c, checked: tried }));
    if (method === "connections/delete") there = [];
    return { connections: there };
  }) as never);
  useSettingsStore.setState({
    homeNodes: [{ npub: "n", name: "studio-pc", relays: [], cwd: "." }],
    activeHomeNodeNpub: "n",
  } as never);
  store.useAgentStore.setState({
    ...{ status: "ready", connect: vi.fn() },
    projects: [{ id: "p", name: "Marketing" }],
  } as never);
});
const show = () =>
  render(
    <MemoryRouter>
      <ConnectionsPage />
    </MemoryRouter>,
  );
const type = (label: RegExp | string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
async function paste(text: string) {
  await screen.findByText("No connections yet");
  press("Add");
  type(/Paste it here/, text);
  press("Next");
}

it("adds one from a README, tries it, and shows its tools", async () => {
  show();
  await paste(
    '{"mcpServers": {"social": {"command": "node", "args": ["/x y/index.js"], "env": {"KEY": "<key>"}}}}',
  );
  const add = screen.getByRole("button", { name: "Add and try it" });
  expect(add).toBeDisabled();
  type("Value of KEY", "k1");
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "Use it in" }));
  fireEvent.click(within(screen.getByRole("listbox")).getByText("Marketing"));
  fireEvent.click(add);
  await screen.findByText("Works · 1 tool");
  expect(saves()).toEqual([
    expect.objectContaining({
      name: "social",
      command: "node",
      args: ["/x y/index.js"],
      env: { KEY: "k1" },
      projects: ["p"],
    }),
  ]);
  expect(screen.getByText("In Marketing")).toBeInTheDocument();
  fireEvent.click(screen.getByText("social"));
  expect(screen.getByText("find_threads")).toBeInTheDocument();
  expect(document.body.textContent).not.toContain("k1");
});

it("says why one didn't work", async () => {
  tried = { at: "2026-12-29T10:00:00Z", problem: "There's no program called “npx”." };
  show();
  await paste("npx some-mcp");
  press("Add and try it");
  fireEvent.click(await screen.findByText("Didn’t work"));
  expect(screen.getByText(/no program called/)).toBeInTheDocument();
});

it("keeps saved keys that aren't typed again", async () => {
  there = [
    { id: "a", name: "mail", on: true, command: "x", args: [], env: ["KEY"], checked: tried },
  ];
  show();
  fireEvent.click(await screen.findByText("mail"));
  press("Edit");
  expect(screen.getByLabelText("Value of KEY")).toHaveAttribute("placeholder", "Saved");
  type(/^Name/, "mail2");
  press("Save");
  await screen.findByText("mail2");
  expect(saves()).toEqual([
    expect.objectContaining({ id: "a", name: "mail2", env: { KEY: null }, projects: null }),
  ]);
  // Nothing about reaching it changed.
  expect(send).not.toHaveBeenCalledWith("connections/check", expect.anything());
});

it("asks only for the token after Bearer, and takes it with or without", async () => {
  for (const typed of ["t0ken", "Bearer t0ken"]) {
    there = [];
    const { unmount } = show();
    await paste(
      '{"x": {"type": "sse", "url": "https://a.dev/e", "headers": {"Authorization": "Bearer <token>"}}}',
    );
    expect(screen.getByRole("button", { name: "Add and try it" })).toBeDisabled();
    expect(screen.getByText("Bearer")).toBeInTheDocument();
    type("Value of Authorization", typed);
    press("Add and try it");
    await screen.findByText("Works · 1 tool");
    expect(saves().at(-1)).toMatchObject({
      transport: "sse",
      headers: { Authorization: "Bearer t0ken" },
    });
    unmount();
  }
});

it("tries a corrected one while the old one is still being tried", async () => {
  const answers: Array<() => void> = [];
  const usual = send.getMockImplementation()!;
  send.mockImplementation(((method: string, params: never) =>
    method === "connections/check"
      ? new Promise((r) => answers.push(() => r(usual(method, params))))
      : usual(method, params)) as never);
  show();
  await paste("npx wrong-mcp");
  press("Add and try it");
  fireEvent.click(await screen.findByText("Trying it…"));
  press("Edit");
  type(/What runs on/, "npx right-mcp");
  press("Save");
  await waitFor(() => expect(answers).toHaveLength(2));
  // The old one says nothing about the new one, which is still being tried.
  const now = there;
  answers[0]();
  await waitFor(() => expect(there).not.toBe(now));
  expect(screen.getByText("Trying it…")).toBeInTheDocument();
  answers[1]();
  await screen.findByText("Works · 1 tool");
});

it("wants placeholders in the command replaced first", async () => {
  show();
  await paste("npx some-mcp --api-key <KEY>");
  expect(screen.getByText("Replace <KEY> first.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Add and try it" })).toBeDisabled();
});

it("turns one off, and asks before removing it", async () => {
  there = [{ id: "a", name: "mail", on: true, command: "x", args: [] }];
  show();
  fireEvent.click(await screen.findByLabelText("mail is on"));
  await waitFor(() => expect(saves()).toEqual([{ id: "a", on: false }]));
  fireEvent.click(screen.getByText("mail"));
  press("Remove");
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove" }),
  );
  await screen.findByText("No connections yet");
});

it("keeps what was typed when it can't be saved", async () => {
  show();
  await paste("npx some-mcp");
  send.mockRejectedValueOnce(new Error('There\'s already a connection called "some".'));
  press("Add and try it");
  await screen.findByText(/already a connection/);
  expect(screen.getByLabelText(/What runs on/)).toHaveValue("npx some-mcp");
});

it("says that an older Karm can't do this", async () => {
  send.mockRejectedValue(new Error('"Method not found": _karm/connections/list'));
  show();
  await screen.findByText(/need the latest Karm/);
});
