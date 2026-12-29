/**
 * Formstr Drive for agents, asked about every time.
 *
 * It isn't left to the agent, or to its settings, to ask: these tools run in
 * Karm, and nothing is opened, listed or sent before the person says yes. An
 * agent never gets the account, the Drive Key or a signature.
 *
 * "Always here" is for one conversation and one kind of thing, and only
 * covers ordinary files in the conversation's folder. Others are asked about.
 */
import { constants } from "node:fs";
import { lstat, open, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import type { Drive, DriveLogin } from "./driveFiles.js";
import { allowedUnasked } from "./taskAccess.js";

const str = (description: string) => ({ type: "string", description });

export const DRIVE_TOOLS = [
  {
    name: "list_drive_files",
    description:
      "List the files in the person's Formstr Drive (names, sizes, folders). Karm asks them first.",
    properties: {},
    readOnly: true,
  },
  {
    name: "download_drive_file",
    description:
      "Decrypt a file from the person's Formstr Drive and save it on this computer. Karm asks them first. " +
      "Never overwrites a file.",
    properties: {
      name: str("The file's exact name in the Drive"),
      folder: str("Its folder in the Drive, if several files have this name"),
      save_to: str("Path of the new file. Default: this name in the conversation's folder"),
    },
    required: ["name"],
  },
  {
    name: "upload_drive_file",
    description:
      "Encrypt a file from this computer and put it in the person's Formstr Drive. Karm asks them first. " +
      "Only for files they asked you to upload.",
    properties: {
      path: str("Path of the file on this computer"),
      name: str("Its name in the Drive. Default: the file's own name"),
      folder: str("Its folder in the Drive, e.g. /work. Default: the top"),
      server: str("An https:// Blossom server to use instead of the person's own choice"),
    },
    required: ["path"],
  },
];

export const DRIVE_INSTRUCTIONS =
  "The *_drive_file(s) tools use the person's encrypted Formstr Drive (drive.formstr.app). Karm asks the " +
  "person each time, so a call can take a while; if they say no, don't try again unless they ask you to.";

/** Files are encrypted in memory. */
const MAX_BYTES = 100 * 1024 * 1024;
/** An answer to a call the agent gave up on is kept this long for when it tries again. */
const KEEP_MS = 10 * 60_000;

type Kind = "list" | "download" | "upload";

export interface Question {
  /** What the agent wants to do, after "wants to". */
  wants: string;
  /** Exactly what it's about. */
  detail: string;
  /** Whether "always" can be answered. */
  always: boolean;
}

export interface Answer {
  /** "once", "always", or something else for no. */
  option: string | null;
  /** The device that answered. */
  peer: string;
}

/** The app no longer lets this conversation use its login (it was restarted, say): ask again. */
export class NotAllowedHere extends Error {}

export interface DriveHost {
  /** The conversation's folder. */
  folder(sessionId: string): string;
  /** Ask the person. The answer is null if the question was dropped. */
  ask(sessionId: string, question: Question): { answer: Promise<Answer | null>; drop(): void };
  /** The login on the device that said yes. */
  login(sessionId: string, peer: string): DriveLogin;
}

interface Asked {
  answer: Promise<Answer | null>;
  drop(): void;
  /** The agent gave up on the call, but may make it again. */
  left?: ReturnType<typeof setTimeout>;
}

interface Request extends Question {
  kind: Kind;
  run(login: DriveLogin): Promise<string>;
}

export class DriveTools {
  /** "Always here", by conversation: the device that said it, for each kind. */
  private readonly always = new Map<string, Map<Kind, string>>();
  /** Questions, by what they're about, so that a call made again doesn't ask twice. */
  private readonly asked = new Map<string, Asked>();

  constructor(
    private readonly drive: Drive,
    private readonly host: DriveHost,
    private readonly keepMs = KEEP_MS,
  ) {}

  /** The conversation was deleted. */
  forget(sessionId: string): void {
    this.always.delete(sessionId);
  }

  async call(
    sessionId: string,
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<string> {
    const request = await this.request(tool, args, this.host.folder(sessionId));
    shown("the path", request.detail);
    const before = request.always ? this.always.get(sessionId)?.get(request.kind) : undefined;
    if (before) {
      try {
        return await request.run(this.host.login(sessionId, before));
      } catch (e) {
        if (!(e instanceof NotAllowedHere)) throw e;
        this.always.get(sessionId)?.delete(request.kind);
      }
    }
    const answer = await this.ask(sessionId, request, signal);
    if (answer?.option !== "once" && answer?.option !== "always")
      throw new Error(
        answer
          ? "The person said no. Don't try again unless they ask you to."
          : "The question was cancelled before the person answered.",
      );
    if (answer.option === "always" && request.always) {
      const kinds = this.always.get(sessionId) ?? new Map<Kind, string>();
      this.always.set(sessionId, kinds.set(request.kind, answer.peer));
    }
    return request.run(this.host.login(sessionId, answer.peer));
  }

  private async ask(
    sessionId: string,
    request: Request,
    signal?: AbortSignal,
  ): Promise<Answer | null> {
    const key = JSON.stringify([sessionId, request.kind, request.wants, request.detail]);
    let asked = this.asked.get(key);
    // One yes is for one call, so only a call that was given up on is picked up again.
    if (asked?.left) {
      clearTimeout(asked.left);
      asked.left = undefined;
    } else {
      asked = this.host.ask(sessionId, request);
      this.asked.set(key, asked);
    }
    const mine = asked;
    const forget = () => {
      if (this.asked.get(key) === mine) this.asked.delete(key);
    };
    return new Promise((done, fail) => {
      const leave = () => {
        mine.left = setTimeout(() => {
          forget();
          mine.drop();
        }, this.keepMs);
        mine.left.unref?.();
        fail(new Error("The agent stopped waiting."));
      };
      if (signal?.aborted) return leave();
      signal?.addEventListener("abort", leave, { once: true });
      void mine.answer.then((answer) => {
        if (signal?.aborted) return; // kept for the next call
        signal?.removeEventListener("abort", leave);
        forget();
        done(answer);
      });
    });
  }

  /** Check a call and say what it's about, before anything is asked. */
  private async request(
    tool: string,
    args: Record<string, unknown>,
    folder: string,
  ): Promise<Request> {
    const text = (key: string): string | undefined => {
      const value = args[key];
      if (value === undefined || value === null || value === "") return undefined;
      if (typeof value !== "string") throw new Error(`"${key}" has to be text.`);
      return shown(key, value);
    };
    const need = (key: string): string => {
      const value = text(key);
      if (!value) throw new Error(`"${key}" is missing.`);
      return value;
    };
    const ordinary = (path: string) =>
      allowedUnasked("edit", folder, { kind: "edit", locations: [{ path }] });

    if (tool === "list_drive_files")
      return {
        kind: "list",
        wants: "see the names of the files in your Drive",
        detail: "Names, sizes and folders. Not what's in them.",
        always: true,
        run: async (login) => {
          const files = await this.drive.list(login);
          return (
            files
              .map((f) => `- ${JSON.stringify(f.name)} in ${f.folder} (${size(f.size)}, ${f.type})`)
              .join("\n") || "The Drive is empty."
          );
        },
      };

    if (tool === "download_drive_file") {
      const name = need("name");
      const from = text("folder");
      const given = text("save_to");
      if (!given && (basename(name) !== name || name === "." || name === ".."))
        throw new Error('Say where to save this file, with "save_to".');
      const path = await realPlace(place(given ?? name, folder));
      if (await exists(path)) throw new Error(`${path} already exists. Choose another "save_to".`);
      return {
        kind: "download",
        wants: `open "${short(name)}" from your Drive`,
        detail: `${from ? `${from}: ` : ""}${name} → ${path}`,
        always: ordinary(path),
        run: async (login) => {
          const bytes = await this.drive.download(login, name, from);
          await unmoved(path);
          await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
          return `Saved to ${path} (${size(bytes.byteLength)}).`;
        },
      };
    }

    if (tool === "upload_drive_file") {
      const path = await realpath(place(need("path"), folder)).catch(() => {
        throw new Error("There's no such file.");
      });
      const name = text("name") ?? basename(path);
      const to = text("folder") ?? "/";
      const server = text("server");
      if (server && !/^https:\/\/[^\s/]+/.test(server))
        throw new Error('"server" has to be an https:// address.');
      const { size: bytes } = await read(path, false);
      return {
        kind: "upload",
        wants: `upload "${short(name)}" to your Drive`,
        detail: `${path} (${size(bytes)}) → ${to}${server ? ` on ${server}` : ""}`,
        // A server the agent picked is asked about each time.
        always: !server && ordinary(path),
        run: async (login) => {
          await unmoved(path);
          const file = await read(path, true);
          const done = await this.drive.upload(login, {
            bytes: file.bytes,
            name,
            type: typeOf(name),
            folder: to,
            server,
          });
          return done.alreadyThere
            ? "This file was already in that folder of the Drive. Nothing was uploaded."
            : `Uploaded "${name}" to ${to}, encrypted, on ${done.server}.`;
        },
      };
    }
    throw new Error("No such tool");
  }
}

/** The person reads this: nothing that hides or reorders what it says. */
function shown(what: string, value: string): string {
  if (value.length > 4000 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value))
    throw new Error(`${what} has characters Karm can't show, or is too long.`);
  return value;
}

const short = (name: string) => (name.length > 80 ? `${name.slice(0, 79)}…` : name);

const size = (n: number) =>
  n < 1024
    ? `${n} bytes`
    : n < 1024 * 1024
      ? `${Math.round(n / 1024)} KB`
      : `${(n / 1024 / 1024).toFixed(1)} MB`;

const place = (path: string, folder: string) =>
  path.startsWith("~/") ? join(homedir(), path.slice(2)) : resolve(folder, path);

/** Where a new file really goes, links in its folder followed: that's what the person is shown. */
async function realPlace(path: string): Promise<string> {
  const folder = await realpath(dirname(path)).catch(() => {
    throw new Error(`There's no folder ${dirname(path)}.`);
  });
  return join(folder, basename(path));
}

/** The path the person saw still leads where it did: no folder in it was swapped for a link. */
async function unmoved(path: string): Promise<void> {
  if ((await realPlace(path)) !== path) throw new Error(`${path} was moved. Try again.`);
}

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

async function read(path: string, contents: boolean): Promise<{ size: number; bytes: Uint8Array }> {
  // NONBLOCK: a named pipe has to fail the check below, not wait forever. NOFOLLOW:
  // the path was real when the person saw it, so a link there now is something else.
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0),
  ).catch((e: NodeJS.ErrnoException) => {
    throw new Error(`Can't read ${path} (${e.code}).`);
  });
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error(`${path} isn't a file.`);
    if (info.size > MAX_BYTES)
      throw new Error(`${path} is ${size(info.size)}. The most agents can upload is 100 MB.`);
    return {
      size: info.size,
      bytes: contents ? new Uint8Array(await file.readFile()) : new Uint8Array(),
    };
  } finally {
    await file.close();
  }
}

const TYPES: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  html: "text/html",
  json: "application/json",
  zip: "application/zip",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const typeOf = (name: string) =>
  new Map(Object.entries(TYPES)).get(/\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? "") ??
  "application/octet-stream";
