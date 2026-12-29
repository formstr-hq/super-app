import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { assignedTo } from "./assignees";
import type { ProjectCard } from "./boards";
import { COLUMNS, ColumnsContext, readColumns, withColumnChanges } from "./columns";
import { ColumnsDialog } from "./ColumnsDialog";
import { ProjectBoard } from "./ProjectBoard";
import { ProjectCardDialog } from "./ProjectCardDialog";

afterEach(cleanup);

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
const ids = (columns: { id: string }[]) => columns.map((c) => c.id).join(" ");
const [todo, doing, review, done] = COLUMNS;
const analysis = { id: "a1", name: "Analysis" };
const wontfix = { id: "w1", name: "Wontfix" };
const ALL = [todo, analysis, doing, review, done, wontfix];

describe("ColumnsDialog", () => {
  const show = (columns = ALL, cards: ProjectCard[] = []) => {
    const onSave = vi.fn().mockResolvedValue({});
    const onClose = vi.fn();
    render(<ColumnsDialog columns={columns} cards={cards} onSave={onSave} onClose={onClose} />);
    return { onSave, onClose };
  };
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  it("adds a column and puts it after Done", async () => {
    const { onSave, onClose } = show([...COLUMNS]);
    press("Add column");
    press("Save");
    expect(screen.getByText("Give every column a name.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Column name"), { target: { value: " Wontfix " } });
    press("Move Wontfix later");
    press("Save");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const saved = onSave.mock.calls[0][0];
    expect(saved.slice(0, 4)).toEqual(COLUMNS);
    expect(saved[4].name).toBe("Wontfix");
  });

  it("keeps the four in order, and a column that has cards", () => {
    show(ALL, [card("x", "a1")]);
    expect(screen.queryByRole("button", { name: "Remove Review" })).toBeNull();
    const later = screen.getByRole("button", { name: "Move Doing later" });
    expect((later as HTMLButtonElement).disabled).toBe(true);
    press("Remove Analysis");
    expect(screen.getByText("Move the cards out of Analysis first.")).toBeTruthy();
    press("Remove Wontfix");
    expect(screen.getAllByLabelText("Column name")).toHaveLength(1);
  });
});

describe("columns of your own", () => {
  it("are read like the computer reads them", () => {
    expect(readColumns(undefined)).toEqual(COLUMNS);
    expect(ids(readColumns([todo, analysis, done, wontfix]))).toBe("todo a1 doing review done w1");
  });

  it("puts changes on a board that changed meanwhile", () => {
    const b = { id: "b", name: "B" };
    // Someone added b and removed Analysis; this person renamed Wontfix.
    const now = [todo, doing, review, b, done, wontfix];
    const renamed = { ...wontfix, name: "No" };
    const wanted = [todo, analysis, doing, review, done, renamed];
    const next = withColumnChanges(now, ALL, wanted);
    expect(ids(next)).toBe("todo doing review b done w1");
    expect(next.at(-1)!.name).toBe("No");
  });

  it("shows them, and what's after Done as finished", () => {
    const me = "a".repeat(64);
    const cards = ["w1", "a1", "review", "doing", "done"].map((c) =>
      card(c, c, { assignees: [me] }),
    );
    expect(ids(assignedTo(cards, me, ALL))).toBe("doing review a1");
    const dialog = (c: ProjectCard) => (
      <MemoryRouter>
        <ColumnsContext.Provider value={ALL}>
          <ProjectBoard projectId="p" cards={cards} onMove={vi.fn()} onOpen={vi.fn()} />
          <ProjectCardDialog
            project={{ id: "p" }}
            card={c}
            onMove={vi.fn()}
            onOpenDoc={vi.fn()}
            onClose={vi.fn()}
          />
        </ColumnsContext.Provider>
      </MemoryRouter>
    );
    const view = render(dialog(cards[1]));
    expect(screen.getAllByText("Wontfix").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Give to an agent" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Columns" })).toBeNull();
    view.rerender(dialog(cards[0]));
    expect(screen.queryByRole("button", { name: "Give to an agent" })).toBeNull();
    view.rerender(dialog(cards[2]));
    expect(screen.getByRole("button", { name: "Accept, move to Done" })).toBeTruthy();
  });
});
