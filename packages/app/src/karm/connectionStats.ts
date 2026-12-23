/**
 * What the connection to your computer is really doing, for anyone who wants
 * to look: which relays carry it, whether each is up, how fast each accepts
 * what we send, and which one delivered the latest message from the computer.
 *
 * Every message goes out over all the relays at once (your computer's own
 * relay on the home network, plus public ones) and the first copy to arrive
 * wins. This records which that was.
 */
import { create } from "zustand";

export type RouteKind = "this-computer" | "home-network" | "public";

export interface RelayStats {
  url: string;
  kind: RouteKind;
  connected: boolean;
  /** Messages it accepted / refused or timed out on. */
  sent: number;
  failed: number;
  /** How long it took to accept our last message, ms. */
  lastSendMs: number | null;
  lastError: string | null;
  /** Messages from the computer that arrived here first. */
  firstDeliveries: number;
  lastDeliveryAt: number | null;
}

interface ConnectionStats {
  relays: Record<string, RelayStats>;
  /** The relay that delivered the latest message from the computer, and when. */
  last: { url: string; at: number } | null;
}

export const useConnectionStats = create<ConnectionStats>(() => ({ relays: {}, last: null }));

const PRIVATE_HOST =
  /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|\[?f[cd][0-9a-f]{2}:|[^.]+\.local$|[^.]+$)/i;

export function routeKind(url: string): RouteKind {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return "public";
  }
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1")
    return "this-computer";
  if (PRIVATE_HOST.test(host)) return "home-network";
  return "public";
}

export const ROUTE_LABEL: Record<RouteKind, string> = {
  "this-computer": "This computer",
  "home-network": "Home network (direct)",
  public: "Public relay",
};

const norm = (url: string) => url.replace(/\/+$/, "");

function update(url: string, change: (r: RelayStats) => Partial<RelayStats>): void {
  const key = norm(url);
  useConnectionStats.setState((s) => {
    const prev: RelayStats = s.relays[key] ?? {
      url: key,
      kind: routeKind(key),
      connected: false,
      sent: 0,
      failed: 0,
      lastSendMs: null,
      lastError: null,
      firstDeliveries: 0,
      lastDeliveryAt: null,
    };
    return { relays: { ...s.relays, [key]: { ...prev, ...change(prev) } } };
  });
}

export function recordSend(url: string, ms: number, error?: string): void {
  update(url, (r) =>
    error
      ? { failed: r.failed + 1, lastError: error }
      : { sent: r.sent + 1, lastSendMs: Math.round(ms), lastError: null, connected: true },
  );
}

export function recordDelivery(url: string): void {
  const at = Date.now();
  update(url, (r) => ({ firstDeliveries: r.firstDeliveries + 1, lastDeliveryAt: at }));
  useConnectionStats.setState({ last: { url: norm(url), at } });
}

export function recordConnections(status: Map<string, boolean>, relays: string[]): void {
  for (const url of relays)
    update(url, () => ({ connected: !!status.get(norm(url)) || !!status.get(norm(url) + "/") }));
}

/** Forget relays that aren't in use any more (e.g. after re-pairing). */
export function keepOnly(relays: string[]): void {
  const keep = new Set(relays.map(norm));
  useConnectionStats.setState((s) => ({
    relays: Object.fromEntries(Object.entries(s.relays).filter(([k]) => keep.has(k))),
  }));
}
