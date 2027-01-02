import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { attach, find, connect, computerInOrg } = vi.hoisted(() => ({
  connect: vi.fn(),
  attach: vi.fn(async () => "p1"),
  find: vi.fn(async () => ({ coordinate: "32301:pk:b1", viewKey: "nsec" })),
  computerInOrg: { value: false as boolean | undefined },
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
  useComputerInOrg: () => computerInOrg.value,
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

import { OrgProjectPage, SharedProjectPage } from "./SharedProjectPage";

beforeEach(() => {
  attach.mockClear();
  computerInOrg.value = false;
});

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

describe("a project in an organization", () => {
  const show = async () => {
    render(
      <MemoryRouter initialEntries={["/projects/org/o1/b1"]}>
        <Routes>
          <Route path="/projects/org/:org/:id" element={<OrgProjectPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText("Work on this with an agent")).toBeTruthy();
  };

  it("explains what adding the computer does when it isn't in yet", async () => {
    await show();
    expect(
      screen.getByText(/This adds your computer to the organization as your bot/),
    ).toBeTruthy();
  });

  it("says nothing about adding a computer that is already in the organization", async () => {
    computerInOrg.value = true;
    render(
      <MemoryRouter initialEntries={["/projects/org/o1/b1"]}>
        <Routes>
          <Route path="/projects/org/:org/:id" element={<OrgProjectPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText("Work on this with an agent")).toBeTruthy();
    expect(
      screen.queryByText(/This adds your computer to the organization as your bot/),
    ).toBeNull();
  });
});
