import { fetchEventsForUser } from "@formstr/agent/services/calendar/discovery";
import { newestByCoordinate } from "@formstr/calendar-sdk";
import { nostrRuntime, relayManager } from "@formstr/core";

import type { AppCalendarEvent } from "./types";

export interface PublicCalendar {
  address: string;
  title: string;
  description: string;
  members: Set<string>;
}

export function eventAddress(event: AppCalendarEvent) {
  return `${event.kind}:${event.user}:${event.id}`;
}

async function fetchPublicCalendars(): Promise<PublicCalendar[]> {
  // NIP-52 public collections. The user's encrypted calendar lists are separate.
  const rows = await nostrRuntime.querySync(relayManager.getRelaysForModule("calendar"), {
    kinds: [31924],
    limit: 100,
  });
  const calendars: PublicCalendar[] = [];
  for (const [address, row] of newestByCoordinate(rows)) {
    const title = row.tags.find(([tag]) => tag === "title" || tag === "name")?.[1];
    if (!title) continue;
    calendars.push({
      address,
      title,
      description: row.content,
      members: new Set(row.tags.filter(([tag]) => tag === "a").map(([, ref]) => ref)),
    });
  }
  return calendars;
}

export async function fetchPublicDirectory() {
  const [events, calendars] = await Promise.all([
    fetchEventsForUser({ since: 0, limit: 250 }),
    fetchPublicCalendars().catch(() => []),
  ]);
  return { events: events.filter((event) => !event.isPrivate), calendars };
}
