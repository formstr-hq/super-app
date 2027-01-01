/**
 * Messages you've sent that the computer hasn't confirmed yet. They're kept on
 * this device until it does, so closing the app or losing the connection never
 * loses one. The id lets the computer recognise a message it already has.
 */
import type { ChatAttachment } from "../ai/acp/acpClient";

import type { AboutProject } from "./agentStore";

export interface Unsent {
  id: string;
  /** The computer it's for. */
  node: string;
  /** Its conversation; null for one that's still being started. */
  sessionId: string | null;
  text: string;
  /** Images and files to send with it. */
  attachments?: ChatAttachment[];
  about?: AboutProject | null;
  /** Spoken in conversation mode: the reply will be read aloud. */
  voice?: boolean;
  /** Interrupt the current work and send this next. */
  steer?: boolean;
  at: number;
  /** It has been on its way at least once, so it may have arrived. */
  tried?: boolean;
  /** Not sent without asking: it's old, or its conversation is gone. */
  ask?: boolean;
}

const KEY = "karm:unsent";
/** Used if this device won't store anything (private browsing, storage full). */
let memory: Unsent[] | null = null;

// Read every time: another tab may have changed it.
function read(): Unsent[] {
  if (memory) return memory;
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? "[]") as Unsent[];
    return Array.isArray(all) ? all : [];
  } catch {
    return [];
  }
}

function write(all: Unsent[]): void {
  try {
    if (all.length) localStorage.setItem(KEY, JSON.stringify(all));
    else localStorage.removeItem(KEY);
    memory = null;
  } catch {
    memory = all;
  }
}

/** For one computer, oldest first. */
export const unsentFor = (node: string): Unsent[] => read().filter((m) => m.node === node);

export const addUnsent = (m: Unsent): void => write([...read(), m]);

export const changeUnsent = (id: string, change: Partial<Unsent>): void =>
  write(read().map((m) => (m.id === id ? { ...m, ...change } : m)));

export const removeUnsent = (id: string): void => {
  const all = read();
  if (all.some((m) => m.id === id)) write(all.filter((m) => m.id !== id));
};
