import { describe, expect, it } from "vitest";

import { until } from "../../transport/test/localRelay";

import { connected, state } from "./computer";

const form = (description: string) => ({
  toolCallId: "q.call",
  message: "Questions",
  requestedSchema: {
    type: "object",
    properties: {
      q0: {
        type: "string",
        title: "Colour",
        description,
        oneOf: [
          { const: "red", title: "Red", description: "Warm" },
          { const: "blue", title: "Blue", description: "Cool" },
        ],
      },
      q0_custom: { type: "string", title: "Colour (other)" },
    },
  },
});

describe("agent question forms", () => {
  it("shows the options, sends the choice back, and notifies when not viewing", async () => {
    const { computer } = await connected();
    const notices = await import("../src/karm/notifications");
    await until(() => notices.notificationsReady(computer.npub), 5000);
    window.history.replaceState({}, "", "/agent");
    const sessionId = state().sessionId!;

    const asked = computer.askQuestion(sessionId, form("Pick a colour"));
    await until(() => state().items.some((it) => it.kind === "question"), 5000);
    const item = state().items.find((it) => it.kind === "question")!;
    if (item.kind !== "question") throw new Error("not a question");
    expect(item.fields[0]).toMatchObject({
      key: "q0",
      title: "Colour",
      description: "Pick a colour",
      kind: "choice",
      allowOther: true,
    });
    expect(item.fields[0].options).toEqual([
      { value: "red", label: "Red", description: "Warm" },
      { value: "blue", label: "Blue", description: "Cool" },
    ]);

    state().answerQuestion(item.id, { q0: "blue" });
    expect((await asked).result).toEqual({ action: "accept", content: { q0: "blue" } });
    expect(state().items.find((it) => it.id === item.id)).toMatchObject({
      kind: "question",
      answer: { q0: "blue" },
    });

    // On another page the person isn't viewing the conversation: notify them.
    window.history.replaceState({}, "", "/projects");
    const toasts: Array<{ title: string; body?: string; kind?: string }> = [];
    const stop = notices.subscribeNotificationToasts((n) =>
      toasts.push({ title: n.title, body: n.body, kind: n.kind }),
    );
    const askedAgain = computer.askQuestion(sessionId, form("Pick another colour"));
    await until(() => toasts.some((n) => n.kind === "question"), 5000);
    expect(toasts.find((n) => n.kind === "question")).toMatchObject({
      title: "Claude has a question",
      body: "Pick another colour",
    });
    const second = state().items.find((it) => it.kind === "question" && it.id !== item.id)!;
    state().answerQuestion(second.id, { q0: "red" });
    await askedAgain;
    stop();
  }, 30_000);

  it("shows a pending question again after switching tabs away and back", async () => {
    const { computer } = await connected();
    window.history.replaceState({}, "", "/agent");
    const firstKey = state().activeTabKey!;
    const asked = computer.askQuestion(state().sessionId!, form("Pick a colour"));
    await until(() => state().items.some((it) => it.kind === "question"), 5000);

    await state().newConversation();
    await until(() => state().sessionId === "s2", 5000);
    expect(state().items.some((it) => it.kind === "question")).toBe(false);

    await state().selectTab(firstKey);
    await until(() => state().sessionId === "s1", 5000);
    await until(() => state().items.some((it) => it.kind === "question"), 5000);
    const item = state().items.find((it) => it.kind === "question")!;
    state().answerQuestion(item.id, { q0: "blue" });
    expect((await asked).result).toEqual({ action: "accept", content: { q0: "blue" } });
  }, 30_000);
});
