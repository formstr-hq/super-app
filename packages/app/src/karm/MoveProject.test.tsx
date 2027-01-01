import { movedMark } from "@formstr/concord/board";
import { fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

const [asha, ben, cara, dan] = ["a", "b", "c", "d"].map((c) => c.repeat(64));
vi.mock("./orgs", async (original) => ({
  ...(await original<typeof Orgs>()),
  mayManage: () => true,
  moveProject: vi.fn(async () => {}),
  inviteTo: vi.fn(async () => {}),
}));
vi.mock("./sharing", async (original) => ({
  ...(await original<object>()),
  openShared: async () => ({
    me: "a".repeat(64),
    board: {
      pubkey: "a".repeat(64),
      admins: [],
      participants: ["b", "c", "d"].map((c) => c.repeat(64)),
    },
  }),
}));

import { useAuthStore } from "../stores";

import * as agent from "./agentStore";
import { MoveProject, useMoveTargets } from "./MoveProject";
import type * as Orgs from "./orgs";
import { chooseOrg, inviteTo, moveProject, PERSONAL, useOrgsStore } from "./orgs";
import type { Project } from "./projects";

const org = {
  id: "acme",
  name: "Acme",
  ready: true,
  members: () => [{ pubkey: asha }, { pubkey: ben }],
  roster: { banned: new Set() },
};
const onClose = vi.fn();
const show = (project: object) =>
  render(
    <MemoryRouter>
      <MoveProject
        project={{ id: "p", name: "Website", ...project } as Project}
        onClose={onClose}
      />
    </MemoryRouter>,
  );
beforeEach(() => {
  vi.clearAllMocks();
  chooseOrg(PERSONAL);
  useAuthStore.setState({ pubkey: asha, locked: false });
  useOrgsStore.setState({ orgs: [org] as never });
});
const shared = { coordinate: `32301:${asha}:x`, waiting: false };

it("lists who isn't in the organization, and invites only who was chosen", async () => {
  show({ shared });
  await waitFor(() => expect(screen.getAllByRole("checkbox")).toHaveLength(2));
  // It gives access to everything in the organization, so nobody is chosen already.
  for (const box of screen.getAllByRole<HTMLInputElement>("checkbox"))
    expect(box.checked).toBe(false);
  fireEvent.click(screen.getAllByRole("checkbox")[1]);
  fireEvent.click(screen.getByRole("button", { name: "Move project" }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(moveProject).toHaveBeenCalledOnce();
  expect(vi.mocked(inviteTo).mock.calls.map((c) => c[1])).toEqual([dan]);
  expect(useOrgsStore.getState().chosen).toBe("acme");
});

it("says who couldn't be invited, and stays open when moving fails", async () => {
  vi.mocked(moveProject).mockRejectedValueOnce(new Error("No relay answered."));
  vi.mocked(inviteTo).mockRejectedValue(new Error("no"));
  show({ shared });
  await waitFor(() => expect(screen.getAllByRole("checkbox")).toHaveLength(2));
  fireEvent.click(screen.getAllByRole("checkbox")[0]);
  fireEvent.click(screen.getByRole("button", { name: "Move project" }));
  await screen.findByText(/No relay answered.*goes on where it stopped/);
  expect(inviteTo).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Move project" }));
  await screen.findByText(/couldn’t be invited/);
  expect(vi.mocked(inviteTo).mock.calls[0][1]).toBe(cara);
});

it("isn't offered for somebody else's board", () => {
  show({ shared: { ...shared, coordinate: `32301:${ben}:x` } });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("isn't offered again once it moved from another device", async () => {
  const ask = vi.spyOn(agent, "karmRequest").mockResolvedValue({ key: "nsec1first" });
  const project = { id: "p", name: "Website", shared } as Project;
  const from = (key: string) =>
    useOrgsStore.setState({
      orgs: [
        {
          ...org,
          projects: () => [
            {
              id: "there",
              custom: { "karm/project": { from: movedMark(shared.coordinate, key) } },
            },
          ],
        },
      ] as never,
    });
  from("nsec1another");
  const other = renderHook(() => useMoveTargets(project));
  await waitFor(() => expect(ask).toHaveBeenCalledWith("share/info", { projectId: "p" }));
  await new Promise((r) => setTimeout(r, 20));
  expect(other.result.current).toHaveLength(1);
  other.unmount();
  from("nsec1first");
  const { result } = renderHook(() => useMoveTargets(project));
  await waitFor(() => expect(result.current).toEqual([]));
});
