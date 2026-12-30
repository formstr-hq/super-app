import { describe, expect, it } from "vitest";

import { commandIn, goesOn, saidBeforePause, saidToKarm } from "./wakeWord";

describe("Hey partner", () => {
  // As the real model wrote them.
  it.each([
    ["Hey partner, open the settings page.", "open the settings page."],
    ["Hey partner yes", "yes"],
    ["Pay partner yes", "yes"],
    ["K partner open the settings page", "open the settings page"],
    ["Howdy, partner. Run the tests.", "Run the tests."],
    ["See you later, hey partner, run it again.", "run it again."],
    ["See you later. Partner, run it again.", "run it again."],
    ["Hey partner.", ""],
    ["Partner", ""],
    ["Hey partner hey partner hey partner hey par", ""],
    ["Hey partner, tell them hey partner works.", "tell them hey partner works."],
  ])("%s", (text, rest) => expect(saidToKarm(text)).toBe(rest));

  it.each([
    "And many people have to go.",
    "I need a partner for this.",
    "We pay partners every month.",
    "Partner programs are expensive.",
    "Hey, come here.",
    "My partner, she said no.",
    "",
  ])("not to Karm: %s", (text) => expect(saidToKarm(text)).toBeNull());

  it.each([
    ["Look at the tests and then partner pause.", "Look at the tests and then"],
    ["Fix the login and, hey partner, hold on.", "Fix the login and"],
    ["Fix the login, partner, pause. Yes, mum?", "Fix the login"],
  ])("%s", (text, before) => expect(saidBeforePause(text)).toBe(before));
  it.each(["Give the partner a pause button.", "Add a partner pause button.", "Pause the video."])(
    "not a pause: %s",
    (text) => expect(saidBeforePause(text)).toBeNull(),
  );
  it("hears when to go on", () => {
    expect(goesOn("Partners go on.")).toBe(true);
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
