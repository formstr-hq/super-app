import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAgentStore } from "./agentStore";
import { withCardMoved, type ColumnId, type ProjectCard } from "./boards";
import { ProjectBoard } from "./ProjectBoard";

const card = (id: string, column: ColumnId, more: Partial<ProjectCard> = {}): ProjectCard => ({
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
  const column = (all: ProjectCard[], id: ColumnId) =>
    all.filter((c) => c.column === id).map((c) => c.id);

  it("puts a card at its place in a column, or the end", () => {
    expect(column(withCardMoved(cards, "d", "todo", 1), "todo")).toEqual(["a", "d", "c"]);
    expect(column(withCardMoved(cards, "a", "doing", 0), "doing")).toEqual(["a", "b"]);
    expect(column(withCardMoved(cards, "a", "doing"), "doing")).toEqual(["b", "a"]);
  });
});

describe("ProjectBoard", () => {
  beforeEach(() => useAgentStore.setState({ live: [] }));

  it("shows what agents are doing, and opens a card from the keyboard", () => {
    useAgentStore.setState({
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
