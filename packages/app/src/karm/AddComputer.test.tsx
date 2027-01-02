import type { Org } from "@formstr/concord";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  inOrg: { value: false as boolean | undefined },
  projects: {
    value: [] as { shared?: { org?: string; bot?: boolean }; account?: { pubkey: string } }[],
  },
  add: vi.fn(async () => {}),
}));

vi.mock("./orgs", () => ({
  letComputerIn: mocks.add,
  useComputerInOrg: () => mocks.inOrg.value,
  useOrgsStore: (pick: (s: object) => unknown) => pick({ version: 1, account: "me" }),
}));
vi.mock("./agentStore", () => ({
  useAgentStore: (pick: (s: object) => unknown) =>
    pick({ status: "ready", projects: mocks.projects.value }),
}));
vi.mock("./homeNodeLink", () => ({ savedHomeNode: () => ({ name: "laptop" }) }));
vi.mock("./projectParts", () => ({
  message: (e: unknown) => String(e),
  Problem: () => null,
}));

import { AddComputer } from "./AddComputer";

const org = {
  id: "o1",
  name: "Acme",
  ready: true,
  removedBots: () => [],
} as unknown as Org;

beforeEach(() => {
  mocks.inOrg.value = false;
  mocks.projects.value = [];
  mocks.add.mockClear();
});

describe("adding the computer in use to an organization", () => {
  it("says it's already there instead of asking to add it again", () => {
    mocks.inOrg.value = true;
    render(<AddComputer org={org} boxed />);
    expect(screen.getByText("laptop is already in Acme as your bot.")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Add your computer to this organization" }),
    ).toBeNull();
  });

  it("keeps an action for local projects the bot hasn't taken over yet", async () => {
    mocks.inOrg.value = true;
    mocks.projects.value = [
      { account: { pubkey: "me" }, shared: { org: "o1", bot: false } },
      { account: { pubkey: "me" }, shared: { org: "o1", bot: true } },
    ];
    render(<AddComputer org={org} boxed />);
    const button = screen.getByRole("button", { name: "Add your bot to that project" });
    fireEvent.click(button);
    await waitFor(() => expect(mocks.add).toHaveBeenCalledWith(org));
  });

  it("doesn't offer that action once every local project uses the bot", () => {
    mocks.inOrg.value = true;
    mocks.projects.value = [{ account: { pubkey: "me" }, shared: { org: "o1", bot: true } }];
    render(<AddComputer org={org} boxed />);
    expect(screen.getByText("laptop is already in Acme as your bot.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Add your bot/ })).toBeNull();
  });

  it("offers to add it when the computer in use isn't in yet", async () => {
    render(<AddComputer org={org} boxed />);
    const button = screen.getByRole("button", { name: "Add your computer to this organization" });
    fireEvent.click(button);
    await waitFor(() => expect(mocks.add).toHaveBeenCalledWith(org));
  });

  it("waits for the computer's answer before offering the button", () => {
    mocks.inOrg.value = undefined;
    render(<AddComputer org={org} boxed />);
    expect(
      screen.queryByRole("button", { name: "Add your computer to this organization" }),
    ).toBeNull();
  });
});
