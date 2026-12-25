import type { RelayLinkStatus } from "@formstr/nostr-transport";
import { describe, expect, it } from "vitest";

import { diagnose, troubleLabel, troubleText } from "./trouble";

const status = (more: Partial<RelayLinkStatus> = {}): RelayLinkStatus => ({
  connected: false,
  listening: false,
  lastHeardAt: null,
  lastError: null,
  limitedUntil: null,
  clockProblem: null,
  ...more,
});
const up = status({ connected: true });
const refused = status({ connected: true, clockProblem: "invalid: created_at too far off" });
const relays = ["wss://a/", "wss://b"];

describe("what's wrong with the connection", () => {
  it.each([
    ["no network", { "wss://a": status(), "wss://b": status() }, false, "offline"],
    ["hotel Wi-Fi", { "wss://a": status(), "wss://b": status() }, true, "no-relay"],
    ["nothing tried yet", {}, true, "no-relay"],
    ["every relay refuses our time", { "wss://a": refused }, true, "clock"],
    // One relay is stricter than the other, which carried the message fine.
    ["only one refuses it", { "wss://a": refused, "wss://b": up }, true, "computer"],
    ["the computer is off", { "wss://a": up, "wss://b": status() }, true, "computer"],
    // The system can say there's no network while the home relay still works.
    ["a relay without a network", { "wss://a": up }, false, "computer"],
  ] as const)("%s", (_, relayStatus, network, trouble) => {
    expect(diagnose([...relays], relayStatus, network)).toBe(trouble);
  });

  it("says it in words", () => {
    expect(troubleText("computer", "studio-pc")).toMatch(
      /^studio-pc isn't answering\. It may be off or asleep, or this device was removed/,
    );
    expect(troubleLabel("computer", "your computer")).toBe("Your computer isn't answering");
    expect(troubleText("no-relay", "x")).toMatch(/Can't reach any relay\. Check this device's/);
    expect(troubleText("clock", "x")).toMatch(/clock is wrong/);
    expect(troubleLabel("offline", "x")).toBe("This device is offline");
  });
});
