import { describe, expect, it } from "vitest";

import { interrupts } from "./interruption";

const saying = "I fixed the login problem, and all the tests pass now. The settings page is next.";

describe("interrupting by voice", () => {
  it.each([
    "Hmm.",
    "Hmmmmm.",
    "Mm-hmm.",
    "Yes.",
    "Yeah, yeah.",
    "Oh, okay, I see.",
    "Right, got it.",
    "That's great, thank you.",
    "Wow, nice!",
    "",
    // Karm itself, through the loudspeaker, not quite heard right.
    "I fix the login problem and all the tests pass now.",
    "All the test pass. Now the settings page",
    "I fix the log log log log",
    "Yes, okay. Test pass now the settings paid the settings paid",
  ])("goes on after: %s", (heard) => expect(interrupts(heard, saying)).toBe(false));

  it.each([
    "Wait.",
    "Okay, stop.",
    "No wait, that's wrong.",
    "Hey partner",
    "Which login did you change?",
    "Can you do the documentation first?",
    "Yes, but what about Android?",
    "The tests pass now. Hey partner, what about Android?",
  ])("stops for: %s", (heard) => expect(interrupts(heard, saying)).toBe(true));
});
