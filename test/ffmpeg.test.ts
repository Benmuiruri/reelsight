import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  grabFrames,
  probe,
  scanFrames,
  tileSheets,
} from "../src/adapters/ffmpeg.js";
import type { Seconds } from "../src/domain/time.js";
import { makeFixture } from "./fixtures.js";

const signal = new AbortController().signal;
const newDir = () => mkdtemp(join(tmpdir(), "reelsight-test-"));

describe("probe", () => {
  it("C8: the picture length covers the whole picture, past the audio or with no audio", async () => {
    for (const file of [
      "long-picture.mp4",
      "long-picture.mkv",
      "language-tags.mkv",
    ] as const) {
      const longPicture = await probe(await makeFixture(file), signal);
      expect(longPicture.pictureSeconds).toBeCloseTo(5, 1);
      expect(longPicture.audioSeconds).toBeCloseTo(2, 1);
    }

    const silent = await probe(await makeFixture("silent.mp4"), signal);
    expect(silent.pictureSeconds).toBeCloseTo(3, 1);
    expect(silent.audioSeconds).toBeNull();
  });

  it("C9: a file whose length ffprobe does not know is rejected, never given a made-up length", async () => {
    await expect(
      probe(await makeFixture("no-length.h264"), signal),
    ).rejects.toMatchObject({
      code: "BAD_INPUT",
      message: expect.stringContaining("-c copy") as string,
    });
  });

  it("C10: an mp3 with cover art is audio, not video", async () => {
    const song = await probe(await makeFixture("song-with-cover.mp3"), signal);
    expect(song.pictureSeconds).toBeNull();
    expect(song.audioSeconds).toBeCloseTo(2, 1);
  });
});

describe("grabFrames", () => {
  it("hands back the exact times it was given, with a picture even at the video's end", async () => {
    const times = [0.5, 1.5, 3] as Seconds[];
    const frames = await grabFrames(
      await makeFixture("red-square.mp4"),
      times,
      {
        height: 180,
        pictureSeconds: 3 as Seconds,
        dir: await newDir(),
        signal,
      },
    );
    expect(frames.map((f) => f.at)).toEqual(times);
    for (const frame of frames) expect(existsSync(frame.path)).toBe(true);
  });

  it("reports a real ffmpeg failure instead of quietly leaving the picture out or using the last frame", async () => {
    const video = await makeFixture("red-square.mp4");
    const dir = await newDir();
    const cases = [
      { at: 0.5, dir: "/reelsight-no-such-folder" },
      { at: 10, dir },
    ];
    for (const { at, dir } of cases) {
      await expect(
        grabFrames(video, [at] as Seconds[], {
          height: 180,
          pictureSeconds: 3 as Seconds,
          dir,
          signal,
        }),
      ).rejects.toMatchObject({ code: "PROCESS_FAILED" });
    }
  });
});

async function colourAt(image: string, x: number, y: number) {
  const { stdout } = await promisify(execFile)(
    "ffmpeg",
    [
      ["-v", "error", "-i", image, "-vf", `crop=2:2:${String(x)}:${String(y)}`],
      ["-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    ].flat(),
    { encoding: "buffer" },
  );
  return stdout;
}

describe("tileSheets", () => {
  it("C7: pictures after a gap still appear on the sheet", async () => {
    const dir = await newDir();
    const frames = await grabFrames(
      await makeFixture("red-square.mp4"),
      [0.5, 2.5] as Seconds[],
      { height: 180, pictureSeconds: 3 as Seconds, dir, signal },
    );
    const sheets = await tileSheets([frames.map((f) => f.path)], dir, signal);
    expect(sheets).toHaveLength(1);
    // At 2.5 s the square sits at x 260-300, y 70-110; cell 2 starts at x 320.
    const [red, green, blue] = await colourAt(sheets[0] as string, 600, 90);
    expect(red).toBeGreaterThan(150);
    expect(green).toBeLessThan(80);
    expect(blue).toBeLessThan(80);
  });
});

describe("scanFrames", () => {
  it("C12: gives a small gray picture every 0.5 s from the grid mark before the start, with each cut on its own time", async () => {
    const s = (n: number) => n as Seconds;
    const frames = await scanFrames(
      await makeFixture("scenes.mp4"),
      { start: s(2.2), end: s(7) },
      { dir: await newDir(), signal },
    );
    expect(frames.map((f) => f.at)).toEqual([
      2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5,
    ]);
    expect(frames.filter((f) => f.score > 0.3).map((f) => f.at)).toEqual([
      3, 6,
    ]);
    expect(frames.every((f) => f.gray.length === 72)).toBe(true);
  });
});
