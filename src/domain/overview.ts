import type { Seconds } from "./time.js";

const TILES_PER_SHEET = 16;
const SECONDS_PER_SHEET = 160;
const MAX_SHEETS = 6;

export function planOverview(pictureSeconds: Seconds): Seconds[] {
  const sheets = Math.min(
    MAX_SHEETS,
    Math.max(1, Math.round(pictureSeconds / SECONDS_PER_SHEET)),
  );
  const count = sheets * TILES_PER_SHEET;
  const gap = pictureSeconds / count;
  return Array.from(
    { length: count },
    (_, i) => (gap * i + gap / 2) as Seconds,
  );
}

export interface Tile {
  at: Seconds;
  position: number;
}

export function layoutSheets(
  times: Seconds[],
  grabbed: Seconds[],
): { sheets: Tile[][]; leftOut: Seconds[] } {
  const got = new Set(grabbed);
  const kept = times.filter((t) => got.has(t));
  const sheets: Tile[][] = [];
  for (let i = 0; i < kept.length; i += TILES_PER_SHEET) {
    sheets.push(
      kept
        .slice(i, i + TILES_PER_SHEET)
        .map((at, j) => ({ at, position: j + 1 })),
    );
  }
  return { sheets, leftOut: times.filter((t) => !got.has(t)) };
}
