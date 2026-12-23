import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  isLoggedIn: false,
  pubkey: null as string | null,
  locked: false,
  openAuthModal: vi.fn(),
}));

vi.mock("../stores", () => ({
  useAuthStore: (sel?: (s: typeof auth) => unknown) => (sel ? sel(auth) : auth),
}));
vi.mock("../components/AccountMenu", () => ({
  AccountMenu: () => <div data-testid="account-menu" />,
}));

import { KarmAccount } from "./KarmAccount";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("KarmAccount", () => {
  it("offers Sign in when signed out and opens the login dialog", () => {
    auth.isLoggedIn = false;
    auth.pubkey = null;
    auth.locked = false;
    render(<KarmAccount />);
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));
    expect(auth.openAuthModal).toHaveBeenCalledWith("login");
  });

  it("shows the account menu and a Locked state when signed in but locked", () => {
    auth.isLoggedIn = true;
    auth.pubkey = "pk";
    auth.locked = true;
    render(<KarmAccount />);
    expect(screen.getByTestId("account-menu")).toBeInTheDocument();
    expect(screen.getByText("Locked")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sign in/i })).not.toBeInTheDocument();
  });
});
