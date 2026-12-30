/** Numbers as they're said. The agent is asked to write them as words; this is for when it doesn't. */
const ONES =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS = "- - twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const BIG: [number, string][] = [
  [1e12, "trillion"],
  [1e9, "billion"],
  [1e6, "million"],
  [1e3, "thousand"],
  [100, "hundred"],
];

export function cardinal(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? ` ${ONES[n % 10]}` : "");
  for (const [size, name] of BIG)
    if (n >= size) {
      const rest = n % size;
      const and = rest && rest < 100 ? "and " : "";
      return `${cardinal(Math.floor(n / size))} ${name}${rest ? ` ${and}${cardinal(rest)}` : ""}`;
    }
  return String(n);
}

const digits = (s: string) => [...s].map((d) => ONES[Number(d)]).join(" ");

/** "1,234.5" and the like. Anything too long to be a quantity is read digit by digit. */
export function decimal(text: string): string {
  const [whole, part] = text.replace(/,/g, "").split(".");
  const said =
    whole.length > 12 || /^0\d/.test(whole) ? digits(whole) : cardinal(Number(whole || 0));
  return part ? `${said} point ${digits(part)}` : said;
}

export function year(n: number): string {
  const low = n % 100;
  if (n >= 2000 && n < 2010) return cardinal(n).replace(" and ", " ");
  if (!low) return n % 1000 ? `${cardinal(n / 100)} hundred` : cardinal(n);
  return `${cardinal(Math.floor(n / 100))} ${low < 10 ? "oh " : ""}${cardinal(low)}`;
}

const ORDINAL: Record<string, string> = {
  one: "first",
  two: "second",
  three: "third",
  five: "fifth",
  eight: "eighth",
  nine: "ninth",
  twelve: "twelfth",
};

export function ordinal(n: number): string {
  return cardinal(n).replace(
    /[a-z]+$/,
    (w) => ORDINAL[w] ?? (w.endsWith("y") ? `${w.slice(0, -1)}ieth` : `${w}th`),
  );
}

const UNITS: Record<string, string> = {
  ms: "milliseconds",
  kb: "kilobytes",
  mb: "megabytes",
  gb: "gigabytes",
  tb: "terabytes",
  km: "kilometres",
  kg: "kilograms",
  min: "minutes",
  mins: "minutes",
  sec: "seconds",
  secs: "seconds",
  hrs: "hours",
};
const SIZE: Record<string, string> = { k: "thousand", m: "million", b: "billion" };
const NUM = String.raw`\d[\d,]*(?:\.\d+)?`;

export function sayNumbers(text: string): string {
  return (
    text
      .replace(/\b(\d{1,2}):(\d{2})\b/g, (all, h: string, m: string) =>
        Number(h) > 23 || Number(m) > 59
          ? all
          : `${cardinal(Number(h))} ${m === "00" ? "o'clock" : Number(m) < 10 ? `oh ${cardinal(Number(m))}` : cardinal(Number(m))}`,
      )
      // Versions: 1.2.3
      .replace(/\bv?(\d+(?:\.\d+){2,})\b/g, (_, v: string) =>
        v.split(".").map(decimal).join(" point "),
      )
      .replace(new RegExp(String.raw`\$(${NUM})([kmb]\b)?`, "gi"), (_, n: string, s?: string) => {
        const [d, c] = n.split(".");
        if (!s && c?.length === 2)
          return `${decimal(d)} dollars${Number(c) ? ` and ${cardinal(Number(c))} cents` : ""}`;
        return `${decimal(n)} ${s ? `${SIZE[s.toLowerCase()]} ` : ""}dollar${n === "1" && !s ? "" : "s"}`;
      })
      .replace(
        new RegExp(String.raw`\b(${NUM})\s?%`, "g"),
        (_, n: string) => `${decimal(n)} percent`,
      )
      .replace(/\b(\d+)(?:st|nd|rd|th)\b/gi, (_, n: string) => ordinal(Number(n)))
      .replace(
        new RegExp(String.raw`\b(${NUM})\s?(${Object.keys(UNITS).join("|")})\b`, "gi"),
        (_, n: string, u: string) => {
          const unit = UNITS[u.toLowerCase()];
          return `${decimal(n)} ${n === "1" ? unit.slice(0, -1) : unit}`;
        },
      )
      .replace(new RegExp(String.raw`\b(${NUM})([kmb])\b`, "gi"), (_, n: string, s: string) => {
        return `${decimal(n)} ${SIZE[s.toLowerCase()]}`;
      })
      .replace(/\b(\d+)\s?[-–]\s?(\d+)\b/g, (_, a: string, b: string) => `${a} to ${b}`)
      .replace(/(^|\s)[-−](?=\d)/g, "$1minus ")
      .replace(/#(?=\d)/g, "number ")
      .replace(/\b(?:1[1-9]|20)\d\d\b(?![.,]\d)/g, (n) => year(Number(n)))
      .replace(new RegExp(NUM, "g"), (n) => {
        const end = /,+$/.exec(n)?.[0] ?? "";
        return ` ${decimal(n.slice(0, n.length - end.length))}${end} `;
      })
  );
}
