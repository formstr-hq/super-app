import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConnectionLost } from "../ai/acp/jsonrpc";
import { formatNpub } from "../lib/npub";

vi.mock("../lib/profileCache", () => ({
  useProfileName: () => "",
  useProfile: () => null,
  profileName: () => "",
}));

import * as store from "./agentStore";
import { AssignedToYou } from "./assignees";
import { withCardMoved, type ProjectCard } from "./boards";
import { ProjectBoard } from "./ProjectBoard";
import { ProjectCardDialog } from "./ProjectCardDialog";
import { ProjectDoc } from "./ProjectDocs";
import type { Project } from "./projects";

const card = (id: string, column: string, more: Partial<ProjectCard> = {}): ProjectCard => ({
  id,
  title: id,
  description: "",
  column,
  links: [],
  comments: [],
  createdAt: "",
  updatedAt: "",
  ...more,
});

describe("withCardMoved", () => {
  const cards = [card("a", "todo"), card("b", "doing"), card("c", "todo"), card("d", "todo")];
  const column = (all: ProjectCard[], id: string) =>
    all.filter((c) => c.column === id).map((c) => c.id);

  it("puts a card at its place in a column, or the end", () => {
    expect(column(withCardMoved(cards, "d", "todo", 1), "todo")).toEqual(["a", "d", "c"]);
    expect(column(withCardMoved(cards, "a", "doing", 0), "doing")).toEqual(["a", "b"]);
    expect(column(withCardMoved(cards, "a", "doing"), "doing")).toEqual(["b", "a"]);
  });
});

describe("ProjectBoard", () => {
  beforeEach(() => store.useAgentStore.setState({ live: [] }));

  it("deletes a card from the board after asking", async () => {
    const request = vi.spyOn(store, "karmRequest").mockResolvedValue({});
    const onOpen = vi.fn();
    render(
      <ProjectBoard projectId="p" cards={[card("one", "todo")]} onMove={vi.fn()} onOpen={onOpen} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete card one" }));
    expect(screen.getByText("Delete this card?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith("board/delete", { projectId: "p", cardId: "one" }),
    );
    expect(onOpen).not.toHaveBeenCalled();
    request.mockRestore();
  });

  it("shows what agents are doing, and opens a card from the keyboard", () => {
    store.useAgentStore.setState({
      live: [
        { sessionId: "s1", agent: "x", busy: true, devices: [], waiting: false },
        { sessionId: "s2", agent: "x", busy: true, devices: [], waiting: true },
      ],
    });
    const onOpen = vi.fn();
    render(
      <ProjectBoard
        projectId="p"
        cards={[
          card("one", "doing", { sessionId: "s1" }),
          card("two", "doing", { sessionId: "s2" }),
        ]}
        onMove={vi.fn()}
        onOpen={onOpen}
      />,
    );
    expect(screen.getByText("working now")).toBeTruthy();
    expect(screen.getByText("needs your OK")).toBeTruthy();
    const el = screen.getByText("one").closest<HTMLElement>("[tabindex]")!;
    fireEvent.keyDown(el, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith("one");
  });
});

describe("AssignedToYou", () => {
  const [me, other] = ["a".repeat(64), "b".repeat(64)];
  it("lists what you still have to do, started work first", () => {
    const onOpen = vi.fn();
    const cards = [
      card("later", "todo", { assignees: [me] }),
      card("theirs", "doing", { assignees: [other] }),
      card("started", "doing", { assignees: [other, me] }),
      card("finished", "done", { assignees: [me] }),
    ];
    render(<AssignedToYou cards={cards} me={me} onOpen={onOpen} />);
    const rows = screen.getAllByRole("button");
    expect(rows.map((r) => r.firstChild?.textContent)).toEqual(["started", "later"]);
    fireEvent.click(rows[0]);
    expect(onOpen).toHaveBeenCalledWith("started");
  });

  it("isn't there without any", () => {
    render(<AssignedToYou cards={[card("x", "todo")]} me={me} onOpen={vi.fn()} />);
    expect(screen.queryByText("Assigned to you")).toBeNull();
  });
});

describe("reviews on a card", () => {
  const project: Project = {
    id: "p",
    name: "P",
    conversations: [],
    createdAt: "",
    updatedAt: "",
  };
  const review = { agent: "codex", sessionId: "s2" };
  const show = (c: ProjectCard) =>
    render(
      <MemoryRouter>
        <ProjectCardDialog
          project={project}
          card={c}
          onMove={vi.fn()}
          onOpenDoc={vi.fn()}
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );
  const request = vi.spyOn(store, "karmRequest");
  beforeEach(() => {
    request.mockReset().mockResolvedValue({});
    store.useAgentStore.setState({
      live: [],
      agents: [
        { id: "claude", name: "Claude", default: true },
        { id: "codex", name: "Codex", default: false },
      ],
    });
  });

  it("asks an agent, with instructions", async () => {
    show(card("one", "review", { sessionId: "s1", agent: "claude" }));
    fireEvent.click(screen.getByRole("button", { name: "Ask for a review" }));
    fireEvent.click(screen.getByText("Record a video"));
    fireEvent.click(screen.getByRole("button", { name: "Ask for a review" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith("board/review", {
        projectId: "p",
        cardId: "one",
        agent: "codex", // not the one that did the work
        instructions: expect.stringContaining("video"),
      }),
    );
  });

  it("offers nothing else while it's being reviewed", () => {
    store.useAgentStore.setState({
      live: [{ sessionId: "s2", agent: "codex", busy: true, devices: [], waiting: false }],
    });
    show(card("one", "review", { sessionId: "s1", agent: "claude", review }));
    expect(screen.getByText("being reviewed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open review" })).toBeTruthy();
    expect(screen.queryByText("Ask for another review")).toBeNull();
    expect(screen.queryByText("Accept, move to Done")).toBeNull();
  });

  it("sends the findings to the agent that did the work", async () => {
    const found = { id: "c", by: "agent" as const, name: "Codex (review)", at: "", review: "s2" };
    show(
      card("one", "review", {
        sessionId: "s1",
        agent: "claude",
        review,
        comments: [{ ...found, text: "The date is wrong." }],
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Send review to Claude" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith("board/reply", {
        projectId: "p",
        cardId: "one",
        text: "Fix what the review found.",
      }),
    );
  });
});

describe("a card's own copy of the code", () => {
  const copy = { folder: "/home/me/Karm/worktrees/one", branch: "karm/one-1234" };
  const show = (c: ProjectCard) =>
    render(
      <MemoryRouter>
        <ProjectCardDialog
          project={{ id: "p", name: "P" }}
          card={c}
          onMove={vi.fn()}
          onOpenDoc={vi.fn()}
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );
  const request = vi.spyOn(store, "karmRequest");
  beforeEach(() => {
    request.mockReset().mockResolvedValue({});
    store.useAgentStore.setState({ live: [], agents: [] });
  });

  it("says which branch the work is on, and is only removed after saying what that deletes", async () => {
    show(card("one", "review", { sessionId: "s1", copy }));
    expect(screen.getByText(copy.branch)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove copy" }));
    expect(screen.getByText(/installed packages/).textContent).toContain(copy.folder);
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith("board/remove_copy", { projectId: "p", cardId: "one" }),
    );
  });

  it("can't be removed while an agent works in it, or once it's gone", () => {
    store.useAgentStore.setState({
      live: [{ sessionId: "s1", agent: "claude", busy: true, devices: [], waiting: false }],
    });
    const { unmount } = show(card("one", "doing", { sessionId: "s1", copy }));
    expect(screen.queryByRole("button", { name: "Remove copy" })).toBeNull();
    unmount();
    store.useAgentStore.setState({ live: [] });
    show(card("one", "done", { sessionId: "s1", copy: { ...copy, removed: true } }));
    expect(screen.getByText(copy.branch)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove copy" })).toBeNull();
  });

  it("is said to stay when the card is deleted", () => {
    show(card("one", "review", { copy }));
    fireEvent.click(screen.getByRole("button", { name: "Delete card" }));
    expect(screen.getByText(/Its comments go with it/).textContent).toContain(copy.folder);
  });
});

describe("who wrote what", () => {
  it("shows the key of accounts with the same name, and who linked and asked for a review", () => {
    const [one, two, bob] = ["a", "b", "c"].map((c) => ({
      pubkey: c.repeat(64),
      name: c === "c" ? "Bob" : "Alice",
    }));
    store.useAgentStore.setState({ live: [], agents: [] });
    render(
      <MemoryRouter>
        <ProjectCardDialog
          project={{ id: "p", name: "P", conversations: [], createdAt: "", updatedAt: "" }}
          card={card("one", "review", {
            author: { account: one },
            review: { agent: "codex", sessionId: "s", account: bob },
            links: [{ id: "l", kind: "web", target: "https://example.com", account: two }],
          })}
          onMove={vi.fn()}
          onOpenDoc={vi.fn()}
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );
    const keyed = (pubkey: string) => `Alice (${formatNpub(pubkey)})`;
    expect(screen.getByText(/^Added by/).textContent).toBe(`Added by ${keyed(one.pubkey)}`);
    expect(screen.getByText(/added by/).textContent).toBe(
      `example.com · added by ${keyed(two.pubkey)}`,
    );
    expect(screen.getByText(/^Review by/).textContent).toBe("Review by an agent, asked for by Bob");
  });

  it("offers your agents for any card, and says when they won't move it", () => {
    const [me, bob] = ["a".repeat(64), "b".repeat(64)];
    const stays = (assignees?: string[]) => {
      const { unmount } = render(
        <MemoryRouter>
          <ProjectCardDialog
            project={{ id: "p" }}
            card={card("one", "todo", { assignees })}
            me={me}
            loadPeople={async () => [me, bob]}
            onMove={vi.fn()}
            onOpenDoc={vi.fn()}
            onClose={vi.fn()}
          />
        </MemoryRouter>,
      );
      const give = !!screen.queryByRole("button", { name: "Give to an agent" });
      expect(give).toBe(true);
      const said = !!screen.queryByText(/can work on it but won’t move it/);
      unmount();
      return said;
    };
    expect([stays(), stays([me]), stays([me, bob]), stays([bob])]).toEqual([
      false,
      false,
      false,
      true,
    ]);
  });

  it("names each account, and who agents work for", () => {
    const [alice, bob] = ["a", "b"].map((c) => ({
      pubkey: c.repeat(64),
      name: c === "a" ? "Alice" : "Bob",
    }));
    const said = (id: string, by: "person" | "agent", name: string, account?: typeof alice) => ({
      ...{ id, by, name, account, text: `text ${id}`, at: new Date().toISOString() },
    });
    store.useAgentStore.setState({ live: [], agents: [] });
    render(
      <MemoryRouter>
        <ProjectCardDialog
          project={{ id: "p", name: "P", conversations: [], createdAt: "", updatedAt: "" }}
          card={card("one", "todo", {
            author: { account: alice },
            editors: [{ agent: "Codex", account: bob }],
            comments: [
              said("1", "person", "Alice", alice),
              said("2", "person", "Bob", bob),
              said("3", "agent", "Claude", bob),
              said("4", "person", "You"),
            ],
          })}
          onMove={vi.fn()}
          onOpenDoc={vi.fn()}
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(/^Added by/).textContent).toBe(
      "Added by Alice · changed by Codex for Bob",
    );
    const by = (id: string) => screen.getByText(`text ${id}`).closest("div")!.parentElement!;
    expect(by("1").textContent).toMatch(/Alice ·/);
    expect(by("2").textContent).toMatch(/2Bob ·/);
    expect(by("3").textContent).toMatch(/Claude for Bob ·/);
    expect(by("4").textContent).toMatch(/You ·/);
  });
});

describe("editing without a connection", () => {
  const project: Project = { id: "p", name: "P", conversations: [], createdAt: "", updatedAt: "" };
  const request = vi.spyOn(store, "karmRequest");
  beforeEach(() => {
    request.mockReset();
    store.useAgentStore.setState({ live: [], agents: [], status: "ready" });
  });
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  it("a card's details and comment stay in their boxes, and can be saved after", async () => {
    request.mockRejectedValue(new ConnectionLost());
    render(
      <MemoryRouter>
        <ProjectCardDialog
          project={project}
          card={card("one", "todo")}
          onMove={vi.fn()}
          onOpenDoc={vi.fn()}
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );
    press("Edit Details");
    type("Details", "half an hour of typing");
    press("Save");
    expect((await screen.findByRole("alert")).textContent).toMatch(/^Not saved\..*Try again\.$/);
    expect(screen.getByLabelText<HTMLTextAreaElement>("Details").value).toBe(
      "half an hour of typing",
    );
    type("Comment", "and a comment");
    press("Just comment");
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
    expect(screen.getByLabelText<HTMLTextAreaElement>("Comment").value).toBe("and a comment");

    request.mockResolvedValue({});
    press("Save");
    await waitFor(() =>
      expect(request).toHaveBeenLastCalledWith("board/update", {
        projectId: "p",
        cardId: "one",
        description: "half an hour of typing",
      }),
    );
  });

  it("a doc keeps its text, also when the connection comes and goes meanwhile", async () => {
    const doc = { path: "a.md", title: "A", changedAt: "", text: "before", version: "1" };
    request.mockResolvedValue(doc);
    render(
      <ProjectDoc project={project} path="a.md" cards={[]} onOpenCard={vi.fn()} onBack={vi.fn()} />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Edit A" }));
    type("A", "after");
    request.mockRejectedValue(new ConnectionLost());
    press("Save");
    await screen.findByRole("alert");
    act(() => store.useAgentStore.setState({ status: "offline" }));
    act(() => store.useAgentStore.setState({ status: "ready" }));
    expect(screen.getByLabelText<HTMLTextAreaElement>("A").value).toBe("after");
    request.mockResolvedValue({ ...doc, text: "after", version: "2" });
    press("Save");
    await waitFor(() =>
      expect(request).toHaveBeenLastCalledWith("docs/save", {
        projectId: "p",
        path: "a.md",
        text: "after",
        version: "1",
      }),
    );
    await waitFor(() => expect(screen.queryByLabelText("A")).toBeNull());
  });
});
