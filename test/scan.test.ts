import { describe, expect, it } from "vitest";
import { parseRanges, planScan, sceneEnds } from "../src/domain/scan.js";
import type { Seconds } from "../src/domain/time.js";

const picture = (pixel: (row: number, column: number) => number) =>
  Uint8Array.from({ length: 72 }, (_, i) => pixel(Math.floor(i / 9), i % 9));

const brighterToTheRight = picture((_, column) => column * 10);
const darkerToTheRight = picture((_, column) => 80 - column * 10);
const everyThirdColumn = picture((_, column) => (column % 3) * 50);
/** Contrast 11: just under the limit of 12. */
const nearlyBlack = picture((row, column) => ((row + column) % 2) * 11);
/** Exactly 6 bits from brighterToTheRight: the top row dips and rises. */
const almostBrighterToTheRight = picture((row, column) =>
  row === 0 ? Math.abs(60 - column * 10) : column * 10,
);

/** Frames 0.5 s apart; each scene opens with a cut (score 1) and then holds at score 0.3, not a cut. */
function framesOf(scenes: { gray: Uint8Array; frames: number }[]) {
  return scenes
    .flatMap(({ gray, frames }, scene) =>
      Array.from({ length: frames }, (_, i) => ({
        score: i === 0 && scene > 0 ? 1 : 0.3,
        gray,
      })),
    )
    .map((frame, i) => ({ ...frame, at: (i * 0.5) as Seconds }));
}

describe("sceneEnds", () => {
  it("C11: a tile at the end of each scene, but none for scenes under 1 s, flat scenes or repeats", () => {
    const frames = framesOf([
      { gray: brighterToTheRight, frames: 4 }, // kept: ends at 1.5
      { gray: everyThirdColumn, frames: 1 }, // under 1 s
      { gray: nearlyBlack, frames: 3 }, // flat
      { gray: darkerToTheRight, frames: 3 }, // kept: ends at 5.0
      { gray: almostBrighterToTheRight, frames: 3 }, // repeat of the first scene
    ]);
    expect(sceneEnds(frames)).toEqual([1.5, 5]);
  });
});

describe("planScan", () => {
  it("C11: keeps every scene end, leaves no gap over 10 s, and fills the last sheet to 16", () => {
    const s = (n: number) => n as Seconds;
    const tiles = planScan({ start: s(100), end: s(260) }, [
      s(99.8),
      s(105),
      s(108),
      s(260),
    ]);
    expect(tiles).toHaveLength(32);
    expect(tiles).toEqual(expect.arrayContaining([105, 108]));
    const edges = [100, ...tiles, 260];
    const gaps = edges.slice(1).map((t, i) => t - (edges[i] ?? 0));
    expect(Math.max(...gaps)).toBeLessThanOrEqual(10);
    expect(Math.min(...gaps)).toBeGreaterThan(0);
  });
});

describe("parseRanges", () => {
  const length = 3600 as Seconds;

  it("reads all, and ranges in the time syntax frames uses", () => {
    expect(parseRanges("all", length)).toEqual([{ start: 0, end: 3600 }]);
    expect(parseRanges("50:00-60:00,1:30-2:00.5", length)).toEqual([
      { start: 3000, end: 3600 },
      { start: 90, end: 120.5 },
    ]);
  });

  it.each([
    ["50:00-61:00", "PAST_END"],
    ["2:00-1:00", "BAD_TIME"],
    ["1:00", "BAD_TIME"],
    ["1:00-2:00/8", "BAD_TIME"],
  ])("refuses %s with %s", (text, code) => {
    expect(() => parseRanges(text, length)).toThrow(
      expect.objectContaining({ code }) as Error,
    );
  });
});
