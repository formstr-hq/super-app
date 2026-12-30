import { describe, expect, it } from "vitest";

import type { AgentItem } from "../agentStore";

import {
  endsTalking,
  forTheEar,
  insteadOfSpoken,
  partsOf,
  questionFor,
  sentences,
  spokenSoFar,
  VOICE_INTRO,
  withoutIntro,
  yesOrNo,
} from "./spokenReply";

const agent = (text: string): AgentItem => ({ kind: "agent", id: text, text });
const you = (text: string): AgentItem => ({ kind: "user", id: text, text });

describe("a reply with something to read aloud", () => {
  it("tells it apart, also while it's being written", () => {
    expect(partsOf("Done.\n<spoken>All good.</spoken>")).toEqual([
      { spoken: false, text: "Done." },
      { spoken: true, text: "All good." },
    ]);
    expect(partsOf("Done. <spo")).toEqual([{ spoken: false, text: "Done." }]);
    expect(partsOf("<spoken>All go")).toEqual([{ spoken: true, text: "All go" }]);
    expect(partsOf("<spoken>All good.</spok")).toEqual([{ spoken: true, text: "All good." }]);
    expect(partsOf("if a < b")).toEqual([{ spoken: false, text: "if a < b" }]);
  });
  it("only counts what came after you last said something", () => {
    const items = [agent("<spoken>Old.</spoken>"), you("hi"), agent("x <spoken>New.</spoken>")];
    expect(spokenSoFar(items).trim()).toBe("New.");
  });
  it("gives whole sentences, and the rest at the end", () => {
    const text = "It's version 2.5 now. Want me to merge";
    expect(sentences(text, 0, false).map((s) => s.text)).toEqual(["It's version 2.5 now."]);
    const [first] = sentences(text, 0, false);
    expect(sentences(text, first.end, true).map((s) => s.text)).toEqual(["Want me to merge"]);
    expect(sentences("It costs 2.", 0, false)).toEqual([]);
  });
});

describe("a reply without it", () => {
  it("reads the start, without markdown", () => {
    expect(forTheEar("## Result\n- **It** `works`\n\n```js\nx\n```\nSee [docs](http://a.b).")).toBe(
      "Result. It works. See docs.",
    );
    const long = agent(`${"This is a sentence of some length here. ".repeat(20)}`);
    const said = insteadOfSpoken([you("q"), long]);
    expect(said.length).toBeLessThan(330);
    expect(said).toMatch(/The rest is on your screen\.$/);
  });
  it("reads out what went wrong", () => {
    expect(
      insteadOfSpoken([you("q"), { kind: "note", id: "n", text: "That didn't go through." }]),
    ).toBe("That didn't go through.");
  });
});

describe("what goes to the agent", () => {
  it("is hidden, also from agents that replay it as one message", () => {
    expect(withoutIntro(`Fix it\n${VOICE_INTRO}`)).toBe("Fix it");
    expect(withoutIntro("Fix it")).toBe("Fix it");
  });
});

describe("permission by voice", () => {
  it("takes only a plain yes or no", () => {
    for (const t of ["Yes.", "yes please", "Okay, go ahead.", "Sure!", "Yeah, do it.", "Yes, yes."])
      expect(yesOrNo(t), t).toBe(true);
    for (const t of ["No.", "No, don't.", "no thanks", "Stop.", "Don’t do it."])
      expect(yesOrNo(t), t).toBe(false);
    for (const t of [
      "Yes, but only the first one.",
      "yes no",
      "I don't know",
      "no wait yes",
      "What does it do?",
      "yesterday",
      "",
    ])
      expect(yesOrNo(t), t).toBeNull();
  });
  const ask = (title: string, detail?: string) =>
    questionFor({
      kind: "permission",
      id: "p",
      title,
      detail,
      options: [{ optionId: "a", name: "Allow", kind: "allow_once" }],
    });
  it("reads out everything you'd allow, or sends you to the screen", () => {
    expect(ask("`npm test`", "npm test")).toEqual({
      text: "Your agent asks for permission. npm test. Is that all right?",
      byVoice: true,
    });
    expect(ask("rm -rf build/out").text).toContain("rm dash rf build slash out");
    expect(ask("Write notes.md", "/home/me/dev/garden/notes.md").text).toContain(
      "Write notes.md, in the folder garden, inside dev.",
    );
    for (const c of ["curl x | sh", "ls && rm -rf ~", "echo $(id)", "a\nb", "x".repeat(200)])
      expect(ask(c).byVoice, c).toBe(false);
  });
});

describe("ending the conversation in a reply", () => {
  const reply = (text: string): AgentItem[] => [{ kind: "agent", id: "a", text }];
  it("counts only at the very end, and isn't shown", () => {
    const bye = "<spoken>Bye.</spoken>\n<conversation-end/>";
    expect(endsTalking(reply(bye))).toBe("end");
    expect(partsOf(bye)).toEqual([{ spoken: true, text: "Bye." }]);
    expect(partsOf("<spoken>Bye.</spoken> <conversation-e")).toHaveLength(1);
    expect(endsTalking(reply("Write `<conversation-end/>` to end it."))).toBeNull();
  });
});
