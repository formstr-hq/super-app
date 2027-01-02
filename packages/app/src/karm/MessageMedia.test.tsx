import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

import { useSettingsStore } from "../stores/settingsStore";

import { useAgentStore } from "./agentStore";
import { MessageMedia } from "./MessageMedia";
import * as viewer from "./viewFile";

const find = vi.spyOn(viewer, "findNamed");
const small = vi.spyOn(viewer, "smallFile");
const view = vi.spyOn(viewer, "viewHomeFile");
const file = (name: string, size: number) => ({ name, path: `~/${name}`, folder: false, size });

beforeEach(() => {
  find.mockReset().mockResolvedValue([file("cat.png", 300_000), file("film.mp4", 30_000_000)]);
  small.mockReset().mockResolvedValue(new Blob(["x"]));
  view.mockReset().mockReturnValue(new Promise(() => {}));
  URL.createObjectURL = () => "blob:cat";
  URL.revokeObjectURL = () => {};
  useSettingsStore.setState({ activeHomeNodeNpub: "n" } as never);
  useAgentStore.setState({ status: "ready", sessionId: "s1" } as never);
});
const show = (text: string) =>
  render(
    <MemoryRouter>
      <MessageMedia text={text} />
    </MemoryRouter>,
  );

it("shows a small photo at once, and a big video after a tap", async () => {
  show("Made cat.png\nand film.mp4");
  expect((await screen.findByAltText("cat.png")).getAttribute("src")).toBe("blob:cat");
  expect(small).toHaveBeenCalledTimes(1);
  expect(view).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Open film.mp4" }));
  expect(await screen.findByRole("dialog")).toBeTruthy();
  expect(view.mock.calls[0].slice(0, 2)).toEqual(["n", "~/film.mp4"]);
});

it("leaves a small one for a tap too when it can't be fetched without asking", async () => {
  small.mockRejectedValue(new viewer.NotNearby());
  show("Made cat.png");
  expect(await screen.findByText("300 KB")).toBeTruthy();
  expect(screen.queryByAltText("cat.png")).toBeNull();
});

it("asks the computer nothing about a message without such files", () => {
  show("All done. See notes.md and https://formstr.app");
  expect(find).not.toHaveBeenCalled();
});

it("shows just the text if the computer can't look them up", async () => {
  find.mockRejectedValue(new Error("Update Karm on this computer first."));
  const { container } = show("Made cat.png");
  await vi.waitFor(() => expect(find).toHaveBeenCalled());
  expect(container.textContent).toBe("");
});
