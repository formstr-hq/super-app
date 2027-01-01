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
import { assignedTo, cardText, othersNote, titleOf } from "./cardText.js";
import { columnLabel, COLUMNS, type Column } from "./columns.js";
import { DRIVE_INSTRUCTIONS, DRIVE_TOOLS } from "./driveTools.js";
import type { AskedCall } from "./taskAccess.js";

export const MCP_NAME = "karm";
export const MCP_PATH = "/mcp";

/** The board of one project, as an agent in one conversation sees it. */
export interface AgentBoard {
  /** The account the agent works for, if the project has one. */
  account(): Account | undefined;
  /**
   * On an organization's project, where the person allows each change: what they
   * said no to since this was last asked. Undefined on other boards.
   */
  news?(): string[] | undefined;
  cards(): Card[];
  columns(): Column[];
  card(id: unknown): Card;
  /** Assign a card that's nobody's to the person the agent works for. */
  take(id: unknown): Promise<Card>;
  add(title: unknown, description: unknown): Card;
  update(id: unknown, change: { title?: unknown; description?: unknown }): Card;
  comment(id: unknown, text: unknown): Card;
  move(id: unknown, column: unknown): Card;
  link(id: unknown, target: unknown, title: unknown): Card;
}

/** What the Karm tools expose to one conversation. */
export interface AgentTools {
  /** Only for conversations started about a project or added to one. The tools say so to others. */
  board?: AgentBoard;
  /** Send the person a notification on their devices; says how many got it now. */
  notify(input: { title: string; body?: string }): { devices: number };
  /** Use the person's Drive. Karm asks them first, so this can take as long as they do. */
  drive?(tool: string, args: Record<string, unknown>): Promise<string>;
}

const str = (description: string) => ({ type: "string", description });
const CARD_ID = str("The card's id, from list_cards");

interface Tool {
  name: string;
  description: string;
  properties: Record<string, unknown>;
  required?: string[];
  readOnly?: boolean;
  run(board: AgentBoard, args: Record<string, unknown>): string | Promise<string>;
}

const line = (b: AgentBoard, c: Card, assigned = "") =>
  `- [${columnLabel(b.columns(), c.column)}] ${titleOf(c, b.account())} (id: ${c.id})${assigned && ` assigned to ${assigned}`}`;

function describe(b: AgentBoard, c: Card, assigned = ""): string {
  const me = b.account();
  const { title, description, links, comments } = cardText(c, me);
  return [
    `${title}\nid: ${c.id}\ncolumn: ${columnLabel(b.columns(), c.column)}${assigned && `\nassigned to: ${assigned}`}`,
    description,
    links && `Links:\n${links}`,
    comments(() => true),
    othersNote(c, me),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The columns people added, which may be empty. */
function otherColumns(b: AgentBoard): string[] {
  const columns = b.columns();
  if (columns.length === COLUMNS.length) return [];
  return [`\nColumns, in order: ${columns.map((c) => columnLabel(columns, c.id)).join(", ")}`];
}

const TOOLS: Tool[] = [
  {
    name: "list_cards",
    description:
      "List the cards on this project's board, with their columns, ids and who they're assigned to.",
    properties: {},
    readOnly: true,
    run: (b) =>
      b
        .cards()
        .map((c, _, all) => line(b, c, assignedTo(c, all, b.account())))
        .concat(otherColumns(b))
        .join("\n") || "The board is empty.",
  },
  {
    name: "get_card",
    description: "Read one card: its description, links and comments.",
    properties: { card_id: CARD_ID },
    required: ["card_id"],
    readOnly: true,
    run: (b, a) => {
      const card = b.card(a.card_id);
      return describe(b, card, assignedTo(card, b.cards(), b.account()));
    },
  },
  {
    name: "take_card",
    description:
      "On a board shared with other people: assign a card that isn't assigned to anyone to the person you " +
      "work for, so everyone sees whose it is. Do it before you start on it, only when they asked you to " +
      "work on it or to pick something up. Cards assigned only to someone else can't be taken.",
    properties: { card_id: CARD_ID },
    required: ["card_id"],
    run: async (b, a) => {
      const card = await b.take(a.card_id);
      return `Taken.\n${line(b, card, assignedTo(card, b.cards(), b.account()))}`;
    },
  },
  {
    name: "add_card",
    description: "Add a card to To do. Use it for work that should be done later, not for notes.",
    properties: { title: str("Short title"), description: str("What needs doing (markdown)") },
    required: ["title"],
    run: (b, a) => `Added.\n${line(b, b.add(a.title, a.description))}`,
  },
  {
    name: "update_card",
    description:
      "Change a card's title or description. If it's assigned to someone else, leave those as they are " +
      "and comment instead, unless the person you work for asks you to change them.",
    properties: { card_id: CARD_ID, title: str("New title"), description: str("New description") },
    required: ["card_id"],
    run: (b, a) =>
      `Changed.\n${line(b, b.update(a.card_id, { title: a.title, description: a.description }))}`,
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
      "Move a card: doing when you start on it, review when you've finished and the person should look. " +
      "Boards can have other columns too (list_cards names them); use those only if the person asks. " +
      "Only the person moves cards to done, or to a column after it.",
    properties: {
      card_id: CARD_ID,
      column: str("todo, doing, review, or the name of another column on this board"),
    },
    required: ["card_id", "column"],
    run: (b, a) => `Moved.\n${line(b, b.move(a.card_id, a.column))}`,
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

const BOARD_INSTRUCTIONS =
  "The board of the Karm project this conversation is about. Use it when work belongs to a card: " +
  "move the card to doing when you start, comment briefly on what happened, and move it to review " +
  "when you're finished. If other people share the board, only move cards assigned to the person you " +
  "work for. You may work on someone else's when asked, but leave it in its column, and comment on it rather than changing its title or description. When you're asked to " +
  "pick something up, choose one that isn't assigned and take_card it first. Don't add cards the person didn't ask for. In a git repository, put notes and " +
  "research in the project's .karm/ folder, which git ignores, unless they're meant to be committed.";
/** Agents read the tools once, when they start; the person can add the conversation to a project later. */
const NO_BOARD_INSTRUCTIONS =
  "This conversation isn't in a Karm project yet, so the board tools (list_cards, add_card and so on) " +
  "have no board to work on. If the person asks for cards, tasks or tickets on a board, try the tool: " +
  "it works as soon as they've added the conversation to a project. Otherwise leave these tools alone.";
const NO_BOARD =
  "This conversation isn't in a project, so it has no board. Ask the person to add it to one with " +
  "the folder button (“Add to project”) at the top of the conversation in Karm, then try again.";
const NOTIFY_INSTRUCTIONS =
  "Use notify_user to send the person a notification on all their devices when something needs " +
  "their attention or you finish a long task. Keep it to a title and a line or two, and never " +
  "put passwords, keys or other secrets in it.";
const NOTIFY_TOOL = {
  name: "notify_user",
  description:
    "Send the person a notification on all their devices. Use it when you need their attention, " +
    "finish a long task, or a scheduled task ends. Keep it short; never include secrets.",
  properties: {
    title: str("Short title, e.g. 'Scheduled task finished'"),
    body: str("One or two lines about what happened"),
  },
  required: ["title"],
};

/**
 * The names Claude Code gives these tools; Karm allows them without asking. For
 * the Drive tools that's because Karm then asks itself, whatever the agent does.
 */
const CLAUDE_NAMES = new Set(
  [...TOOLS, NOTIFY_TOOL, ...DRIVE_TOOLS]
    .map((t) => t.name)
    .map((name) => `mcp__${MCP_NAME}__${name}`),
);

/**
 * Is this permission question about one of our own tools? The name alone
 * isn't enough: a shell command's title is the command itself, so the kind has
 * to be a plain tool too.
 */
export function isKarmTool(toolCall: { title?: string; kind?: string } | undefined): boolean {
  return (
    !!toolCall && CLAUDE_NAMES.has(toolCall.title ?? "") && (toolCall.kind ?? "other") === "other"
  );
}

/**
 * The tool a permission question is about, named the way Claude Code does.
 * Codex marks a question about an MCP server's tool as one, so a shell command
 * can't pass for it, and has the server and the tool in the call's input.
 */
export function askedTool(call: AskedCall, meta: Record<string, unknown> | undefined): AskedCall {
  const { server, tool } = call.rawInput ?? {};
  if (meta?.is_mcp_tool_approval !== true) return call;
  if (typeof server !== "string" || typeof tool !== "string") return call;
  return { ...call, title: `mcp__${server}__${tool}`, kind: "other" };
}

export const TOOL_NAMES = [...TOOLS.map((t) => t.name), NOTIFY_TOOL.name];

interface McpMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

/** What an agent should know about the person allowing its changes. */
function newsOf(board: AgentBoard, changed: boolean): string {
  const no = board.news?.();
  if (!no) return "";
  return [
    changed && "\n\nThe others on this board see it once the person allows it in Karm.",
    no.length > 0 &&
      `\n\nThe person said no to this, and it was undone. Don't try it again unless they ask you to:\n${no.map((n) => `- ${n}`).join("\n")}`,
  ]
    .filter(Boolean)
    .join("");
}

/** Answer one MCP message; null when there's nothing to say (a notification). */
export function answerMcp(tools: AgentTools, msg: McpMessage): object | null | Promise<object> {
  if (msg.id === undefined || msg.id === null) return null;
  const reply = (body: object) => ({ jsonrpc: "2.0", id: msg.id, ...body });
  const available = [...TOOLS, NOTIFY_TOOL, ...(tools.drive ? DRIVE_TOOLS : [])];
  switch (msg.method) {
    case "initialize":
      return reply({
        result: {
          protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: MCP_NAME, version: "0.1.0" },
          instructions: [
            tools.board ? BOARD_INSTRUCTIONS : NO_BOARD_INSTRUCTIONS,
            NOTIFY_INSTRUCTIONS,
            tools.drive && DRIVE_INSTRUCTIONS,
          ]
            .filter(Boolean)
            .join(" "),
        },
      });
    case "ping":
      return reply({ result: {} });
    case "tools/list":
      return reply({
        result: {
          tools: available.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: {
              type: "object",
              properties: t.properties,
              required: t.required ?? [],
            },
            annotations: {
              readOnlyHint: "readOnly" in t ? !!t.readOnly : false,
              destructiveHint: false,
            },
          })),
        },
      });
    case "tools/call": {
      const args = (msg.params?.arguments as Record<string, unknown>) ?? {};
      const say = (text: string, isError = false) =>
        reply({ result: { content: [{ type: "text", text }], isError } });
      try {
        if (msg.params?.name === NOTIFY_TOOL.name) {
          const sent = tools.notify({
            title: typeof args.title === "string" ? args.title : "",
            ...(typeof args.body === "string" ? { body: args.body } : {}),
          });
          if (sent.devices > 0)
            return say(
              `Notification sent to ${sent.devices} connected device${sent.devices === 1 ? "" : "s"}.`,
            );
          return say(
            "No devices are connected right now; the notification will appear when one reconnects.",
          );
        }
        if (tools.drive && DRIVE_TOOLS.some((t) => t.name === msg.params?.name))
          return tools.drive(String(msg.params!.name), args).then(
            (text) => say(text),
            (e: Error) => say(e.message, true),
          );
        const tool = TOOLS.find((t) => t.name === msg.params?.name);
        if (!tool) return reply({ error: { code: -32602, message: "No such tool" } });
        if (!tools.board) return say(NO_BOARD, true);
        const board = tools.board;
        const said = tool.run(board, args);
        const withNews = (text: string) => text + newsOf(board, !("readOnly" in tool));
        return typeof said === "string"
          ? say(withNews(said))
          : said.then(
              (text) => say(withNews(text)),
              (e: Error) => say(e.message, true),
            );
      } catch (e) {
        return say((e as Error).message, true);
      }
    }
    default:
      return reply({ error: { code: -32601, message: "Method not found" } });
  }
}

export const newToken = () => randomBytes(32).toString("base64url");
