import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

import type * as Orgs from "./orgs";

vi.mock("./orgs", async (original) => {
  const orgs = await original<typeof Orgs>();
  return {
    ...orgs,
    useOrgs: () => ({ ...orgs.useOrgsStore(), ready: true }),
    newOrgKey: () => ({ secret: new Uint8Array(32), locked: "ncryptsec1thekey" }),
    // It opens what it made, before it's done.
    createOrg: vi.fn(async () => orgs.chooseOrg("made")),
  };
});
vi.mock("./SharedProjects", () => ({
  OldBoards: () => null,
  SharedProjects: () => null,
  SharedProjectsList: () => null,
  useSharedProjects: () => ({ boards: [] }),
}));
vi.mock("./Invitations", () => ({ Invitations: () => null }));

import { useAuthStore } from "../stores";

import { useAgentStore } from "./agentStore";
import { chooseOrg, createOrg, PERSONAL } from "./orgs";
import { ProjectsPage } from "./ProjectsPage";

beforeEach(() => {
  vi.mocked(createOrg).mockClear();
  chooseOrg(PERSONAL);
  useAuthStore.setState({ pubkey: "a".repeat(64), locked: false });
});

it.each<[string, [] | null]>([
  ["a computer connected", []],
  ["no computer", null],
])("has a new organization's key saved before it's made, with %s", async (_, projects) => {
  useAgentStore.setState({ projects, connect: async () => {} });
  render(
    <MemoryRouter>
      <ProjectsPage />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: /^Organization:/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: "New organization" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Acme" } });
  for (const field of ["Passphrase", "Password again"])
    fireEvent.change(screen.getByLabelText(field), { target: { value: "correct horse" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(screen.getByTestId("recovery-key").textContent).toMatch(/ncryptsec/));
  const make = screen.getByRole<HTMLButtonElement>("button", { name: "Create organization" });
  expect(make.disabled).toBe(true);
  expect(createOrg).not.toHaveBeenCalled();

  // Nothing is lost if it can't be made: the same key is still there to try with.
  vi.mocked(createOrg).mockRejectedValueOnce(new Error("No relay accepted the change"));
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(make);
  await screen.findByText(/No relay accepted/);
  expect(screen.getByTestId("recovery-key").textContent).toMatch(/ncryptsec/);
  fireEvent.click(make);
  await waitFor(() => expect(screen.queryByTestId("recovery-key")).toBeNull());
  expect(vi.mocked(createOrg).mock.calls.map((c) => c[0])).toEqual(["Acme", "Acme"]);
  expect(screen.getByRole("button", { name: "Organization: Organization" })).toBeTruthy();
});
