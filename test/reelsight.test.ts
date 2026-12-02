import { existsSync } from "node:fs";
import { chmod, copyFile, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { grabFrames, probe, tileSheets } from "../src/adapters/ffmpeg.js";
import { parseSource } from "../src/adapters/source.js";
import { openStore } from "../src/adapters/store.js";
import { createReelsight, type Deps } from "../src/core/reelsight.js";
import { makeFixture } from "./fixtures.js";

const newDir = () => mkdtemp(join(tmpdir(), "reelsight-test-"));

async function realDeps(): Promise<Deps> {
  return {
    ffmpeg: { probe, grabFrames, tileSheets },
    store: openStore(await newDir()),
    parseSource,
  };
}

describe("watch", () => {
  it("C8b: a video with no audio stream gets an overview and no transcript", async () => {
    const reelsight = createReelsight(await realDeps());
    const manifest = await reelsight.watch(await makeFixture("silent.mp4"), {
      noSpeech: false,
    });
    expect(manifest.kind).toBe("video");
    expect(manifest.transcript).toEqual({ status: "none", reason: "noAudio" });
    expect(manifest.overview.sheets.length).toBeGreaterThan(0);
    for (const sheet of manifest.overview.sheets) {
      expect(existsSync(sheet.path)).toBe(true);
    }
  });

  it("rejects runs that would produce nothing or would quietly skip speech", async () => {
    const reelsight = createReelsight(await realDeps());
    const cases = [
      { file: "silent.mp4", options: { audioOnly: true, noSpeech: true } },
      { file: "song-with-cover.mp3", options: { noSpeech: true } },
      { file: "red-square.mp4", options: { noSpeech: false } },
      { file: "silent.mp4", options: { audioOnly: true, noSpeech: false } },
    ] as const;
    for (const { file, options } of cases) {
      await expect(
        reelsight.watch(await makeFixture(file), options),
      ).rejects.toMatchObject({ code: "BAD_INPUT" });
    }
  });

  it("never advises --no-speech for a file with no picture", async () => {
    const reelsight = createReelsight(await realDeps());
    const song = await makeFixture("song-with-cover.mp3");
    const failure = reelsight.watch(song, { noSpeech: false });
    await expect(failure).rejects.toMatchObject({ code: "BAD_INPUT" });
    await expect(failure).rejects.not.toMatchObject({
      message: expect.stringContaining("--no-speech") as string,
    });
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
        grabFrames: record("grabFrames"),
        tileSheets: record("tileSheets"),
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
