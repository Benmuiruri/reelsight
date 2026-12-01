import { describe, expect, it } from "vitest";
import { probe } from "../src/adapters/ffmpeg.js";
import { makeFixture } from "./fixtures.js";

const signal = new AbortController().signal;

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
