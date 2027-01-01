/** Messages sent around a lost connection arrive, once. */
import { describe, expect, it } from "vitest";

import { until } from "../../transport/test/localRelay";

import { connected, openApp, outbox, ready, relay, said, state } from "./computer";

describe("sending", () => {
  it("while offline: waits, survives the app being closed, and is sent once", async () => {
    const { computer, phone } = await connected();
    state().send("first");
    await until(() => said().length === 1 && !said()[0].unsent);
    phone.close();
    await relay.stop();

    const again = await openApp();
    void state().connect();
    state().send("typed on the train");
    expect(said()).toEqual([{ text: "typed on the train", unsent: "waiting" }]);
    again.close();

    await openApp();
    void state().connect();
    expect(said()).toEqual([{ text: "typed on the train", unsent: "waiting" }]);
    await relay.start();
    await until(() => computer.prompts.length === 2, 8000);
    await ready();
    expect(computer.prompts).toEqual(["first", "typed on the train"]);
    // In the same conversation, once, after what was there.
    expect(said()).toEqual([{ text: "first" }, { text: "typed on the train" }]);
    expect(outbox.unsentFor(computer.npub)).toEqual([]);
  });

  it("while the agent is working: waits its turn and is delivered, not failed", async () => {
    const { computer } = await connected();
    computer.busy = true;
    state().send("first");
    await until(() => computer.prompts.length === 1);
    state().send("while it works");
    await until(() => said().some((m) => m.text === "while it works"));
    await until(() => !state().items.some((it) => it.kind === "note"));
    // The agent is still busy with the first message, so the second waits.
    expect(computer.prompts).toEqual(["first"]);

    computer.finishTurn("s1");
    await until(() => computer.prompts.length === 2);
    computer.finishTurn("s1");
    await until(() => !state().live.some((l) => l.busy) && state().status === "ready");
    await until(() => said().every((m) => !m.unsent));
    expect(computer.prompts).toEqual(["first", "while it works"]);
    expect(said()).toEqual([{ text: "first" }, { text: "while it works" }]);
    expect(state().items.some((it) => it.kind === "note")).toBe(false);
  });

  it("Send now interrupts the agent and sends a queued message next", async () => {
    const { computer } = await connected();
    computer.busy = true;
    state().send("first");
    await until(() => computer.prompts.length === 1);
    state().send("urgent");
    await until(() => said().some((m) => m.text === "urgent"));
    const urgent = state().items.find((it) => it.kind === "user" && it.text === "urgent")!;
    await until(() =>
      state().live.some((l) => l.sessionId === "s1" && l.queued?.includes(urgent.id)),
    );
    expect(computer.prompts).toEqual(["first"]);

    await state().sendNow(urgent.id);
    await until(() => computer.cancels.length === 1);
    await until(() => computer.prompts.length === 2);
    expect(computer.prompts).toEqual(["first", "urgent"]);
    computer.busy = false;
    computer.finishTurn("s1");
    await until(() => !state().live.some((l) => l.busy) && state().status === "ready");
    await until(() => said().every((m) => !m.unsent));
    expect(state().items.some((it) => it.kind === "note")).toBe(false);
  });

  it("just before the computer goes down: arrives once, shown once", async () => {
    const { computer } = await connected();
    computer.mute = true;
    state().send("do it");
    await until(() => computer.prompts.length === 1);
    expect(said()[0].unsent).toBe("sending");
    computer.crash();
    computer.mute = false;
    computer.start();
    await until(() => computer.loads.length === 1, 8000);
    await ready();
    await new Promise((r) => setTimeout(r, 200));
    expect(computer.prompts).toEqual(["do it"]);
    expect(said()).toEqual([{ text: "do it" }]);
    expect(outbox.unsentFor(computer.npub)).toEqual([]);
  });

  it("when it never left: sent by itself after reconnecting", async () => {
    const { computer } = await connected();
    computer.crash();
    state().send("anyone?");
    await new Promise((r) => setTimeout(r, 200));
    computer.start();
    await until(() => computer.prompts.length === 1, 8000);
    await until(() => !said()[0].unsent);
    expect(computer.prompts).toEqual(["anyone?"]);
    expect(said()).toEqual([{ text: "anyone?" }]);
  });

  it("asks first if it's old, or its conversation is gone", async () => {
    const { computer, phone } = await connected();
    phone.close();
    const base = { node: computer.npub, at: Date.now() };
    localStorage.setItem(
      "karm:unsent",
      JSON.stringify([
        { ...base, id: "a", text: "old", sessionId: "s1", at: Date.now() - 11 * 60_000 },
        { ...base, id: "b", text: "changed my mind", sessionId: "s1", ask: true },
      ]),
    );
    const again = await openApp();
    void state().connect();
    await ready();
    expect(said().map((m) => m.unsent)).toEqual(["ask", "ask"]);
    expect(computer.prompts).toEqual([]);
    state().sendWaiting("a", true);
    state().sendWaiting("b", false);
    await until(() => computer.prompts.length === 1);
    await until(() => !said()[0].unsent);
    expect(said()).toEqual([{ text: "old" }]);
    expect(outbox.unsentFor(computer.npub)).toEqual([]);
    again.close();

    // Deleted meanwhile: never sent to another conversation by itself.
    localStorage.setItem(
      "karm:unsent",
      JSON.stringify([{ ...base, id: "c", text: "for s1", sessionId: "s1" }]),
    );
    computer.transcripts.delete("s1");
    computer.transcripts.set("other", []);
    await openApp();
    void state().connect();
    await ready();
    expect(said()).toEqual([{ text: "for s1", unsent: "ask" }]);
    expect(computer.prompts).toEqual([]);
  });

  it("to an older computer that can't recognise repeats: offers to send again", async () => {
    const { computer } = await connected();
    computer.crash();
    computer.old = true;
    computer.start();
    await until(() => computer.loads.length === 1, 8000);
    await ready();
    computer.crash();
    state().send("hello?");
    await new Promise((r) => setTimeout(r, 200));
    computer.start();
    await until(() => state().items.some((it) => it.kind === "note" && !!it.retry), 8000);
    expect(computer.prompts).toEqual([]);
    expect(said()).toEqual([]);
  });
});
