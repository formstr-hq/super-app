import { movedMark } from "@formstr/concord/board";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const [asha, ben] = ["a", "b"].map((c) => c.repeat(64));
const world = vi.hoisted(() => ({ admin: true, did: [] as string[] }));
vi.mock("./orgs", async (original) => ({
  ...(await original<typeof Orgs>()),
  mayManage: () => world.admin,
  deleteOrgProject: async (_: unknown, id: string) => void world.did.push(`org ${id}`),
}));
vi.mock("./projects", async (original) => ({
  ...(await original<object>()),
  deleteProject: async () => void world.did.push("computer"),
}));
vi.mock("./sharing", async (original) => ({
  ...(await original<object>()),
  openShared: async () => ({ board: {}, me: "" }),
  deleteSharedBoard: vi.fn(async () => void world.did.push("board")),
  leaveSharedBoard: async () => void world.did.push("left"),
}));

import { useAuthStore } from "../stores";

import { DeleteProject } from "./DeleteProject";
import type * as Orgs from "./orgs";
import { useOrgsStore } from "./orgs";
import type { Project } from "./projects";
import { deleteSharedBoard } from "./sharing";

const onDeleted = vi.fn();
const project = { id: "p", name: "Website" } as Project;
const show = (props: object) =>
  render(<DeleteProject name="Website" onClose={() => {}} onDeleted={onDeleted} {...props} />);
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const done = () => waitFor(() => expect(onDeleted).toHaveBeenCalled());
beforeEach(() => {
  vi.clearAllMocks();
  world.admin = true;
  world.did = [];
  useAuthStore.setState({ pubkey: asha, locked: false });
  useOrgsStore.setState({ orgs: [{ id: "acme", name: "Acme", ready: true }] as never });
});

it("deletes one that isn't shared, without choices", async () => {
  show({ project });
  expect(screen.queryAllByRole("radio")).toHaveLength(0);
  press("Delete");
  await done();
  expect(world.did).toEqual(["computer"]);
});

it("only takes a shared one off the computer unless its owner asks for more", async () => {
  const props = { project, shared: { coordinate: `32301:${asha}:x` } };
  const view = show(props);
  press("Delete");
  await done();
  expect(world.did).toEqual(["computer"]);
  view.unmount();

  // It stays on the computer too, if the board couldn't be deleted.
  vi.mocked(deleteSharedBoard).mockRejectedValueOnce(new Error("No relay accepted the change"));
  world.did = [];
  onDeleted.mockClear();
  show(props);
  fireEvent.click(screen.getByRole("radio", { name: /^Delete it for everyone/ }));
  press("Delete for everyone");
  await screen.findByText(/No relay accepted/);
  expect(world.did).toEqual([]);
  press("Delete for everyone");
  await done();
  expect(world.did).toEqual(["board", "computer"]);
});

it("says the project stays when it's only the old board of one that moved", () => {
  const coordinate = `32301:${asha}:x`;
  const from = movedMark(coordinate, "key");
  const projects = () => [{ id: "y", custom: { "karm/project": { from } } }];
  useOrgsStore.setState({ orgs: [{ id: "acme", name: "Acme", ready: true, projects }] as never });
  show({ board: { team: { firstKey: "key" } }, shared: { coordinate } });
  expect(screen.getByText(/The project in Acme stays/)).toBeTruthy();
});

it("lets others leave somebody's board, not delete it", async () => {
  show({ board: {}, shared: { coordinate: `32301:${ben}:x` } });
  expect(screen.queryByText(/for everyone/i)).toBeNull();
  press("Leave");
  await done();
  expect(world.did).toEqual(["left"]);
});

it("lets only an organization's admins delete its projects for everyone", async () => {
  const props = { project, shared: { coordinate: `32301:${ben}:x`, org: "acme" } };
  world.admin = false;
  const view = show(props);
  expect(screen.queryAllByRole("radio")).toHaveLength(0);
  view.unmount();
  world.admin = true;
  show(props);
  fireEvent.click(screen.getByRole("radio", { name: /^Delete it for everyone/ }));
  press("Delete for everyone");
  await done();
  expect(world.did).toEqual(["org x", "computer"]);
});
