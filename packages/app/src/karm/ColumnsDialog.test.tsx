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

  describe("put on a board that someone else changed meanwhile", () => {
    const four = [...COLUMNS];
    const merge = (...a: Parameters<typeof withColumnChanges>) => ids(withColumnChanges(...a));

    it("keep what the other one added, on its side of Done", () => {
      expect(merge([...four, wontfix], four, [todo, analysis, doing, review, done])).toBe(
        "todo a1 doing review done w1",
      );
      expect(merge([...four, wontfix], four, [...four, analysis])).toBe(
        "todo doing review done a1 w1",
      );
      expect(merge([todo, analysis, doing, review, done], four, [...four, wontfix])).toBe(
        "todo a1 doing review done w1",
      );
    });

    it("don't undo what the other one renamed, moved or removed", () => {
      const now = [todo, doing, review, done, { ...wontfix, name: "Dropped" }, analysis];
      const added = [todo, { id: "b", name: "B" }, analysis, doing, review, done, wontfix];
      const next = withColumnChanges(now, ALL, added);
      expect(ids(next)).toBe("todo b doing review done w1 a1");
      expect(next.find((c) => c.id === "w1")!.name).toBe("Dropped");
      expect(merge([todo, doing, review, done, wontfix], ALL, ALL)).toBe(
        "todo doing review done w1",
      );
    });

    it("keep this person's renames, moves and removals", () => {
      const b = { id: "b", name: "B" };
      const wanted = [todo, doing, analysis, review, done, { ...wontfix, name: "No" }];
      const next = withColumnChanges([...ALL, b], ALL, wanted);
      expect(ids(next)).toBe("todo doing a1 review done w1 b");
      expect(next.find((c) => c.id === "w1")!.name).toBe("No");
      expect(merge([...ALL, b], ALL, [todo, doing, review, done, wontfix])).toBe(
        "todo doing review done w1 b",
      );
      // Moved a1 here, while someone else moved w1 before Done.
      expect(merge([todo, analysis, doing, review, wontfix, done], ALL, wanted)).toBe(
        "todo doing a1 review w1 done",
      );
    });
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
