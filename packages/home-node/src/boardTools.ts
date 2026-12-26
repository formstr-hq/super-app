/**
 * What an agent can do on a project's board, offered as an MCP server on this
 * computer. A conversation gets a token of its own that opens one project's
 * board and nothing else (it isn't the admin token).
 *
 * Not offered: deleting cards, and moving one to Done. Accepting work is the
 * person's part.
 */
import { randomBytes } from "node:crypto";

import type { Account } from "./authors.js";
import type { Card } from "./boards.js";
import { cardText, othersNote, titleOf } from "./cardText.js";

export const MCP_NAME = "karm";
export const MCP_PATH = "/mcp";

/** The board of one project, as an agent in one conversation sees it. */
export interface AgentBoard {
  /** The account the agent works for, if the project has one. */
  account(): Account | undefined;
  cards(): Card[];
  card(id: unknown): Card;
  add(title: unknown, description: unknown): Card;
  update(id: unknown, change: { title?: unknown; description?: unknown }): Card;
  comment(id: unknown, text: unknown): Card;
  move(id: unknown, column: unknown): Card;
  link(id: unknown, target: unknown, title: unknown): Card;
}

const str = (description: string) => ({ type: "string", description });
const CARD_ID = str("The card's id, from list_cards");

interface Tool {
  name: string;
  description: string;
  properties: Record<string, unknown>;
  required?: string[];
  readOnly?: boolean;
  run(board: AgentBoard, args: Record<string, unknown>): string;
}

const line = (c: Card, me?: Account) => `- [${c.column}] ${titleOf(c, me)} (id: ${c.id})`;

function describe(c: Card, me?: Account): string {
  const { title, description, links, comments } = cardText(c, me);
  return [
    `${title}\nid: ${c.id}\ncolumn: ${c.column}`,
    description,
    links && `Links:\n${links}`,
    comments(() => true),
    othersNote(c, me),
  ]
    .filter(Boolean)
    .join("\n\n");
}

const TOOLS: Tool[] = [
  {
    name: "list_cards",
    description: "List the cards on this project's board, with their columns and ids.",
    properties: {},
    readOnly: true,
    run: (b) =>
      b
        .cards()
        .map((c) => line(c, b.account()))
        .join("\n") || "The board is empty.",
  },
  {
    name: "get_card",
    description: "Read one card: its description, links and comments.",
    properties: { card_id: CARD_ID },
    required: ["card_id"],
    readOnly: true,
    run: (b, a) => describe(b.card(a.card_id), b.account()),
  },
  {
    name: "add_card",
    description: "Add a card to To do. Use it for work that should be done later, not for notes.",
    properties: { title: str("Short title"), description: str("What needs doing (markdown)") },
    required: ["title"],
    run: (b, a) => `Added.\n${line(b.add(a.title, a.description), b.account())}`,
  },
  {
    name: "update_card",
    description: "Change a card's title or description.",
    properties: { card_id: CARD_ID, title: str("New title"), description: str("New description") },
    required: ["card_id"],
    run: (b, a) =>
      `Changed.\n${line(b.update(a.card_id, { title: a.title, description: a.description }), b.account())}`,
  },
  {
    name: "comment_on_card",
    description:
      "Write a comment on a card. Keep it to a line or two that says what happened; put longer findings in a doc and link it.",
    properties: { card_id: CARD_ID, text: str("The comment (markdown)") },
    required: ["card_id", "text"],
    run: (b, a) => {
      b.comment(a.card_id, a.text);
      return "Comment added.";
    },
  },
  {
    name: "move_card",
    description:
      "Move a card: doing when you start on it, review when you've finished and the person should look. Only the person moves cards to done.",
    properties: {
      card_id: CARD_ID,
      column: { type: "string", enum: ["todo", "doing", "review"] },
    },
    required: ["card_id", "column"],
    run: (b, a) => `Moved.\n${line(b.move(a.card_id, a.column), b.account())}`,
  },
  {
    name: "link_to_card",
    description:
      "Link a doc (a markdown file in the project's folder, by its path) or a web address to a card.",
    properties: {
      card_id: CARD_ID,
      target: str("Path of a markdown file in the project's folder, or an https:// address"),
      title: str("What to call the link"),
    },
    required: ["card_id", "target"],
    run: (b, a) => {
      b.link(a.card_id, a.target, a.title);
      return "Linked.";
    },
  },
];

const INSTRUCTIONS =
  "The board of the Karm project this conversation is about. Use it when work belongs to a card: " +
  "move the card to doing when you start, comment briefly on what happened, and move it to review " +
  "when you're finished. Don't add cards the person didn't ask for. In a git repository, put notes and " +
  "research in the project's .karm/ folder, which git ignores, unless they're meant to be committed.";

/** The names Claude Code gives these tools; Karm allows them without asking. */
const CLAUDE_NAMES = new Set(TOOLS.map((t) => `mcp__${MCP_NAME}__${t.name}`));

/**
 * Is this permission question about one of our own tools? The name alone
 * isn't enough: a shell command's title is the command itself, so the kind has
 * to be a plain tool too.
 */
export function isBoardTool(toolCall: { title?: string; kind?: string } | undefined): boolean {
  return (
    !!toolCall && CLAUDE_NAMES.has(toolCall.title ?? "") && (toolCall.kind ?? "other") === "other"
  );
}

export const TOOL_NAMES = TOOLS.map((t) => t.name);

interface McpMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

/** Answer one MCP message; null when there's nothing to say (a notification). */
export function answerMcp(board: AgentBoard, msg: McpMessage): object | null {
  if (msg.id === undefined || msg.id === null) return null;
  const reply = (body: object) => ({ jsonrpc: "2.0", id: msg.id, ...body });
  switch (msg.method) {
    case "initialize":
      return reply({
        result: {
          protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: MCP_NAME, version: "0.1.0" },
          instructions: INSTRUCTIONS,
        },
      });
    case "ping":
      return reply({ result: {} });
    case "tools/list":
      return reply({
        result: {
          tools: TOOLS.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: {
              type: "object",
              properties: t.properties,
              required: t.required ?? [],
            },
            annotations: { readOnlyHint: !!t.readOnly, destructiveHint: false },
          })),
        },
      });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === msg.params?.name);
      if (!tool) return reply({ error: { code: -32602, message: "No such tool" } });
      const say = (text: string, isError = false) =>
        reply({ result: { content: [{ type: "text", text }], isError } });
      try {
        return say(tool.run(board, (msg.params?.arguments as Record<string, unknown>) ?? {}));
      } catch (e) {
        return say((e as Error).message, true);
      }
    }
    default:
      return reply({ error: { code: -32601, message: "Method not found" } });
  }
}

export const newToken = () => randomBytes(32).toString("base64url");
