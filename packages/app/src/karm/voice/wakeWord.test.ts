import { describe, expect, it } from "vitest";

import { commandIn, goesOn, saidBeforePause, saidToKarm } from "./wakeWord";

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

  // Also as the real model wrote them.
  it.each([
    [
      'Can you open the settings page and then "Carm Pause"?',
      "Can you open the settings page and then",
    ],
    ['I want you to look at the "Karm Paws".', "I want you to look at the"],
    ["Fix the login and Hakearm pause.", "Fix the login and"],
    ["Look at the tests and caram hold on.", "Look at the tests and"],
    ["Fix the login, Karm, pause. Yes, mum?", "Fix the login"],
    ["A corn paws", ""],
    ["Car and pause", ""],
  ])("%s", (text, before) => expect(saidBeforePause(text)).toBe(before));
  it.each([
    "Give Karm a pause button.",
    "Add a Karm pause button.",
    "Pause the video.",
    "Hold on.",
  ])("not a pause: %s", (text) => expect(saidBeforePause(text)).toBeNull());
  it("hears when to go on", () => {
    expect(goesOn("Car go on.")).toBe(true);
    expect(goesOn("Please go on.")).toBe(false);
  });

  it("knows the words for pausing and ending, on their own only", () => {
    expect(commandIn("Stop listening, please.")).toBe("pause");
    expect(commandIn("Pause.")).toBe("hold");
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
