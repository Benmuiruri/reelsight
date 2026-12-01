import { ReelsightError } from "./errors.js";

export type Seconds = number & { readonly __brand: "Seconds" };

export type TimeItem =
  | { kind: "at"; at: Seconds }
  | { kind: "range"; start: Seconds; end: Seconds; count: number };

export function parseTimeSpec(
  spec: string,
  { duration }: { duration: Seconds },
): TimeItem[] {
  // ponytail: only the full h:mm:ss,mmm srt form is caught; "8:14,500" stays a two-time list.
  const srt = /\d+:\d\d:\d\d,\d{3}(?!\d)/.exec(spec);
  if (srt) {
    throw new ReelsightError(
      "BAD_TIME",
      `"${srt[0]}" uses a comma for fractions; use a dot (${srt[0].replace(",", ".")}). Commas separate times.`,
    );
  }
  const items = spec.split(",").map(parseItem);
  for (const item of items) {
    const last = item.kind === "at" ? item.at : item.end;
    if (toTenths(last) > toTenths(duration)) {
      throw new ReelsightError(
        "PAST_END",
        `${formatTime(last)} is past the end of the video, which is ${formatTime(duration)} long.`,
      );
    }
  }
  return items;
}

function parseItem(item: string): TimeItem {
  const [times = "", countText, ...extra] = item.split("/");
  const dash = times.indexOf("-");
  if (countText !== undefined && (dash <= 0 || extra.length > 0)) {
    throw new ReelsightError(
      "BAD_TIME",
      `"${item}": use one /count after a range, as in 10:00-20:00/12.`,
    );
  }
  if (dash <= 0) return { kind: "at", at: parseTime(times) };
  const count = countText === undefined ? 4 : Number(countText);
  if (!/^\d+$/.test(countText ?? "4") || count < 1 || count > 40) {
    throw new ReelsightError(
      "BAD_TIME",
      `"${item}": the count after / must be a whole number from 1 to 40.`,
    );
  }
  const start = parseTime(times.slice(0, dash));
  const end = parseTime(times.slice(dash + 1));
  if (end <= start) {
    throw new ReelsightError(
      "BAD_TIME",
      `"${item}": a range must end after it starts.`,
    );
  }
  return { kind: "range", start, end, count };
}

export function parseTime(text: string): Seconds {
  const parts = text.split(":");
  const last = parts.length - 1;
  const valid =
    parts.length <= 3 &&
    parts.every((part, i) =>
      (i === last ? /^\d+(\.\d+)?$/ : /^\d+$/).test(part),
    ) &&
    parts.slice(1).every((part) => Number(part) < 60);
  if (!valid) {
    throw new ReelsightError(
      "BAD_TIME",
      `"${text}" is not a time. Use seconds (494), m:ss (8:14) or h:mm:ss (1:02:05.5).`,
    );
  }
  return parts.reduce((total, part) => total * 60 + Number(part), 0) as Seconds;
}

function toTenths(seconds: Seconds): number {
  return Math.round(seconds * 10);
}

export function roundToTenth(seconds: Seconds): Seconds {
  return (toTenths(seconds) / 10) as Seconds;
}

export function formatTime(seconds: Seconds): string {
  const tenths = toTenths(seconds);
  const minutes = Math.floor(tenths / 600);
  const rest = (tenths % 600) / 10;
  return `${String(minutes).padStart(2, "0")}:${rest.toFixed(1).padStart(4, "0")}`;
}
