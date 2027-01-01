import {
  CHECK_RETRY_MS,
  CHECK_TIMEOUT_MS,
  COALESCE_MS,
  CONNECT_TIMEOUT_MS,
  DELAYED_ACK_MS,
  HEARTBEAT_MS,
  IN_FLIGHT_MS,
  KEEP_SILENT_MS,
  MISSED_PINGS_DEAD,
  MTU,
  RESEND_AFTER_MS,
  RETRANSMIT_ATTEMPTS,
  RTO_INITIAL_MS,
  RTO_MAX_MS,
  SEND_WINDOW,
  SYN_RETRY_MS,
} from "./constants";
import { FrameType, type Frame } from "./frame";
import type { NostrDuplex } from "./types";

/** Where a session's outbound frames go — `Wire.send` in prod, a mock in tests. */
export type FrameSink = (frame: Frame) => void;

export interface SessionOptions {
  /** Peer's hex pubkey. */
  peer: string;
  /** Initiator sends Syn; responder waits for one. */
  role: "initiator" | "responder";
  /** Shared 128-bit session id (hex). Initiator picks it; responder echoes it. */
  sessionId: string;
  /** Outbound frame sink. */
  send: FrameSink;
  /**
   * Can any of our own relays be reached right now? While not, nothing is sent
   * and the clocks that would end the session stop. Report changes with
   * {@link Session.linkChanged}. Default: always.
   */
  linkUp?: () => boolean;
}

interface Unacked {
  frame: Frame;
  attempts: number;
  sentAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

const EMPTY = new Uint8Array(0);

/** 128-bit random session id as hex. */
export function newSessionId(): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/**
 * The reliability state machine for ONE peer connection. Rebuilds a reliable,
 * ordered byte stream over Nostr's unreliable pub/sub, and exposes itself purely
 * as a {@link NostrDuplex}. See DESIGN.md §6 for the protocol.
 *
 * Frame-indexed (frames are the retransmit unit), TCP-ish: 2-way handshake,
 * cumulative ack, retransmit-on-timeout, out-of-order reassembly, a fixed send
 * window for flow control, heartbeat liveness, and Fin teardown.
 */
export class Session {
  readonly peer: string;
  readonly id: string;
  readonly duplex: NostrDuplex;

  private readonly role: "initiator" | "responder";
  private readonly sink: FrameSink;
  private readonly linkUp: () => boolean;

  private established = false;
  private dead = false;

  // outbound
  private sendSeq = 1; // next Data seq; 0 is reserved for Syn/SynAck
  private readonly unacked = new Map<number, Unacked>();
  private peerAck = -1; // highest cumulative ack the peer has confirmed
  private windowWaiters: Array<() => void> = [];

  // outbound coalescing buffer (Nagle)
  private outChunks: Uint8Array[] = [];
  private outLen = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  // inbound
  private recvNext = 1; // next in-order Data seq we expect
  private readonly recvBuffer = new Map<number, Uint8Array>();
  private ackTimer: ReturnType<typeof setTimeout> | null = null;

  // liveness
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  /** Pings since we last heard anything. */
  private unanswered = 0;
  private lastHeardAt = Date.now();
  /** Since when none of our own relays can be reached. */
  private downSince: number | null = null;
  /** Opening: when to give up, and the next Syn. */
  private openTimer: ReturnType<typeof setTimeout> | null = null;
  private synTimer: ReturnType<typeof setInterval> | null = null;
  /** `check()`: how long the peer has to answer, null when not checking. */
  private checkWithin: number | null = null;
  private checkTimers: Array<ReturnType<typeof setTimeout>> = [];

  // readable side
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private readableClosed = false;

  // lifecycle
  private establishedResolve!: () => void;
  private establishedReject!: (e: Error) => void;
  private readonly establishedPromise: Promise<void>;
  private closedResolve!: () => void;
  private readonly closedPromise: Promise<void>;

  constructor(opts: SessionOptions) {
    this.peer = opts.peer;
    this.id = opts.sessionId;
    this.role = opts.role;
    this.sink = opts.send;
    this.linkUp = opts.linkUp ?? (() => true);
    if (!this.linkUp()) this.downSince = Date.now();

    this.establishedPromise = new Promise((res, rej) => {
      this.establishedResolve = res;
      this.establishedReject = rej;
    });
    // A responder never awaits this promise; swallow a possible pre-handshake
    // rejection so it can't surface as an unhandled rejection.
    if (this.role === "responder") void this.establishedPromise.catch(() => {});
    this.closedPromise = new Promise((res) => {
      this.closedResolve = res;
    });

    const readable = new ReadableStream<Uint8Array>({
      start: (c) => {
        this.controller = c;
      },
    });
    const writable = new WritableStream<Uint8Array>({
      write: (chunk) => this.writeChunk(chunk),
      close: () => this.finish(),
      abort: () => this.finish(),
    });
    this.duplex = {
      peer: this.peer,
      readable,
      writable,
      closed: this.closedPromise,
      close: () => this.close(),
      check: (withinMs) => this.check(withinMs),
    };
  }

  /**
   * Initiator only: send Syn until the peer answers; resolves then, or rejects
   * after {@link CONNECT_TIMEOUT_MS}.
   */
  start(): Promise<void> {
    if (this.role !== "initiator") throw new Error("only the initiator may start()");
    this.openTimer = setTimeout(
      () => this.fail(new Error("the peer didn't answer")),
      CONNECT_TIMEOUT_MS,
    );
    this.synTimer = setInterval(() => this.sendSyn(), SYN_RETRY_MS);
    this.sendSyn();
    return this.establishedPromise;
  }

  /** Feed an inbound frame (from Wire.subscribe or a test harness). */
  deliver(frame: Frame): void {
    if (this.dead) return;
    this.clearAcked(frame.ack);
    this.heard();
    // Only a peer that accepted the session sends anything else on it.
    if (this.role === "initiator" && !this.established && frame.type !== FrameType.Fin)
      this.markEstablished();
    switch (frame.type) {
      case FrameType.Syn:
        this.onSyn();
        break;
      case FrameType.SynAck:
        this.onSynAck();
        break;
      case FrameType.Data:
        this.onData(frame);
        break;
      case FrameType.Ack:
        break; // ack already applied above
      case FrameType.Ping:
        this.rawSend(this.frame(FrameType.Pong, 0, EMPTY));
        break;
      case FrameType.Pong:
        break; // heard() did it all
      case FrameType.Fin:
        this.onFin();
        break;
    }
  }

  async close(): Promise<void> {
    this.finish();
    await this.closedPromise;
  }

  /**
   * Is the peer still there? Ask now, and end the session if it doesn't answer
   * in time. For when a dead connection is likely, e.g. the device woke up.
   * The time only counts while we can reach a relay ourselves.
   */
  check(withinMs = CHECK_TIMEOUT_MS): void {
    if (this.dead) return;
    if (!this.established) return this.sendSyn();
    // The peer has given up on us by now.
    if (Date.now() - this.lastHeardAt >= KEEP_SILENT_MS)
      return this.fail(new Error("silent for too long"));
    this.unanswered = 0;
    this.checkWithin = Math.min(this.checkWithin ?? Infinity, withinMs);
    this.ask();
  }

  /** Our own way to the relays came back, or went away. */
  linkChanged(up: boolean): void {
    if (this.dead) return;
    if (!up) {
      this.downSince ??= Date.now();
      this.stopAsking();
      return;
    }
    this.downSince = null;
    if (!this.established) return this.sendSyn();
    this.unanswered = 0;
    this.resend(0);
    if (this.checkWithin !== null) this.ask();
    else this.ping();
  }

  // --- handshake ---------------------------------------------------------

  private sendSyn(): void {
    if (this.role === "initiator" && !this.established)
      this.rawSend(this.frame(FrameType.Syn, 0, EMPTY));
  }

  private onSyn(): void {
    if (!this.established) this.markEstablished();
    // (Re)send SynAck. Track it once so a lost SynAck is retransmitted until the
    // initiator's confirming Ack clears it.
    if (this.unacked.has(0)) this.rawSend(this.frame(FrameType.SynAck, 0, EMPTY));
    else this.trackAndSend(this.frame(FrameType.SynAck, 0, EMPTY));
  }

  private onSynAck(): void {
    // Confirm so the responder stops retransmitting its SynAck.
    this.rawSend(this.frame(FrameType.Ack, 0, EMPTY));
  }

  private markEstablished(): void {
    this.established = true;
    this.stopOpening();
    this.establishedResolve();
    this.startHeartbeat();
  }

  // --- data --------------------------------------------------------------

  private onData(frame: Frame): void {
    const seq = frame.seq;
    if (seq === this.recvNext) {
      this.enqueue(frame.payload);
      this.recvNext++;
      while (this.recvBuffer.has(this.recvNext)) {
        this.enqueue(this.recvBuffer.get(this.recvNext)!);
        this.recvBuffer.delete(this.recvNext);
        this.recvNext++;
      }
    } else if (seq > this.recvNext && seq < this.recvNext + SEND_WINDOW) {
      this.recvBuffer.set(seq, frame.payload); // future frame, within window
    }
    // seq < recvNext: duplicate already delivered — fall through and ack.
    this.scheduleAck();
  }

  private enqueue(payload: Uint8Array): void {
    if (this.readableClosed || payload.length === 0) return;
    this.controller.enqueue(payload);
  }

  private scheduleAck(): void {
    if (this.ackTimer) return;
    this.ackTimer = setTimeout(() => {
      this.ackTimer = null;
      this.rawSend(this.frame(FrameType.Ack, 0, EMPTY));
    }, DELAYED_ACK_MS);
  }

  private async writeChunk(chunk: Uint8Array): Promise<void> {
    if (this.dead) throw new Error("session closed");
    await this.establishedPromise;
    if (chunk.length === 0) return;
    this.outChunks.push(chunk.slice()); // copy; held until flushed
    this.outLen += chunk.length;
    // Flush whole MTU-sized frames now (with flow control); buffer the remainder
    // for a short coalescing window so tiny writes ride in one frame.
    while (this.outLen >= MTU) {
      await this.waitForWindow();
      if (this.dead) throw new Error("session closed");
      // An ack that freed the window may already have flushed most of what was
      // buffered; don't send a short frame padded with zero bytes.
      if (this.outLen < MTU) break;
      this.flushOne(MTU);
    }
    if (this.outLen > 0) this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer || this.dead) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushPending();
    }, COALESCE_MS);
  }

  /** Emit buffered bytes as Data frames (respecting the send window). */
  private flushPending(): void {
    if (this.dead) return;
    while (this.outLen > 0 && this.inFlight() < SEND_WINDOW) {
      this.flushOne(Math.min(this.outLen, MTU));
    }
    if (this.outLen > 0) this.scheduleFlush(); // window full — retry shortly
  }

  /** Pull up to `n` buffered bytes into a single Data frame and send it. */
  private flushOne(n: number): void {
    const payload = new Uint8Array(n);
    let filled = 0;
    while (filled < n && this.outChunks.length > 0) {
      const head = this.outChunks[0];
      const take = Math.min(head.length, n - filled);
      payload.set(head.subarray(0, take), filled);
      filled += take;
      if (take === head.length) this.outChunks.shift();
      else this.outChunks[0] = head.subarray(take);
    }
    this.outLen -= filled;
    this.trackAndSend(this.frame(FrameType.Data, this.sendSeq++, payload));
  }

  // --- outbound reliability ---------------------------------------------

  private frame(type: FrameType, seq: number, payload: Uint8Array): Frame {
    return { session: this.id, type, seq, ack: this.recvNext - 1, payload };
  }

  /** Without a relay there's no point: whatever matters goes out when one is back. */
  private rawSend(frame: Frame): void {
    if (!this.dead && this.linkUp()) this.sink(frame);
  }

  private trackAndSend(frame: Frame): void {
    const entry: Unacked = { frame, attempts: 0, sentAt: Date.now(), timer: null };
    this.unacked.set(frame.seq, entry);
    this.rawSend(frame);
    this.arm(entry);
  }

  private arm(entry: Unacked): void {
    const rto = Math.min(RTO_INITIAL_MS * 2 ** entry.attempts, RTO_MAX_MS);
    entry.timer = setTimeout(() => {
      if (this.dead) return;
      if (!this.linkUp()) return this.arm(entry); // not the peer's fault
      if (entry.attempts >= RETRANSMIT_ATTEMPTS) {
        this.fail(new Error("peer unresponsive"));
        return;
      }
      entry.attempts++;
      entry.sentAt = Date.now();
      this.rawSend(entry.frame);
      this.arm(entry);
    }, rto);
  }

  /**
   * Start over with everything unconfirmed: send again now what is older than
   * `olderThanMs`. The rest may be on its way, so it gets the shortest wait,
   * not the long one it had backed off to.
   */
  private resend(olderThanMs: number): void {
    const now = Date.now();
    for (const entry of this.unacked.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.attempts = 0;
      if (now - entry.sentAt >= olderThanMs) {
        entry.sentAt = now;
        this.rawSend(entry.frame);
      }
      this.arm(entry);
    }
  }

  private clearAcked(ack: number): void {
    if (ack <= this.peerAck) return;
    this.peerAck = ack;
    for (const [seq, entry] of this.unacked) {
      if (seq <= ack) {
        if (entry.timer) clearTimeout(entry.timer);
        this.unacked.delete(seq);
      }
    }
    this.wakeWindow();
    if (this.outLen > 0) this.flushPending(); // freed window → send buffered bytes
  }

  private inFlight(): number {
    return this.sendSeq - 1 - Math.max(this.peerAck, 0);
  }

  private waitForWindow(): Promise<void> {
    if (this.inFlight() < SEND_WINDOW) return Promise.resolve();
    return new Promise((res) => this.windowWaiters.push(res));
  }

  private wakeWindow(): void {
    while (this.windowWaiters.length && this.inFlight() < SEND_WINDOW) {
      this.windowWaiters.shift()!();
    }
  }

  // --- liveness ----------------------------------------------------------

  private heard(): void {
    const silence = Date.now() - this.lastHeardAt;
    this.lastHeardAt = Date.now();
    this.unanswered = 0;
    this.checkWithin = null;
    this.stopAsking();
    // It's back after a gap: don't leave it waiting for a slow retransmit.
    if (silence >= RESEND_AFTER_MS) this.resend(IN_FLIGHT_MS);
  }

  private ping(): void {
    this.rawSend(this.frame(FrameType.Ping, 0, EMPTY));
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => this.beat(), HEARTBEAT_MS);
  }

  private beat(): void {
    const now = Date.now();
    if (this.role === "responder") {
      // Phones go quiet for a while (asleep, no signal) and come back.
      if (now - this.lastHeardAt >= KEEP_SILENT_MS) return this.fail(new Error("peer timed out"));
    } else if (this.downSince !== null) {
      if (now - this.downSince >= KEEP_SILENT_MS) this.fail(new Error("no relay for too long"));
      return;
    } else if (this.unanswered >= MISSED_PINGS_DEAD) {
      return this.fail(new Error("peer timed out"));
    }
    this.unanswered++;
    this.ping();
  }

  /** The asking part of `check()`; starts over whenever a relay comes back. */
  private ask(): void {
    this.stopAsking();
    if (this.checkWithin === null || !this.linkUp()) return;
    const within = this.checkWithin;
    this.ping();
    for (let at = CHECK_RETRY_MS; at < within; at += CHECK_RETRY_MS)
      this.checkTimers.push(setTimeout(() => this.ping(), at));
    this.checkTimers.push(
      setTimeout(() => this.fail(new Error("the peer didn't answer a check")), within),
    );
  }

  private stopAsking(): void {
    for (const t of this.checkTimers) clearTimeout(t);
    this.checkTimers = [];
  }

  private stopOpening(): void {
    if (this.openTimer) clearTimeout(this.openTimer);
    if (this.synTimer) clearInterval(this.synTimer);
    this.openTimer = this.synTimer = null;
  }

  // --- teardown ----------------------------------------------------------

  private onFin(): void {
    this.teardown();
  }

  private finish(): void {
    if (this.dead) return;
    this.flushPending(); // best-effort flush of buffered bytes before closing
    this.sink(this.frame(FrameType.Fin, 0, EMPTY));
    this.teardown();
  }

  private fail(err: Error): void {
    if (this.dead) return;
    // In case the peer is there after all: it needn't keep its half.
    this.sink(this.frame(FrameType.Fin, 0, EMPTY));
    if (!this.established) this.establishedReject(err);
    if (!this.readableClosed) {
      this.readableClosed = true;
      try {
        this.controller.error(err);
      } catch {
        /* already errored/closed */
      }
    }
    this.teardown();
  }

  private teardown(): void {
    if (this.dead) return;
    this.dead = true;
    if (!this.established) this.establishedReject(new Error("session closed"));
    this.stopOpening();
    this.stopAsking();
    for (const e of this.unacked.values()) if (e.timer) clearTimeout(e.timer);
    this.unacked.clear();
    if (this.ackTimer) clearTimeout(this.ackTimer);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.outChunks = [];
    this.outLen = 0;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (!this.readableClosed) {
      this.readableClosed = true;
      try {
        this.controller.close();
      } catch {
        /* already closed */
      }
    }
    const waiters = this.windowWaiters;
    this.windowWaiters = [];
    for (const w of waiters) w();
    this.closedResolve();
  }
}
