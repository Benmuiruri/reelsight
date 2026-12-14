import { ReelsightError } from "./errors.js";
import { parseTimeSpec, type Seconds } from "./time.js";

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

const DEFAULT_FPS = 12;
const MAX_FPS = 30;
const WHOLE_VIDEO_FPS = 4;
const MAX_PICTURES = 64;

/** Checks a motion request. The rate used never goes above the video's own; only a single range gets sheets. */
export function planMotion(
  text: string,
  {
    pictureSeconds,
    videoFps,
    fps: askedFps,
  }: { pictureSeconds: Seconds; videoFps: number; fps?: number | undefined },
): { start: Seconds; end: Seconds; fps: number; withSheets: boolean } {
  if (text === "all") {
    if (askedFps !== undefined) {
      throw new ReelsightError(
        "BAD_INPUT",
        `motion over the whole video always reads ${String(WHOLE_VIDEO_FPS)} pictures per second, so leave out --fps.`,
      );
    }
    const fps = Math.min(WHOLE_VIDEO_FPS, videoFps);
    return { start: 0 as Seconds, end: pictureSeconds, fps, withSheets: false };
  }
  const asked = askedFps ?? DEFAULT_FPS;
  if (!Number.isInteger(asked) || asked < 1 || asked > MAX_FPS) {
    throw new ReelsightError(
      "BAD_INPUT",
      `--fps must be a whole number from 1 to ${String(MAX_FPS)}.`,
    );
  }
  const refuse = (problem: string) =>
    new ReelsightError(
      "BAD_TIME",
      `"${text}": ${problem} motion reads one range, such as 1:30-1:40, or all.`,
    );
  if (text.includes("/"))
    throw refuse("motion reads every picture, so leave out /count.");
  const items = parseTimeSpec(text, { duration: pictureSeconds });
  const [item] = items;
  if (items.length > 1) throw refuse("motion reads only one range at a time.");
  if (item?.kind !== "range") throw refuse("a single time is not a range.");
  const fps = Math.min(asked, videoFps);
  const pictures = Math.ceil((item.end - item.start) * fps - 1e-6);
  if (pictures > MAX_PICTURES) {
    throw new ReelsightError(
      "BAD_INPUT",
      `"${text}" at ${String(fps)} pictures per second is ${String(pictures)} pictures, over the limit of ${String(MAX_PICTURES)}. Ask for a shorter range or a lower rate.`,
    );
  }
  return { start: item.start, end: item.end, fps, withSheets: true };
}
