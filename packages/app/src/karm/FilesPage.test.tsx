import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

import { useSettingsStore } from "../stores/settingsStore";

import * as store from "./agentStore";
import { fileSize, FilesPage } from "./FilesPage";
import * as files from "./homeFiles";
import * as viewer from "./viewFile";

const list = vi.spyOn(files, "listHomeFiles");
const download = vi.spyOn(files, "downloadHomeFile");
const view = vi.spyOn(viewer, "viewHomeFile");

beforeEach(() => {
  list.mockReset().mockImplementation(async (_npub, path = "~") => ({
    path,
    parent: path === "~" ? null : "~",
    entries:
      path === "~"
        ? [
            { name: "Films", path: "~/Films", folder: true },
            { name: "cat.JPG", path: "~/cat.JPG", folder: false, size: 10 },
            { name: "trip.mp4", path: "~/trip.mp4", folder: false, size: 10 },
            { name: "cv.pdf", path: "~/cv.pdf", folder: false, size: 2400 },
          ]
        : [],
    hidden: 3,
    shortcuts: [{ name: "Home", path: "~" }],
  }));
  download.mockReset();
  view.mockReset();
  viewer.rememberViewServer("n", null);
  useSettingsStore.setState({
    homeNodes: [{ npub: "n", name: "studio-pc", relays: [], cwd: "." }],
    activeHomeNodeNpub: "n",
  } as never);
  store.useAgentStore.setState({ status: "ready", scheduled: [], connect: vi.fn() } as never);
});
const show = () =>
  render(
    <MemoryRouter>
      <FilesPage />
    </MemoryRouter>,
  );
const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));

it("opens folders and goes back up", async () => {
  show();
  expect(await screen.findByText(/2\.4 KB/)).toBeTruthy();
  expect(screen.getByText(/3 items aren’t shown/)).toBeTruthy();
  await press("Open Films");
  expect(await screen.findByText("Nothing to show here.")).toBeTruthy();
  await press("Up one folder");
  expect(await screen.findByText("cv.pdf")).toBeTruthy();
});

it("downloads, saying where the file is", async () => {
  download.mockResolvedValue("Downloads");
  show();
  await press("Download cv.pdf");
  expect(await screen.findByText("cv.pdf is in Downloads.")).toBeTruthy();
  expect(download.mock.calls[0].slice(0, 2)).toEqual(["n", "~/cv.pdf"]);
});

it("goes on while you're elsewhere in Karm, until you cancel", async () => {
  download.mockReturnValue(new Promise(() => {}));
  const page = show();
  await press("Download cv.pdf");
  page.unmount();
  show();
  expect(await screen.findByText("Downloading cv.pdf…")).toBeTruthy();
  await press("Cancel download");
  expect(download.mock.calls[0][2]?.signal?.aborted).toBe(true);
  expect(screen.queryByText("Downloading cv.pdf…")).toBeNull();
});

it("puts a copy on a server only after a yes", async () => {
  download.mockRejectedValueOnce(new files.NeedsCopy()).mockResolvedValue("Downloads");
  show();
  await press("Download cv.pdf");
  await screen.findByText("Send it by way of a server?");
  expect(download).toHaveBeenCalledTimes(1);
  await press("Send and download");
  expect(await screen.findByText("cv.pdf is in Downloads.")).toBeTruthy();
  expect(download.mock.calls[1][2]?.server).toMatch(/^https:\/\//);
});

it("waits until the computer can be asked", async () => {
  store.useAgentStore.setState({ status: "connecting" } as never);
  show();
  expect(screen.getByText("Connecting to studio-pc…")).toBeTruthy();
  expect(list).not.toHaveBeenCalled();
  act(() => store.useAgentStore.setState({ status: "ready" } as never));
  expect(await screen.findByText("cv.pdf")).toBeTruthy();
});

it("says what's wrong", async () => {
  list.mockRejectedValue(new Error("That isn't on this computer any more."));
  show();
  expect((await screen.findByRole("alert")).textContent).toMatch(/isn't on this computer/);
});

it("writes sizes people read", () => {
  expect([0, 999, 1500, 999_999, 5e9].map(fileSize)).toEqual([
    ...["0 bytes", "999 bytes", "1.5 KB", "1.0 MB", "5.0 GB"],
  ]);
});

it("shows a photo, and lets go of it when closed", async () => {
  const release = vi.fn();
  view.mockResolvedValue({ url: "blob:cat", release, trouble: () => null });
  show();
  await press("Open cat.JPG");
  expect((await screen.findByAltText("cat.JPG")).getAttribute("src")).toBe("blob:cat");
  expect(view).toHaveBeenCalledWith(
    "n",
    "~/cat.JPG",
    { kind: "image", type: "image/jpeg" },
    undefined,
  );
  expect(download).not.toHaveBeenCalled();
  await press("Close");
  await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
});

it("says so when a video changed while playing, rather than going on with the new one", async () => {
  const release = vi.fn();
  view.mockResolvedValue({ url: "blob:trip", release, trouble: () => new viewer.FileChanged() });
  show();
  await press("Open trip.mp4");
  const video = await screen.findByLabelText("trip.mp4", { selector: "video" });
  Object.defineProperty(video, "readyState", { value: 4 });
  fireEvent.error(video);
  expect((await screen.findByRole("alert")).textContent).toMatch(/file changed/);
  expect(view).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(1);
});

it("offers the download when a photo can't be shown", async () => {
  view.mockRejectedValue(new viewer.NotNearby());
  download.mockResolvedValue("Downloads");
  show();
  await press("Open cat.JPG");
  await screen.findByText(/can’t reach the computer directly/);
  await press("Download");
  expect(await screen.findByText("cat.JPG is in Downloads.")).toBeTruthy();
});

it("shows it by way of a server only after a yes, and asks again unless told not to", async () => {
  const showing = { url: "blob:cat", release: vi.fn(), trouble: () => null };
  view.mockImplementation(async (_n, _p, _m, server) => {
    if (!server) throw new viewer.NotNearby();
    return showing;
  });
  show();
  await press("Open cat.JPG");
  await press("Show it");
  await screen.findByAltText("cat.JPG");
  expect(view.mock.calls.map((c) => !!c[3])).toEqual([false, true]);
  await press("Close");
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await press("Open cat.JPG");
  fireEvent.click(await screen.findByRole("checkbox"));
  await press("Show it");
  await screen.findByAltText("cat.JPG");
  await press("Close");
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await press("Open cat.JPG");
  await screen.findByAltText("cat.JPG");
  expect(screen.queryByText("Show it")).toBeNull();
  await press("Close");
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await press("Ask me each time");
  await press("Open cat.JPG");
  await screen.findByText("Show it");
});

it("lets you try another server", async () => {
  view
    .mockRejectedValueOnce(new viewer.NotNearby())
    .mockRejectedValueOnce(new viewer.ServerTrouble("b.example didn't take the file."))
    .mockResolvedValue({ url: "blob:cat", release: vi.fn(), trouble: () => null });
  show();
  await press("Open cat.JPG");
  await press("Show it");
  expect((await screen.findByRole("alert")).textContent).toMatch(/didn't take/);
  await press("Try this server");
  await screen.findByAltText("cat.JPG");
});
