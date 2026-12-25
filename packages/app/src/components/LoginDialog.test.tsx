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

const methods = vi.hoisted(() => ({
  extension: false,
  signerApps: true,
  signerAppsWeb: { visible: false },
}));
vi.mock("../auth/signInMethods", () => ({
  NOSTRCONNECT_RELAYS: ["wss://a.example", "wss://b.example"],
  useSignInMethods: () => methods,
}));
vi.mock("../stores", () => ({
  useAuthStore: (sel?: (s: typeof state) => unknown) => (sel ? sel(state) : state),
}));

import { LoginDialog } from "./LoginDialog";

const amber = { name: "Amber", packageName: "com.greenart7c3.nostrsigner" };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  state.listAndroidSignerApps.mockResolvedValue([amber]);
});

describe("ways to sign in", () => {
  it("offers installed signer apps on the first screen", async () => {
    render(<LoginDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByText("Sign in with Amber"));
    await waitFor(() =>
      expect(state.loginWithAndroidSigner).toHaveBeenCalledWith("com.greenart7c3.nostrsigner"),
    );
  });

  it("says what to install when the phone has no signer app", async () => {
    state.listAndroidSignerApps.mockResolvedValue([]);
    render(<LoginDialog open onClose={vi.fn()} />);
    fireEvent.click(screen.getByText("I already use Nostr"));
    fireEvent.click(await screen.findByText("Signer app"));
    expect(await screen.findByText(/Install Amber/)).toBeInTheDocument();
  });

  it("shows the browser extension only where one can work", () => {
    const { unmount } = render(<LoginDialog open onClose={vi.fn()} />);
    fireEvent.click(screen.getByText("I already use Nostr"));
    expect(screen.queryByText("Browser extension")).not.toBeInTheDocument();
    unmount();

    methods.extension = true;
    methods.signerApps = false;
    render(<LoginDialog open onClose={vi.fn()} />);
    fireEvent.click(screen.getByText("I already use Nostr"));
    expect(screen.getByText("Browser extension")).toBeInTheDocument();
    expect(screen.queryByText("Signer app")).not.toBeInTheDocument();
    methods.extension = false;
    methods.signerApps = true;
  });

  it("pairs a remote signer over every default relay", async () => {
    render(<LoginDialog open onClose={vi.fn()} />);
    fireEvent.click(screen.getByText("I already use Nostr"));
    fireEvent.click(screen.getByText("Remote signer (QR)"));
    fireEvent.click(screen.getByText("Generate pairing QR"));
    await waitFor(() =>
      expect(state.loginWithNostrConnect).toHaveBeenCalledWith(
        expect.objectContaining({ relays: ["wss://a.example", "wss://b.example"] }),
      ),
    );
  });
});

describe("creating an account", () => {
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  /** Up to the screen with the recovery key; returns the key. */
  const toKey = (): string => {
    fireEvent.click(screen.getByText("Create an account"));
    type("Your name (optional)", "Asha");
    type("Password", "long password");
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    type("Password again", "long password");
    press("Continue");
    return screen.getByTestId("recovery-key").textContent!;
  };

  it("makes the account only after they show they saved the recovery key", async () => {
    const onClose = vi.fn();
    render(<LoginDialog open onClose={onClose} />);
    const key = toKey();
    press("I’ve saved it");
    expect(screen.queryByText(key)).not.toBeInTheDocument();

    type("Last 6 characters", "wrong1");
    press("Create account");
    expect(await screen.findByText(/doesn’t match/)).toBeInTheDocument();
    expect(state.createAccount).not.toHaveBeenCalled();

    press("Show the key again");
    expect(screen.getByTestId("recovery-key")).toHaveTextContent(key);
    press("I’ve saved it");
    type("Last 6 characters", key.slice(-6));
    press("Create account");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(state.createAccount).toHaveBeenCalledWith(key, "long password", "Asha");
  });

  it("doesn't close on Escape while the key is on screen", () => {
    const onClose = vi.fn();
    render(<LoginDialog open onClose={onClose} />);
    toKey();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("uses no Nostr words until asked", () => {
    render(<LoginDialog open onClose={vi.fn()} />);
    expect(screen.getByRole("dialog").textContent).not.toMatch(/nsec|npub|NIP|bunker|passphrase/i);
  });
});

describe("signing in with a recovery key", () => {
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const signIn = () => screen.getByRole("button", { name: "Sign in" });

  it("asks for a new password twice", async () => {
    render(<LoginDialog open onClose={vi.fn()} />);
    fireEvent.click(screen.getByText("Use my recovery key"));
    type("Recovery key", "nsec1abc");
    type("New password for this device", "long password");
    type("Password again", "long passwort");
    expect(screen.getByText(/don’t match/)).toBeInTheDocument();
    expect(signIn()).toBeDisabled();
    type("Password again", "long password");
    fireEvent.click(signIn());
    await waitFor(() => expect(state.importKey).toHaveBeenCalledWith("nsec1abc", "long password"));
  });

  it("asks once for the password an older key was saved with", () => {
    render(<LoginDialog open onClose={vi.fn()} />);
    fireEvent.click(screen.getByText("Use my recovery key"));
    type("Recovery key", "ncryptsec1abc");
    type("The password it was saved with", "old");
    expect(screen.queryByLabelText("Password again")).not.toBeInTheDocument();
    expect(signIn()).toBeEnabled();
  });
});
