import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  onAsk: vi.fn(),
  requestReview: vi.fn(),
  agents: [{ id: "claude", name: "Claude", default: true }],
}));
vi.mock("./agentStore", () => ({
  karmRequest: vi.fn(),
  useAgentStore: (pick: (s: object) => unknown) => pick({ agents: mocks.agents }),
}));
vi.mock("./boards", () => ({ requestReview: mocks.requestReview }));
vi.mock("./homeNodeLink", () => ({ savedHomeNode: () => ({ name: "studio" }) }));

import type { ProjectCard } from "./boards";
import { ReviewDialog } from "./ReviewDialog";

const card = {
  id: "c1",
  title: "Launch",
  description: "",
  column: "review",
  links: [],
  comments: [],
} as unknown as ProjectCard;

describe("asking for a review", () => {
  beforeEach(() => {
    mocks.onAsk.mockReset().mockResolvedValue(undefined);
    mocks.requestReview.mockReset().mockResolvedValue(undefined);
  });

  it("passes the chosen project folder on the home node", async () => {
    render(<ReviewDialog projectId="p1" card={card} onAsk={mocks.onAsk} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(/project folder/i), {
      target: { value: "~/work/launch" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Ask for a review" }));
    await waitFor(() => expect(mocks.onAsk).toHaveBeenCalledWith("claude", "", "~/work/launch"));
  });

  it("shows the saved folder instead of an empty field that says it will use the work folder", async () => {
    render(
      <ReviewDialog
        projectId="p1"
        card={card}
        onAsk={mocks.onAsk}
        savedFolder="~/code/launch"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText(/Works in ~\/code\/launch on studio/)).toBeTruthy();
    expect(screen.queryByLabelText(/project folder/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ask for a review" }));
    await waitFor(() => expect(mocks.onAsk).toHaveBeenCalledWith("claude", "", undefined));
  });
});
