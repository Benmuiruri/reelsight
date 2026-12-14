import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fakeTranscriber } from "../src/adapters/fake-transcriber.js";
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
import { main } from "../src/cli/main.js";
import { createReelsight } from "../src/core/reelsight.js";
import { makeFixture } from "./fixtures.js";

const newCache = () => mkdtemp(join(tmpdir(), "reelsight-"));

async function runCli(
  argv: string[],
  make?: Parameters<typeof main>[2],
  signal = new AbortController().signal,
) {
  const out: string[] = [];
  const err: string[] = [];
  const env = { REELSIGHT_CACHE: await newCache() };
  const code = await main(
    argv,
    {
      env,
      signal,
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
    },
    make,
  );
  return { code, stdout: out.join(""), stderr: err.join("") };
}

describe("reelsight CLI", () => {
  it("exits 2 on bad input and 1 on other errors, with the message on stderr", async () => {
    const bad = await runCli(["watch", "--", "--exec=touch /tmp/pwned"]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain("--exec=touch /tmp/pwned");

    const unknownOption = await runCli(["watch", "--exec=touch /tmp/pwned"]);
    expect(unknownOption.code).toBe(2);

    const missing = await runCli(["frames", "0123456789abcdef", "--at", "1"]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("not been watched");
  });

  it("passes every speech option of watch on, and prints where the index file is", async () => {
    const transcriber = fakeTranscriber();
    const reelsight = createReelsight({
      ffmpeg: {
        probe,
        frameRate,
        grabFrames,
        grayFrames,
        scanFrames,
        tileSheets,
        toWav,
      },
      store: openStore(await newCache()),
      parseSource,
      transcriber,
    });
    const video = await makeFixture("red-square.mp4");
    const speech = ["--model", "small", "--language", "sw", "--prompt", "Hi"];
    const first = await runCli(
      ["watch", video, "--audio-only", "--json", ...speech],
      () => reelsight,
    );
    expect(first.code).toBe(0);
    expect(JSON.parse(first.stdout)).toMatchObject({ kind: "audio" });
    expect(transcriber.calls).toMatchObject([
      { model: "small", language: "sw", prompt: "Hi" },
    ]);

    const again = await runCli(["watch", video, "--fresh"], () => reelsight);
    expect(transcriber.calls).toHaveLength(2);
    const index = /^index: (.+)$/m.exec(again.stdout)?.[1] ?? "";
    expect(await readFile(index, "utf8")).toContain("Hello");
  });

  it("scans the ranges given, printing each sheet with its tile times, and exits 2 without --ranges", async () => {
    const reelsight = createReelsight({
      ffmpeg: {
        probe,
        frameRate,
        grabFrames,
        grayFrames,
        scanFrames,
        tileSheets,
        toWav,
      },
      store: openStore(await newCache()),
      parseSource,
      transcriber: fakeTranscriber(),
    });
    const video = await makeFixture("scenes.mp4");
    await runCli(["watch", video, "--no-speech"], () => reelsight);

    const scan = await runCli(
      ["scan", video, "--ranges", "0-9"],
      () => reelsight,
    );
    expect(scan.code).toBe(0);
    const [path = "", times = ""] = scan.stdout.split("\n");
    expect(await readFile(path)).not.toHaveLength(0);
    expect(times.trim().split(/ +/)).toHaveLength(16);
    expect(times).toContain("00:02.5");

    const json = await runCli(
      ["scan", video, "--ranges", "0-9", "--json"],
      () => reelsight,
    );
    expect(JSON.parse(json.stdout)).toMatchObject([{ path }]);

    const noRanges = await runCli(["scan", video], () => reelsight);
    expect(noRanges.code).toBe(2);
    expect(noRanges.stderr).toContain("--ranges");
  });

  it("prints each movement and the sheet paths for motion, and exits 2 for --fps 0", async () => {
    const reelsight = createReelsight({
      ffmpeg: {
        probe,
        frameRate,
        grabFrames,
        grayFrames,
        scanFrames,
        tileSheets,
        toWav,
      },
      store: openStore(await newCache()),
      parseSource,
      transcriber: fakeTranscriber(),
    });
    const video = await makeFixture("red-square.mp4");
    await runCli(["watch", video, "--no-speech"], () => reelsight);

    const motion = await runCli(
      ["motion", video, "--range", "0-3"],
      () => reelsight,
    );
    expect(motion.code).toBe(0);
    expect(motion.stdout.match(/^movement /gm)).toHaveLength(1);
    const sheet = /^ {2}(\/.+\.jpg)$/m.exec(motion.stdout)?.[1] ?? "";
    expect(await readFile(sheet)).not.toHaveLength(0);

    const zero = await runCli(
      ["motion", video, "--range", "0-3", "--fps", "0"],
      () => reelsight,
    );
    expect(zero.code).toBe(2);
  });

  it("exits 1 with a message when stopped by Ctrl-C, instead of crashing", async () => {
    const video = await makeFixture("silent.mp4");
    const stopped = await runCli(
      ["watch", video],
      undefined,
      AbortSignal.abort(),
    );
    expect(stopped.code).toBe(1);
    expect(stopped.stderr).toBe("Stopped.\n");
  });

  it("prints the manifest as JSON with --json", async () => {
    const video = await makeFixture("silent.mp4");
    const { code, stdout } = await runCli(["watch", video, "--json"]);
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({
      kind: "video",
      source: { path: video },
    });
  });
});
