import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  allowCard,
  describeRequest,
  agentStarted,
  endAllowance,
  endFinished,
  forgetAllowances,
  isAllowed,
  readRequest,
  withOwnName,
} from "./orgRequests";

const BEN = "b".repeat(64);
const comment = (extra = {}, by = "agent") => ({
  id: "r1",
  cardId: "c1",
  kind: "comment",
  comment: {
    id: "m1",
    content: "Fixed the total.",
    extraTags: [["karm-by", by, "Claude", "Ben", new Date().toISOString()]],
    ...extra,
  },
});
const change = (kind: string, draft: object) => ({ id: "r2", cardId: "c1", kind, draft });
const words = { columnName: (id: string) => id.toUpperCase(), personName: () => "Ben", me: BEN };

describe("what the computer may ask an app to sign", () => {
  it("is a comment or a change to a card, shown whole", () => {
    const r = readRequest(comment());
    expect(describeRequest(r, { ...words, card: { title: "Budget", assignees: [] } })).toEqual({
      says: "Claude wants to comment on “Budget”",
      details: [{ label: "Comment", text: "Fixed the total." }],
    });
    const made = readRequest(
      change("create", {
        title: "Plan",
        description: "All of it",
        status: "doing",
        rank: 10,
        assignees: [BEN],
        extraTags: [
          ["karm-link", "l1", "web", "https://formstr.app", "Site", BEN, "Ben"],
          ["karm-author", "Claude"],
          ["karm-title-by", "Claude"],
          ["karm-text-by", "Claude"],
        ],
      }),
    );
    expect(describeRequest(made, words)).toEqual({
      says: "Claude wants to add the card “Plan”",
      details: [
        { label: "Title", text: "Plan" },
        { label: "Description", text: "All of it" },
        { label: "Column", text: "DOING" },
        { label: "Assigned to", text: "Ben" },
        { label: "Links", text: "Site: https://formstr.app" },
      ],
    });
  });

  it("is never anything else", () => {
    for (const wrong of [
      null,
      {},
      change("role", { title: "x" }),
      change("constructor", {}),
      change("content", { title: "x", pubkey: BEN }),
      change("content", { title: "x", status: "done" }),
      change("status", { title: "x" }),
      change("status", { assignees: ["ben"] }),
      change("status", { rank: "1" }),
      change("content", { title: "x", extraTags: [["p", BEN]] }),
      change("status", { extraTags: [["karm-link", "l", "web", "https://a.b"]] }),
      change("content", { title: " " }),
      change("content", { description: "x".repeat(20_001) }),
      change("content", { title: "abc\u202Etxt" }),
      comment({ content: "" }),
      comment({ content: "Pay \u2066me" }),
      comment({ extraTags: [] }),
      // More than is shown.
      comment({ extraTags: [["karm-by", "agent", "Claude", "Ben", "", "hidden"]] }),
      comment({ extraTags: [1, 2].map(() => ["karm-by", "agent", "Claude", "Ben", ""]) }),
      change("content", { extraTags: [["karm-media", "m", "video", "video/mp4", "a.mp4"]] }),
    ])
      expect(() => readRequest(wrong), JSON.stringify(wrong)).toThrow("doesn't sign");
  });

  it("says so when it would read as the person's own words, or names somebody else", () => {
    const shown = (raw: unknown) => describeRequest(readRequest(raw), words);
    expect(shown(comment({}, "person")).says).toBe("Add this to “a card” as your own comment?");
    expect(shown(comment({}, "karm")).says).toMatch(/^Karm wants/);
    expect(
      shown(change("content", { title: "New", extraTags: [["karm-title-by", ""]] })).details,
    ).toEqual([{ label: "Title, as your own words", text: "New" }]);
    const other = "c".repeat(64);
    const link = ["karm-link", "l1", "web", "https://a.b", "", other, "Boss"];
    expect(shown(change("content", { extraTags: [link] })).details[0].text).toBe(
      "https://a.b, added by Ben (“Boss”)",
    );
    const old = [["karm-by", "agent", "Claude", "Ben", "2020-01-01T00:00:00.000Z"]];
    expect(shown(comment({ extraTags: old })).details[1].label).toBe("Dated");
  });

  it("keeps only what opens a recording, and shows where it was", () => {
    const drive = {
      name: "a.mp4",
      hash: BEN,
      encryptionKey: BEN,
      server: "https://b.c",
      uploadedAt: 1,
    };
    const tag = (d: object) => [
      "karm-media",
      "m",
      "video",
      "video/mp4",
      "a.mp4",
      "out/a.mp4",
      "5",
      JSON.stringify(d),
    ];
    const r = readRequest(change("content", { extraTags: [tag({ ...drive, secret: "x" })] }));
    expect(JSON.stringify(r)).not.toContain("secret");
    expect(describeRequest(r, words).details).toEqual([
      { label: "Recordings", text: "a.mp4 (out/a.mp4)" },
    ]);
  });

  it("is signed with the name this app knows", () => {
    expect(
      withOwnName(
        [
          ["karm-name", "Boss"],
          ["karm-by", "agent", "Claude", "Boss", "now"],
        ],
        "Ben",
      ),
    ).toEqual([
      ["karm-name", "Ben"],
      ["karm-by", "agent", "Claude", "Ben", "now"],
    ]);
  });
});

describe("allowing it", () => {
  beforeEach(forgetAllowances);
  const r = readRequest(comment());
  const status = readRequest(change("status", { status: "doing", rank: 1 }));
  const added = readRequest(change("create", { title: "New" }));
  const deleted = readRequest(change("delete", {}));

  it("isn't so until the person says it", () => {
    for (const any of [r, status, added, deleted]) expect(isAllowed("p", any)).toBe(false);
  });

  it("covers only where a card stands once it's given to an agent", () => {
    allowCard("p", "c1", "status");
    expect([status, r, added, deleted].map((x) => isAllowed("p", x))).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  it("for a card doesn't cover others, adding or deleting, and ends", () => {
    allowCard("p", "c1", "card");
    // Giving it again doesn't take that back.
    allowCard("p", "c1", "status");
    expect([status, r, added, deleted].map((x) => isAllowed("p", x))).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(isAllowed("other", r)).toBe(false);
    expect(isAllowed("p", { ...r, cardId: "c2" })).toBe(false);
    endAllowance("p", "c1");
    expect(isAllowed("p", r)).toBe(false);
  });

  it("never covers the person's own words", () => {
    allowCard("p", "c1", "card");
    expect(isAllowed("p", readRequest(comment({}, "person")))).toBe(false);
    expect(isAllowed("p", readRequest(change("content", { title: "Mine" })))).toBe(false);
  });

  it("lasts while an agent starts and works, and ends with its work", () => {
    allowCard("p", "c1", "status", true);
    endFinished("p", () => "over");
    expect(isAllowed("p", status)).toBe(true);
    agentStarted("p", "c1");
    allowCard("p", "c1", "card");
    endFinished("p", () => "working");
    endFinished("other", () => "over");
    expect(isAllowed("p", r)).toBe(true);
    endFinished("p", () => "over");
    expect(isAllowed("p", r)).toBe(false);
  });

  it("lasts a while for an agent in a conversation of its own", () => {
    allowCard("p", "c1", "card");
    endFinished("p", () => "none");
    expect(isAllowed("p", r)).toBe(true);
    vi.useFakeTimers({ now: Date.now() + 31 * 60_000 });
    expect(isAllowed("p", r)).toBe(false);
    vi.useRealTimers();
  });
});
