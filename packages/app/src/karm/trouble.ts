/** Why there's no connection to the computer, as exactly as this device can tell. */
import { relayKey, type RelayLinkStatus } from "@formstr/nostr-transport";

import { isDesktopApp } from "./platform";

export type Trouble =
  /** This device has no network. */
  | "offline"
  /** It has one, but no relay can be reached (no internet, or a sign-in page). */
  | "no-relay"
  /** Relays refuse our messages because of their time. */
  | "clock"
  /** We can send, but nothing comes back. */
  | "computer";

export function diagnose(
  relays: string[],
  status: Record<string, RelayLinkStatus>,
  hasNetwork: boolean,
): Trouble {
  const up = relays.map((r) => status[relayKey(r)]).filter((s) => s?.connected);
  if (!up.length) return hasNetwork ? "no-relay" : "offline";
  return up.every((s) => s.clockProblem) ? "clock" : "computer";
}

const isPhone = () => /Android|iPhone/.test(navigator.userAgent);
export const thisDevice = () => (isPhone() ? "This phone" : "This device");

/** To start a sentence; a computer's real name stays as it is. */
const capital = (name: string) => name.replace(/^your /, "Your ");

/** For the status line. */
export function troubleLabel(trouble: Trouble, computer: string): string {
  switch (trouble) {
    case "offline":
      return `${thisDevice()} is offline`;
    case "no-relay":
      return "Can't reach any relay";
    case "clock":
      return `${thisDevice()}'s clock is wrong`;
    case "computer":
      return `${capital(computer)} isn't answering`;
  }
}

/** The whole story, with what to do about it. */
export function troubleText(trouble: Trouble, computer: string): string {
  const it = thisDevice();
  switch (trouble) {
    case "offline":
      return `${it} is offline. Karm connects again when it's back.`;
    case "no-relay":
      return `Can't reach any relay. Check ${it.toLowerCase()}'s internet. Karm keeps trying.`;
    case "clock":
      return `${it}'s clock is wrong, so relays refuse its messages. Set it to update automatically.`;
    case "computer":
      return isDesktopApp()
        ? "Karm's service on this computer isn't answering. Karm keeps trying."
        : `${capital(computer)} isn't answering. It may be off or asleep, or ${it.toLowerCase()} was removed from it. Karm keeps trying.`;
  }
}
