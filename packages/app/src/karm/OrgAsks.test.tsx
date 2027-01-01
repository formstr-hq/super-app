import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const answerAsk = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("./orgSync", () => ({ answerAsk, syncOrgProject: vi.fn() }));
vi.mock("./orgs", () => ({ orgBoards: vi.fn(), useOrgs: vi.fn() }));
vi.mock("./agentStore", () => ({
  useAgentStore: (pick: (s: object) => unknown) =>
    pick({
      status: "off",
      projects: [{ id: "p1", shared: { org: "o", coordinate: "32301:owner:board1" } }],
    }),
}));
vi.mock("../stores", () => ({ useAuthStore: () => "me" }));

import { AskPanel, CardAsks } from "./AskPanel";
import { useOrgAsks, type Ask, type BotAsk } from "./askStore";
import { OrgAsks } from "./OrgAsks";

const ask = (kind: string): Ask => ({
  projectId: "p1",
  project: "Website",
  org: "Acme",
  says: "Claude wants to comment on “Budget”",
  details: [{ label: "Comment", text: "Line one\nLine two <b>not bold</b>" }],
  request: { id: "r", cardId: "c", kind, draft: { extraTags: [] } } as Ask["request"],
});
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
afterEach(() => {
  cleanup();
  answerAsk.mockReset();
});

describe("asking about what an agent wants to send", () => {
  it("says who, what, where and under whose name, with the whole text", () => {
    render(<AskPanel ask={ask("comment")} more={2} />);
    const panel = screen.getByRole("region", { name: "An agent needs your OK" }).textContent;
    for (const text of ["Claude wants to comment", "Website, in Acme", "under your name", "2 more"])
      expect(panel).toContain(text);
    expect(panel).toContain("Line one\nLine two <b>not bold</b>");
  });

  it("gives each answer", async () => {
    const it = ask("comment");
    render(<AskPanel ask={it} more={0} />);
    for (const [name, answer] of [
      ["Allow for this card", "card"],
      ["Allow once", "once"],
      ["Deny", "deny"],
    ]) {
      press(name);
      await waitFor(() => expect(answerAsk).toHaveBeenLastCalledWith(it, answer));
      await waitFor(() =>
        expect(screen.getByRole("button", { name }).hasAttribute("disabled")).toBe(false),
      );
    }
  });

  it("only offers once for adding or deleting a card", () => {
    for (const kind of ["create", "delete"]) {
      render(<AskPanel ask={ask(kind)} more={0} />);
      expect(screen.queryByRole("button", { name: "Allow for this card" })).toBeNull();
      cleanup();
    }
  });

  it("says why it couldn't be sent", async () => {
    answerAsk.mockRejectedValueOnce(new Error("User rejected"));
    render(<AskPanel ask={ask("comment")} more={0} />);
    press("Allow once");
    expect(await screen.findByText(/User rejected/)).toBeTruthy();
  });

  it("is asked on the card while that's open, and over the page otherwise", () => {
    useOrgAsks.setState({ asks: [ask("comment")] });
    const page = (open: boolean) => (
      <>
        <OrgAsks />
        <div data-testid="card">{open && <CardAsks projectId="p1" cardId="c" />}</div>
      </>
    );
    const { rerender } = render(page(false));
    const only = () => screen.getByRole("region", { name: "An agent needs your OK" });
    expect(screen.getByTestId("card").contains(only())).toBe(false);
    rerender(page(true));
    expect(screen.getByTestId("card").contains(only())).toBe(true);
    rerender(page(false));
    expect(screen.getByTestId("card").contains(only())).toBe(false);
  });
  it("shows a request to the bot on its own project's card, whichever page that's on", () => {
    const bot = { id: "b", projectId: "p1", cardId: "c", account: "me", from: { pubkey: "a" } };
    useOrgAsks.setState({ asks: [], botAsks: [{ ...bot, text: "Go", at: 1 } as BotAsk] });
    for (const [project, shown] of [
      ["p1", true],
      ["board1", true],
      ["p2", false],
    ] as const) {
      render(<CardAsks projectId={project} cardId="c" />);
      expect(!!screen.queryByRole("region", { name: "Your bot got a request" })).toBe(shown);
      cleanup();
    }
    useOrgAsks.setState({ botAsks: [] });
  });
});
