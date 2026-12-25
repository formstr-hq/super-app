/** Can this computer be reached from outside the home network? For the Devices page. */
import { isClockRefusal, type RelayLinkStatus } from "@formstr/nostr-transport";

import { routeKind } from "./connectionStats";

export interface Reachability {
  ok: boolean;
  title: string;
  text: string;
  relays: Array<{ host: string; listening: boolean; note: string }>;
}

const list = (items: string[]) =>
  items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  return minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
}

/**
 * "Listening" is only said of a relay that brought back this computer's own
 * test message; being connected isn't enough. Null if there's nothing to say
 * (no public relays, or a home node that doesn't report it).
 */
export function reachability(
  relayStatus: Record<string, RelayLinkStatus> | undefined,
  now: number,
): Reachability | null {
  const all = Object.entries(relayStatus ?? {}).filter(
    ([url, r]) => typeof r === "object" && routeKind(url) === "public",
  );
  if (!all.length) return null;

  const relays = all.map(([url, r]) => {
    const wrongClock = r.clockProblem ?? (isClockRefusal(r.lastError ?? "") ? r.lastError : null);
    return {
      host: url.replace(/^wss?:\/\//, ""),
      listening: r.listening,
      note: r.listening
        ? `Listening${r.lastHeardAt ? `, checked ${ago(r.lastHeardAt, now)}` : ""}`
        : wrongClock
          ? `Refuses this computer's messages: ${wrongClock}`
          : r.connected
            ? (r.lastError ?? "Connected, checking that messages arrive…")
            : `Not connected${r.lastError ? `: ${r.lastError}` : ""}`,
    };
  });
  const heard = relays.filter((r) => r.listening).map((r) => r.host);
  if (heard.length)
    return {
      ok: true,
      title: "Reachable away from home",
      text: `Listening on ${list(heard)}.`,
      relays,
    };

  const states = all.map(([, r]) => r);
  const text = states.some((r) => r.clockProblem)
    ? "This computer's clock is wrong, so relays refuse its messages. Set it to update automatically."
    : states.some((r) => r.connected && !r.lastError)
      ? "Checking that messages arrive…"
      : states.some((r) => r.connected)
        ? "Relays are connected, but messages don't arrive. Karm keeps trying."
        : "Can't reach any relay. Check this computer's internet. Karm keeps trying.";
  return { ok: false, title: "Not reachable away from home yet", text, relays };
}
