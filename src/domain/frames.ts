import {
  parseTimeSpec,
  roundToTenth,
  type Seconds,
  type TimeItem,
} from "./time.js";

export function planFrames(spec: string, duration: Seconds): Seconds[] {
  const times = parseTimeSpec(spec, { duration })
    .flatMap(frameTimes)
    .map(roundToTenth);
  return [...new Set(times)].sort((a, b) => a - b);
}

function frameTimes(item: TimeItem): Seconds[] {
  if (item.kind === "at") return [item.at];
  const gap = (item.end - item.start) / item.count;
  return Array.from(
    { length: item.count },
    (_, i) => (item.start + gap * i + gap / 2) as Seconds,
  );
}
