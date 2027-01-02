/**
 * Projects on the home node: work with a goal, made on purpose. They're kept
 * on the computer (home-node/src/projects.ts) and shared by every device; the
 * list lives in the agent store and is updated whenever any device changes one.
 */
import type { Account } from "./accounts";
import { karmRequest, useAgentStore } from "./agentStore";
import type { FixedColumn } from "./columns";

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
  goal?: string;
  status?: string;
  folder?: string;
  /** The folder with your home shown as ~. */
  folderLabel?: string;
  context?: string;
  /** Docs are published on Formstr Pages; otherwise they stay on the computer. */
  docs?: "pages";
  /** Each card an agent works on gets its own copy of the code, if the folder is a git repository. */
  copies?: true;
  /** The account everything done in it from the computer is recorded as. */
  account?: Account;
  /** Shared with other people, and how keeping it in step is going. */
  shared?: {
    coordinate: string;
    /** The organization it's in, if it's in one. */
    org?: string;
    /** This account's bot on the computer is in there. Without it, the app asks about each change. */
    bot?: boolean;
    waiting: boolean;
    /** While a lot is being sent. */
    progress?: { done: number; total: number };
    problem?: string;
    removed?: boolean;
    /** Because it was deleted for everyone. */
    deleted?: boolean;
  };
  conversations: KeptConversation[];
  /** How many cards its board has in the columns every board has; missing if its Karm is too old for boards. */
  cards?: Record<FixedColumn, number>;
  createdAt: string;
  updatedAt: string;
}

export type ProjectFields = Partial<
  Pick<Project, "id" | "name" | "goal" | "status" | "folder" | "context">
> & { docs?: "computer" | "pages"; copies?: boolean; account?: Account | null };

export interface ContextFile {
  path: string;
  text: string;
  version: string;
}

export interface FolderListing {
  /** The folder being looked at, as a full path. */
  path: string;
  /** The same, with the computer's home shown as ~. */
  label: string;
  /** Its parent folder, or null at the top of the filesystem. */
  parent: string | null;
  folders: Array<{ name: string; path: string }>;
  shortcuts: Array<{ name: string; path: string }>;
  truncated?: boolean;
}

/** Does what someone typed in a search match these texts? Every word has to be somewhere in them. */
export function matches(query: string, ...texts: (string | undefined)[]): boolean {
  const text = texts.join(" ").toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/** Folders on the home node, for the folder picker. Empty path starts at its work folder/home. */
export const listFolders = (path?: string) =>
  karmRequest<FolderListing>("projects/folders", path ? { path } : {});

export async function saveProject(project: ProjectFields): Promise<Project> {
  const res = await karmRequest<{ project: Project }>("projects/save", { project });
  // Show it now; the computer's own update follows.
  useAgentStore.setState((s) => {
    const all = s.projects ?? [];
    return {
      projects: all.some((p) => p.id === res.project.id)
        ? all.map((p) => (p.id === res.project.id ? { cards: p.cards, ...res.project } : p))
        : [...all, res.project],
    };
  });
  return res.project;
}

export const deleteProject = (id: string) => karmRequest("projects/delete", { id });

export const keepConversation = (id: string, conversation: Omit<KeptConversation, "addedAt">) =>
  karmRequest("projects/keep", { id, conversation });

export const unkeepConversation = (id: string, sessionId: string) =>
  karmRequest("projects/unkeep", { id, sessionId });

export const readContext = (id: string) => karmRequest<ContextFile>("projects/context", { id });

export const saveContext = (id: string, text: string, version: string) =>
  karmRequest<ContextFile>("projects/save_context", { id, text, version });

/**
 * What the agent is told about the project, sent along with your first message.
 * The tag keeps it out of the chat when the conversation is shown again.
 */
export function projectIntro(p: Project): string {
  return [
    "<karm-project>",
    `This conversation is about the project "${p.name}".`,
    p.goal && `What done looks like: ${p.goal}`,
    p.status && `Where it stands: ${p.status}`,
    p.folder && p.context && `Before starting, read ${p.context} for context.`,
    "</karm-project>",
  ]
    .filter(Boolean)
    .join("\n");
}
