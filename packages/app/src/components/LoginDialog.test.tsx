import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  loginWithExtension: vi.fn(),
  createAccount: vi.fn(),
  importKey: vi.fn(),
  loginWithBunkerUri: vi.fn(),
  loginWithNostrConnect: vi.fn(),
  loginWithNip55Web: vi.fn(),
  listAndroidSignerApps: vi.fn(async () => [
    { name: "Amber", packageName: "com.greenart7c3.nostrsigner" },
  ]),
  loginWithAndroidSigner: vi.fn(async () => {}),
}));

vi.mock("../auth/appSigner", () => ({
  appSigner: { nip55WebSupport: () => ({ visible: false }) },
  isAndroidApp: true,
}));
vi.mock("../stores", () => ({ useAuthStore: () => state }));

import { LoginDialog } from "./LoginDialog";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("LoginDialog on Android", () => {
  it("lists installed signer apps and signs in through the picked one", async () => {
    render(<LoginDialog open onClose={vi.fn()} />);
    fireEvent.click(screen.getByText("Signer app"));
    expect(await screen.findByText("Amber")).toBeInTheDocument();
    expect(state.listAndroidSignerApps).toHaveBeenCalled();
    fireEvent.click(screen.getByText("Amber"));
    await waitFor(() =>
      expect(state.loginWithAndroidSigner).toHaveBeenCalledWith("com.greenart7c3.nostrsigner"),
    );
  });
});
