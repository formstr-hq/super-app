import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as store from "./agentStore";
import { ProjectDialog } from "./ProjectDialog";
import { saveProject, type Project } from "./projects";

const [ALICE, BOB] = ["a".repeat(64), "b".repeat(64)];
vi.mock("../lib/profileCache", () => {
  const name = (pk: string | null) => (pk === ALICE ? "Alice" : pk === BOB ? "Bob" : "");
  return { useProfileName: name, profileName: name };
});
vi.mock("./projects", () => ({ saveProject: vi.fn(async (p) => p) }));

const project = { id: "p1", name: "Launch", conversations: [] } as unknown as Project;

describe("where a project's docs are kept", () => {
  beforeEach(() => {
    vi.mocked(saveProject).mockClear();
    store.useAgentStore.setState({ status: "ready" });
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

describe("where agents work on a project's cards", () => {
  beforeEach(() => {
    vi.mocked(saveProject).mockClear();
    store.useAgentStore.setState({ status: "ready" });
  });
  const choice = { name: /where agents work on cards/i };
  const saved = (copies: boolean) =>
    waitFor(() =>
      expect(saveProject).toHaveBeenCalledWith(expect.objectContaining({ name: "Launch", copies })),
    );

  it("is a copy for each card in new projects with a folder", async () => {
    render(<ProjectDialog onClose={() => {}} />);
    expect(screen.queryByRole("combobox", choice)).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: /^name/i }), {
      target: { value: "Launch" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: /project folder/i }), {
      target: { value: "~/launch" },
    });
    expect(screen.getByRole("combobox", choice).textContent).toMatch(/own copy/);
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));
    await saved(true);
  });

  it("stays the project's folder in earlier ones until it's changed", async () => {
    const earlier = { ...project, folder: "/launch" } as Project;
    const { unmount } = render(<ProjectDialog project={earlier} onClose={() => {}} />);
    expect(screen.getByText(/can overwrite each other/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await saved(false);
    unmount();

    render(<ProjectDialog project={earlier} onClose={() => {}} />);
    fireEvent.mouseDown(screen.getByRole("combobox", choice));
    fireEvent.click(screen.getByRole("option", { name: /own copy of the code/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await saved(true);
  });
});

describe("your account in a project", () => {
  const request = vi.spyOn(store, "karmRequest");
  const box = { name: /your account in this project/i };
  beforeEach(() => {
    vi.mocked(saveProject).mockClear();
    store.useAgentStore.setState({ status: "ready" });
  });

  it("is chosen from the computer's accounts, and saved with its name", async () => {
    request.mockResolvedValue({ accounts: [ALICE, BOB] });
    render(<ProjectDialog project={project} onClose={() => {}} />);
    fireEvent.mouseDown(await screen.findByRole("combobox", box));
    fireEvent.click(screen.getByRole("option", { name: "Bob" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(saveProject).toHaveBeenCalledWith(
        expect.objectContaining({ account: { pubkey: BOB, name: "Bob" } }),
      ),
    );
  });

  it("says when it was removed from the computer", async () => {
    request.mockResolvedValue({ accounts: [ALICE] });
    const account = { pubkey: BOB, name: "Bob" };
    render(<ProjectDialog project={{ ...project, account }} onClose={() => {}} />);
    expect(await screen.findByText(/was removed from the computer/)).toBeTruthy();
  });

  it.each([
    ["the computer has none", () => request.mockResolvedValue({ accounts: [] })],
    ["its Karm is older", () => request.mockRejectedValue(new Error("Method not found"))],
  ])("isn't asked about when %s", async (_, answer) => {
    answer();
    render(<ProjectDialog project={project} onClose={() => {}} />);
    await waitFor(() => expect(request).toHaveBeenCalled());
    expect(screen.queryByRole("combobox", box)).toBeNull();
  });
});
