import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { compareBoard, resend } = vi.hoisted(() => ({
  compareBoard: vi.fn(),
  resend: vi.fn(async () => new Map()),
}));
vi.mock("./sharing", () => ({ compareBoard, teamRelays: { resend } }));

import type { ProjectCard, Unpublished } from "./boards";
import { PublishingContext, PublishStatus } from "./PublishStatus";

const card = { id: "c1", title: "Plan", comments: [{ id: "m1" }] } as unknown as ProjectCard;
const board = { id: "b1" };
const [cardEvent, comment] = [{ kind: 32302 }, { kind: 32304 }];

function show(state: Unpublished | { state: "sent" } | undefined, onOpenCard = vi.fn()) {
  render(
    <PublishingContext.Provider
      value={{ stateOf: () => state, openBoard: async () => board as never }}
    >
      <div onClick={onOpenCard} onPointerDown={onOpenCard}>
        <PublishStatus card={card} />
      </div>
    </PublishingContext.Provider>,
  );
  return onOpenCard;
}
beforeEach(() => {
  compareBoard.mockReset().mockResolvedValue({
    events: [cardEvent, comment],
    relays: [
      { url: "wss://a.example", missing: [] },
      { url: "wss://b.example", missing: [comment] },
      { url: "wss://c.example", missing: [cardEvent, comment] },
      { url: "wss://d.example", problem: "connection failed" },
    ],
  });
});

describe("whether a card is published", () => {
  it("says which relays have it when clicked, without opening the card", async () => {
    const opened = show({ state: "sent" });
    expect(compareBoard).not.toHaveBeenCalled();
    const icon = screen.getByRole("button", { name: /^Published/ });
    fireEvent.pointerDown(icon);
    fireEvent.click(icon);
    expect(await screen.findByText("1 of 4 relays have this card and its comments.")).toBeTruthy();
    expect(compareBoard).toHaveBeenCalledWith(board, card);
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "a.example: has it",
      "b.example: has the card, but not 1 comment",
      "c.example: doesn’t have the latest version",
      "d.example: not checked: can’t connect (down, or refusing connections)",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Send what’s missing" }));
    expect(resend).toHaveBeenCalled();
    await screen.findByRole("button", { name: "Check again" });
    expect(opened).not.toHaveBeenCalled();
  });

  it("says when it isn't, and why", async () => {
    show({ state: "failed", problem: "“Plan” is too long to share." });
    fireEvent.click(screen.getByRole("button", { name: /^Couldn’t be published/ }));
    expect(screen.getByText(/too long to share/)).toBeTruthy();
    await screen.findByRole("button", { name: "Check again" });
  });

  it("shows nothing while it isn't known", () => {
    show(undefined);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
