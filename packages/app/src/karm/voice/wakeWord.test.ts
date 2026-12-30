import { describe, expect, it } from "vitest";

import { commandIn, goesOn, saidBeforePause, saidToKarm } from "./wakeWord";

describe("Hey Jarvis", () => {
  // As the real model wrote them.
  it.each([
    ["Hey Jarvis, open the settings page.", "open the settings page."],
    ["Hey Jarvis go on", "go on"],
    // From a real voice.
    ["hey job is for something", "for something"],
    ["Hey jobs, run the tests.", "run the tests."],
    ["Hey job is", ""],
    ["Jarvis open the settings page", "open the settings page"],
    ["See you later, hey Jarvis, run it again.", "run it again."],
    ["See you later. Jarvis, run it again.", "run it again."],
    ["Hey Jarvis.", ""],
    ["Jarvis", ""],
    ["Hey Jarvis hey Jarvis hey Jarvis hey Jar", ""],
    ["Hey Jarvis, tell them hey Jarvis works.", "tell them hey Jarvis works."],
  ])("%s", (text, rest) => expect(saidToKarm(text)).toBe(rest));

  it.each([
    "And many people have to go.",
    "I told Jarvis to do it.",
    "Hey Travis, how are you?",
    "The job is done.",
    "Job is finished, let's go.",
    "Hey, come here.",
    "Jarvis's work is good.",
    "",
  ])("not to Karm: %s", (text) => expect(saidToKarm(text)).toBeNull());

  it.each([
    ["Look at the tests and then Jarvis pause.", "Look at the tests and then"],
    ["Fix the login and, hey Jarvis, hold on.", "Fix the login and"],
    ["Fix the login, Jarvis, pause. Yes, mum?", "Fix the login"],
  ])("%s", (text, before) => expect(saidBeforePause(text)).toBe(before));
  it.each(["Give Jarvis a pause button.", "Add a Jarvis pause button.", "Pause the video."])(
    "not a pause: %s",
    (text) => expect(saidBeforePause(text)).toBeNull(),
  );
  it("hears when to go on", () => {
    expect(goesOn("Jarvis go on.")).toBe(true);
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
