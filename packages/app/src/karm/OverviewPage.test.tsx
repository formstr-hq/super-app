import { signerManager } from "@formstr/core";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/profileCache", () => ({
  useProfileName: () => "",
  useProfile: () => null,
  profileName: () => "",
}));

vi.mock("./sharing", async (original) => ({
  ...(await original<typeof Sharing>()),
  projectInvitations: vi.fn(async () => []),
  mySharedProjects: vi.fn(async () => ({ boards: [], missed: false })),
}));

import { JsonRpcError } from "../ai/acp/jsonrpc";
import { CommandPalette } from "../components/CommandPalette";
import { useAuthStore } from "../stores";

import * as store from "./agentStore";
import type { ProjectCard } from "./boards";
import { OverviewPage } from "./OverviewPage";
import { matches, type Project } from "./projects";
import { ProjectsPage } from "./ProjectsPage";
import type * as Sharing from "./sharing";
import { mySharedProjects, projectInvitations } from "./sharing";

const me = "a".repeat(64);
const card = (id: string, column: string, more: Partial<ProjectCard> = {}): ProjectCard => ({
  ...{ id, title: id, description: "", column, links: [], comments: [] },
  ...{ createdAt: "", updatedAt: "" },
  ...more,
});
const project = (id: string, review: number, more: Partial<Project> = {}): Project => ({
  ...{ id, name: id, conversations: [], createdAt: "", updatedAt: "" },
  cards: { todo: 0, doing: 0, review, done: 0 },
  ...more,
});
const live = (sessionId: string, waiting: boolean) => ({
  ...{ sessionId, waiting, agent: "x", busy: true, devices: [], cwd: "/home/me/site" },
});

let request = vi.spyOn(store, "karmRequest");
const openConversation = vi.fn(async () => {});
const Where = () => {
  const { pathname, search } = useLocation();
  return <span data-testid="at">{pathname + search}</span>;
};
const show = (page: React.ReactNode) =>
  render(
    <MemoryRouter>
      {page}
      <Where />
    </MemoryRouter>,
  );
const section = (title: string) =>
  within(screen.getByRole("heading", { name: title }).closest("section")!);

beforeEach(() => {
  request = vi.spyOn(store, "karmRequest").mockReset();
  vi.mocked(projectInvitations).mockReset().mockResolvedValue([]);
  vi.mocked(mySharedProjects)
    .mockReset()
    .mockResolvedValue({ boards: [], missed: false } as never);
  openConversation.mockClear();
  store.useAgentStore.setState({
    ...{
      status: "ready",
      live: [],
      sessions: [],
      tabs: [],
      replied: [],
      scheduled: [],
      boardChanges: {},
    },
    projects: [],
    connect: async () => {},
    refreshSessions: async () => {},
    openConversation,
  });
});
afterEach(() => {
  cleanup();
  useAuthStore.setState({ pubkey: null, locked: false });
  vi.restoreAllMocks();
});
const signIn = (locked = false) => {
  useAuthStore.setState({ pubkey: me, locked });
  vi.spyOn(signerManager, "getSignerIfAvailable").mockReturnValue(locked ? null : ({} as never));
};

describe("Overview", () => {
  it("gathers what needs you from every project", async () => {
    const boards: Record<string, ProjectCard[]> = {
      site: [
        card("Check the footer", "review"),
        card("Being redone", "review", { sessionId: "s1" }),
      ],
      team: [
        card("Mine", "todo", { assignees: [me] }),
        card("Finished", "done", { assignees: [me] }),
        card("Theirs", "todo", { assignees: ["b".repeat(64)] }),
      ],
    };
    request.mockImplementation((async (_: string, p: { projectId: string }) => ({
      cards: boards[p.projectId],
    })) as never);
    store.useAgentStore.setState({
      projects: [
        project("site", 2),
        project("team", 0, {
          account: { pubkey: me },
          shared: { coordinate: "c", waiting: false },
        }),
        project("quiet", 0),
      ],
      live: [live("s1", true), live("s2", false)],
      sessions: [{ sessionId: "s2", cwd: "/home/me/site", title: "Fix the build" }],
      scheduled: [
        {
          ...{ id: "t1", name: "Nightly", instructions: "", cron: "0 0 * * *", on: true },
          runs: [{ id: "r", at: "", state: "failed", problem: "No agent" }],
        },
      ],
    });
    show(<OverviewPage />);
    await screen.findByRole("heading", { name: "To review · 1" });
    expect(section("To review · 1").getByText("Check the footer")).toBeTruthy();
    expect(section("Needs your answer · 1").getByText("Being redone")).toBeTruthy();
    expect(section("Assigned to you · 1").getByText("Mine")).toBeTruthy();
    expect(section("Problems · 1").getByText(/No agent/)).toBeTruthy();
    expect(section("Working now · 1").getByText("Fix the build")).toBeTruthy();
    expect(screen.queryByText("Finished")).toBeNull();
    // A project that can't have anything isn't asked about.
    expect(request).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByText("Check the footer"));
    expect(screen.getByTestId("at").textContent).toBe(
      "/projects/site?tab=board&card=Check the footer",
    );
    fireEvent.click(screen.getByText("Being redone"));
    expect(openConversation).toHaveBeenCalledWith("s1", "/home/me/site", "x");
  });

  it("looks again only at a board that changed", async () => {
    let title = "Before";
    request.mockImplementation((async () => ({ cards: [card(title, "review")] })) as never);
    store.useAgentStore.setState({ projects: [project("c1", 1), project("c2", 1)] });
    show(<OverviewPage />);
    await waitFor(() => expect(screen.getAllByText("Before")).toHaveLength(2));
    title = "After";
    act(() => store.useAgentStore.setState({ boardChanges: { c1: 1 } }));
    expect(await screen.findByText("After")).toBeTruthy();
    expect(screen.getAllByText("Before")).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("doesn't say all is well when it couldn't look", async () => {
    request.mockRejectedValueOnce(new Error("no"));
    store.useAgentStore.setState({ projects: [project("far", 1)] });
    show(<OverviewPage />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn’t look at far/);
    expect(screen.queryByText(/Nothing needs you/)).toBeNull();
    request.mockResolvedValue({ cards: [] });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/Nothing needs you/)).toBeTruthy();
  });
});

describe("Overview, invitations", () => {
  const invitation = { name: "Book club", from: me, invitation: { wrapId: "w1" } };

  it("doesn't say nothing needs you next to an invitation, or before knowing", async () => {
    signIn();
    let answer = (_: unknown[]) => {};
    vi.mocked(projectInvitations).mockImplementation(
      () => new Promise((resolve) => (answer = resolve as never)),
    );
    show(<OverviewPage />);
    expect(screen.queryByText(/Nothing needs you/)).toBeNull();
    vi.mocked(projectInvitations).mock.lastCall![1]!(invitation as never);
    await act(async () => answer([invitation]));
    expect(await screen.findByRole("heading", { name: "Invitations · 1" })).toBeTruthy();
    expect(screen.queryByText(/Nothing needs you/)).toBeNull();
  });

  it("says it couldn't check while the account is locked, and offers to", async () => {
    signIn(true);
    vi.mocked(projectInvitations).mockResolvedValue([]);
    show(<OverviewPage />);
    expect(screen.queryByText(/Nothing needs you/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Unlock and check" }));
    expect(await screen.findByText(/Nothing needs you/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Unlock and check" })).toBeNull();
  });
});

describe("Overview, new replies", () => {
  it("lists tabs and other conversations once, and marks them read", () => {
    const markRead = vi.fn();
    const tab = (sessionId: string) => ({
      ...{ key: sessionId, sessionId, title: `Tab ${sessionId}`, draft: "", unread: true },
    });
    store.useAgentStore.setState({
      ...{ markRead, tabs: [tab("s1"), tab("s2")], live: [live("s2", true)] },
      replied: [{ sessionId: "s3" }],
      sessions: [{ sessionId: "s3", cwd: "/home/me/site", title: "Not a tab" }],
    });
    show(<OverviewPage />);
    const replies = section("New replies · 2");
    expect(replies.getByText("Tab s1")).toBeTruthy();
    expect(replies.getByText("Not a tab")).toBeTruthy();
    fireEvent.click(replies.getByRole("button", { name: "Mark all as read" }));
    expect(markRead).toHaveBeenCalledWith(["s1", "s3"]);
  });
});

describe("finding a project", () => {
  it("doesn't say nothing matches before shared projects are known, or if they can't be", async () => {
    signIn();
    let fail = (_: Error) => {};
    vi.mocked(mySharedProjects).mockImplementation(
      () => new Promise((_, reject) => (fail = reject)),
    );
    store.useAgentStore.setState({ projects: [project("Garden", 0), project("Website", 0)] });
    show(<ProjectsPage />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "club" } });
    expect(screen.queryByText(/No project matches/)).toBeNull();
    expect(screen.getByLabelText("Looking for shared projects")).toBeTruthy();
    await act(async () => fail(new Error("No relay answered")));
    expect(screen.getByText("No relay answered")).toBeTruthy();
    expect(screen.queryByText(/No project matches/)).toBeNull();
  });

  it("matches every word, anywhere", () => {
    expect(matches("site new", "New site", undefined)).toBe(true);
    expect(matches("site old", "New site", "goal")).toBe(false);
    expect(matches("", "x")).toBe(true);
  });

  it("filters the list by name and goal", () => {
    store.useAgentStore.setState({
      projects: [project("Garden", 0, { goal: "Grow tomatoes" }), project("Website", 0)],
    });
    show(<ProjectsPage />);
    const search = screen.getByRole("searchbox", { name: "Find a project" });
    fireEvent.change(search, { target: { value: "tomato" } });
    expect(screen.getByText("Garden")).toBeTruthy();
    expect(screen.queryByText("Website")).toBeNull();
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(screen.getByText(/No project matches/)).toBeTruthy();
  });

  it("is in the search at the top too", () => {
    store.useAgentStore.setState({ projects: [project("Garden", 0)] });
    show(<CommandPalette open onOpenChange={() => {}} />);
    expect(screen.queryByText("Garden")).toBeNull();
    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: "gard" } });
    expect(screen.getByText("Garden")).toBeTruthy();
  });
});

describe("the search at the top", () => {
  const search = (text: string) => {
    show(<CommandPalette open onOpenChange={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: text } });
  };

  it("finds cards and what was said, and opens them", async () => {
    request.mockResolvedValue({
      cards: [{ projectId: "p1", cardId: "c1", title: "Order seeds", text: "Tomatoes and basil" }],
      messages: [
        { sessionId: "s1", agent: "claude-code", cwd: "/w", text: "…the tomatoes are red" },
        { sessionId: "s2", agent: "claude-code", cwd: "/w", text: "tomatoes again" },
      ],
    });
    store.useAgentStore.setState({
      projects: [{ ...project("p1", 0), name: "Garden" }],
      sessions: [
        { sessionId: "s1", cwd: "/w", title: "Colours" },
        { sessionId: "s2", cwd: "/w", title: "Tomatoes" },
      ],
    });
    search("tomatoes");
    expect(await screen.findByText("Garden · Tomatoes and basil")).toBeTruthy();
    expect(request).toHaveBeenCalledWith("search", { query: "tomatoes" });
    expect(screen.getByText("…the tomatoes are red")).toBeTruthy();
    // Found by its title already.
    expect(screen.getAllByText("Tomatoes")).toHaveLength(1);
    expect(screen.queryByText("tomatoes again")).toBeNull();

    fireEvent.click(screen.getByText("Colours"));
    await waitFor(() => expect(openConversation).toHaveBeenCalledWith("s1", "/w", "claude-code"));
    // Choosing something clears the search.
    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: "tomatoes" } });
    fireEvent.click(await screen.findByText("Order seeds"));
    await waitFor(() =>
      expect(screen.getByTestId("at").textContent).toBe("/projects/p1?tab=board&card=c1"),
    );
  });

  it("says when the computer can't look", async () => {
    request.mockRejectedValue(new JsonRpcError(-32601, "Method not found"));
    search("tomatoes");
    expect(screen.getByText("Searching…")).toBeTruthy();
    expect(await screen.findByText(/needs the latest Karm/)).toBeTruthy();
  });
});
