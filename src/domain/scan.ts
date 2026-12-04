import type { Seconds } from "./time.js";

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
