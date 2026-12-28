import type { KanbanBoard } from "@formstr/kanban-team";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runs = vi.hoisted(() => ({
  agentsHere: vi.fn(),
  otherComputers: vi.fn(),
  runOnOther: vi.fn(),
}));
vi.mock("./runs", () => runs);
vi.mock("./homeNodeLink", () => ({ savedHomeNode: () => ({ name: "studio" }) }));
vi.mock("../lib/profileCache", () => ({ useProfileName: () => "", profileName: () => "Bo" }));

import { AssignDialog } from "./AssignDialog";

const board = { id: "b" } as KanbanBoard;
const laptop = {
  pubkey: "c".repeat(64),
  name: "laptop",
  person: "b".repeat(64),
  agents: [{ id: "opencode", name: "opencode", models: [{ id: "glm", name: "GLM 5.3" }] }],
};
const pick = async (label: string, option: string) => {
  fireEvent.mouseDown(await screen.findByRole("combobox", { name: label }));
  fireEvent.click(within(screen.getByRole("listbox")).getByText(option));
};
const show = (props: Partial<Parameters<typeof AssignDialog>[0]> = {}) => {
  const all = {
    ...{ projectId: "p", cardId: "one", onGive: vi.fn().mockResolvedValue({}) },
    ...{ onAsked: vi.fn(), onClose: vi.fn(), ...props },
  };
  render(<AssignDialog {...all} />);
  return all;
};

beforeEach(() => {
  runs.agentsHere.mockReset().mockResolvedValue([
    { id: "claude", name: "Claude", default: true, models: [{ id: "opus", name: "Opus 5.6" }] },
    { id: "codex", name: "Codex", models: [] },
  ]);
  runs.otherComputers.mockReset().mockResolvedValue([laptop]);
  runs.runOnOther.mockReset().mockResolvedValue(undefined);
});

describe("giving a card to an agent", () => {
  it("starts the chosen model of an agent here, without asking other computers", async () => {
    const { onGive, onClose } = show({ board: async () => board });
    await pick("Model", "Opus 5.6");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onGive).toHaveBeenCalledWith("claude", "opus");
    expect(runs.otherComputers).not.toHaveBeenCalled();
  });

  it("forgets the model when another agent is picked", async () => {
    const { onGive } = show();
    await pick("Model", "Opus 5.6");
    await pick("Agent", "Codex");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(onGive).toHaveBeenCalledWith("codex", undefined));
    expect(screen.queryByText(/someone else/i)).toBeNull(); // not a shared project
  });

  it("asks a teammate's computer to run it", async () => {
    const { onGive, onAsked } = show({ board: async () => board });
    fireEvent.click(await screen.findByRole("button", { name: /someone else/ }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /someone else/ })).toBeNull());
    await pick("Computer", "Bo: laptop");
    await pick("Model", "GLM 5.3");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(onAsked).toHaveBeenCalledWith("laptop"));
    expect(runs.runOnOther).toHaveBeenCalledWith(board, laptop, {
      card: "one",
      agent: "opencode",
      model: "glm",
    });
    expect(onGive).not.toHaveBeenCalled();
  });

  it("lets you choose the project's folder on this computer when linking a shared one", async () => {
    const { onGive } = show({ projectId: undefined, board: async () => board });
    fireEvent.change(await screen.findByLabelText(/project folder/i), {
      target: { value: "~/work/launch" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(onGive).toHaveBeenCalledWith("claude", undefined, "~/work/launch"));
  });

  it("doesn't ask for a folder when the project is already on this computer", () => {
    show({ projectId: "p" });
    expect(screen.queryByLabelText(/project folder/i)).toBeNull();
  });

  it("shows the shared project's saved folder instead of saying it will use the work folder", async () => {
    const { onGive } = show({
      projectId: undefined,
      board: async () => board,
      savedFolder: "~/code/launch",
    });
    expect(await screen.findByText(/Works in ~\/code\/launch on studio/)).toBeTruthy();
    expect(screen.queryByLabelText(/project folder/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(onGive).toHaveBeenCalledWith("claude", undefined, undefined));
  });

  it("looks for computers by itself when none is connected, and says why there are none", async () => {
    runs.otherComputers.mockResolvedValue([]);
    show({ projectId: undefined, onGive: undefined, board: async () => board });
    expect(await screen.findByText(/No other computer answered/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(true);
  });

  it("stays open and says what went wrong", async () => {
    runs.runOnOther.mockRejectedValue(new Error("An agent is already working on this card."));
    const { onClose } = show({ projectId: undefined, onGive: undefined, board: async () => board });
    await screen.findByText("GLM 5.3", { exact: false }).catch(() => {});
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByText(/already working/)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});
