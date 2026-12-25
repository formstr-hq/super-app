import type * as KanbanTeam from "@formstr/kanban-team";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Event, Filter } from "nostr-tools";
import { nip19 } from "nostr-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The real SDK over a relay in memory, and two people who take turns being signed in. */
const world = vi.hoisted(() => ({
  events: [] as Event[],
  signer: null as unknown,
}));
vi.mock("@formstr/kanban-team", async (original) => {
  const sdk = await original<typeof KanbanTeam>();
  const addressOf = (e: Event) =>
    e.kind >= 30000 && e.kind < 40000
      ? `${e.kind}:${e.pubkey}:${e.tags.find((t) => t[0] === "d")?.[1]}`
      : e.id;
  const runtime = {
    subscribe: () => ({ unsub() {} }),
    async publish(_: string[], e: Event) {
      const old = world.events.find((x) => addressOf(x) === addressOf(e));
      if (old && old.created_at > e.created_at) return;
      world.events = [...world.events.filter((x) => x !== old), e];
    },
    querySync: async (_: string[], f: Filter) =>
      world.events.filter(
        (e) =>
          (!f.kinds || f.kinds.includes(e.kind)) &&
          (!f.authors || f.authors.includes(e.pubkey)) &&
          (["d", "b", "p", "k"] as const).every((n) => {
            const wanted = f[`#${n}`];
            return !wanted || e.tags.some((t) => t[0] === n && wanted.includes(t[1]));
          }),
      ),
  };
  class KanbanSDK extends sdk.KanbanSDK {
    constructor(options: ConstructorParameters<typeof sdk.KanbanSDK>[0]) {
      super({ ...options, runtime, relays: ["wss://test.invalid"] });
    }
  }
  return { ...sdk, KanbanSDK };
});
vi.mock("@formstr/core", async (original) => ({
  ...(await original<object>()),
  signerManager: { getSigner: async () => world.signer, getSignerIfAvailable: () => world.signer },
}));
vi.mock("../stores", () => ({
  useAuthStore: (pick: (s: object) => unknown) => pick({ pubkey: "someone", locked: false }),
}));
vi.mock("../lib/profileCache", () => ({ useProfileName: () => "", profileName: () => "" }));

import { LocalSigner } from "@formstr/kanban-team";

import * as agent from "./agentStore";
import { Invitations } from "./Invitations";
import { PeopleDialog } from "./PeopleDialog";
import type { Project } from "./projects";
import { teamSdk } from "./sharing";

const [owner, friend] = [new LocalSigner(), new LocalSigner()];
const as = (who: LocalSigner) => (world.signer = who);
const project = (more: Partial<Project> = {}): Project => ({
  id: "p1",
  name: "Karm",
  conversations: [],
  createdAt: "",
  updatedAt: "",
  ...more,
});

const request = vi.spyOn(agent, "karmRequest");
let failStart = false;
let shared: { coordinate: string; key: string } | undefined;
let accounts: string[];
beforeEach(async () => {
  localStorage.clear();
  request.mockClear();
  world.events = [];
  shared = undefined;
  failStart = false;
  accounts = [await owner.getPublicKey(), await friend.getPublicKey()];
  // Every person has a computer of their own.
  const computers = new Map([owner, friend].map((p) => [p, new LocalSigner()]));
  request.mockImplementation((async (what: string, params: Record<string, unknown>) => {
    if (what === "projects/accounts") return { accounts };
    if (what === "projects/save")
      return { project: { ...project(), id: "p2", ...(params.project as object) } };
    if (what === "share/computer")
      return {
        pubkey: await computers.get(world.signer as LocalSigner)!.getPublicKey(),
        name: "laptop",
      };
    if (what === "share/info") return shared;
    if (what === "share/start") {
      if (failStart) throw new Error("The shared project can't be reached right now. Try again.");
      shared = { coordinate: String(params.coordinate), key: String(params.key) };
    }
    return {};
  }) as unknown as typeof agent.karmRequest);
});
const started = () => request.mock.calls.filter(([what]) => what === "share/start");

async function share() {
  as(owner);
  const view = render(<PeopleDialog project={project()} onClose={() => {}} />);
  expect(screen.getByText(/gives nobody access to your computer/i)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Share project" }));
  await screen.findByText(/\(you\)/);
  const { coordinate } = shared!;
  view.rerender(
    <PeopleDialog
      project={project({ shared: { coordinate, waiting: false } })}
      onClose={() => {}}
    />,
  );
  await waitFor(() => expect(screen.getByLabelText("Invite by npub")).toBeTruthy());
  return view;
}
async function invite() {
  const npub = nip19.npubEncode(await friend.getPublicKey());
  fireEvent.change(screen.getByLabelText("Invite by npub"), { target: { value: npub } });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Invite" })).toHaveProperty("disabled", false),
  );
  fireEvent.click(screen.getByRole("button", { name: "Invite" }));
  await screen.findByText(/hasn’t joined yet/);
}

describe("sharing a project", () => {
  it("shares, invites, lets them join, and removes them", async () => {
    const view = await share();
    await invite();
    view.unmount();

    as(friend);
    const joined = vi.fn();
    const inbox = render(<Invitations projects={[]} onJoined={joined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Join" }));
    await waitFor(() => expect(joined).toHaveBeenCalledWith("p2"));
    expect(started()).toHaveLength(2);
    inbox.unmount();

    as(owner);
    const { coordinate } = shared!;
    render(
      <PeopleDialog
        project={project({ shared: { coordinate, waiting: false } })}
        onClose={() => {}}
      />,
    );
    await screen.findByText(/Member · laptop/);
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    const sure = await screen.findByRole("dialog", { name: /Remove/ });
    expect(within(sure).getByText(/can still read what was on the board until now/)).toBeTruthy();
    fireEvent.click(within(sure).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByText(/Member · laptop/)).toBeNull());

    as(friend);
    const board = await teamSdk.openTeam(shared!.coordinate, shared!.key);
    expect(board!.team!.hasCurrentKey).toBe(false);
  }, 20_000);

  it("carries on with the same board when the computer couldn't be connected", async () => {
    as(owner);
    failStart = true;
    render(<PeopleDialog project={project()} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Share project" }));
    await screen.findByRole("alert");
    failStart = false;
    fireEvent.click(screen.getByRole("button", { name: "Share project" }));
    await screen.findByText(/\(you\)/);
    const [first, second] = started().map(
      ([, params]) => (params as { coordinate: string }).coordinate,
    );
    expect(second).toBe(first);
  });

  it("asks for the account to be on the computer, and for the right one", async () => {
    as(owner);
    accounts = [];
    const view = render(<PeopleDialog project={project()} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Share project" }));
    await screen.findByText(/Add your account to the computer first/);
    view.unmount();

    const account = { pubkey: await friend.getPublicKey(), name: "Friend" };
    render(<PeopleDialog project={project({ account })} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Share project" }));
    await screen.findByText(/This project uses Friend/);
    expect(world.events).toEqual([]);
  });

  it("refuses a second invitation to the same person", async () => {
    await share();
    await invite();
    fireEvent.change(screen.getByLabelText("Invite by npub"), {
      target: { value: nip19.npubEncode(await friend.getPublicKey()) },
    });
    expect(screen.getByText(/already on this project/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Invite" })).toHaveProperty("disabled", true);
  });
});
