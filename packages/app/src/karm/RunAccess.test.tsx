import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { nip19 } from "nostr-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { adminApiRaw, names } = vi.hoisted(() => ({
  adminApiRaw: vi.fn(),
  names: { current: "Asha" },
}));
vi.mock("./desktopNode", () => ({ adminApiRaw }));
vi.mock("../lib/profileCache", () => ({
  useProfileName: (pk: string | null) => (pk ? names.current : ""),
  profileName: () => "",
}));

import { RunAccess } from "./RunAccess";

const pubkey = "a".repeat(64);
const npub = nip19.npubEncode(pubkey);
const allowed = { npub, pubkey, name: "Asha", addedAt: new Date().toISOString() };
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

beforeEach(() => {
  names.current = "Asha";
  adminApiRaw.mockReset().mockResolvedValue({ ok: true, people: [], runs: [] });
});

describe("people who can run agents here", () => {
  it("is nobody by default, and takes the warning and their name to change", async () => {
    render(<RunAccess />);
    expect(await screen.findByText(/^Nobody\./)).toBeTruthy();
    fireEvent.click(button("Allow someone"));
    fireEvent.change(screen.getByLabelText("Their npub"), { target: { value: npub } });
    expect(screen.getByText("Asha will be able to run anything on this computer.")).toBeTruthy();
    expect(screen.getByText(/passwords and keys saved here/)).toBeTruthy();
    expect(screen.getByText(/could influence what it does here/)).toBeTruthy();
    const yes = button("Let them run agents here");
    expect(yes.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Type Asha to confirm"), { target: { value: "Ash" } });
    expect(yes.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Type Asha to confirm"), { target: { value: "asha" } });
    fireEvent.click(yes);
    await waitFor(() =>
      expect(adminApiRaw).toHaveBeenCalledWith("/api/run-access/allow", { npub, name: "Asha" }),
    );
  });

  it("asks for the end of the key of someone without a name", async () => {
    names.current = "";
    render(<RunAccess />);
    fireEvent.click(await screen.findByRole("button", { name: "Allow someone" }));
    fireEvent.change(screen.getByLabelText("Their npub"), { target: { value: npub } });
    expect(screen.getByLabelText(`Type ${npub.slice(-6)} to confirm`)).toBeTruthy();
  });

  it("removes someone, and shows what was run", async () => {
    const run = {
      ...{ id: "r", by: { pubkey, name: "Asha" }, project: "Karm", card: "Fix it" },
      ...{ agent: "Claude", model: "Opus 5.6", startedAt: new Date().toISOString() },
    };
    adminApiRaw.mockResolvedValue({ ok: true, people: [allowed], runs: [run] });
    render(<RunAccess />);
    fireEvent.click(await screen.findByRole("button", { name: "What they ran (1)" }));
    expect(screen.getByText(/Asha with Claude \(Opus 5.6\).*Working now/)).toBeTruthy();
    fireEvent.click(button("Remove and stop their work"));
    await waitFor(() =>
      expect(adminApiRaw).toHaveBeenCalledWith("/api/run-access/remove", { npub }),
    );
  });

  it("isn't shown by a home node that doesn't have it", async () => {
    adminApiRaw.mockResolvedValue({ error: "not found" });
    const { container } = render(<RunAccess />);
    await waitFor(() => expect(adminApiRaw).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});
