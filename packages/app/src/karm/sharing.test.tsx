import type * as KanbanTeam from "@formstr/kanban-team";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Event, Filter } from "nostr-tools";
import { nip19 } from "nostr-tools";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The real SDK over a relay in memory, and two people who take turns being signed in. */
const world = vi.hoisted(() => ({
  events: [] as Event[],
  signer: null as unknown,
  /** What relays do: answer, never answer, or refuse. */
  reads: "answer" as "answer" | "hang" | "refuse",
  writes: "accept" as "accept" | "refuse",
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
      if (world.writes === "refuse")
        throw new NotSentError(["relay.example: rate-limited: slow down"]);
      const old = world.events.find((x) => addressOf(x) === addressOf(e));
      if (old && old.created_at > e.created_at) return;
      world.events = [...world.events.filter((x) => x !== old), e];
    },
    querySync: async (_: string[], f: Filter) => {
      if (world.reads === "hang") await new Promise(() => {});
      if (world.reads === "refuse") throw new RelaysUnreachableError(["wss://relay.example"]);
      return world.events.filter(
        (e) =>
          (!f.kinds || f.kinds.includes(e.kind)) &&
          (!f.authors || f.authors.includes(e.pubkey)) &&
          (["d", "b", "p", "k"] as const).every((n) => {
            const wanted = f[`#${n}`];
            return !wanted || e.tags.some((t) => t[0] === n && wanted.includes(t[1]));
          }),
      );
    },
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
  useAuthStore: Object.assign(
    (pick: (s: object) => unknown = (s) => s) => pick({ pubkey: signedIn, locked: false }),
    { subscribe: () => () => {} },
  ),
}));
vi.mock("../lib/profileCache", () => ({
  useProfileName: () => "",
  useProfile: () => null,
  profileName: () => "",
}));

import { NotSentError, RelaysUnreachableError } from "@formstr/core";
import { LocalSigner } from "@formstr/kanban-team";

import { formatNpub } from "../lib/npub";

import * as agent from "./agentStore";
import { columnsOn } from "./columns";
import { Invitations } from "./Invitations";
import { PeopleDialog } from "./PeopleDialog";
import { ProjectPage } from "./ProjectPage";
import type { Project } from "./projects";
import { ProjectsPage } from "./ProjectsPage";
import { fetchShared, sharedWrites } from "./sharedBoard";
import { SharedProjectPage } from "./SharedProjectPage";
import {
  cachedSdk,
  changeColumns,
  leaveSharedBoard,
  mayChangeProjectColumns,
  mySharedProjects,
  teamRelays,
  teamSdk,
} from "./sharing";

let signedIn = "someone";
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
const pickRelay = vi.spyOn(teamRelays, "firstToAnswer");
let failStart = false;
let shared: { coordinate: string; key: string } | undefined;
let accounts: string[];
beforeEach(async () => {
  localStorage.clear();
  request.mockClear();
  pickRelay.mockReset().mockImplementation(async ([first]) => first);
  world.events = [];
  world.reads = "answer";
  world.writes = "accept";
  signedIn = "someone";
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
    const open = vi.fn();
    const inbox = render(<Invitations projects={[]} onOpen={open} />);
    fireEvent.click(await screen.findByRole("button", { name: "Join" }));
    const openIt = await screen.findByRole("button", { name: "Open" });
    // There may be more to accept: it only opens when asked.
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(openIt);
    expect(open).toHaveBeenCalledWith("p2");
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

  it("names Formstr's relay in a new board, or Primal's when that one doesn't answer", async () => {
    const opened = async () => {
      await share();
      return (await teamSdk.openTeam(shared!.coordinate, shared!.key))!.team!.relay;
    };
    expect(await opened()).toBe("wss://relay.formstr.app");
    cleanup();
    localStorage.clear();
    pickRelay.mockImplementation(async ([, second]) => second);
    expect(await opened()).toBe("wss://relay.primal.net");
  });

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

  it("saves the folder chosen for the joined project on the computer", async () => {
    const view = await share();
    await invite();
    view.unmount();

    as(friend);
    request.mockClear();
    render(<Invitations projects={[]} onOpen={() => {}} />);
    fireEvent.change(await screen.findByLabelText(/project folder/i), {
      target: { value: "~/work/karm" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    await screen.findByRole("button", { name: "Open" });
    expect(request).toHaveBeenCalledWith(
      "projects/save",
      expect.objectContaining({
        project: expect.objectContaining({ folder: "~/work/karm" }),
      }),
    );
  });
});

describe("leaving a shared project", () => {
  /** The friend writes something and leaves, as the Leave button does it. */
  async function leftByFriend() {
    const view = await share();
    await invite();
    view.unmount();
    const { coordinate, key } = shared!;
    const open = async () => (await teamSdk.openTeam(coordinate, key))!;
    as(friend);
    const card = await teamSdk.createCard(await open(), {
      title: "Friend's",
      description: "",
      status: "todo",
    });
    await teamSdk.createComment(await open(), card.id, { content: "Said by a friend" });
    await leaveSharedBoard(await open());
    as(owner);
    const [boardOwner] = coordinate.slice(6).split(":");
    expect(boardOwner).toBe(await owner.getPublicKey());
    return open;
  }
  const shows = async (board: Awaited<ReturnType<Awaited<ReturnType<typeof leftByFriend>>>>) =>
    (await fetchShared(board)).cards.map((c) => [
      c.title,
      c.author?.account?.pubkey,
      c.comments.map((x) => [x.text, x.account?.pubkey]),
    ]);

  it("keeps their work when an admin changes something, and changes the keys", async () => {
    const open = await leftByFriend();
    const them = await friend.getPublicKey();
    const work = [["Friend's", them, [["Said by a friend", them]]]];
    const before = await open();
    expect(before.participants).toEqual([]);
    expect(await shows(before)).toEqual(work);
    const columns = columnsOn(before);
    await changeColumns(before, [...columns, { id: "ideas", name: "Ideas" }], columns);
    const after = await open();
    expect(columnsOn(after).map((c) => c.name)).toContain("Ideas");
    expect(after.team!.needsKey).toBe(false);
    expect(await shows(after)).toEqual(work);
    as(friend);
    expect((await open()).team!.hasCurrentKey).toBe(false);
  });

  it("shuts them out once the owner looks at their projects, and not before their work is kept", async () => {
    const open = await leftByFriend();
    const work = await shows(await open());
    world.writes = "refuse";
    await mySharedProjects();
    await new Promise((r) => setTimeout(r, 200));
    world.writes = "accept";
    expect((await open()).team!.needsKey).toBe(true);
    await mySharedProjects();
    await waitFor(async () => expect((await open()).team!.needsKey).toBe(false));
    expect(await shows(await open())).toEqual(work);
  });
});

describe("several invitations", () => {
  /** Two projects the friend is invited to. */
  async function inviteToTwo() {
    for (let i = 0; i < 2; i++) {
      localStorage.clear();
      const view = await share();
      await invite();
      view.unmount();
    }
    as(friend);
    const all = await teamSdk.fetchInvitations();
    expect(all).toHaveLength(2);
    return all;
  }

  it("shows one that can be joined while another is still loading", async () => {
    const [slow] = await inviteToTwo();
    const nothingHere = vi.spyOn(cachedSdk, "fetchInvitations").mockResolvedValue([]);
    const really = teamSdk.openTeam.bind(teamSdk);
    const opening = vi
      .spyOn(teamSdk, "openTeam")
      .mockImplementation((coordinate, key) =>
        coordinate === slow.coordinate ? new Promise(() => {}) : really(coordinate, key),
      );
    try {
      render(<Invitations projects={[]} onOpen={() => {}} />);
      const button = await screen.findByRole("button", { name: "Join" });
      expect(button).toHaveProperty("disabled", false);
      expect(screen.getByText(/Looking for invitations/)).toBeTruthy();
      fireEvent.click(button);
      expect(await screen.findByRole("button", { name: "Open" })).toBeTruthy();
    } finally {
      opening.mockRestore();
      nothingHere.mockRestore();
    }
  });

  it("shows what this device already has before the relays answer", async () => {
    await inviteToTwo();
    const relays = vi
      .spyOn(teamSdk, "fetchInvitations")
      .mockImplementation(() => new Promise(() => {}));
    try {
      render(<Invitations projects={[]} onOpen={() => {}} />);
      await waitFor(() => expect(screen.getAllByRole("button", { name: "Join" })).toHaveLength(2));
    } finally {
      relays.mockRestore();
    }
  });

  it("joins both without looking again, and keeps both in the account's list", async () => {
    await inviteToTwo();
    const view = render(<Invitations projects={[]} onOpen={() => {}} />);
    await waitFor(() => expect(screen.queryByText(/Looking for invitations/)).toBeNull());
    const look = vi.spyOn(teamSdk, "fetchInvitations");
    try {
      for (const button of screen.getAllByRole("button", { name: "Join" })) fireEvent.click(button);
      // Joining adds a project, which mustn't start the list over.
      view.rerender(<Invitations projects={[project()]} onOpen={() => {}} />);
      await waitFor(() => expect(screen.getAllByRole("button", { name: "Open" })).toHaveLength(2));
      expect(look).not.toHaveBeenCalled();
    } finally {
      look.mockRestore();
    }
    const saved = (await teamSdk.fetchBoardLists()).flatMap((l) => l.boards);
    expect(new Set(saved.map((b) => b.coordinate)).size).toBe(2);
  });
});

describe("signed in on a device that isn't connected to a computer", () => {
  const visit = () => {
    // Another device: it has none of what sharing left in the store.
    agent.useAgentStore.setState({ projects: null, status: "unpaired" });
    render(
      <MemoryRouter initialEntries={["/projects"]}>
        <Routes>
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/shared/:id" element={<SharedProjectPage />} />
        </Routes>
      </MemoryRouter>,
    );
  };

  it("opens the whole board of a shared project", async () => {
    (await share()).unmount();
    const board = (await teamSdk.openTeam(shared!.coordinate, shared!.key))!;
    const friendKey = await friend.getPublicKey();
    const card = await teamSdk.createCard(board, {
      title: "Pick a date",
      description: "Before spring",
      status: "review",
      extraTags: [
        ["karm-link", "l1", "web", "https://example.com/plan", "The plan", friendKey, ""],
        ["karm-link", "l2", "web", "javascript:alert(1)", "Not a link", "", ""],
      ],
    });
    await teamSdk.createComment(board, card.id, {
      content: "Checked the hall",
      extraTags: [["karm-by", "agent", "Claude Code", "Asha", "2026-01-01T00:00:00.000Z"]],
    });
    const gone = await teamSdk.createCard(board, { title: "Dropped", status: "todo" });
    await teamSdk.binCard(board, gone);
    request.mockClear();

    visit();
    fireEvent.click(await screen.findByRole("button", { name: /^Karm/ }));
    fireEvent.click(await screen.findByText("Pick a date"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Before spring")).toBeTruthy();
    expect(within(dialog).getByRole("link", { name: "The plan" })).toBeTruthy();
    expect(within(dialog).queryByText("Not a link")).toBeNull();
    expect(within(dialog).getByText("Checked the hall")).toBeTruthy();
    expect(within(dialog).getByText(/Claude Code for/)).toBeTruthy();
    expect(screen.queryByText("Dropped")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /agent|review/i })).toBeNull();
    // Nothing was asked of a computer.
    expect(request).not.toHaveBeenCalled();
  });

  it("changes cards the way a computer does", async () => {
    (await share()).unmount();
    const me = await owner.getPublicKey();
    const team = (await teamSdk.openTeam(shared!.coordinate, shared!.key))!;
    const now = () => fetchShared(team);
    const changed = vi.fn();
    const writes = async () => sharedWrites(now, me, changed);

    await (await writes()).addCard("p", { title: " First ", column: "todo" });
    await (await writes()).addCard("p", { title: "Second", description: "Do it", column: "todo" });
    const [first, second] = (await now()).cards;
    expect([first.title, second.title]).toEqual(["First", "Second"]);
    expect(first.author?.agent).toBeUndefined();
    expect(first.author?.account?.pubkey).toBe(me);

    await (await writes()).move(second.id, "todo", 0);
    expect((await now()).cards.map((c) => c.title)).toEqual(["Second", "First"]);
    await (await writes()).move(second.id, "review");
    await (await writes()).updateCard("p", second.id, { title: "Renamed" });
    await (await writes()).commentOnCard("p", second.id, "Looks good");
    await (await writes()).linkToCard("p", second.id, "https://example.com/a", "A");
    await (await writes()).linkToCard("p", second.id, "https://example.com/b");
    const read = async () => (await now()).cards.find((c) => c.id === second.id)!;
    await (await writes()).unlinkFromCard("p", second.id, (await read()).links[0].id);
    const card = await read();
    expect(card).toMatchObject({ title: "Renamed", description: "Do it", column: "review" });
    expect(card.comments).toMatchObject([{ by: "person", text: "Looks good" }]);
    expect(card.links.map((l) => l.target)).toEqual(["https://example.com/b"]);
    await (await writes()).unlinkFromCard("p", second.id, card.links[0].id);
    expect((await read()).links).toEqual([]);

    await (await writes()).deleteCard("p", first.id);
    expect((await now()).cards.map((c) => c.title)).toEqual(["Renamed"]);

    changed.mockClear();
    const { addCard, linkToCard } = await writes();
    await expect(addCard("p", { title: "x".repeat(201) })).rejects.toThrow(/too long/);
    await expect(linkToCard("p", second.id, "javascript:alert(1)")).rejects.toThrow(/web address/);
    expect(changed).not.toHaveBeenCalled();
  });

  it("offers Columns on a connected computer only to who may change them", async () => {
    const real = request.getMockImplementation()!;
    request.mockImplementation((async (what: string, params: Record<string, unknown>) => {
      if (what === "board/get") return { cards: [], columns: [] };
      if (what === "share/info") return { admins: ["boss"], people: ["boss", "member"] };
      return real(what, params);
    }) as unknown as typeof agent.karmRequest);
    const open = (pubkey: string) => {
      const cards = { todo: 0, doing: 0, review: 0, done: 0 };
      const shared = { coordinate: "c", waiting: false };
      agent.useAgentStore.setState({
        status: "ready",
        connect: async () => {},
        projects: [project({ account: { pubkey }, shared, cards })],
      });
      return render(
        <MemoryRouter initialEntries={["/projects/p1?tab=board"]}>
          <Routes>
            <Route path="/projects/:id" element={<ProjectPage />} />
          </Routes>
        </MemoryRouter>,
      );
    };
    const page = open("member");
    await screen.findByText("Doing");
    await waitFor(() => expect(request).toHaveBeenCalledWith("share/info", { projectId: "p1" }));
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Columns" })).toBeNull();
    page.unmount();
    open("boss");
    expect(await screen.findByRole("button", { name: "Columns" })).toBeTruthy();
  });

  it("lets only the owner and admins change columns on a connected computer", async () => {
    (await share()).unmount();
    const me = await owner.getPublicKey();
    const on = (account: string) =>
      project({ account: { pubkey: account }, shared: { ...shared!, waiting: false } });
    expect(await mayChangeProjectColumns(on(me))).toBe(true);
    expect(await mayChangeProjectColumns(on(await friend.getPublicKey()))).toBe(false);
    request.mockResolvedValueOnce({ admins: ["x"] } as never);
    expect(await mayChangeProjectColumns(on(me))).toBe(false);
  });

  it("adds a column, and keeps one somebody else added meanwhile", async () => {
    (await share()).unmount();
    const open = async () => (await teamSdk.openTeam(shared!.coordinate, shared!.key))!;
    const names = async () => columnsOn(await open()).map((c) => c.name);
    expect(await names()).toEqual(["To do", "Doing", "Review", "Done"]);
    signedIn = await owner.getPublicKey();
    visit();
    fireEvent.click(await screen.findByRole("button", { name: /^Karm/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Columns" }));
    const before = columnsOn(await open());
    await changeColumns(await open(), [...before, { id: "w1", name: "Wontfix" }], before);
    fireEvent.click(screen.getByRole("button", { name: "Add column" }));
    fireEvent.change(screen.getByLabelText("Column name"), { target: { value: "Analysis" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByLabelText("Column name")).toBeNull());
    expect(await names()).toEqual(["To do", "Doing", "Review", "Analysis", "Done", "Wontfix"]);
    const again = [...before, { id: "a2", name: "analysis" }];
    await expect(changeColumns(await open(), again, before)).rejects.toThrow(/two columns called/);
    expect(await screen.findByText("Analysis")).toBeTruthy();

    as(friend);
    await expect(changeColumns(await open(), before, before)).rejects.toThrow(/owner or an admin/);
  });

  const openBoard = async () => {
    (await share()).unmount();
    const board = (await teamSdk.openTeam(shared!.coordinate, shared!.key))!;
    await teamSdk.createCard(board, { title: "Pick a date", status: "todo" });
    visit();
    fireEvent.click(await screen.findByRole("button", { name: /^Karm/ }));
    await screen.findByText("Pick a date");
  };
  const add = (title: string) => {
    fireEvent.click(screen.getAllByRole("button", { name: /^Add (a )?card/ })[0]);
    fireEvent.change(screen.getByLabelText(/What needs doing/), { target: { value: title } });
    fireEvent.click(screen.getByRole("button", { name: "Add card" }));
  };

  it("assigns a card to someone, who then sees it as theirs", async () => {
    const view = await share();
    await invite();
    view.unmount();
    const board = (await teamSdk.openTeam(shared!.coordinate, shared!.key))!;
    await teamSdk.createCard(board, { title: "Pick a date", status: "todo" });
    const [me, them] = [await owner.getPublicKey(), await friend.getPublicKey()];
    signedIn = me;
    visit();
    fireEvent.click(await screen.findByRole("button", { name: /^Karm/ }));
    fireEvent.click(await screen.findByText("Pick a date"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Not assigned to anyone")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Assign" }));
    // You come first.
    const people = await screen.findAllByRole("menuitemcheckbox");
    expect(people.map((p) => p.textContent)).toEqual([`${formatNpub(me)} (you)`, formatNpub(them)]);
    const assignees = async () =>
      (await fetchShared((await teamSdk.openTeam(shared!.coordinate, shared!.key))!)).cards[0]
        .assignees;
    fireEvent.click(people[1]);
    await waitFor(async () => expect(await assignees()).toEqual([them]));
    fireEvent.click(people[0]);
    await waitFor(async () => expect((await assignees())!.sort()).toEqual([me, them].sort()));
    fireEvent.click(people[1]);
    await waitFor(async () => expect(await assignees()).toEqual([me]));
    // On top of the board, outside it.
    expect(await screen.findByText("Assigned to you")).toBeTruthy();

    // Someone who left can be taken off, and not put on again.
    const now = await fetchShared((await teamSdk.openTeam(shared!.coordinate, shared!.key))!);
    await teamSdk.updateCard(now.board, now.raw[0], { assignees: [them] });
    const without = await teamSdk.changeTeam(now.board, { remove: [them] });
    const { assignCard } = sharedWrites(
      () => fetchShared(without),
      me,
      () => {},
    );
    await assignCard("p", now.raw[0].id, them, false);
    expect(await assignees()).toEqual([]);
    await expect(assignCard("p", now.raw[0].id, them, true)).rejects.toThrow(/isn't on this/);
  });

  it("checks for changes when asked", async () => {
    await openBoard();
    // Someone else's change, and no news of it.
    const board = (await teamSdk.openTeam(shared!.coordinate, shared!.key))!;
    await teamSdk.createCard(board, { title: "Book the hall", status: "todo" });
    expect(screen.queryByText("Book the hall")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Check for changes" }));
    expect(screen.getByText("Checking for changes…")).toBeTruthy();
    expect(await screen.findByText("Book the hall")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Checking for changes…")).toBeNull());

    // It says when it checked, also after saving something.
    const status = vi.spyOn(teamRelays, "status");
    const saved = { relays: [], sent: { accepted: ["a", "b"], asked: 3 } };
    status.mockReturnValue(saved);
    fireEvent.click(screen.getByRole("button", { name: "Check for changes" }));
    expect(await screen.findByText(/^Saved on 2 of 3 relays, checked \d/)).toBeTruthy();
    status.mockRestore();
  });

  it("closes the new card's dialog once it's saved, however slow reading is", async () => {
    await openBoard();
    // Everything but the write itself hangs, as with a relay that stopped answering.
    world.reads = "hang";
    add("Book the hall");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Book the hall")).toBeTruthy();
    expect(screen.getByText("Pick a date")).toBeTruthy();
  });

  it("keeps what you typed when nobody took it, and doesn't add it twice", async () => {
    await openBoard();
    world.writes = "refuse";
    add("Book the hall");
    expect((await screen.findByRole("alert")).textContent).toMatch(/^Not saved\. .*rate-limited/);
    expect(screen.getByLabelText(/What needs doing/)).toHaveProperty("value", "Book the hall");
    world.writes = "accept";
    fireEvent.click(screen.getByRole("button", { name: "Add card" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getAllByText("Book the hall")).toHaveLength(1);
  });

  it("says when relays can't be reached, rather than showing an empty board or none", async () => {
    (await share()).unmount();
    world.reads = "refuse";
    visit();
    expect((await screen.findByRole("alert")).textContent).toMatch(/Can't reach relay\.example/);
    expect(screen.queryByText(/No shared projects found/)).toBeNull();
    world.reads = "answer";
    fireEvent.click(screen.getByRole("button", { name: "Look again" }));
    expect(await screen.findByRole("button", { name: /^Karm/ })).toBeTruthy();
  });

  it("doesn't list projects someone was only invited to, and still offers to connect", async () => {
    const view = await share();
    await invite();
    view.unmount();
    as(friend);
    visit();
    expect(await screen.findByText(/No shared projects found/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect to my computer" })).toBeTruthy();
  });
});

describe("on a computer that doesn't have the shared projects yet", () => {
  const visit = () => {
    render(
      <MemoryRouter initialEntries={["/projects"]}>
        <Routes>
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/shared/:id" element={<SharedProjectPage />} />
        </Routes>
      </MemoryRouter>,
    );
  };

  it("lists the account's shared projects next to the computer's own", async () => {
    (await share()).unmount();
    as(owner);
    // A new computer: its home node has no projects of its own yet.
    agent.useAgentStore.setState({ projects: [], status: "ready" });
    visit();
    const sharedButton = await screen.findByRole("button", { name: /^Karm/ });
    expect(screen.queryByText("No projects yet")).toBeNull();
    fireEvent.click(sharedButton);
    expect(
      await screen.findByText(/Agents, docs and conversations are on your computer/),
    ).toBeTruthy();
  });

  it("shows a shared project this computer already has only as a local project", async () => {
    (await share()).unmount();
    as(owner);
    const local = project({
      id: "local-1",
      name: "Karm at home",
      shared: { coordinate: shared!.coordinate, waiting: false },
    });
    agent.useAgentStore.setState({ projects: [local], status: "ready" });
    const lists = vi.spyOn(teamSdk, "fetchBoardLists");
    visit();
    expect(screen.getByText("Karm at home")).toBeTruthy();
    await waitFor(() => expect(lists).toHaveBeenCalled());
    expect(screen.queryByRole("heading", { name: "Shared projects" })).toBeNull();
    expect(screen.queryByText("Karm")).toBeNull();
    lists.mockRestore();
  });
});

describe("what each relay has of a shared board", () => {
  const [good, slow, gone] = ["wss://good.example", "wss://slow.example", "wss://gone.example"];
  const page = async (more: Partial<NonNullable<Project["shared"]>> = {}) => {
    (await share()).unmount();
    const { coordinate } = shared!;
    const mine = project({
      cards: { todo: 0, doing: 0, review: 0, done: 0 },
      shared: { coordinate, waiting: false, ...more },
    });
    agent.useAgentStore.setState({ projects: [mine], status: "ready" });
    render(
      <MemoryRouter initialEntries={["/projects/p1"]}>
        <Routes>
          <Route path="/projects/:id" element={<ProjectPage />} />
        </Routes>
      </MemoryRouter>,
    );
  };
  const lines = () =>
    within(screen.getByRole("list", { name: "Relays" }))
      .getAllByRole("listitem")
      .map((li) => li.textContent);

  it("is shown per relay, and what's missing can be sent", async () => {
    let have = 1;
    const compare = vi.spyOn(teamRelays, "compare").mockImplementation(async () => {
      const events = world.events.slice(0, 3);
      return {
        events,
        relays: [
          { url: good, missing: [] },
          { url: slow, missing: events.slice(have) },
          { url: gone, problem: "didn't answer" },
        ],
      };
    });
    const resend = vi.spyOn(teamRelays, "resend").mockImplementation(async () => {
      have = 2;
      return new Map([[slow, "rejected: created_at is more than 3600 seconds in the past"]]);
    });
    await page();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    await screen.findByText(/^1 of 3 relays have everything: 3 items/);
    expect(lines()).toEqual([
      "good.example: has everything",
      "slow.example: has 1 of 3",
      "gone.example: not checked: doesn’t answer",
    ]);
    // Only this board's events, and only from people on it.
    const [filters] = compare.mock.calls[0];
    expect(filters[1]).toMatchObject({ kinds: [32302, 32304] });
    expect(filters[1].authors).toContain(await owner.getPublicKey());
    expect(filters.every((f) => f["#b"]?.length || f["#d"]?.length)).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Send what’s missing" }));
    await screen.findByText(/slow\.example: has 2 of 3, only takes changes from the last hour/);
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    expect(request).toHaveBeenCalledWith("share/refresh", { projectId: "p1" });
    await screen.findByRole("button", { name: "Check again" });
    compare.mockRestore();
    resend.mockRestore();
  });

  it("asks the computer to check the relays, then gets its board again", async () => {
    agent.useAgentStore.setState({ connect: async () => {} });
    await page();
    await waitFor(() => expect(request).toHaveBeenCalledWith("board/get", { projectId: "p1" }));
    request.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Check for changes" }));
    await screen.findByText(/up to date, checked /);
    await waitFor(() =>
      expect(request.mock.calls.map(([what]) => what)).toEqual(["share/refresh", "board/get"]),
    );

    request.mockRejectedValueOnce(new Error("Lost the connection."));
    fireEvent.click(screen.getByRole("button", { name: "Check for changes" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Lost the connection.");
  });

  it("asks for a folder once, and only on the overview", async () => {
    await page();
    const tab = (name: string) => fireEvent.click(screen.getByRole("tab", { name }));
    tab("Board");
    tab("Overview");
    expect(screen.getAllByText("Choose this project's folder")).toHaveLength(1);
    tab("Board");
    expect(screen.queryByText("Choose this project's folder")).toBeNull();
  });

  it("counts what's being sent, on the page and where it was shared", async () => {
    const progress = { done: 12, total: 110 };
    await page({ waiting: true, progress });
    expect(screen.getByText(/shared board: 12 of 110/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "People" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/12 of 110.*invite people already/)).toBeTruthy();
    await within(dialog).findByText(/\(you\)/);
  });
});
