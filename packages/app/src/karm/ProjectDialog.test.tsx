import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAgentStore } from "./agentStore";
import { ProjectDialog } from "./ProjectDialog";
import { saveProject, type Project } from "./projects";

vi.mock("./projects", () => ({ saveProject: vi.fn(async (p) => p) }));

const project = { id: "p1", name: "Launch", conversations: [] } as unknown as Project;

describe("where a project's docs are kept", () => {
  beforeEach(() => {
    vi.mocked(saveProject).mockClear();
    useAgentStore.setState({ status: "ready" });
  });

  it("is this computer until someone chooses Pages, which says what a link means", async () => {
    render(<ProjectDialog project={project} onClose={() => {}} />);
    expect(screen.getByText("Docs stay in the project's folder.")).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole("combobox", { name: /where docs are kept/i }));
    fireEvent.click(screen.getByRole("option", { name: "Formstr Pages" }));
    expect(screen.getByText(/anyone with a page's link can read it/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(saveProject).toHaveBeenCalledWith(
        expect.objectContaining({ id: "p1", docs: "pages" }),
      ),
    );
  });
});
