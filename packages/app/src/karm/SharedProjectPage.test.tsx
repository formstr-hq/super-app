import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { attach, find, connect } = vi.hoisted(() => ({
  connect: vi.fn(),
  attach: vi.fn(async () => "p1"),
  find: vi.fn(async () => ({ coordinate: "32301:pk:b1", viewKey: "nsec" })),
}));
vi.mock("./agentStore", () => ({
  karmRequest: vi.fn(),
  useAgentStore: (pick: (s: object) => unknown) =>
    pick({ connect, status: "ready", agents: [{ id: "a", name: "Agent" }] }),
}));
vi.mock("./sharing", () => ({
  attachSharedProject: attach,
  findSharedProject: find,
  mayChangeColumns: () => false,
}));
vi.mock("./orgs", () => ({
  orgBoards: vi.fn(),
  useBots: () => [],
  useOrgs: vi.fn(),
  useOrgsStore: vi.fn(),
}));
vi.mock("./useSharedProject", () => ({
  useSharedProject: () => ({
    opened: {
      board: { title: "Karm", description: "", columns: [], pubkey: "pk", id: "b1" },
      cards: [],
    },
    writes: {},
    move: vi.fn(),
    problem: null,
    failedMove: null,
    current: null,
    saving: false,
    again: vi.fn(),
    pubkey: "aa".repeat(32),
    locked: false,
  }),
}));
vi.mock("./ProjectBoard", () => ({ ProjectBoard: () => <div>board</div> }));
vi.mock("./KarmScreen", () => ({
  KarmScreen: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("./KarmAccount", () => ({ KarmAccount: () => null }));
vi.mock("./SyncLine", () => ({ SyncLine: () => null }));
vi.mock("./projectParts", () => ({ Problem: () => null }));
vi.mock("./ProjectCardDialog", () => ({ ProjectCardDialog: () => null }));

import { SharedProjectPage } from "./SharedProjectPage";

beforeEach(() => attach.mockClear());

describe("viewing a shared board", () => {
  it("doesn't create a project on the computer until asked", async () => {
    render(
      <MemoryRouter initialEntries={["/projects/shared/b1"]}>
        <Routes>
          <Route path="/projects/shared/:id" element={<SharedProjectPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText("Karm")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("board")).toBeTruthy());
    expect(connect).toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
  });
});
