import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/profileCache", () => ({
  useProfileName: () => "",
  useProfile: () => null,
  profileName: () => "",
}));

import { AgentAccessDialog } from "./AgentAccess";
import * as store from "./agentStore";
import { together } from "./AskPanel";
import type { Ask } from "./askStore";
import type { ProjectCard } from "./boards";
import { COLUMNS } from "./columns";
import { Groups, GroupingContext, type Found } from "./epics";
import { describeRequest, readRequest } from "./orgRequests";
import { placeInAll, ProjectBoard } from "./ProjectBoard";
import { ProjectCardDialog } from "./ProjectCardDialog";
import type { Project } from "./projects";

const card = (id: string, more: Partial<ProjectCard> = {}): ProjectCard => ({
  id,
  title: id,
  description: "",
  column: "todo",
  links: [],
  comments: [],
  createdAt: "",
  updatedAt: "",
  ...more,
});
const project = (id: string, name: string): Project => ({
  id,
  name,
  conversations: [],
  createdAt: "",
  updatedAt: "",
});
const cards = [
  card("Mail", { kind: "epic" }),
  card("Server", { parent: "Mail", column: "done" }),
  card("Loose"),
  card("Inbox", { parent: "Mail", after: ["Server", "Screens"] }),
];
const groups = new Groups([
  { projectId: "p", name: "Karm", cards, columns: [...COLUMNS] },
  {
    projectId: "q",
    name: "Nail",
    cards: [card("Screens", { parent: "Mail" })],
    columns: [...COLUMNS],
  },
]);
const open = vi.fn<(f: Found) => void>();
const within = (children: React.ReactNode) => (
  <MemoryRouter>
    <GroupingContext.Provider value={{ groups, can: true, partly: false, open }}>
      {children}
    </GroupingContext.Provider>
  </MemoryRouter>
);
const spy = () => vi.spyOn(store, "karmRequest").mockResolvedValue({});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  open.mockReset();
});

describe("a board with epics", () => {
  it("has them above the columns, and shows one's cards", () => {
    render(within(<ProjectBoard projectId="p" cards={cards} onMove={vi.fn()} onOpen={vi.fn()} />));
    expect(screen.queryByRole("button", { name: "Delete card Mail" })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete card Loose" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mail · 1/3" }));
    expect(screen.queryByRole("button", { name: "Delete card Loose" })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete card Inbox" })).toBeTruthy();
    expect(screen.getByText(/1 more card is in other projects/)).toBeTruthy();
  });

  it("puts a dragged card in its place among the hidden ones too", () => {
    const all = [card("a"), card("E", { kind: "epic" }), card("b"), card("c"), card("d")];
    const shown = [all[0], all[3]];
    // Before c, which is after E and b.
    expect(placeInAll(all, shown, "d", "todo", 1)).toBe(3);
    expect(placeInAll(all, shown, "d", "todo", 2)).toBe(4);
    expect(placeInAll(all, shown, "a", "todo", 0)).toBe(2);
    expect(placeInAll(all, [], "a", "todo", 0)).toBe(4);
  });
});

describe("a card in an epic", () => {
  const show = (c: ProjectCard, onMove = vi.fn(async () => {})) => {
    render(
      within(
        <ProjectCardDialog
          project={project("p", "Karm")}
          card={c}
          onMove={onMove}
          onOpenDoc={vi.fn()}
          onClose={vi.fn()}
        />,
      ),
    );
    return onMove;
  };

  it("opens its epic and what it waits for, on whichever board, and lets go of them", async () => {
    const request = spy();
    show(cards[3]);
    fireEvent.click(screen.getByRole("button", { name: "Mail" }));
    fireEvent.click(screen.getByRole("button", { name: "Screens · Nail" }));
    expect(open.mock.calls.map(([f]) => [f.projectId, f.card.id])).toEqual([
      ["p", "Mail"],
      ["q", "Screens"],
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Don’t wait for Server" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith("board/update", {
        projectId: "p",
        cardId: "Inbox",
        after: ["Screens"],
      }),
    );
  });

  it("doesn't offer to wait for a card that already waits for it", () => {
    show(card("Screens", { parent: "Mail" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Choose" }).at(-1)!);
    expect(screen.getByRole("menuitem", { name: /Loose/ })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /Inbox/ })).toBeNull();
  });

  it("shows an epic's cards by project, and only people close it", async () => {
    const onMove = show(cards[0]);
    expect(screen.getByText("Cards · 1 of 3 finished")).toBeTruthy();
    expect(screen.getByText("Nail")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Column" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close epic" }));
    await waitFor(() => expect(onMove).toHaveBeenCalledWith("done"));
  });
});

describe("signing where a card belongs", () => {
  const ask = (...extraTags: string[][]) =>
    readRequest({ id: "r", cardId: "c", kind: "content", draft: { extraTags } });
  const words = {
    columnName: String,
    personName: String,
    me: "a".repeat(64),
    titleOf: (id: string) => (id === "e" ? "Mail" : undefined),
  };

  it("shows the epic and what it waits for", () => {
    expect(describeRequest(ask(["karm-parent", "e"], ["karm-after", "x"]), words).details).toEqual([
      { label: "Epic", text: "“Mail”" },
      { label: "Waits for", text: "A card that isn’t open here (x)" },
    ]);
    expect(describeRequest(ask(["karm-parent"], ["karm-after"]), words).details).toEqual([
      { label: "Epic", text: "None" },
      { label: "Waits for", text: "Nothing" },
    ]);
  });

  it("signs nothing odd in there", () => {
    for (const tag of [
      ["karm-kind", "boss"],
      ["karm-parent", "not an id"],
      ["karm-parent", "e", "more"],
      ["karm-after", ...Array.from({ length: 21 }, (_, i) => `c${i}`)],
    ])
      expect(() => ask(tag), tag.join(" ")).toThrow(/doesn't sign/);
  });

  it("asks at once only about cards added or changed in one project", () => {
    const one = (projectId: string, kind: string, more = {}) =>
      ({ projectId, request: { kind }, ...more }) as unknown as Ask;
    const list = [
      one("p", "create"),
      one("p", "content"),
      one("p", "comment"),
      one("p", "delete"),
      one("q", "create"),
      one("p", "create", { problem: "x" }),
    ];
    expect(together(list)).toEqual(list.slice(0, 2));
    expect(together([list[2], list[0]])).toEqual([]);
  });
});

it("hides projects from agents one way or the other", async () => {
  const access = { mode: "open", hidden: ["q"], opened: [], always: [{ from: "p", to: "q" }] };
  const request = vi.spyOn(store, "karmRequest").mockResolvedValue(access);
  render(
    <AgentAccessDialog projects={[project("p", "Karm"), project("q", "Nail")]} onClose={vi.fn()} />,
  );
  const nail = await screen.findByLabelText("Agents can use Nail");
  expect((nail as HTMLInputElement).checked).toBe(false);
  fireEvent.click(nail);
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith("projects/change_access", {
      projectId: "q",
      open: true,
    }),
  );
  fireEvent.click(screen.getByLabelText("None, except the ones I open"));
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith("projects/change_access", { mode: "hidden" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: /Ask again before changes from Karm to Nail/ }),
  );
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith("projects/change_access", {
      forget: access.always[0],
    }),
  );
});
