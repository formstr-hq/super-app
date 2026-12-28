/** The times of a scheduled task, between cron (what the computer keeps) and plain choices. */
export type Every = "hour" | "day" | "weekdays" | "week" | "custom";

export interface Times {
  every: Every;
  /** "09:30"; for every hour only its minutes count. */
  time: string;
  /** 0 is Sunday. */
  day: number;
  /** As written, for custom times. */
  cron: string;
}

export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const DEFAULT: Times = { every: "day", time: "09:00", day: 1, cron: "0 9 * * *" };

export function cronOf({ every, time, day, cron }: Times): string {
  if (every === "custom") return cron.trim();
  const [hour, minute] = time.split(":").map(Number);
  if (every === "hour") return `${minute} * * * *`;
  return `${minute} ${hour} * * ${every === "day" ? "*" : every === "week" ? day : "1-5"}`;
}

export function timesOf(cron: string | undefined): Times {
  if (!cron) return DEFAULT;
  const custom: Times = { ...DEFAULT, every: "custom", cron };
  const [, minute, hour, days] = /^(\d{1,2}) (\d{1,2}|\*) \* \* (\*|1-5|[0-6])$/.exec(cron) ?? [];
  if (!minute) return custom;
  const at = (h: string) => `${h.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  if (hour === "*") return days === "*" ? { ...custom, every: "hour", time: at("9") } : custom;
  const time = at(hour);
  if (days === "*") return { ...custom, every: "day", time };
  if (days === "1-5") return { ...custom, every: "weekdays", time };
  return { ...custom, every: "week", time, day: Number(days) };
}

/** "every weekday at 09:00" */
export function describeTimes(cron: string): string {
  const { every, time, day } = timesOf(cron);
  switch (every) {
    case "hour":
      return `every hour at ${time.slice(2)}`;
    case "day":
      return `every day at ${time}`;
    case "weekdays":
      return `every weekday at ${time}`;
    case "week":
      return `every ${DAYS[day]} at ${time}`;
    case "custom":
      return `at set times (${cron})`;
  }
}
