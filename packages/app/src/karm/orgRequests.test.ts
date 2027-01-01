import { beforeEach, describe, expect, it } from "vitest";

import {
  allowCard,
  describeRequest,
  endAllowance,
  forgetAllowances,
  isAllowed,
  readRequest,
} from "./orgRequests";

const BEN = "b".repeat(64);
const comment = (extra = {}, by = "agent") => ({
  id: "r1",
  cardId: "c1",
  kind: "comment",
  comment: {
    id: "m1",
    content: "Fixed the total.",
    extraTags: [["karm-by", by, "Claude", "Ben", "2027-01-01T00:00:00.000Z"]],
    ...extra,
  },
});
const change = (kind: string, draft: object) => ({ id: "r2", cardId: "c1", kind, draft });
const words = { columnName: (id: string) => id.toUpperCase(), personName: () => "Ben" };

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
    ])
      expect(() => readRequest(wrong), JSON.stringify(wrong)).toThrow("doesn't sign");
  });

  it("can't pass for the person's own words", () => {
    expect(() => readRequest(comment({}, "person"))).toThrow("doesn't sign");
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
});
