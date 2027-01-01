/**
 * The organizations this computer is in, for the people who use it. It's a
 * member of its own in each (packages/concord), as somebody's computer: that
 * person's app invited it, so it's sent new keys like everybody else and is
 * shut out when they are. The person's own key never comes here.
 *
 * A computer never has a role, so it can only write cards and comments.
 */
import { mkdirSync, readFileSync, existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Org, RemovedError, type Membership, type Relays } from "@formstr/concord";
import { boardOf } from "@formstr/concord/board";
import { mainRelays, SharedRelays } from "@formstr/core";
import { LocalSigner, type KanbanBoard } from "@formstr/kanban-sdk";
import { nip19 } from "nostr-tools";

/** Somebody who may deleted the project for everyone. */
export class DeletedError extends Error {
  constructor() {
    super("This project was deleted.");
  }
}

interface Kept {
  secret: string;
  keys?: Membership;
  /** Taken out of it: coming back takes a new key, as this one stays shut out. */
  removed?: boolean;
}

interface Running {
  relays: SharedRelays;
  net: Relays;
  org?: Promise<Org>;
  /** The round of catching up that's going, and the one after it. */
  now?: Promise<unknown>;
  next?: Promise<Org>;
  watch?: { at: string; unsub(): void };
  timer?: NodeJS.Timeout;
}

const SOON_MS = 400;
/** An invitation was only just sent, and may still be on its way. */
const TRIES = 6;
const TRY_AGAIN_MS = 700;
const HEX = /^[0-9a-f]{64}$/;

export class OrgsHere {
  private readonly running = new Map<string, Running>();
  private stopped = false;

  constructor(
    private readonly deps: {
      dir: string;
      relays: string[];
      /** People, projects or keys may have changed. */
      changed: (person: string, org: string) => void;
    },
  ) {}

  stop(): void {
    this.stopped = true;
    for (const key of [...this.running.keys()]) this.close(key);
  }

  /** Try relays that failed again now. */
  wake(person: string, org: string): void {
    this.run(person, org).relays.wake();
  }

  /** This computer's key in an organization: one for each person and organization. */
  signer(person: string, org: string): LocalSigner {
    let kept = this.kept(person, org);
    if (!kept) {
      kept = { secret: nip19.nsecEncode(new LocalSigner().getSecretKey()) };
      this.keep(person, org, kept);
    }
    const decoded = nip19.decode(kept.secret);
    if (decoded.type !== "nsec") throw new Error("This computer's key is damaged.");
    return new LocalSigner(decoded.data);
  }

  /** The key to invite: a new one if the last one was shut out. */
  toInvite(person: string, org: string): LocalSigner {
    if (this.kept(person, org)?.removed) {
      this.close(`${person}-${org}`);
      this.keep(person, org, { secret: nip19.nsecEncode(new LocalSigner().getSecretKey()) });
    }
    return this.signer(person, org);
  }

  /** Come in with the invitation this person's app sent. Fine if we're in already. */
  async join(person: string, org: string): Promise<void> {
    const kept = this.kept(person, org);
    if (kept?.keys && !kept.removed) return;
    const signer = this.signer(person, org);
    const run = this.run(person, org);
    run.relays.wake();
    for (let left = TRIES; ; ) {
      const invitation = (await Org.invitations(signer, run.net)).find(
        // Only from them: nobody else can bring this computer in somewhere.
        (i) => i.from === person && Org.idOf(i.bundle) === org,
      );
      if (invitation) {
        const joined = await Org.join(invitation, signer, run.net, (keys) =>
          this.keepKeys(person, org, keys),
        );
        this.keepKeys(person, org, joined.membership());
        run.org = Promise.resolve(joined);
        this.listen(person, org, joined);
        return;
      }
      if (--left <= 0)
        throw new Error("This computer hasn't been added to the organization yet. Try again.");
      await new Promise((r) => setTimeout(r, TRY_AGAIN_MS));
    }
  }

  /** A project's board as it is now. RemovedError if we're no longer in the organization. */
  async board(person: string, org: string, project: string): Promise<KanbanBoard> {
    const now = await this.latest(person, org);
    const found = now.projects().find((p) => p.id === project);
    if (now.roster.isDeleted(project)) throw new DeletedError();
    if (!found) throw new Error("This project isn't in the organization any more.");
    return boardOf(now, found);
  }

  /** Caught up from now on: a round that had already begun may have read too early. */
  private latest(person: string, id: string): Promise<Org> {
    const run = this.run(person, id);
    if (run.next) return run.next;
    const next = (run.now ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        run.now = next;
        run.next = undefined;
        const org = await (run.org ??= this.open(person, id, run));
        try {
          await org.sync();
        } catch (e) {
          if (e instanceof RemovedError) {
            this.keep(person, id, { ...this.kept(person, id)!, removed: true });
            run.watch?.unsub();
            run.watch = undefined;
          }
          throw e;
        }
        this.listen(person, id, org);
        return org;
      });
    run.next = next;
    return next;
  }

  private async open(person: string, id: string, run: Running): Promise<Org> {
    const kept = this.kept(person, id);
    try {
      if (kept?.removed) throw new RemovedError();
      if (!kept?.keys) throw new Error("This computer isn't in the organization.");
      return await Org.open(kept.keys, this.signer(person, id), run.net, (keys) =>
        this.keepKeys(person, id, keys),
      );
    } catch (e) {
      run.org = undefined;
      throw e;
    }
  }

  /** Its addresses change with the keys. */
  private listen(person: string, id: string, org: Org): void {
    const run = this.running.get(`${person}-${id}`);
    const addresses = org.addresses();
    const at = addresses.join();
    if (this.stopped || !run || run.watch?.at === at) return;
    run.watch?.unsub();
    const since = Math.floor(Date.now() / 1000) - 60;
    const watch = run.relays.subscribe(
      this.deps.relays,
      [{ kinds: [1059], authors: addresses, since }],
      {
        onEvent: () => {
          clearTimeout(run.timer);
          run.timer = setTimeout(() => this.deps.changed(person, id), SOON_MS);
        },
      },
    );
    run.watch = { at, unsub: () => watch.unsub() };
  }

  private run(person: string, org: string): Running {
    const key = `${person}-${org}`;
    let run = this.running.get(key);
    if (!run) {
      const { relays: urls } = this.deps;
      const relays = new SharedRelays({ relays: urls, main: mainRelays(urls) });
      const net: Relays = {
        query: (filter) => relays.querySync(urls, filter),
        publish: (event) => relays.publish(urls, event),
      };
      run = { relays, net };
      this.running.set(key, run);
    }
    return run;
  }

  private close(key: string): void {
    const run = this.running.get(key);
    if (!run) return;
    clearTimeout(run.timer);
    run.watch?.unsub();
    run.relays.dispose();
    this.running.delete(key);
  }

  private keepKeys(person: string, org: string, keys: Membership): void {
    this.keep(person, org, { ...this.kept(person, org)!, keys });
  }

  private kept(person: string, org: string): Kept | undefined {
    const file = this.file(person, org);
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Kept) : undefined;
  }

  private keep(person: string, org: string, kept: Kept): void {
    mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 });
    const file = this.file(person, org);
    writeFileSync(`${file}.tmp`, JSON.stringify(kept) + "\n", { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  private file(person: string, org: string): string {
    if (!HEX.test(person) || !HEX.test(org)) throw new Error("That isn't an organization.");
    return join(this.deps.dir, `${org}-${person}.json`);
  }
}
