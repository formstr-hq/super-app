import { matchFilter, type Event, type Filter } from "nostr-tools";
import { Relay } from "nostr-tools/relay";

import type { NostrRuntimeContract, SubscribeOptions } from "./contract";
import type { SubscriptionHandle } from "./SubscriptionManager";

/** Where events seen before are kept, to have something when relays don't answer. */
export interface EventCache {
  read(filter: Filter): Promise<Event[]>;
  write(events: Event[]): void;
}

export interface SharedRelaysOptions {
  relays: string[];
  /**
   * Kinds that belong on one relay, and are copied to the others. They're only
   * read from the others while that one doesn't answer.
   */
  copied?: number[];
  /** Copied kinds are always read from these as well, and saved once one of them has it. */
  main?: string[];
  cache?: EventCache;
}

/** How one relay is doing. `ok` is undefined until it was first tried. */
export interface RelayState {
  url: string;
  ok?: boolean;
  problem?: string;
}

export interface RelaysStatus {
  relays: RelayState[];
  /** The last change sent, and which relays have it so far. */
  sent?: { accepted: string[]; asked: number };
}

/** What one relay has of something that should be on all of them. */
export interface RelayCopy {
  url: string;
  /** What others have and it doesn't, newest first. Undefined if it couldn't be asked. */
  missing?: Event[];
  /** Why it couldn't be asked, or why it didn't take what it was sent. */
  problem?: string;
}

export interface Copies {
  /** Everything at least one relay has, in its newest version. */
  events: Event[];
  relays: RelayCopy[];
}

/** No relay could say. That isn't the same as there being nothing. */
export class RelaysUnreachableError extends Error {
  constructor(readonly relays: string[]) {
    super(
      relays.length === 1
        ? `Can't reach ${hostOf(relays[0])} right now.`
        : "Can't reach any of the relays right now.",
    );
    this.name = "RelaysUnreachableError";
  }
}

/** No relay took a change, so it isn't saved. */
export class NotSentError extends Error {
  constructor(readonly reasons: string[]) {
    super(`No relay accepted the change: ${reasons.join("; ")}`);
    this.name = "NotSentError";
  }
}

export const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).host : url);

/**
 * Where Karm keeps shared boards. Everyone on a board has to use the same ones,
 * so change this in the app and the home node together. Kanban's own list still
 * has relay.damus.io and nos.lol, which refuse or drop our connections.
 */
export const SHARED_BOARD_RELAYS = [
  "wss://relay.formstr.app",
  "wss://relay.primal.net",
  "wss://relay.nostr.net",
];

const MAIN_HOSTS = ["relay.formstr.app", "relay.primal.net"];
/** Where who's on a shared board is kept: on both, so one can be out of reach. */
export const mainRelays = (relays: string[]) =>
  relays.filter((url) => MAIN_HOSTS.includes(hostOf(url)));

const CONNECT_MS = 4000;
const LONGEST_MS = 60_000;
const SILENT = "didn't answer";
/** Without hearing anything. A long answer may take longer. */
const ANSWER_MS = 4000;
/** How long our own changes are added to answers from relays that may not have them yet. */
const OWN_MS = 60_000;
const REST_MS = [5_000, 15_000, 60_000];
/** When a relay says we're sending too fast. */
const SLOWER_MS = [1_000, 2_000, 5_000];
const RETRY_MS = [10_000, 60_000, 300_000];
/** Trying these again gets the same answer. */
const FINAL =
  /^(blocked|invalid|pow|restricted|replaced|duplicate|auth-required)|too (large|big|long)|created_at/i;

interface Link {
  relay?: Relay;
  opening?: Promise<Relay>;
  failures: number;
  restUntil: number;
  problem?: string;
  /** Sends go one at a time, so a big board doesn't run into rate limits. */
  queue: Promise<unknown>;
}

/** Not a refusal to try again: this relay won't ever take it. */
export const isFinal = (problem: string) => FINAL.test(problem);
/** It only takes recent events, so older ones needn't be tried. */
const TOO_OLD = /created_at.*(past|old)|too old/i;
/** Relays stop at a few hundred events. None we use stops below this many. */
const MAYBE_MORE = 100;
const PAGE = 500;

/** Relays keep only the newest version of an event with an address. */
const addressOf = (e: Event) =>
  e.kind >= 30000 && e.kind < 40000
    ? `${e.kind}:${e.pubkey}:${e.tags.find((t) => t[0] === "d")?.[1] ?? ""}`
    : e.id;
const isNewer = (a: Event, b: Event) =>
  a.created_at > b.created_at || (a.created_at === b.created_at && a.id < b.id);

const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e)) || "no reason given";
const unique = (events: Event[]) => [...new Map(events.map((e) => [e.id, e])).values()];
const quietly = (timer: ReturnType<typeof setTimeout>) => {
  // Node only: don't keep the process alive for it.
  (timer as { unref?: () => void }).unref?.();
  return timer;
};

/** Connecting isn't enough: some relays accept a connection and then say nothing. */
const answers = (relay: Relay) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(SILENT)), ANSWER_MS);
    let over = false;
    const done = () => {
      // Closing says it's closed, which comes back here.
      if (over) return;
      over = true;
      clearTimeout(timer);
      resolve();
      sub.close();
    };
    const sub = relay.subscribe([{ kinds: [0], limit: 1 }], {
      eoseTimeout: LONGEST_MS,
      onevent: () => {},
      oneose: done,
      onclose: done,
    });
  });

/**
 * Relays for things several people share, one connection to each.
 *
 * Unlike a SimplePool it doesn't take a relay that refuses or stays silent for
 * one that has nothing. Such a relay's part comes from the cache; with nothing
 * at all to go on, reading fails instead of looking empty.
 *
 * A relay that failed doesn't hold up later reads: it's tried again on the side.
 */
export class SharedRelays implements NostrRuntimeContract {
  private readonly links = new Map<string, Link>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly listeners = new Set<() => void>();
  /** Which relay has, or is being sent, which event. */
  private readonly copies = new Set<string>();
  private own: { event: Event; at: number }[] = [];
  private current: RelaysStatus;
  private stopped = false;

  constructor(private readonly options: SharedRelaysOptions) {
    this.current = { relays: options.relays.map((url) => ({ url })) };
  }

  /** The same object until something changes. */
  status = (): RelaysStatus => this.current;

  onStatus = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Try relays that failed again now, and wait for them: someone asked, or we're back online. */
  wake(): void {
    for (const link of this.links.values()) {
      link.failures = 0;
      link.restUntil = 0;
    }
  }

  /** The first of these that answers right now, in the order given. */
  async firstToAnswer(relays: string[], timeoutMs = ANSWER_MS): Promise<string> {
    const tries = relays.map((url) =>
      this.ask(url, { kinds: [0], limit: 1 }, timeoutMs).then(
        () => true,
        () => false,
      ),
    );
    for (const [i, answered] of tries.entries()) if (await answered) return relays[i];
    throw new RelaysUnreachableError(relays);
  }

  /** What each relay really has. Only relays are asked: no cache, and nothing of our own added. */
  async compare(filters: Filter[]): Promise<Copies> {
    this.wake();
    const answers = await Promise.all(
      this.options.relays.map(async (url) => {
        try {
          const found: Event[] = [];
          for (const filter of filters) found.push(...(await this.askAll(url, filter)));
          return { url, ids: new Set(found.map((e) => e.id)), found };
        } catch (e) {
          return { url, problem: reasonOf(e) };
        }
      }),
    );
    const newest = new Map<string, Event>();
    for (const event of answers.flatMap((a) => a.found ?? [])) {
      const other = newest.get(addressOf(event));
      if (!other || isNewer(event, other)) newest.set(addressOf(event), event);
    }
    const events = [...newest.values()].sort((a, b) => b.created_at - a.created_at);
    return {
      events,
      relays: answers.map(({ url, ids, problem }) =>
        ids ? { url, missing: events.filter((e) => !ids.has(e.id)) } : { url, problem },
      ),
    };
  }

  /**
   * Send each relay what it's missing. They're already signed, so anyone who has
   * them can. Returns why a relay didn't take everything; `compare` again says
   * what it has now.
   */
  async resend(
    { relays }: Copies,
    onProgress: (done: number, total: number) => void = () => {},
  ): Promise<Map<string, string>> {
    const problems = new Map<string, string>();
    const total = relays.reduce((n, r) => n + (r.missing?.length ?? 0), 0);
    let done = 0;
    onProgress(0, total);
    await Promise.all(
      relays.map(async ({ url, missing = [] }) => {
        for (const [i, event] of missing.entries()) {
          const problem = await this.sendPatiently(url, event);
          if (problem) problems.set(url, problem);
          // The rest would get the same answer: they're older, or it's gone.
          if (problem && (TOO_OLD.test(problem) || !FINAL.test(problem))) {
            onProgress((done += missing.length - i), total);
            return;
          }
          onProgress(++done, total);
        }
      }),
    );
    return problems;
  }

  async querySync(relays: string[], filter: Filter, timeoutMs = ANSWER_MS): Promise<Event[]> {
    const copied = this.isCopied(filter);
    const asked = this.known(relays);
    const urls = copied ? this.known([...relays, ...(this.options.main ?? [])]) : asked;
    const answers = await Promise.all(
      urls.map((url) => this.ask(url, filter, timeoutMs).catch(() => null)),
    );
    const heard = unique(answers.flatMap((a) => a ?? []));
    if (heard.length) this.options.cache?.write(heard);

    let found = heard;
    const failed = answers.includes(null);
    if (failed) found = found.concat(await this.cached(filter));

    if (copied) {
      if (failed || !heard.length) {
        const others = this.options.relays.filter((url) => !urls.includes(url));
        const copies = await Promise.all(
          others.map((url) => this.ask(url, filter, timeoutMs).catch(() => [])),
        );
        found = found.concat(copies.flat());
      }
      urls.forEach((url, i) => answers[i]?.forEach((e) => this.copies.add(`${url} ${e.id}`)));
      this.copy(heard);
      // Only the relay it belongs on can say there's nothing: others may not have it yet.
      if (!found.length && asked.some((url) => answers[urls.indexOf(url)] === null))
        throw new RelaysUnreachableError(asked);
    } else if (urls.length > 1 && !found.length && answers.every((a) => a === null))
      throw new RelaysUnreachableError(urls);

    this.own = this.own.filter((o) => Date.now() - o.at < OWN_MS);
    return unique([
      ...found,
      ...this.own.filter((o) => matchFilter(filter, o.event)).map((o) => o.event),
    ]);
  }

  async fetchOne(relays: string[], filter: Filter, timeoutMs?: number): Promise<Event | null> {
    const found = await this.querySync(relays, filter, timeoutMs);
    return found.sort((a, b) => b.created_at - a.created_at)[0] ?? null;
  }

  /** Settles as soon as one relay has it. The others get it on the side, tried again if need be. */
  async publish(relays: string[], event: Event): Promise<void> {
    const copied = this.isCopied({ kinds: [event.kind] });
    const urls = this.known(copied ? [...relays, ...(this.options.main ?? [])] : relays);
    const accepted: string[] = [];
    const extra = copied ? this.options.relays.filter((url) => !urls.includes(url)) : [];
    const asked = urls.length + extra.length;
    const has = (url: string) => {
      accepted.push(url);
      this.update({ sent: { accepted: [...accepted], asked } });
    };
    const again = (url: string, e: unknown, tries = 0) => {
      if (FINAL.test(reasonOf(e))) return;
      // The next read that finds it elsewhere tries again.
      if (tries >= RETRY_MS.length) return void this.copies.delete(`${url} ${event.id}`);
      this.later(RETRY_MS[tries], () => {
        this.send(url, event).then(
          () => has(url),
          (err) => again(url, err, tries + 1),
        );
      });
    };

    const first = urls.map((url) => this.send(url, event).then(() => has(url)));
    try {
      await Promise.any(first);
    } catch (e) {
      const reasons = (e as AggregateError).errors.map(reasonOf);
      throw new NotSentError(urls.map((url, i) => `${hostOf(url)}: ${reasons[i]}`));
    }
    // Only now: a change that was reported as not saved mustn't turn up later.
    first.forEach((sent, i) => sent.catch((e) => again(urls[i], e)));
    for (const url of extra)
      this.send(url, event).then(
        () => has(url),
        (e) => again(url, e),
      );
    if (copied) for (const url of [...urls, ...extra]) this.copies.add(`${url} ${event.id}`);
    this.own.push({ event, at: Date.now() });
    // Ephemeral ones are for whoever is there now.
    if (event.kind < 20000 || event.kind >= 30000) this.options.cache?.write([event]);
  }

  /** Stays subscribed: a relay that drops out is subscribed to again when it's back. */
  subscribe(
    relays: string[],
    filters: Filter[],
    options: SubscribeOptions = {},
  ): SubscriptionHandle {
    const urls = this.known(relays);
    const seen = new Set<string>();
    const waiting = new Set(urls);
    const open = new Map<string, { close(): void }>();
    let over = false;
    const settled = (url: string) => {
      if (waiting.delete(url) && waiting.size === 0) options.onEose?.();
    };
    const start = async (url: string) => {
      if (over || this.stopped) return;
      try {
        const relay = await this.link(url);
        if (over) return;
        const sub = relay.subscribe(filters, {
          onevent: (event) => {
            // Our own changes aren't news.
            if (seen.has(event.id) || this.own.some((o) => o.event.id === event.id)) return;
            seen.add(event.id);
            options.onEvent?.(event);
          },
          oneose: () => settled(url),
          onclose: () => {
            settled(url);
            if (!over) this.later(REST_MS[0], () => void start(url));
          },
        });
        open.set(url, sub);
      } catch {
        settled(url);
        this.later(REST_MS[1], () => void start(url));
      }
    };
    for (const url of urls) void start(url);
    if (urls.length === 0) options.onEose?.();
    return {
      unsub: () => {
        over = true;
        for (const sub of open.values()) sub.close();
      },
    };
  }

  dispose(): void {
    this.stopped = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    for (const link of this.links.values()) link.relay?.close();
    this.links.clear();
    this.listeners.clear();
  }

  private isCopied = (filter: Filter) =>
    !!filter.kinds?.length && filter.kinds.every((k) => this.options.copied?.includes(k));

  private async cached(filter: Filter): Promise<Event[]> {
    // All of it: the limit is for relays, and callers page by what those return.
    const { limit: _, ...rest } = filter;
    return (await this.options.cache?.read(rest).catch(() => [])) ?? [];
  }

  /** Give every relay what it doesn't have, once. */
  private copy(events: Event[]): void {
    for (const event of events)
      for (const url of this.options.relays) {
        const copy = `${url} ${event.id}`;
        if (this.copies.has(copy)) continue;
        this.copies.add(copy);
        this.send(url, event).catch((e) => {
          // The next read tries again.
          if (!FINAL.test(reasonOf(e))) this.copies.delete(copy);
        });
      }
  }

  /** Boards may spell a relay differently (a slash at the end): that's one connection, not two. */
  private known(urls: string[]): string[] {
    const same = (url: string) => (URL.canParse(url) ? new URL(url).href : url);
    const ours = (url: string) => this.options.relays.find((r) => same(r) === same(url)) ?? url;
    return [...new Map(urls.map((url) => [same(url), ours(url)])).values()];
  }

  private async ask(url: string, filter: Filter, timeoutMs: number): Promise<Event[]> {
    const relay = await this.link(url);
    return new Promise((resolve, reject) => {
      const found: Event[] = [];
      let done = false;
      const finish = (problem?: string) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        sub.close();
        this.note(url, problem);
        if (problem === undefined) resolve(found);
        else reject(new Error(problem));
      };
      const giveUp = () => {
        finish(SILENT);
        this.distrust(url, relay);
      };
      let timer = setTimeout(giveUp, timeoutMs);
      const sub = relay.subscribe([filter], {
        // Otherwise the library calls a silent relay finished.
        eoseTimeout: LONGEST_MS,
        onevent: (event) => {
          found.push(event);
          clearTimeout(timer);
          timer = setTimeout(giveUp, timeoutMs);
        },
        oneose: () => finish(),
        // By us: another read just gave up on it.
        onclose: (reason) =>
          finish(/closed by us/.test(reason) ? SILENT : reason || "closed the connection"),
      });
    });
  }

  /** Everything matching, however much: a relay gives its newest few hundred at a time. */
  private async askAll(url: string, filter: Filter): Promise<Event[]> {
    const all = new Map<string, Event>();
    let until: number | undefined;
    for (;;) {
      const page = await this.ask(
        url,
        { ...filter, limit: PAGE, ...(until === undefined ? {} : { until }) },
        ANSWER_MS,
      );
      const before = all.size;
      for (const event of page) all.set(event.id, event);
      if (all.size === before || page.length < MAYBE_MORE) return [...all.values()];
      until = Math.min(...page.map((e) => e.created_at));
    }
  }

  /** Slows down when a relay asks for it. Returns why it didn't take it, if so. */
  private async sendPatiently(url: string, event: Event): Promise<string | undefined> {
    for (const wait of [...SLOWER_MS, undefined]) {
      try {
        await this.send(url, event);
        return undefined;
      } catch (e) {
        const reason = reasonOf(e);
        // It has it, or something newer: that's what we wanted.
        if (/^(duplicate|replaced)/i.test(reason)) return undefined;
        if (wait === undefined || this.stopped || !/rate.?limit|slow down/i.test(reason))
          return reason;
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }

  private send(url: string, event: Event): Promise<void> {
    const link = this.linkOf(url);
    const sent = link.queue.then(async () => {
      if (this.stopped) throw new Error("stopped");
      const relay = await this.link(url);
      try {
        await relay.publish(event);
      } catch (e) {
        if (/timed out/.test(reasonOf(e))) this.distrust(url, relay);
        throw e;
      }
    });
    link.queue = sent.catch(() => {});
    return sent;
  }

  private linkOf(url: string): Link {
    let link = this.links.get(url);
    if (!link) {
      link = { failures: 0, restUntil: 0, queue: Promise.resolve() };
      this.links.set(url, link);
    }
    return link;
  }

  private link(url: string): Promise<Relay> {
    const link = this.linkOf(url);
    if (link.relay?.connected) return Promise.resolve(link.relay);
    const resting = Date.now() < link.restUntil;
    if (!link.opening && !resting) {
      link.opening = this.open(url, link).finally(() => (link.opening = undefined));
      link.opening.catch(() => {});
    }
    // It failed last time: don't hold anyone up for it.
    if (link.failures > 0 || !link.opening)
      return Promise.reject(new Error(link.problem ?? "not connected"));
    return link.opening;
  }

  /**
   * It went quiet. Maybe the connection died while a phone was in the background,
   * so the next one is new; and nobody waits for it until it answers something.
   */
  private distrust(url: string, relay: Relay): void {
    const link = this.linkOf(url);
    if (link.relay === relay) {
      link.relay = undefined;
      this.failed(url, link, SILENT);
    }
    relay.close();
  }

  private failed(url: string, link: Link, problem: string): void {
    link.problem = problem;
    link.restUntil = Date.now() + REST_MS[Math.min(link.failures, REST_MS.length - 1)];
    link.failures++;
    this.note(url, problem);
  }

  private async open(url: string, link: Link): Promise<Relay> {
    const relay = new Relay(url);
    relay.onnotice = () => {};
    try {
      await relay.connect({ timeout: CONNECT_MS });
      if (link.failures > 0) await answers(relay);
    } catch (e) {
      relay.close();
      this.failed(url, link, reasonOf(e));
      throw new Error(link.problem, { cause: e });
    }
    if (this.stopped) {
      relay.close();
      throw new Error("stopped");
    }
    link.relay = relay;
    link.failures = 0;
    this.note(url);
    return relay;
  }

  private later(ms: number, what: () => void): void {
    if (this.stopped) return;
    const timer = quietly(
      setTimeout(() => {
        this.timers.delete(timer);
        what();
      }, ms),
    );
    this.timers.add(timer);
  }

  private note(url: string, problem?: string): void {
    const now = this.current.relays.find((r) => r.url === url);
    // Others, like someone's own inbox relays, aren't ours to report on.
    if (!now || (now.ok === (problem === undefined) && now.problem === problem)) return;
    const next: RelayState = { url, ok: problem === undefined, ...(problem ? { problem } : {}) };
    this.update({ relays: this.current.relays.map((r) => (r === now ? next : r)) });
  }

  private update(change: Partial<RelaysStatus>): void {
    this.current = { ...this.current, ...change };
    for (const listener of this.listeners) listener();
  }
}
