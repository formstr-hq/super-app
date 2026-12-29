import type { KanbanBoard, KanbanCard, KanbanComment } from "@formstr/kanban-team";
import { describe, expect, it } from "vitest";

import { readCards } from "./sharedBoard";

const board = {
  id: "board-1",
  pubkey: "p".repeat(64),
  title: "Karm",
  description: "",
  columns: [{ id: "review", name: "Review", order: 0 }],
  maintainers: [],
  members: [],
  noZap: true,
  createdAt: 0,
  isPrivate: true,
  legacy: false,
  rawTags: [],
} as unknown as KanbanBoard;

const drive = {
  id: "d1",
  name: "demo.mp4",
  size: 6,
  type: "video/mp4",
  folder: "/Karm/p/c",
  uploadedAt: 1,
  server: "https://blossom.example",
  servers: ["https://blossom.example"],
  encryptionKey: "b".repeat(64),
  encryptionAlgorithm: "aes-gcm",
  blobHash: "c".repeat(64),
  chunkSize: 65536,
  unencryptedFileHash: "d".repeat(64),
};

function card(mediaTags: string[]) {
  return {
    id: "card-1",
    pubkey: board.pubkey,
    authorPubkey: board.pubkey,
    rotated: false,
    eventId: "ev",
    boardCoordinate: "32301:pk:board-1",
    title: "Plan",
    description: "",
    status: "review",
    rank: 10,
    attachments: [],
    assignees: [],
    labels: [],
    links: [],
    binned: false,
    isPrivate: true,
    createdAt: 1,
    rawTags: [["karm-media", ...mediaTags]],
  } as unknown as KanbanCard;
}

const comment = {
  id: "comment-1",
  cardId: "card-1",
  authorPubkey: board.pubkey,
  pubkey: board.pubkey,
  rotated: false,
  content: "Video: .karm/demo.mp4",
  createdAt: 1,
  rawTags: [["karm-by", "agent", "Claude", "Asha", "2026-01-01T00:00:00Z"]],
} as unknown as KanbanComment;

describe("shared board recordings", () => {
  it("reads a comment's Drive copy and key from the card tags", () => {
    const cards = readCards(
      board,
      [
        card([
          "comment-1",
          "video",
          "video/mp4",
          "demo.mp4",
          ".karm/demo.mp4",
          "6",
          JSON.stringify(drive),
        ]),
      ],
      [comment],
    );
    expect(cards[0].comments[0].media).toEqual([
      {
        name: "demo.mp4",
        path: ".karm/demo.mp4",
        kind: "video",
        mime: "video/mp4",
        size: 6,
        drive,
      },
    ]);
  });

  it("ignores malformed or unsafe Drive references from another member", () => {
    const bad = [
      card(["comment-1", "video", "video/mp4", "demo.mp4", ".karm/demo.mp4", "6", "{oops"]),
      card([
        "comment-1",
        "video",
        "video/mp4",
        "demo.mp4",
        "6",
        JSON.stringify({ ...drive, encryptionKey: "no" }),
      ]),
    ];
    for (const c of bad) {
      const cards = readCards(board, [c], [comment]);
      expect(cards[0].comments[0].media).toBeUndefined();
    }
  });
});
