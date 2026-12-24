import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const link = { lastError: null, limitedUntil: null, clockProblem: null };
const status = {
  node: { npub: "npub1x", name: "desk", cwd: "/home/me", localRelay: null, exposed: [] },
  devices: [],
  sessions: [],
  relayStatus: {
    "wss://a.example": { ...link, connected: true, listening: true, lastHeardAt: Date.now() },
    "wss://b.example": { ...link, connected: true, listening: false, lastHeardAt: null },
  },
};
vi.mock("./platform", () => ({ isDesktopApp: () => true, webPairLink: (l: string) => l }));
vi.mock("../ai/acp/transportIdentity", () => ({ getTransportNpub: () => "npub1me" }));
vi.mock("./desktopNode", () => ({
  adminApi: async () => status,
  adminApiRaw: async () => ({ ok: true }),
  connectToOwnNode: async () => status,
}));

import { DevicesPage } from "./DevicesPage";

it("says listening only for relays that delivered the computer's test message", async () => {
  render(<DevicesPage />);
  expect(await screen.findByText("Reachable away from home")).toBeTruthy();
  expect(screen.getByText("Listening on a.example.")).toBeTruthy();
  fireEvent.click(screen.getByText("Details"));
  expect(screen.getByText("Listening, checked just now")).toBeTruthy();
  expect(screen.getByText("Connected, checking that messages arrive…")).toBeTruthy();
});
