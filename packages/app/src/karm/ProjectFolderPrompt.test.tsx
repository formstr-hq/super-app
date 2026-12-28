import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ saveProject: vi.fn(), listFolders: vi.fn() }));
vi.mock("./projects", () => api);
vi.mock("./homeNodeLink", () => ({ savedHomeNode: () => ({ name: "studio" }) }));

import { ProjectFolderPrompt } from "./ProjectPage";
import type { Project } from "./projects";

const project = { id: "p1", name: "Launch", conversations: [] } as unknown as Project;

describe("a project without a folder", () => {
  beforeEach(() => {
    localStorage.clear();
    api.saveProject.mockReset().mockResolvedValue({ ...project, folder: "/home/me/launch" });
    api.listFolders.mockReset();
  });

  it("asks for the project's folder on the home node and saves it", async () => {
    render(<ProjectFolderPrompt project={project} />);
    expect(screen.getByText(/Choose this project's folder/)).toBeTruthy();
    expect(screen.getByText(/Agents on studio work in this folder/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/project folder/i), {
      target: { value: "~/work/launch" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save folder" }));
    await waitFor(() =>
      expect(api.saveProject).toHaveBeenCalledWith({ id: "p1", folder: "~/work/launch" }),
    );
  });

  it("stays open and says why when the folder didn't work", async () => {
    api.saveProject.mockRejectedValue(new Error("There's no folder /gone on this computer."));
    render(<ProjectFolderPrompt project={project} />);
    fireEvent.change(screen.getByLabelText(/project folder/i), {
      target: { value: "/gone" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save folder" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "There's no folder /gone on this computer.",
    );
  });

  it("can be dismissed for a project that doesn't need a folder", () => {
    const view = render(<ProjectFolderPrompt project={project} />);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByText(/Choose this project's folder/)).toBeNull();
    view.unmount();
    render(<ProjectFolderPrompt project={project} />);
    expect(screen.queryByText(/Choose this project's folder/)).toBeNull();
  });
});
