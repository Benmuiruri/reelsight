import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ReelsightError } from "../domain/errors.js";
import type { GrayFrames } from "../domain/motion.js";
import type { ScanFrame } from "../domain/scan.js";
import { parseTime, roundToTenth, type Seconds } from "../domain/time.js";
import { run } from "./process.js";

interface Stream {
  codec_type: string;
  duration?: string;
  tags?: Record<string, string>;
  disposition?: { attached_pic?: number };
}

export async function probe(
  path: string,
  signal: AbortSignal,
): Promise<{ audioSeconds: Seconds | null; pictureSeconds: Seconds | null }> {
  const { stdout } = await run(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration:stream=codec_type,duration:stream_disposition=attached_pic:stream_tags",
      "-of",
      "json",
      path,
    ],
    { timeout: 30_000, signal },
  );
  const info = JSON.parse(stdout) as {
    format: { duration?: string };
    streams: Stream[];
  };
  const audio = info.streams.find((s) => s.codec_type === "audio");
  const picture = info.streams.find(
    (s) => s.codec_type === "video" && !isCoverArt(s),
  );
  const length = (stream: Stream | undefined): Seconds | null => {
    if (!stream) return null;
    for (const text of [
      stream.duration,
      lengthTag(stream),
      info.format.duration,
    ]) {
      const seconds = readSeconds(text);
      if (seconds !== null) return seconds;
    }
    throw new ReelsightError(
      "BAD_INPUT",
      `ffprobe cannot tell how long ${path} is. Copy it into an mp4 first: ffmpeg -i "${path}" -c copy out.mp4`,
    );
  };
  return { audioSeconds: length(audio), pictureSeconds: length(picture) };
}

/** Pictures per second of the first picture stream; the real average when ffprobe knows it. */
export async function frameRate(
  path: string,
  signal: AbortSignal,
): Promise<number> {
  const { stdout } = await run(
    "ffprobe",
    [
      ["-v", "error", "-select_streams", "v:0"],
      ["-show_entries", "stream=avg_frame_rate,r_frame_rate"],
      ["-of", "json", path],
    ].flat(),
    { timeout: 30_000, signal },
  );
  const [stream] = (
    JSON.parse(stdout) as {
      streams: { avg_frame_rate?: string; r_frame_rate?: string }[];
    }
  ).streams;
  for (const text of [stream?.avg_frame_rate, stream?.r_frame_rate]) {
    const [top, bottom] = (text ?? "").split("/").map(Number);
    const rate = (top ?? NaN) / (bottom ?? NaN);
    if (Number.isFinite(rate) && rate > 0) return rate;
  }
  throw new ReelsightError(
    "BAD_INPUT",
    `ffprobe cannot tell how many pictures per second ${path} has.`,
  );
}

function isCoverArt(stream: Stream): boolean {
  return stream.disposition?.attached_pic === 1;
}

function lengthTag(stream: Stream): string | undefined {
  const tags = stream.tags ?? {};
  return (
    tags.DURATION ??
    Object.entries(tags).find(([key]) => key.startsWith("DURATION-"))?.[1]
  );
}

function readSeconds(text: string | undefined): Seconds | null {
  if (text === undefined) return null;
  try {
    return parseTime(text);
  } catch {
    return null;
  }
}

export async function grabFrames(
  path: string,
  times: Seconds[],
  {
    height,
    pictureSeconds,
    dir,
    signal,
  }: {
    height: number;
    pictureSeconds: Seconds;
    dir: string;
    signal: AbortSignal;
  },
): Promise<{ at: Seconds; path: string }[]> {
  const options = { timeout: 60_000, signal };
  const lastSecond = pictureSeconds - 1;
  const grabbed = await fourAtATime(times, async (at) => {
    const out = join(dir, `${String(at)}.jpg`);
    const picture = ["-vf", `scale=-2:'min(${String(height)},ih)'`, out];
    const atTime = [
      "-ss",
      String(at),
      "-i",
      path,
      "-frames:v",
      "1",
      ...picture,
    ];
    const nearEnd =
      at > lastSecond && roundToTenth(at) <= roundToTenth(pictureSeconds);
    if (!nearEnd) {
      await ffmpeg(atTime, options);
      if (!existsSync(out)) {
        throw new ReelsightError(
          "PROCESS_FAILED",
          `ffmpeg wrote no picture at ${String(at)} s into ${out}.`,
        );
      }
    } else if (!(await tryFfmpeg(atTime, options)) || !existsSync(out)) {
      const lastFrame = [
        "-ss",
        String(Math.max(0, lastSecond)),
        "-i",
        path,
        "-map",
        "0:v:0",
      ];
      await ffmpeg([...lastFrame, "-update", "1", ...picture], options);
    }
    return existsSync(out) ? { at, path: out } : null;
  });
  return grabbed.filter((frame) => frame !== null);
}

const SCAN_STEP = 0.5;
const SCAN_PICTURE_BYTES = 9 * 8;

/** A 9x8 gray picture and a scene score every 0.5 s, from the 0.5 s mark at or before `start`, so overlapping ranges read the same frames. */
export async function scanFrames(
  path: string,
  range: { start: Seconds; end: Seconds },
  { dir, signal }: { dir: string; signal: AbortSignal },
): Promise<ScanFrame[]> {
  const start = Math.floor(range.start / SCAN_STEP) * SCAN_STEP;
  const length = range.end - start;
  // Scores go to a file named relative to dir, because a full path would need filter escaping.
  const filters = [
    `fps=${String(1 / SCAN_STEP)}`,
    "scale=64:-2",
    "select='gte(scene\\,0)'",
    "metadata=print:key=lavfi.scene_score:file=scores.txt",
    "scale=9:8",
    "format=gray",
  ];
  await ffmpeg(
    [
      ["-ss", String(start), "-t", String(length), "-i", path],
      ["-vf", filters.join(","), "-f", "rawvideo", "gray.raw"],
    ].flat(),
    { timeout: Math.max(60, length) * 1000, signal, cwd: dir },
  );
  const gray = await readFile(join(dir, "gray.raw"));
  const scores = await readFile(join(dir, "scores.txt"), "utf8");
  const frames = [
    ...scores.matchAll(/pts_time:([\d.]+)\s+lavfi\.scene_score=([\d.]+)/g),
  ];
  return frames
    .map(([, time, score], i) => ({
      at: (start + Number(time)) as Seconds,
      score: Number(score),
      gray: gray.subarray(i * SCAN_PICTURE_BYTES, (i + 1) * SCAN_PICTURE_BYTES),
    }))
    .filter((frame) => frame.gray.length === SCAN_PICTURE_BYTES);
}

const GRAY_WIDTH = 64;
const GRAY_HEIGHT = 36;

/** 64x36 gray pictures at `fps` from `range.start`; picture i is at range.start + i / fps. */
export async function grayFrames(
  path: string,
  range: { start: Seconds; end: Seconds },
  { fps, dir, signal }: { fps: number; dir: string; signal: AbortSignal },
): Promise<GrayFrames> {
  const length = range.end - range.start;
  const filters = [
    `fps=${String(fps)}`,
    `scale=${String(GRAY_WIDTH)}:${String(GRAY_HEIGHT)}`,
    "format=gray",
  ];
  // ffmpeg can drop the last picture that fits in the range, so read one step more and cut back.
  const readLength = length + 1 / fps;
  await ffmpeg(
    [
      ["-ss", String(range.start), "-t", String(readLength), "-i", path],
      ["-vf", filters.join(","), "-f", "rawvideo", "gray.raw"],
    ].flat(),
    { timeout: Math.max(60, readLength) * 1000, signal, cwd: dir },
  );
  const gray = await readFile(join(dir, "gray.raw"));
  const size = GRAY_WIDTH * GRAY_HEIGHT;
  const inRange = Math.ceil(length * fps - 1e-6);
  const read = Math.floor(gray.length / size);
  return {
    width: GRAY_WIDTH,
    height: GRAY_HEIGHT,
    pictures: Array.from({ length: Math.min(read, inRange) }, (_, i) =>
      gray.subarray(i * size, (i + 1) * size),
    ),
  };
}

/** Writes the first sound track as the 16 kHz mono wav whisper reads, and returns its path. */
export async function toWav(
  path: string,
  dir: string,
  { audioSeconds, signal }: { audioSeconds: Seconds; signal: AbortSignal },
): Promise<string> {
  const out = join(dir, "audio.wav");
  await ffmpeg(
    [
      ["-i", path, "-vn", "-map", "0:a:0"],
      ["-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", out],
    ].flat(),
    { timeout: Math.max(60, audioSeconds) * 1000, signal },
  );
  return out;
}

async function ffmpeg(
  args: string[],
  options: { timeout: number; signal: AbortSignal; cwd?: string },
): Promise<void> {
  await run("ffmpeg", ["-v", "error", "-y", ...args], options);
}

async function tryFfmpeg(
  args: string[],
  options: { timeout: number; signal: AbortSignal },
): Promise<boolean> {
  try {
    await ffmpeg(args, options);
    return true;
  } catch (error) {
    if (error instanceof ReelsightError && error.code === "PROCESS_FAILED") {
      return false;
    }
    throw error;
  }
}

async function fourAtATime<T, R>(
  items: T[],
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  let failure: { error: unknown } | undefined;
  const worker = async () => {
    while (!failure && next < items.length) {
      const i = next++;
      try {
        results[i] = await work(items[i] as T);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  if (failure) throw failure.error;
  return results;
}

export async function tileSheets(
  sheets: string[][],
  dir: string,
  signal: AbortSignal,
): Promise<string[]> {
  const paths: string[] = [];
  for (const [i, pictures] of sheets.entries()) {
    const out = join(dir, `sheet-${String(i + 1)}.jpg`);
    const inputs = pictures.flatMap((picture) => ["-i", picture]);
    const joined = pictures.map((_, j) => `[${String(j)}]`).join("");
    await ffmpeg(
      [
        ...inputs,
        "-filter_complex",
        `${joined}concat=n=${String(pictures.length)},tile=4x4`,
        "-frames:v",
        "1",
        out,
      ],
      { timeout: 60_000, signal },
    );
    paths.push(out);
  }
  return paths;
}
