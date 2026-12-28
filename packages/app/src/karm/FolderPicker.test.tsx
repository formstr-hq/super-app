import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listFolders: vi.fn() }));
vi.mock("./projects", () => api);

import { FolderField } from "./FolderPicker";

const listing = (
  label: string,
  folders: Array<{ name: string; path: string }>,
  parent: string | null = "~",
) => ({
  path: `/home/me/${label}`,
  label: `~/${label}`,
  parent,
  folders,
  shortcuts: [
    { name: "Home", path: "~" },
    { name: "Work folder", path: "~/work" },
  ],
});

describe("choosing a project's folder on the home node", () => {
  beforeEach(() => api.listFolders.mockReset());

  it("browses existing folders and fills the field with the picked one", async () => {
    api.listFolders.mockImplementation(async (path?: string) =>
      path && path !== "~"
        ? listing("work", [{ name: "launch", path: "~/work/launch" }], "~")
        : listing("", [{ name: "work", path: "~/work" }], null),
    );
    let value = "";
    render(
      <FolderField
        label="Folder"
        value={value}
        onChange={(next) => {
          value = next;
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
    expect(await screen.findByText("work")).toBeTruthy();
    fireEvent.click(screen.getByText("work"));
    expect(await screen.findByText("launch")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
    await waitFor(() => expect(value).toBe("~/work"));
  });

  it("says why a typed folder is missing and shows a place to pick from instead", async () => {
    api.listFolders.mockImplementation(async (path?: string) => {
      if (path === "/gone") throw new Error("There's no folder /gone on this computer.");
      return listing("", [{ name: "work", path: "~/work" }], null);
    });
    render(<FolderField label="Folder" value="/gone" onChange={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
    expect(await screen.findByText(/There's no folder \/gone/)).toBeTruthy();
    expect(await screen.findByText("work")).toBeTruthy();
  });

  it("stays in the current folder when one can't be opened", async () => {
    api.listFolders.mockImplementation(async (path?: string) => {
      if (path === "~/code/locked")
        throw new Error("You don't have permission to open this folder.");
      if (path === "~/code")
        return listing("code", [{ name: "locked", path: "~/code/locked" }], "~");
      return listing(
        "",
        [
          { name: "code", path: "~/code" },
          { name: "work", path: "~/work" },
        ],
        null,
      );
    });
    let value = "";
    render(
      <FolderField
        label="Folder"
        value={value}
        onChange={(next) => {
          value = next;
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
    fireEvent.click(await screen.findByText("code"));
    fireEvent.click(await screen.findByText("locked"));
    expect(await screen.findByText(/don't have permission/i)).toBeTruthy();
    expect(screen.getByText("locked")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
    await waitFor(() => expect(value).toBe("~/code"));
  });
});
