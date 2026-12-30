import { describe, expect, it } from "vitest";

import { commandIn, saidToKarm } from "./wakeWord";

describe("Hey Karm", () => {
  // As the real model wrote them.
  it.each([
    ["Hey karm open the pull request", "open the pull request"],
    ["Hey, calm, open the pull request.", "open the pull request."],
    ["K-calm open the pull request", "open the pull request"],
    ["Ok, calm, stop listening.", "stop listening."],
    ["I will call you later, hey Karm, run the tests again.", "run the tests again."],
    ["Hey karma, what is still missing?", "what is still missing?"],
    ["Hey karm", ""],
    ["Hey karm hey karm hey karm hey karm hey k", ""],
    ["Hey carb hey carb hey carb hey carb hey car", ""],
    ["Hey Karm, tell them I said hey Karm works.", "tell them I said hey Karm works."],
  ])("%s", (text, rest) => expect(saidToKarm(text)).toBe(rest));

  it.each([
    "And many people have to go.",
    "Karm is working on it.",
    "Okay, calm down.",
    "Hey, come here.",
    "Hey Carmen, how are you?",
    "They karmed it.",
    "",
  ])("not to Karm: %s", (text) => expect(saidToKarm(text)).toBeNull());

  it("knows the words for pausing and ending, on their own only", () => {
    expect(commandIn("Stop listening, please.")).toBe("pause");
    expect(commandIn("Pause.")).toBe("pause");
    expect(commandIn("Goodbye!")).toBe("end");
    expect(commandIn("Exit the conversation.")).toBe("end");
    expect(commandIn("Pause the video when it opens.")).toBeNull();
    expect(commandIn("Close companion mode, please.")).toBe("end");
    expect(commandIn("Stop.")).toBe("stop");
    expect(commandIn("How's it going?")).toBe("status");
    expect(commandIn("What did you say?")).toBe("repeat");
    expect(commandIn("Stop the server when the tests are done.")).toBeNull();
  });
});
