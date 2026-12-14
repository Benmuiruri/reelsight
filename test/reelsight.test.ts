import { existsSync } from "node:fs";
import { chmod, copyFile, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import {
  FAKE_SEGMENTS,
  fakeTranscriber,
} from "../src/adapters/fake-transcriber.js";
import {
  frameRate,
  grabFrames,
  grayFrames,
  probe,
  scanFrames,
  tileSheets,
  toWav,
} from "../src/adapters/ffmpeg.js";
import { parseSource } from "../src/adapters/source.js";
import { openStore } from "../src/adapters/store.js";
import { createReelsight, type Deps } from "../src/core/reelsight.js";
import type { Manifest } from "../src/domain/manifest.js";
import { makeFixture } from "./fixtures.js";

const newDir = () => mkdtemp(join(tmpdir(), "reelsight-test-"));

async function realDeps(): Promise<Deps> {
  return {
    ffmpeg: {
      probe,
      frameRate,
      grabFrames,
      grayFrames,
      scanFrames,
      tileSheets,
      toWav,
    },
    store: openStore(await newDir()),
    parseSource,
    transcriber: fakeTranscriber(),
  };
}

const sheetsOf = (manifest: Manifest) =>
  manifest.kind === "video" ? manifest.overview.sheets : [];

describe("watch", () => {
  it("puts the speech of a video with sound in the manifest and beside its picture in index.txt", async () => {
    const deps = await realDeps();
    const manifest = await createReelsight(deps).watch(
      await makeFixture("red-square.mp4"),
      { noSpeech: false },
    );
    expect(manifest.transcript).toEqual({
      status: "done",
      segments: FAKE_SEGMENTS,
      warnings: [],
    });
    const index = await deps.store.read(manifest.id, "index.txt");
    expect(index?.split("\n")[1]).toBe("00:00.3  sheet 1, tile 2  Hello");
  });

  it("transcribes a video once, and again only with fresh", async () => {
    const transcriber = fakeTranscriber();
    const reelsight = createReelsight({ ...(await realDeps()), transcriber });
    const video = await makeFixture("red-square.mp4");
    await reelsight.watch(video, { noSpeech: false });
    await reelsight.watch(video, { noSpeech: false });
    expect(transcriber.calls).toHaveLength(1);
    await reelsight.watch(video, { noSpeech: false, fresh: true });
    expect(transcriber.calls).toHaveLength(2);
  });

  it("transcribes a video that was first watched without speech, and keeps its sheets", async () => {
    const reelsight = createReelsight(await realDeps());
    const video = await makeFixture("red-square.mp4");
    const silent = await reelsight.watch(video, { noSpeech: true });
    const heard = await reelsight.watch(video, { noSpeech: false });
    expect(heard.transcript.status).toBe("done");
    expect(sheetsOf(heard)).toHaveLength(1);
    expect(sheetsOf(heard)).toEqual(sheetsOf(silent));
    for (const sheet of sheetsOf(heard)) {
      expect(existsSync(sheet.path)).toBe(true);
    }
  });

  it("redoes a video whose fresh run stopped while its sheets were rebuilt", async () => {
    const deps = await realDeps();
    const video = await makeFixture("silent.mp4");
    await createReelsight(deps).watch(video, { noSpeech: false });
    const failing = createReelsight({
      ...deps,
      ffmpeg: {
        ...deps.ffmpeg,
        tileSheets: () => Promise.reject(new Error("stopped")),
      },
    });
    await expect(
      failing.watch(video, { noSpeech: false, fresh: true }),
    ).rejects.toThrow("stopped");
    const after = await createReelsight(deps).watch(video, { noSpeech: false });
    expect(sheetsOf(after)).toHaveLength(1);
    for (const sheet of sheetsOf(after)) {
      expect(existsSync(sheet.path)).toBe(true);
    }
  });

  it("accepts only the two speech models, and passes model, language and prompt to the transcriber", async () => {
    const transcriber = fakeTranscriber();
    const reelsight = createReelsight({ ...(await realDeps()), transcriber });
    const video = await makeFixture("red-square.mp4");
    await expect(
      reelsight.watch(video, { noSpeech: false, model: "silero-v6.2.0" }),
    ).rejects.toMatchObject({ code: "BAD_INPUT" });
    const asked = { model: "small", language: "sw", prompt: "Nairobi" };
    await reelsight.watch(video, { noSpeech: false, ...asked });
    expect(transcriber.calls).toMatchObject([asked]);
  });

  it("C8b: a video with no audio stream gets an overview and no transcript", async () => {
    const reelsight = createReelsight(await realDeps());
    const manifest = await reelsight.watch(await makeFixture("silent.mp4"), {
      noSpeech: false,
    });
    expect(manifest.kind).toBe("video");
    expect(manifest.transcript).toEqual({ status: "none", reason: "noAudio" });
    expect(sheetsOf(manifest).length).toBeGreaterThan(0);
    for (const sheet of sheetsOf(manifest)) {
      expect(existsSync(sheet.path)).toBe(true);
    }
  });

  it("rejects runs that would produce nothing or would quietly skip speech", async () => {
    const reelsight = createReelsight(await realDeps());
    const cases = [
      { file: "silent.mp4", options: { audioOnly: true, noSpeech: true } },
      { file: "song-with-cover.mp3", options: { noSpeech: true } },
      { file: "silent.mp4", options: { audioOnly: true, noSpeech: false } },
    ] as const;
    for (const { file, options } of cases) {
      await expect(
        reelsight.watch(await makeFixture(file), options),
      ).rejects.toMatchObject({ code: "BAD_INPUT" });
    }
  });

  it("gives a file with sound and no picture a transcript and no sheets, and frames refuses it", async () => {
    const deps = await realDeps();
    const reelsight = createReelsight(deps);
    const manifest = await reelsight.watch(
      await makeFixture("song-with-cover.mp3"),
      { noSpeech: false },
    );
    expect(manifest).toMatchObject({
      kind: "audio",
      transcript: { status: "done" },
    });
    expect(manifest).not.toHaveProperty("overview");
    const index = await deps.store.read(manifest.id, "index.txt");
    expect(index?.split("\n")[0]).toMatch(/ {2}Hello there\.$/);
    await expect(reelsight.frames(manifest.id, "1")).rejects.toMatchObject({
      code: "BAD_INPUT",
    });
  });

  it("makes no sheets with audioOnly, and adds them when pictures are asked for later", async () => {
    const transcriber = fakeTranscriber();
    const reelsight = createReelsight({ ...(await realDeps()), transcriber });
    const video = await makeFixture("red-square.mp4");
    const heard = await reelsight.watch(video, {
      noSpeech: false,
      audioOnly: true,
    });
    expect(heard.kind).toBe("audio");
    const full = await reelsight.watch(video, { noSpeech: false });
    expect(sheetsOf(full)).toHaveLength(1);
    expect(full.transcript).toEqual(heard.transcript);
    expect(transcriber.calls).toHaveLength(1);
  });

  it("rejects --exec=touch /tmp/pwned with BAD_INPUT, and runs no program", async () => {
    const calls: string[] = [];
    const record = (name: string) => () => {
      calls.push(name);
      return Promise.reject(new Error(`${name} must not run`));
    };
    const reelsight = createReelsight({
      ...(await realDeps()),
      ffmpeg: {
        probe: record("probe"),
        frameRate: record("frameRate"),
        grabFrames: record("grabFrames"),
        grayFrames: record("grayFrames"),
        scanFrames: record("scanFrames"),
        tileSheets: record("tileSheets"),
        toWav: record("toWav"),
      },
    });
    await expect(
      reelsight.watch("--exec=touch /tmp/pwned", { noSpeech: true }),
    ).rejects.toMatchObject({ code: "BAD_INPUT" });
    expect(calls).toEqual([]);
  });

  it("reuses a cached manifest, but redoes one with another schemaVersion", async () => {
    const deps = await realDeps();
    const reelsight = createReelsight(deps);
    const video = await makeFixture("silent.mp4");
    const first = await reelsight.watch(video, { noSpeech: false });
    await setTimeout(5);
    expect(await reelsight.watch(video, { noSpeech: false })).toEqual(first);

    const old = { ...first, schemaVersion: 0 };
    await deps.store.write(first.id, "manifest.json", JSON.stringify(old));
    const redone = await reelsight.watch(video, { noSpeech: false });
    expect(redone.schemaVersion).toBe(1);
    expect(redone.createdAt).not.toBe(first.createdAt);
  });
});

describe("frames", () => {
  it("accepts the cache key or the original source", async () => {
    const reelsight = createReelsight(await realDeps());
    const video = await makeFixture("silent.mp4");
    const manifest = await reelsight.watch(video, { noSpeech: false });
    for (const ref of [manifest.id, video]) {
      const frames = await reelsight.frames(ref, "1");
      expect(frames.map((f) => f.at)).toEqual([1]);
      for (const frame of frames) expect(existsSync(frame.path)).toBe(true);
    }
  });

  it("gets frames from a video that was watched with audioOnly", async () => {
    const reelsight = createReelsight(await realDeps());
    const manifest = await reelsight.watch(
      await makeFixture("red-square.mp4"),
      { noSpeech: false, audioOnly: true },
    );
    await expect(reelsight.frames(manifest.id, "1")).resolves.toHaveLength(1);
  });

  it("says NOT_FOUND when the original has moved, and watch on the new path fixes it", async () => {
    const reelsight = createReelsight(await realDeps());
    const dir = await newDir();
    const video = join(dir, "talk.mp4");
    const moved = join(dir, "moved.mp4");
    await copyFile(await makeFixture("silent.mp4"), video);
    const manifest = await reelsight.watch(video, { noSpeech: false });
    await rename(video, moved);
    await expect(reelsight.frames(manifest.id, "1")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await reelsight.watch(moved, { noSpeech: false });
    await expect(reelsight.frames(manifest.id, "1")).resolves.toHaveLength(1);
  });

  it("says NOT_FOUND when another video now sits at the original path", async () => {
    const reelsight = createReelsight(await realDeps());
    const video = join(await newDir(), "talk.mp4");
    await copyFile(await makeFixture("silent.mp4"), video);
    const manifest = await reelsight.watch(video, { noSpeech: false });
    await copyFile(await makeFixture("red-square.mp4"), video);
    await expect(reelsight.frames(manifest.id, "1")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("reads the file it was given, not the copy watched last", async () => {
    const reelsight = createReelsight(await realDeps());
    const dir = await newDir();
    const [a, b] = [join(dir, "a.mp4"), join(dir, "b.mp4")];
    for (const copy of [a, b]) {
      await copyFile(await makeFixture("silent.mp4"), copy);
      await reelsight.watch(copy, { noSpeech: false });
    }
    await rm(b);
    await expect(reelsight.frames(a, "1")).resolves.toHaveLength(1);
  });

  it("reports an unreadable original as it is, not as NOT_FOUND", async () => {
    const reelsight = createReelsight(await realDeps());
    const video = join(await newDir(), "talk.mp4");
    await copyFile(await makeFixture("silent.mp4"), video);
    const manifest = await reelsight.watch(video, { noSpeech: false });
    await chmod(video, 0o000);
    await expect(reelsight.frames(manifest.id, "1")).rejects.toMatchObject({
      code: "EACCES",
    });
  });

  it("rejects a ref of ../.. instead of using it as a cache folder", async () => {
    const reelsight = createReelsight(await realDeps());
    await expect(reelsight.frames("../..", "1")).rejects.toMatchObject({
      code: "BAD_INPUT",
    });
  });
});

describe("scan", () => {
  const tileTimes = (sheets: { tiles: { at: number }[] }[]) =>
    sheets.flatMap((sheet) => sheet.tiles.map((tile) => tile.at));

  it("C12: two overlapping ranges agree on the scene ends they share", async () => {
    const reelsight = createReelsight(await realDeps());
    const video = await makeFixture("scenes.mp4");
    await reelsight.watch(video, { noSpeech: true });
    const whole = tileTimes(await reelsight.scan(video, "0-9"));
    const later = tileTimes(await reelsight.scan(video, "1.2-9"));
    expect(whole).toEqual(expect.arrayContaining([2.5, 5.5, 8.5]));
    expect(later).toEqual(expect.arrayContaining([2.5, 5.5, 8.5]));
  });

  it("says NOT_FOUND for a video that has not been watched yet", async () => {
    const reelsight = createReelsight(await realDeps());
    await expect(
      reelsight.scan(await makeFixture("scenes.mp4"), "all"),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("accepts the cache key or the original source, and gives each range its own full sheets", async () => {
    const reelsight = createReelsight(await realDeps());
    const video = await makeFixture("scenes.mp4");
    const manifest = await reelsight.watch(video, { noSpeech: true });
    const byKey = await reelsight.scan(manifest.id, "0-9,3-6");
    expect(byKey.map((sheet) => sheet.tiles.length)).toEqual([16, 16]);
    for (const sheet of byKey) expect(existsSync(sheet.path)).toBe(true);
    expect(tileTimes(await reelsight.scan(video, "0-9,3-6"))).toEqual(
      tileTimes(byKey),
    );
  });
});

describe("motion", () => {
  it("finds the red square's slide from 1 s to 2 s as one movement", async () => {
    const reelsight = createReelsight(await realDeps());
    const video = await makeFixture("red-square.mp4");
    await reelsight.watch(video, { noSpeech: true });

    const { fps, segments } = await reelsight.motion(video, "0-3", {});

    expect(fps).toBe(12);
    expect(segments).toHaveLength(1);
    const [segment] = segments;
    expect(
      Math.abs(Math.round((segment?.start ?? 0) * 12) - 12),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(Math.round((segment?.end ?? 0) * 12) - 24),
    ).toBeLessThanOrEqual(1);
  });

  it("reports a range that moves the whole time as one movement, in video time", async () => {
    const reelsight = createReelsight(await realDeps());
    const video = await makeFixture("red-square.mp4");
    await reelsight.watch(video, { noSpeech: true });

    const { times, segments, sheets } = await reelsight.motion(
      video,
      "1.2-1.8",
      {},
    );

    expect(sheets.flatMap((sheet) => sheet.tiles.map((t) => t.at))).toEqual(
      times,
    );
    for (const sheet of sheets) expect(existsSync(sheet.path)).toBe(true);
    expect(segments).toHaveLength(1);
    expect(segments[0]?.start).toBeCloseTo(1.2);
    expect(Math.abs((segments[0]?.end ?? 0) - 1.8)).toBeLessThanOrEqual(1 / 12);
  });

  it("finds no movement in film grain, and never reads faster than the video's own 10 pictures per second", async () => {
    const reelsight = createReelsight(await realDeps());
    const video = await makeFixture("grain.mp4");
    await reelsight.watch(video, { noSpeech: true });

    const { fps, times, segments } = await reelsight.motion(video, "0-2", {
      fps: 12,
    });

    expect(fps).toBe(10);
    expect(times).toHaveLength(20);
    times.forEach((at, i) => {
      expect(at).toBeCloseTo(i / 10);
    });
    expect(segments).toEqual([]);
  });

  it("refuses more than 64 pictures, and says how to ask for fewer", async () => {
    const reelsight = createReelsight(await realDeps());
    const video = await makeFixture("scenes.mp4");
    await reelsight.watch(video, { noSpeech: true });

    await expect(reelsight.motion(video, "0-9", {})).rejects.toMatchObject({
      code: "BAD_INPUT",
      message: expect.stringContaining(
        "shorter range or a lower rate",
      ) as string,
    });
  });

  it("maps the whole video at 4 pictures per second, without sheets", async () => {
    const reelsight = createReelsight(await realDeps());
    const video = await makeFixture("red-square.mp4");
    await reelsight.watch(video, { noSpeech: true });

    const { fps, energy, segments, sheets } = await reelsight.motion(
      video,
      "all",
      {},
    );

    expect(fps).toBe(4);
    expect(energy).toHaveLength(11);
    expect(segments).toHaveLength(1);
    expect(sheets).toEqual([]);
  });
});
