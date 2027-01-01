/** How fast, and how quietly, the app gets its connection back. */
import { describe, expect, it } from "vitest";

import { until } from "../../transport/test/localRelay";

import { connected, look, ready, relay, said, state } from "./computer";

describe("reconnecting", () => {
  it("shows a rejected startup once and waits for an explicit retry", async () => {
    const { computer } = await connected();
    state().disconnect();
    computer.startupError = "Invalid permissions.defaultMode: unknown.";
    await state().connect();
    expect(state().problem).toContain(computer.startupError);
    expect(state().trouble).toBeNull();
    look(false);
    look(true);
    await new Promise((r) => setTimeout(r, 1500));
    expect(computer.starts).toBe(2);
    expect(state().status).toBe("offline");
    computer.startupError = undefined;
    state().retryNow();
    await ready();
    expect(state().problem).toBeNull();
  });

  it("a short gap keeps the session: nothing is reloaded, nothing lost", async () => {
    const { computer } = await connected();
    computer.busy = true;
    state().send("long job");
    await until(() => said()[0]?.unsent === undefined);
    await relay.stop();
    state().send("and this");
    await new Promise((r) => setTimeout(r, 1500));
    await relay.start();
    // The computer takes it while still working on the first; it runs next.
    await until(() => !said()[1].unsent, 8000);
    computer.finishTurn("s1");
    await until(() => computer.prompts.length === 2, 8000);
    expect(computer.loads).toEqual([]);
    expect(said()).toEqual([{ text: "long job" }, { text: "and this" }]);
    expect(state().trouble).toBeNull();
  });

  it("the computer restarts: the same conversation is back in seconds", async () => {
    const { computer } = await connected();
    state().send("before");
    await until(() => computer.prompts.length === 1);
    await until(() => state().status === "ready");
    const at = Date.now();
    computer.crash();
    computer.start();
    await until(() => computer.loads.length === 1, 5000);
    await ready();
    expect(Date.now() - at).toBeLessThan(4000);
    expect(state().sessionId).toBe("s1");
    expect(said()).toEqual([{ text: "before" }]);
  });

  it("opening Karm on a dead connection reconnects at once", async () => {
    const { computer, phone } = await connected();
    look(false);
    // Android stopped the sockets, and the computer moved on.
    computer.crash();
    relay.silent = true;
    await new Promise((r) => setTimeout(r, 100));
    computer.phone = ""; // the phone can't have heard the announcement
    computer.start();
    look(true);
    expect(phone.runtime.reachable([relay.url])).toBe(false);
    relay.silent = false;
    await until(() => computer.loads.length === 1, 10_000);
    await ready();
  });

  it("doesn't try in the background, and does the moment it's opened", async () => {
    const { computer } = await connected();
    look(false);
    computer.crash();
    computer.start(); // tells the phone, whose session ends
    await until(() => state().status === "offline", 5000);
    await new Promise((r) => setTimeout(r, 1500));
    expect(state().status).toBe("offline");
    expect(computer.loads).toEqual([]);
    look(true);
    await until(() => computer.loads.length === 1, 3000);
    await ready();
  });
});
