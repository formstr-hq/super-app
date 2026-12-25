import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ method: "local", logout: vi.fn(), openAuthModal: vi.fn() }));
vi.mock("../stores", () => ({ useAuthStore: () => auth }));

import { SignOutDialog } from "./SignOutDialog";

beforeEach(() => vi.clearAllMocks());

describe("SignOutDialog", () => {
  it("warns that the recovery key is needed, and offers it, before signing out", () => {
    auth.method = "local";
    render(<SignOutDialog onClose={vi.fn()} />);
    expect(screen.getByText(/need your recovery key/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("See recovery key"));
    expect(auth.openAuthModal).toHaveBeenCalledWith("recovery");
    expect(auth.logout).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(auth.logout).toHaveBeenCalled();
  });

  it("doesn't mention a recovery key when the key lives in a signer", () => {
    auth.method = "nip07";
    render(<SignOutDialog onClose={vi.fn()} />);
    expect(screen.queryByText(/recovery key/i)).not.toBeInTheDocument();
  });
});
