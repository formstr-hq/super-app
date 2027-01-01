import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const karmRequest = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("./agentStore", () => ({
  karmRequest,
  useAgentStore: (pick: (s: object) => unknown) => pick({ status: "ready", projects: [] }),
}));

import type { BotAsk } from "./askStore";
import { BotAskPanel } from "./BotAskPanel";
import { TagBot } from "./TagBot";

const [ME, ASHA] = ["a", "b"].map((c) => c.repeat(64));
const ask: BotAsk = {
  id: "r1",
  projectId: "p1",
  project: "Website",
  cardId: "c1",
  card: "Budget",
  from: { pubkey: ASHA, name: "Asha" },
  text: "Line one\nLine two <b>not bold</b>",
  at: Math.floor(Date.now() / 1000),
  account: ME,
};
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
afterEach(() => {
  cleanup();
  karmRequest.mockClear();
});

describe("a request to this account's bot", () => {
  it("says who wants what on which card, with the whole text", () => {
    render(<BotAskPanel ask={ask} more={1} />);
    const panel = screen.getByRole("region", { name: "Your bot got a request" }).textContent;
    for (const text of ["Asha asks your bot", "“Budget” in Website", ask.text, "1 more"])
      expect(panel).toContain(text);
  });

  it("gives each answer as the account it's for", async () => {
    render(<BotAskPanel ask={ask} more={0} />);
    for (const [name, answer] of [
      ["Allow once", "once"],
      ["Allow for this card", "card"],
      ["Deny", "deny"],
    ]) {
      press(name);
      await waitFor(() =>
        expect(karmRequest).toHaveBeenLastCalledWith("bot/answer", {
          id: "r1",
          answer,
          account: ME,
        }),
      );
      await waitFor(() =>
        expect(screen.getByRole("button", { name }).hasAttribute("disabled")).toBe(false),
      );
    }
  });

  it("never offers a whole card to another bot, or for old words of your own", () => {
    for (const other of [{ botOf: ASHA }, { late: true }]) {
      render(<BotAskPanel ask={{ ...ask, ...other }} more={0} />);
      expect(screen.queryByRole("button", { name: "Allow for this card" })).toBeNull();
      cleanup();
    }
  });
});

it("says whose bot each is, and that somebody else's asks its person first", () => {
  const bots = [
    { pubkey: "c".repeat(64), person: ME, name: "laptop" },
    { pubkey: "d".repeat(64), person: ASHA, name: "desktop" },
  ];
  const onChoose = vi.fn();
  const { rerender } = render(<TagBot bots={bots} me={ME} onChoose={onChoose} />);
  press("Ask a bot");
  expect(screen.getByRole("menuitem", { name: "Your bot · laptop" })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: /’s bot · desktop$/ }));
  expect(onChoose).toHaveBeenCalledWith(bots[1]);
  rerender(<TagBot bots={bots} chosen={bots[1]} me={ME} onChoose={onChoose} />);
  expect(screen.getByText(/is asked first/)).toBeTruthy();
  rerender(<TagBot bots={bots} chosen={bots[0]} me={ME} onChoose={onChoose} />);
  expect(screen.getByText(/starts by itself/)).toBeTruthy();
});
