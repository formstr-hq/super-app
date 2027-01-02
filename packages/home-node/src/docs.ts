/**
 * A project's docs: the markdown files in its folder. They stay ordinary
 * files, so any agent or editor can work on them; Karm lists, shows and
 * edits them, and never touches anything outside the folder.
 *
 * In a git repository, new docs go in `.karm/`, which git ignores by itself (it
 * holds a .gitignore saying so), so working notes aren't committed by mistake.
 * To put one in the repository, move it out of there.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

export interface DocInfo {
  /** Relative to the project's folder, with forward slashes. */
  path: string;
  title: string;
  changedAt: string;
}

export interface Doc extends DocInfo {
  text: string;
  /** Pass back when saving, so an edit made meanwhile isn't overwritten. */
  version: string;
}

export const MAX_DOC_BYTES = 512 * 1024;
const PRIVATE = ".karm";
const MAX_DEPTH = 4;
const MAX_FOLDERS = 1500;
const MAX_DOCS = 300;
const SKIP = new Set([
  "node_modules",
  "dist",
  "build",
  "target",
  "vendor",
  "venv",
  "__pycache__",
  "coverage",
]);

const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);

export function fileVersion(path: string): string {
  const s = statSync(path);
  return `${s.mtimeMs}:${s.size}`;
}

const titleOf = (path: string) =>
  basename(path, extname(path)).replace(/[-_]+/g, " ").trim() || basename(path);

/** The markdown files in a folder, nearest the top first when there are too many. */
export function listDocs(folder: string): DocInfo[] {
  const root = realpathSync(folder);
  const docs: DocInfo[] = [];
  let level = [root];
  let seen = 0;
  for (let depth = 0; depth < MAX_DEPTH && level.length; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      if (++seen > MAX_FOLDERS || docs.length >= MAX_DOCS) break;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue; // not ours to read
      }
      for (const e of entries) {
        if (e.name.startsWith(".") && !(dir === root && e.name === PRIVATE)) continue;
        const path = join(dir, e.name);
        // Symbolic links are neither: they could lead out of the folder.
        if (e.isDirectory()) {
          // Chat attachments live in .karm/attachments and aren't docs.
          if (e.name === "attachments" && dir === join(root, PRIVATE)) continue;
          if (!SKIP.has(e.name)) next.push(path);
        } else if (e.isFile() && isMarkdown(e.name) && docs.length < MAX_DOCS) {
          try {
            docs.push(info(root, path));
          } catch {
            /* gone since we listed it */
          }
        }
      }
    }
    level = next;
  }
  return docs.sort((a, b) => b.changedAt.localeCompare(a.changedAt));
}

export function readDoc(folder: string, path: unknown): Doc {
  const real = docPath(folder, path);
  if (statSync(real).size > MAX_DOC_BYTES) throw new Error("That doc is too big to open here.");
  return {
    ...info(realpathSync(folder), real),
    text: readFileSync(real, "utf8"),
    version: fileVersion(real),
  };
}

export function writeDoc(folder: string, path: unknown, text: unknown, expected: unknown): Doc {
  if (typeof text !== "string") throw new Error("Nothing to save.");
  if (Buffer.byteLength(text) > MAX_DOC_BYTES) throw new Error("That's too long to save.");
  const real = docPath(folder, path);
  // Saved already, but the answer got lost and the device tries again.
  if (readFileSync(real, "utf8") === text) return readDoc(folder, path);
  if (fileVersion(real) !== expected)
    throw new Error("This doc changed on the computer while you were editing. Reload it first.");
  writeFileSync(real, text);
  return readDoc(folder, path);
}

/** Is this folder in a git repository? (`.git` is a file in worktrees.) */
function inRepository(folder: string): boolean {
  for (let dir = realpathSync(folder); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return true;
    if (dirname(dir) === dir) return false;
  }
}

/**
 * Make sure the project's `.karm` folder exists, and in a git repository hide
 * it from git. Both working docs and chat attachments live in there.
 */
export function ensureKarmDir(folder: string): string {
  const dir = join(folder, PRIVATE);
  mkdirSync(dir, { recursive: true });
  // Following a link here could write outside the folder.
  if (lstatSync(dir).isSymbolicLink()) throw new Error(`${PRIVATE} can't be a link.`);
  if (inRepository(folder)) {
    const ignore = join(dir, ".gitignore");
    if (!existsSync(ignore))
      writeFileSync(
        ignore,
        "# Karm's working docs and chat attachments: not committed. Move one out to commit it.\n*\n",
      );
  }
  return dir;
}

/**
 * Where new docs go, relative to the folder: "" for its top, or `.karm` in a
 * repository, made (and hidden from git) if needed.
 */
export function newDocsFolder(folder: string): string {
  if (!inRepository(folder)) return "";
  ensureKarmDir(folder);
  return PRIVATE;
}

/** A new doc, named after its title. */
export function createDoc(folder: string, title: unknown): Doc {
  const name = typeof title === "string" ? title.trim() : "";
  if (!name) throw new Error("Give the doc a name.");
  if (name.length > 120) throw new Error("That name is too long.");
  const file = `${fileName(name.replace(/\.(md|markdown)$/i, ""))}.md`;
  const dir = newDocsFolder(folder);
  const path = dir ? `${dir}/${file}` : file;
  try {
    writeFileSync(join(folder, path), `# ${name}\n\n`, { flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error(`There's already a doc called ${file}.`);
    throw e;
  }
  return readDoc(folder, path);
}

/** A folder for a project that has none: `~/Karm/<name>`, never one that's already there. */
export function makeProjectFolder(projectName: string, home = homedir()): string {
  const base = join(home, "Karm", fileName(projectName));
  let folder = base;
  for (let n = 2; existsSync(folder); n++) folder = `${base}-${n}`;
  mkdirSync(folder, { recursive: true });
  return folder;
}

/** Letters and digits of any language; everything a file system might mind becomes "-". */
function fileName(name: string): string {
  const safe = name
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return safe || "untitled";
}

function info(root: string, path: string): DocInfo {
  return {
    path: relative(root, path).split(sep).join("/"),
    title: titleOf(path),
    changedAt: statSync(path).mtime.toISOString(),
  };
}

/** A doc by its path, without its text. */
export function docInfo(folder: string, path: unknown): DocInfo {
  return info(realpathSync(folder), docPath(folder, path));
}

/** The doc's real path: a markdown file, inside the project's folder. */
function docPath(folder: string, path: unknown): string {
  if (typeof path !== "string" || !path) throw new Error("Which doc?");
  const wanted = isAbsolute(path) ? path : resolve(folder, path);
  if (!existsSync(wanted) || !statSync(wanted).isFile())
    throw new Error(`There's no doc ${path} in this project's folder.`);
  const root = realpathSync(folder);
  const real = realpathSync(wanted);
  if (!real.startsWith(root.endsWith(sep) ? root : root + sep))
    throw new Error("Docs have to be inside the project's folder.");
  if (!isMarkdown(real)) throw new Error("Docs are markdown files (.md).");
  return real;
}
