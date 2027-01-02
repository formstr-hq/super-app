/**
 * What happened in an open conversation, from the updates its agent sent: enough
 * to show it on a device without asking the agent. Pieces of one message are
 * joined and a tool call is kept as it is now, as when an agent replays one.
 */
import type { AskedCall } from "./taskAccess.js";

export interface SessionUpdate extends AskedCall {
  sessionUpdate?: string;
  content?: { type?: string; text?: string };
  toolCallId?: string;
  messageId?: string;
  [more: string]: unknown;
}

export class Transcript {
  private list: SessionUpdate[] = [];

  get updates(): readonly SessionUpdate[] {
    return this.list;
  }

  add(update: SessionUpdate): void {
    const kind = update.sessionUpdate ?? "";
    if (kind.endsWith("_chunk")) return this.addPiece(update);
    if (kind === "tool_call" || kind === "tool_call_update") {
      const at = this.indexOf(update.toolCallId);
      if (at >= 0) this.list[at] = { ...this.list[at], ...update, sessionUpdate: "tool_call" };
      else this.list.push(update);
      return;
    }
    // A plan, the title, what was used: there's one of each, and this is it now.
    const at = this.list.findIndex((u) => u.sessionUpdate === kind);
    const before = at >= 0 ? this.list.splice(at, 1)[0] : {};
    this.list.push({ ...before, ...update });
  }

  /** A tool call as the agent described it so far. */
  call(toolCallId: string | undefined): AskedCall | undefined {
    const found = this.list[this.indexOf(toolCallId)];
    if (!found) return undefined;
    const { sessionUpdate: _, content: _content, ...call } = found;
    return call;
  }

  clear(): void {
    this.list = [];
  }

  private indexOf(toolCallId: string | undefined): number {
    return toolCallId ? this.list.findIndex((u) => u.toolCallId === toolCallId) : -1;
  }

  private addPiece(update: SessionUpdate): void {
    const last = this.list.at(-1);
    const joins =
      last?.sessionUpdate === update.sessionUpdate &&
      last?.messageId === update.messageId &&
      // What a person says comes whole.
      update.sessionUpdate !== "user_message_chunk" &&
      last?.content?.type === "text" &&
      update.content?.type === "text";
    if (!joins) return void this.list.push(update);
    const text = `${last.content!.text ?? ""}${update.content!.text ?? ""}`;
    this.list[this.list.length - 1] = { ...last, content: { ...last.content, text } };
  }
}
