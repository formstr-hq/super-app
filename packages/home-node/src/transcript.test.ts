import { describe, expect, it } from "vitest";

import { Transcript } from "./transcript";

const say = (text: string, messageId?: string) => ({
  sessionUpdate: "agent_message_chunk",
  content: { type: "text", text },
  ...(messageId && { messageId }),
});

describe("Transcript", () => {
  it("joins the pieces of one message, and keeps messages apart", () => {
    const t = new Transcript();
    for (const u of [say("Hel", "a"), say("lo", "a"), say("Bye", "b")]) t.add(u);
    t.add({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "ok" } });
    t.add(say("Done", "b"));
    expect(t.updates.map((u) => u.content?.text)).toEqual(["Hello", "Bye", "ok", "Done"]);
  });

  it("doesn't change an update it was given", () => {
    const t = new Transcript();
    const first = say("a");
    t.add(first);
    t.add(say("b"));
    expect(first.content.text).toBe("a");
  });

  it("keeps a tool call as it is now, in its place", () => {
    const t = new Transcript();
    t.add({ sessionUpdate: "tool_call", toolCallId: "1", title: "ls", status: "in_progress" });
    t.add(say("Listing"));
    t.add({ sessionUpdate: "tool_call_update", toolCallId: "1", status: "completed" });
    expect(t.updates[0]).toEqual({
      sessionUpdate: "tool_call",
      toolCallId: "1",
      title: "ls",
      status: "completed",
    });
    expect(t.updates).toHaveLength(2);
    expect(t.call("1")).toEqual({ toolCallId: "1", title: "ls", status: "completed" });
    expect(t.call("2")).toBeUndefined();
  });

  it("keeps only the latest of what there is one of", () => {
    const t = new Transcript();
    t.add({ sessionUpdate: "plan", entries: [1] });
    t.add({ sessionUpdate: "plan", entries: [1, 2] });
    expect(t.updates).toEqual([{ sessionUpdate: "plan", entries: [1, 2] }]);
  });
});
