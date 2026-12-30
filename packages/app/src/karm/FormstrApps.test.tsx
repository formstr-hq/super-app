import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

import { useAuthStore } from "../stores";

import * as store from "./agentStore";
import { DownloadPage } from "./DownloadPage";
import * as list from "./formstrAppList";
import { FormstrApps } from "./FormstrApps";

const send = vi.spyOn(store, "karmRequest");
const used = vi.spyOn(list, "hasUsed");
const forms = () => screen.findByRole("checkbox", { name: "Agents can use Formstr Forms" });

beforeEach(() => {
  const on: Record<string, boolean> = { forms: true, calendar: true, pages: false };
  send.mockReset().mockImplementation((async (what: string, p: { app: string; on: boolean }) => {
    if (what === "apps/save") on[p.app] = p.on;
    return { apps: { ...on } };
  }) as never);
  used.mockReset().mockImplementation(async (app) => app === "forms");
  useAuthStore.setState({ pubkey: "me" });
  store.useAgentStore.setState({ status: "ready" });
});

it("shows them on, marks what the account has used, and turns one off", async () => {
  render(<FormstrApps />);
  expect(await forms()).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Agents can use Formstr Pages" })).not.toBeChecked();
  expect(await screen.findAllByText(/You use this/)).toHaveLength(1);
  fireEvent.click(await forms());
  expect(send).toHaveBeenCalledWith("apps/save", { app: "forms", on: false });
  await waitFor(async () => expect(await forms()).not.toBeChecked());
});

it("turns back when it couldn't be saved, and says why", async () => {
  render(<FormstrApps />);
  await forms();
  send.mockRejectedValueOnce(new Error("The disk is full"));
  fireEvent.click(await forms());
  expect(await screen.findByText(/The disk is full/)).toBeInTheDocument();
  expect(await forms()).toBeChecked();
});

it("asks to sign in without an account, and looks nothing up", async () => {
  useAuthStore.setState({ pubkey: null });
  render(<FormstrApps />);
  expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
  expect(used).not.toHaveBeenCalled();
});

it("shows something else when Karm on the computer is too old", async () => {
  send.mockReset().mockRejectedValue(new Error("Method not found"));
  render(<FormstrApps otherwise="Ready" />);
  await waitFor(() => expect(send).toHaveBeenCalled());
  expect(screen.getByText("Ready")).toBeInTheDocument();
});

it("still leads to the downloads when GitHub can't be asked", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  render(
    <MemoryRouter>
      <DownloadPage />
    </MemoryRouter>,
  );
  expect(await screen.findByText(/couldn’t be looked up/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "All versions on GitHub" })).toHaveAttribute(
    "href",
    "https://github.com/formstr-hq/super-app/releases",
  );
  vi.unstubAllGlobals();
});
