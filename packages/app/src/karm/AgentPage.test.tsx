import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";

import { useSettingsStore } from "../stores/settingsStore";

import { AgentPage } from "./AgentPage";
import { useAgentStore } from "./agentStore";

it("Enter doesn't send; Ctrl+Enter, ⌘+Enter and the button do", () => {
  const send = vi.fn();
  Element.prototype.scrollIntoView ??= () => {};
  useSettingsStore.setState({
    homeNodeEnabled: true,
    homeNodes: [{ npub: "n", name: "studio-pc", relays: [], cwd: "." }],
    activeHomeNodeNpub: "n",
  } as never);
  useAgentStore.setState({ status: "ready", connect: vi.fn(), send } as never);
  render(
    <MemoryRouter>
      <AgentPage />
    </MemoryRouter>,
  );
  const box = screen.getByPlaceholderText("Ask your agent…");
  const write = () => fireEvent.change(box, { target: { value: "Fix the" } });

  write();
  // Not prevented either, so the browser adds the new line.
  expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(true);
  expect(send).not.toHaveBeenCalled();

  fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
  write();
  fireEvent.keyDown(box, { key: "Enter", metaKey: true });
  write();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(send).toHaveBeenCalledTimes(3);
});

it("offers Send now on a queued message", () => {
  const sendNow = vi.fn().mockResolvedValue(undefined);
  Element.prototype.scrollIntoView ??= () => {};
  useSettingsStore.setState({
    homeNodeEnabled: true,
    homeNodes: [{ npub: "n", name: "studio-pc", relays: [], cwd: "." }],
    activeHomeNodeNpub: "n",
  } as never);
  useAgentStore.setState({
    status: "working",
    connect: vi.fn(),
    send: vi.fn(),
    sendNow,
    sessionId: "s1",
    cwd: "/w",
    loading: false,
    starting: null,
    items: [{ kind: "user", id: "m2", text: "queued" }],
    live: [
      {
        sessionId: "s1",
        agent: "claude",
        busy: true,
        devices: [],
        waiting: false,
        queued: ["m2"],
      },
    ],
    tabs: [],
    activeTabKey: null,
    about: null,
  } as never);
  render(
    <MemoryRouter>
      <AgentPage />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Send now" }));
  expect(sendNow).toHaveBeenCalledWith("m2");
});

it("lets optional question fields be skipped and sends numbers as numbers", () => {
  const answerQuestion = vi.fn();
  Element.prototype.scrollIntoView ??= () => {};
  useSettingsStore.setState({
    homeNodeEnabled: true,
    homeNodes: [{ npub: "n", name: "studio-pc", relays: [], cwd: "." }],
    activeHomeNodeNpub: "n",
  } as never);
  useAgentStore.setState({
    status: "ready",
    connect: vi.fn(),
    send: vi.fn(),
    answerQuestion,
    sessionId: "s1",
    cwd: "/w",
    loading: false,
    starting: null,
    about: null,
    items: [
      {
        kind: "question",
        id: "form1",
        message: "Questions",
        fields: [
          {
            key: "q0",
            title: "Colour",
            kind: "choice",
            required: true,
            options: [{ value: "red", label: "Red" }],
          },
          {
            key: "q1",
            title: "Extras",
            kind: "choice",
            options: [{ value: "x", label: "X" }],
          },
          { key: "count", title: "Count", kind: "number", integer: true, required: true },
        ],
      },
    ],
  } as never);

  const { container } = render(
    <MemoryRouter>
      <AgentPage />
    </MemoryRouter>,
  );
  const send = screen.getByRole("button", { name: "Send answer" });
  expect(send).toBeDisabled();

  fireEvent.click(screen.getByText("Red"));
  fireEvent.change(container.querySelector('input[type="number"]')!, { target: { value: "3" } });
  // The optional Extras field stays unanswered, but Send answer is enabled.
  expect(send).toBeEnabled();
  fireEvent.click(send);
  expect(answerQuestion).toHaveBeenCalledWith("form1", { q0: "red", count: 3 });
});
