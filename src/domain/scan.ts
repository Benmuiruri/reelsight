import { ReelsightError } from "./errors.js";
import { parseTimeSpec, type Seconds } from "./time.js";

export interface Range {
  start: Seconds;
  end: Seconds;
}

/** `all`, or ranges such as `50:00-60:00,1:30-2:00`. Scan picks its own tiles, so a /count is refused. */
export function parseRanges(text: string, pictureSeconds: Seconds): Range[] {
  if (text === "all") return [{ start: 0 as Seconds, end: pictureSeconds }];
  const refuse = (problem: string) =>
    new ReelsightError(
      "BAD_TIME",
      `"${text}": ${problem} Give ranges such as 50:00-60:00, or all.`,
    );
  if (text.includes("/")) {
    throw refuse("scan chooses its own tiles, so leave out /count.");
  }
  return parseTimeSpec(text, { duration: pictureSeconds }).map((item) => {
    if (item.kind === "at") throw refuse("a single time is not a range.");
    return { start: item.start, end: item.end };
  });
}

/** A frame sampled for scan: its scene score and a 9x8 gray picture, row by row. */
export interface ScanFrame {
  at: Seconds;
  score: number;
  gray: Uint8Array;
}

const CUT_SCORE = 0.3;
const MIN_SCENE_FRAMES = 2; // under 1 s at 2 frames per second
const MIN_CONTRAST = 12;
const MAX_REPEAT_BITS = 6;

/** The time of the last frame of each scene worth a tile. */
export function sceneEnds(frames: ScanFrame[]): Seconds[] {
  const scenes: ScanFrame[][] = [];
  for (const frame of frames) {
    const scene = scenes.at(-1);
    if (scene && frame.score <= CUT_SCORE) scene.push(frame);
    else scenes.push([frame]);
  }
  const kept: boolean[][] = [];
  const ends: Seconds[] = [];
  for (const scene of scenes) {
    const last = scene.at(-1);
    if (!last || scene.length < MIN_SCENE_FRAMES) continue;
    if (Math.max(...last.gray) - Math.min(...last.gray) < MIN_CONTRAST)
      continue;
    const hash = pictureHash(last.gray);
    if (kept.some((other) => bitsApart(hash, other) <= MAX_REPEAT_BITS))
      continue;
    kept.push(hash);
    ends.push(last.at);
  }
  return ends;
}

/** 64 bits: is each pixel brighter than the one to its right? */
function pictureHash(gray: Uint8Array): boolean[] {
  return Array.from({ length: 64 }, (_, i) => {
    const pixel = Math.floor(i / 8) * 9 + (i % 8);
    return (gray[pixel] ?? 0) > (gray[pixel + 1] ?? 0);
  });
}

function bitsApart(a: boolean[], b: boolean[]): number {
  return a.filter((bit, i) => bit !== b[i]).length;
}

const MAX_GAP = 10;
const TILES_PER_SHEET = 16;

/** Scene ends in the range, plus evenly spaced tiles so no gap is over MAX_GAP and the last sheet is full. */
export function planScan(
  range: { start: Seconds; end: Seconds },
  ends: Seconds[],
): Seconds[] {
  const inside = ends
    .filter((t) => range.start <= t && t < range.end)
    .sort((a, b) => a - b);
  const edges = [range.start, ...inside, range.end];
  const gaps = edges.slice(1).map((end, i) => {
    const start = edges[i] ?? range.start;
    return {
      start,
      end,
      added: Math.max(0, Math.ceil((end - start) / MAX_GAP) - 1),
    };
  });
  const spacing = (gap: (typeof gaps)[number]) =>
    (gap.end - gap.start) / (gap.added + 1);
  const count = inside.length + gaps.reduce((sum, g) => sum + g.added, 0);
  const sheetsFull =
    Math.max(1, Math.ceil(count / TILES_PER_SHEET)) * TILES_PER_SHEET;
  for (let missing = sheetsFull - count; missing > 0; missing--) {
    const widest = gaps.reduce((best, g) =>
      spacing(g) > spacing(best) ? g : best,
    );
    widest.added++;
  }
  const fillTiles = gaps.flatMap((g) =>
    Array.from(
      { length: g.added },
      (_, j) =>
        (g.start + ((g.end - g.start) * (j + 1)) / (g.added + 1)) as Seconds,
    ),
  );
  return [...inside, ...fillTiles].sort((a, b) => a - b);
}
