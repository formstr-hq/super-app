import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

const TICK_MS = 5_000;
/** A tick this late means the computer was asleep. */
const ASLEEP_MS = 15_000;

/** Networks between containers come and go with them, and relays aren't reached through them. */
const CONTAINERS = /^(docker|podman|veth|virbr|cni|br-[0-9a-f]{12}$)/;

/** This machine's addresses, as one comparable string (link-local ones don't matter). */
export function addresses(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string {
  return Object.entries(interfaces)
    .flatMap(([name, list]) => (CONTAINERS.test(name) ? [] : (list ?? [])))
    .filter((a) => !a.internal && !a.address.startsWith("fe80"))
    .map((a) => a.address)
    .sort()
    .join(" ");
}

/**
 * Call `onWake` when the computer wakes from sleep or its network changes:
 * the moments when open connections are probably dead without anyone saying so.
 */
export function watchWake(
  onWake: (why: "sleep" | "network") => void,
  readAddresses: () => string = () => addresses(),
): () => void {
  let last = Date.now();
  let known = readAddresses();
  const timer = setInterval(() => {
    const now = Date.now();
    const late = now - last - TICK_MS;
    last = now;
    const current = readAddresses();
    const moved = current !== known;
    known = current;
    if (late > ASLEEP_MS) onWake("sleep");
    else if (moved) onWake("network");
  }, TICK_MS);
  return () => clearInterval(timer);
}
