/**
 * Projects: work with a goal, created on purpose by the person. A project
 * never appears by itself and never collects conversations by itself; only
 * what someone adds is in it.
 *
 * Kept in `projects.json` next to the home node's config, so every paired
 * device sees the same ones. Nothing is written into a project's folder,
 * except its context file when someone edits it from Karm.
 */
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { cleanName, type Account } from "./authors.js";
import { decodePublicKey } from "./config.js";
import { fileVersion } from "./docs.js";

export interface KeptConversation {
  sessionId: string;
  title: string;
  agent?: string;
  cwd?: string;
  addedAt: string;
}

export interface Project {
  id: string;
  name: string;
  /** What done looks like. */
  goal?: string;
  /** Where it stands, in the person's words. */
  status?: string;
  /** Its folder on this computer. Optional: a budget is a project too. */
  folder?: string;
  /** The folder as people write it: `~/work` rather than `/home/someone/work`. */
  folderLabel?: string;
  /** The file agents read first, relative to the folder. */
  context?: string;
  /** Where docs are kept: published on Formstr Pages, or (unset) only on this computer. */
  docs?: "pages";
  /** Each card an agent works on gets its own copy of the code (worktrees.ts), if the folder is a git repository. */
  copies?: true;
  /**
   * The account everything done here from this computer is recorded as. One of
   * this computer's accounts; none for a project of your own.
   */
  account?: Account;
  /**
   * Shared with other people: its board's address and first key. Never sent with the project.
   * In an organization, that has the keys, and `key` is empty. With `bot`, this
   * computer is in there as the account's bot; without, their app asks and signs.
   */
  shared?: { coordinate: string; key: string; org?: string; bot?: boolean };
  /** Conversations someone chose to keep with the project. */
  conversations: KeptConversation[];
  createdAt: string;
  updatedAt: string;
}

export interface ContextFile {
  path: string;
  text: string;
  /** Pass back when saving, so an edit made meanwhile isn't overwritten. */
  version: string;
}

export interface FolderListing {
  /** The folder being looked at, as a full path. */
  path: string;
  /** The same, with this computer's home shown as ~. */
  label: string;
  /** Its parent folder, or null at the top of the filesystem. */
  parent: string | null;
  folders: Array<{ name: string; path: string }>;
  shortcuts: Array<{ name: string; path: string }>;
  /** True when there were too many folders to list all of them. */
  truncated?: boolean;
}

const MAX = { name: 120, goal: 2000, status: 8000, folder: 1000, context: 500 } as const;
const MAX_CONTEXT_BYTES = 512 * 1024;
type Field = keyof typeof MAX;

const expandHome = (p: string) =>
  p === "~" ? homedir() : /^~[\\/]/.test(p) ? join(homedir(), p.slice(2)) : p;

const shortenHome = (p: string) =>
  p === homedir() ? "~" : p.startsWith(homedir() + sep) ? `~${p.slice(homedir().length)}` : p;

const labelled = (p: Project): Project => {
  const { folderLabel: _old, ...rest } = p;
  return p.folder ? { ...rest, folderLabel: shortenHome(p.folder) } : rest;
};

/**
 * Folders inside `input` on this computer, for choosing a project's folder
 * without typing the path. Only folders are listed, never files; an absent or
 * relative path is refused in plain words. With no path, starts at this
 * computer's work folder when it exists, else the home folder.
 */
export function listFolders(input: unknown, opts: { cwd?: string } = {}): FolderListing {
  const asked = typeof input === "string" ? input.trim() : "";
  const cwd = opts.cwd?.trim();
  const start = asked || (cwd && isFolder(cwd) ? cwd : "~");
  const expanded = expandHome(start);
  if (!isAbsolute(expanded)) throw new Error("Use the folder's full path, or start it with ~/");
  let info;
  try {
    info = statSync(expanded);
  } catch (e) {
    throw folderError(e, asked || start);
  }
  if (!info.isDirectory()) throw new Error(`There's no folder ${asked || start} on this computer.`);
  const path = resolve(expanded);
  const all: FolderListing["folders"] = [];
  try {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) {
        try {
          isDir = statSync(join(path, entry.name)).isDirectory();
        } catch {
          isDir = false;
        }
      }
      if (isDir) all.push({ name: entry.name, path: join(path, entry.name) });
    }
  } catch (e) {
    throw folderError(e, path);
  }
  all.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const LIMIT = 500;
  const folders = all.slice(0, LIMIT);
  const shortcuts: FolderListing["shortcuts"] = [{ name: "Home", path: homedir() }];
  if (cwd) {
    const work = resolve(expandHome(cwd));
    if (work !== homedir() && isFolder(work)) shortcuts.push({ name: "Work folder", path: work });
  }
  const parent = dirname(path) === path ? null : dirname(path);
  return {
    path,
    label: shortenHome(path),
    parent: parent ? shortenHome(parent) : null,
    folders: folders.map((f) => ({ ...f, path: shortenHome(f.path) })),
    shortcuts: shortcuts.map((s) => ({ ...s, path: shortenHome(s.path) })),
    ...(all.length > LIMIT ? { truncated: true } : {}),
  };
}

function isFolder(path: string): boolean {
  try {
    return statSync(expandHome(path)).isDirectory();
  } catch {
    return false;
  }
}

function folderError(e: unknown, path: string): Error {
  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === "EACCES" || code === "EPERM")
    return new Error("You don't have permission to open this folder.");
  if (code === "ENOENT" || code === "ENOTDIR")
    return new Error(`There's no folder ${shortenHome(path)} on this computer.`);
  return new Error(`Can't read the folders in ${shortenHome(path)}. Try another folder.`);
}

export class ProjectStore {
  private projects: Project[] = [];

  constructor(
    private readonly file: string,
    /** The accounts on this computer, as hex public keys, right now. */
    readonly accounts: () => string[] = () => [],
  ) {
    if (!existsSync(file)) return;
    // An unreadable file stops here rather than being overwritten by the next save.
    const raw = JSON.parse(readFileSync(file, "utf8")) as { projects?: Project[] };
    this.projects = (raw.projects ?? []).map(labelled);
  }

  list(): Project[] {
    return this.projects;
  }

  /** One project; an error in plain words if it's gone. */
  find(id: unknown): Project {
    return this.get(id);
  }

  /**
   * The account to record work in a project as. None once it's been taken off
   * this computer: nothing more is recorded as it from here.
   */
  accountOf(id: unknown): Account | undefined {
    const { account } = this.get(id);
    return account && this.accounts().includes(account.pubkey) ? account : undefined;
  }

  /** Create a project (no id), or change the fields given (with an id). */
  save(input: Record<string, unknown>): Project {
    const now = new Date().toISOString();
    const existing = input.id ? this.get(input.id) : null;
    let next: Project = existing
      ? { ...existing }
      : { id: randomUUID(), name: "", conversations: [], createdAt: now, updatedAt: now };
    for (const key of Object.keys(MAX) as Field[]) {
      if (input[key] === undefined) continue;
      const value = String(input[key] ?? "").trim();
      if (value.length > MAX[key]) throw new Error(`That ${key} is too long.`);
      if (key === "name") next.name = value;
      else if (value) next[key] = value;
      else delete next[key];
    }
    if (input.docs !== undefined) {
      if (input.docs !== "pages" && input.docs !== "computer")
        throw new Error("Docs can be kept on this computer or on Formstr Pages.");
      if (input.docs === "pages") next.docs = "pages";
      else delete next.docs;
    }
    if (input.copies !== undefined) {
      if (input.copies === true) next.copies = true;
      else delete next.copies;
    }
    if (input.account !== undefined) {
      const chosen = (input.account as { pubkey?: unknown } | null)?.pubkey;
      if (existing?.shared && chosen !== existing.account?.pubkey)
        throw new Error("This project is shared, so your account in it can't be changed.");
      if (input.account) next.account = this.chosenAccount(input.account, existing?.account);
      else delete next.account;
    }
    if (!next.name) throw new Error("Give the project a name.");
    if (next.folder && next.folder !== existing?.folder) next.folder = checkFolder(next.folder);
    if (next.context && (next.context !== existing?.context || next.folder !== existing?.folder)) {
      const path = contextPath(next);
      next.context = relative(realpathSync(next.folder!), path);
    }
    next.updatedAt = now;
    next = labelled(next);
    this.write(
      existing ? this.projects.map((p) => (p === existing ? next : p)) : [...this.projects, next],
    );
    return next;
  }

  /** Share a project's board, or stop. */
  setShared(id: unknown, shared: Project["shared"]): void {
    const project = this.get(id);
    const next: Project = { ...project, shared };
    if (!shared) delete next.shared;
    this.write(this.projects.map((p) => (p === project ? next : p)));
  }

  /**
   * Find the project already linked to a shared board, or make one and link it
   * (synchronously, so two devices opening the same board at once get one).
   */
  linkShared(
    input: Record<string, unknown>,
    shared: NonNullable<Project["shared"]>,
  ): { project: Project; created: boolean } {
    if (!/^32301:[0-9a-f]{64}:[\w-]+$/.test(shared.coordinate))
      throw new Error("That isn't a shared project.");
    if (shared.org !== undefined && !/^[0-9a-f]{64}$/.test(shared.org))
      throw new Error("That isn't an organization.");
    if (!shared.key && !shared.org) throw new Error("The shared project's key is missing.");
    const existing = this.projects.find((p) => p.shared?.coordinate === shared.coordinate);
    if (existing) {
      // A path chosen on this device is the project's folder on this computer.
      const folder = typeof input.folder === "string" ? input.folder.trim() : "";
      const project =
        folder && folder !== existing.folder ? this.save({ id: existing.id, folder }) : existing;
      return { project, created: false };
    }
    const saved = this.save(input);
    const next: Project = { ...saved, shared };
    this.write(this.projects.map((p) => (p.id === saved.id ? next : p)));
    return { project: labelled(next), created: true };
  }

  /** Forget a project. Its folder and conversations are left alone. */
  remove(id: unknown): void {
    const project = this.get(id);
    this.write(this.projects.filter((p) => p !== project));
  }

  /** Keep a conversation with a project. */
  keep(id: unknown, conversation: Record<string, unknown>): Project {
    const project = this.get(id);
    const sessionId = String(conversation?.sessionId ?? "");
    if (!sessionId) throw new Error("Which conversation?");
    if (project.conversations.some((c) => c.sessionId === sessionId)) return project;
    const text = (v: unknown, max: number) => (v ? String(v).slice(0, max) : undefined);
    return this.setConversations(project, [
      {
        sessionId,
        title: text(conversation.title, 200) ?? "Untitled conversation",
        agent: text(conversation.agent, 100),
        cwd: text(conversation.cwd, MAX.folder),
        addedAt: new Date().toISOString(),
      },
      ...project.conversations,
    ]);
  }

  /** The project a conversation was added to; the latest, if there are several. */
  keeping(sessionId: string): Project | undefined {
    const added = (p: Project) =>
      p.conversations.find((c) => c.sessionId === sessionId)?.addedAt ?? "";
    return this.projects
      .filter((p) => p.conversations.some((c) => c.sessionId === sessionId))
      .sort((a, b) => added(b).localeCompare(added(a)))[0];
  }

  /** Take a conversation out of a project. The conversation itself stays. */
  unkeep(id: unknown, sessionId: unknown): Project {
    const project = this.get(id);
    return this.setConversations(
      project,
      project.conversations.filter((c) => c.sessionId !== sessionId),
    );
  }

  /** A conversation was deleted: take it out of every project. True if it was in one. */
  forgetConversation(sessionId: string): boolean {
    const has = (p: Project) => p.conversations.some((c) => c.sessionId === sessionId);
    if (!this.projects.some(has)) return false;
    this.write(
      this.projects.map((p) =>
        has(p)
          ? { ...p, conversations: p.conversations.filter((c) => c.sessionId !== sessionId) }
          : p,
      ),
    );
    return true;
  }

  readContext(id: unknown): ContextFile {
    const project = this.get(id);
    const path = contextPath(project);
    return { path: project.context!, text: readFileSync(path, "utf8"), version: fileVersion(path) };
  }

  writeContext(id: unknown, text: unknown, expected: unknown): ContextFile {
    if (typeof text !== "string") throw new Error("Nothing to save.");
    if (Buffer.byteLength(text) > MAX_CONTEXT_BYTES) throw new Error("That's too long to save.");
    const path = contextPath(this.get(id));
    // Saved already, but the answer got lost and the device tries again.
    if (readFileSync(path, "utf8") === text) return this.readContext(id);
    if (fileVersion(path) !== expected)
      throw new Error("This file changed on the computer while you were editing. Reload it first.");
    writeFileSync(path, text);
    return this.readContext(id);
  }

  private get(id: unknown): Project {
    const found = this.projects.find((p) => p.id === id);
    if (!found) throw new Error("That project no longer exists.");
    return found;
  }

  /** `{ pubkey, name }` from a device. The name is the one its profile has there. */
  private chosenAccount(input: unknown, current?: Account): Account {
    const { pubkey, name } = input as { pubkey?: unknown; name?: unknown };
    let hex: string;
    try {
      hex = decodePublicKey(String(pubkey ?? ""));
    } catch {
      throw new Error("That isn't an account.");
    }
    // One that was removed from this computer may stay, so other changes can be saved.
    if (hex !== current?.pubkey && !this.accounts().includes(hex))
      throw new Error("That account isn't on this computer. Add it under Devices first.");
    const known = cleanName(name) ?? (hex === current?.pubkey ? current.name : undefined);
    return known ? { pubkey: hex, name: known } : { pubkey: hex };
  }

  private setConversations(project: Project, conversations: KeptConversation[]): Project {
    const next = { ...project, conversations, updatedAt: new Date().toISOString() };
    this.write(this.projects.map((p) => (p === project ? next : p)));
    return next;
  }

  private write(projects: Project[]): void {
    mkdirSync(dirname(this.file), { recursive: true });
    // Written whole, then swapped in: a crash can't leave half a file.
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ projects }, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, this.file);
    this.projects = projects;
  }
}

function checkFolder(input: string): string {
  const folder = expandHome(input);
  if (!isAbsolute(folder)) throw new Error("Use the folder's full path, or start it with ~/");
  if (!existsSync(folder) || !statSync(folder).isDirectory())
    throw new Error(`There's no folder ${input} on this computer.`);
  return resolve(folder);
}

/** The context file's real path. It must be a file inside the project's folder. */
function contextPath(project: Project): string {
  if (!project.context) throw new Error("This project has no context file.");
  if (!project.folder) throw new Error("Choose a folder first; the context file is inside it.");
  const wanted = resolve(project.folder, expandHome(project.context));
  if (!existsSync(wanted) || !statSync(wanted).isFile())
    throw new Error(`There's no file ${project.context} in that folder.`);
  const root = realpathSync(project.folder);
  const real = realpathSync(wanted);
  if (!real.startsWith(root.endsWith(sep) ? root : root + sep))
    throw new Error("The context file has to be inside the project's folder.");
  if (statSync(real).size > MAX_CONTEXT_BYTES) throw new Error("That file is too big for context.");
  return real;
}
