import type { Seconds } from "./time.js";

/** Gray pictures of one size, each row by row, one byte per pixel. */
export interface GrayFrames {
  width: number;
  height: number;
  pictures: Uint8Array[];
}

export interface Point {
  x: number;
  y: number;
}

const BRIGHTNESS_STEP = 10;

/** For each pair of neighbouring pictures: the share of pixels that changed, and where. */
export function motionEnergy({ width, height, pictures }: GrayFrames): {
  energy: number[];
  centres: (Point | null)[];
} {
  const energy: number[] = [];
  const centres: (Point | null)[] = [];
  pictures.slice(1).forEach((picture, step) => {
    const before = pictures[step] ?? picture;
    let changed = 0;
    let columns = 0;
    let rows = 0;
    picture.forEach((brightness, pixel) => {
      if (
        Math.abs(brightness - (before[pixel] ?? brightness)) <= BRIGHTNESS_STEP
      )
        return;
      changed++;
      columns += pixel % width;
      rows += Math.floor(pixel / width);
    });
    energy.push(changed / picture.length);
    // Measured from the middle of each pixel, so a change of the whole picture lands on 0.5, 0.5.
    centres.push(
      changed === 0
        ? null
        : {
            x: (columns / changed + 0.5) / width,
            y: (rows / changed + 0.5) / height,
          },
    );
  });
  return { energy, centres };
}

export interface Segment {
  start: Seconds;
  end: Seconds;
  peak: Seconds;
}

/** A fixed share of changed pixels: film grain stays under it, a small moving thing stays over it. */
const ENERGY_FLOOR = 0.01;
const MIN_SEGMENT_STEPS = 2;

/** Stretches of movement, in seconds from the first picture. Step i compares picture i with picture i + 1. */
export function movementSegments(energy: number[], fps: number): Segment[] {
  const segments: Segment[] = [];
  let first: number | null = null;
  let peak = 0;
  // One quiet step is added at the end, so a run still going at the last step is closed too.
  [...energy, 0].forEach((level, step) => {
    if (level > ENERGY_FLOOR) {
      if (first === null) {
        first = step;
        peak = step;
      }
      if (level > (energy[peak] ?? 0)) peak = step;
      return;
    }
    if (first !== null && step - first >= MIN_SEGMENT_STEPS) {
      segments.push({
        start: (first / fps) as Seconds,
        end: (step / fps) as Seconds,
        peak: ((peak + 0.5) / fps) as Seconds,
      });
    }
    first = null;
  });
  return segments;
}
