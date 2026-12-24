import { FrameType, type Frame } from "./frame";
import { Session, newSessionId } from "./session";
import type { Allowlist, Listener, NostrDuplex, TransportOptions } from "./types";
import { Wire } from "./wire";

/** Not a session: a frame with this id is about every session with its sender. */
const EVERY_SESSION = "0".repeat(32);
/** How long closing waits for the goodbyes to leave. */
const GOODBYE_MS = 1_500;
/** Answer strays of one unknown session at most this often. */
const STRAY_MS = 1_000;

/**
 * Edge side: open a duplex to a home node identified by its pubkey. Rejects if
 * it doesn't answer in 12 s.
 *
 * The returned {@link NostrDuplex} is all the consumer touches. On the edge
 * (e.g. browser) it just carries bytes; nothing here knows those bytes are ACP.
 */
export async function connect(
  opts: TransportOptions,
  target: { to: string },
): Promise<NostrDuplex> {
  const wire = new Wire(opts);
  const { runtime, relays } = opts;
  const sessionId = newSessionId();
  const session = new Session({
    peer: target.to,
    role: "initiator",
    sessionId,
    send: (frame) => {
      void wire.send(target.to, frame).catch(() => {});
    },
    linkUp: () => runtime.reachable?.(relays) ?? true,
  });
  const unwatch = runtime.onReachable?.(relays, (up) => session.linkChanged(up));
  const unsubscribe = wire.subscribe((sender, frame) => {
    if (sender !== target.to) return;
    // It just started, so it may not know our session. Ask: if not, it says so.
    if (frame.session === EVERY_SESSION) session.check();
    else if (frame.session === sessionId) session.deliver(frame);
  });
  void session.duplex.closed.finally(() => {
    unsubscribe();
    unwatch?.();
  });
  await session.start();
  return session.duplex;
}

/**
 * Home-node side: accept inbound sessions from allowlisted peers.
 *
 * `allow` is the npub whitelist — every inbound frame carries a signature-
 * verified sender, checked here before a session is created. The receiving
 * consumer (see onConnection) pipes the duplex into the harness's ACP stdio;
 * the transport stays ACP-agnostic.
 */
export function listen(opts: TransportOptions, allow: Allowlist): Listener {
  const wire = new Wire(opts);
  const { runtime, relays } = opts;
  const sessions = new Map<string, Session>(); // key: `${sender}:${sessionId}`
  const handlers: Array<(d: NostrDuplex) => void> = [];
  const sending = new Set<Promise<void>>();
  const strays = new Map<string, number>();

  const send = (to: string, frame: Frame): Promise<void> => {
    const sent = wire.send(to, frame).catch(() => {});
    sending.add(sent);
    void sent.finally(() => sending.delete(sent));
    return sent;
  };

  /**
   * A paired device uses a session we don't have (we restarted, or gave up on
   * it): say so, and it opens a new one at once. Never in answer to an Ack or a
   * Fin, or two sides without a session could go on forever.
   */
  const refuseStray = (sender: string, key: string, frame: Frame) => {
    if (frame.type !== FrameType.Data && frame.type !== FrameType.Ping) return;
    const now = Date.now();
    if (now - (strays.get(key) ?? 0) < STRAY_MS) return;
    for (const [k, at] of strays) if (now - at >= STRAY_MS) strays.delete(k);
    strays.set(key, now);
    void send(sender, {
      session: frame.session,
      type: FrameType.Fin,
      seq: 0,
      ack: 0,
      payload: new Uint8Array(0),
    });
  };

  const unsubscribe = wire.subscribe(async (sender, frame) => {
    if (!(await allow(sender))) return; // reject non-whitelisted peers silently
    const key = `${sender}:${frame.session}`;
    let session = sessions.get(key);
    if (!session) {
      if (frame.type !== FrameType.Syn) return refuseStray(sender, key, frame);
      session = new Session({
        peer: sender,
        role: "responder",
        sessionId: frame.session,
        send: (f) => void send(sender, f),
        linkUp: () => runtime.reachable?.(relays) ?? true,
      });
      const created = session;
      const unwatch = runtime.onReachable?.(relays, (up) => created.linkChanged(up));
      sessions.set(key, session);
      void session.duplex.closed.finally(() => {
        sessions.delete(key);
        unwatch?.();
      });
      for (const h of handlers) h(session.duplex);
    }
    session.deliver(frame);
  });

  return {
    onConnection(handler) {
      handlers.push(handler);
    },
    async announce(peers) {
      await Promise.all(
        peers.map((peer) =>
          send(peer, {
            session: EVERY_SESSION,
            type: FrameType.Ping,
            seq: 0,
            ack: 0,
            payload: new Uint8Array(0),
          }),
        ),
      );
    },
    async close() {
      unsubscribe();
      await Promise.all([...sessions.values()].map((s) => s.close().catch(() => {})));
      sessions.clear();
      await Promise.race([
        Promise.all(sending),
        new Promise<void>((resolve) => setTimeout(resolve, GOODBYE_MS)),
      ]);
    },
  };
}
