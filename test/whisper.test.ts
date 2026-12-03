import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { ensureModel } from "../src/adapters/models.js";
import { whisperCpp } from "../src/adapters/whisper-cpp.js";
import type { Seconds } from "../src/domain/time.js";

// Real whisper, run only by `pnpm test:whisper`. Models go in their own folder, never the real cache.
const enabled = process.env.REELSIGHT_WHISPER_TESTS === "1";
const canSpeak = existsSync("/usr/bin/say");
const exec = promisify(execFile);
const signal = new AbortController().signal;
const MINUTES = 60_000;

/** A 16 kHz wav: `silence` seconds, then `text` spoken by macOS `say`, then `tones` seconds of chords. */
async function clip(text: string, silence: number, tones: number) {
  const dir = await mkdtemp(join(tmpdir(), "reelsight-"));
  await exec("say", ["-v", "Samantha", "-o", join(dir, "speech.aiff"), text]);
  const music =
    "0.25*sin(2*PI*220*t)*(0.6+0.4*sin(2*PI*2*t))+0.2*sin(2*PI*277*t)+0.2*sin(2*PI*330*t)";
  const wav = join(dir, "clip.wav");
  await exec("ffmpeg", [
    ...["-v", "error", "-i", join(dir, "speech.aiff")],
    ...["-f", "lavfi", "-i", `aevalsrc=${music}:s=16000:d=${String(tones)}`],
    "-filter_complex",
    `[0]aresample=16000,adelay=${String(silence * 1000)}:all=1[s];[s][1]concat=n=2:v=0:a=1`,
    ...["-ac", "1", "-c:a", "pcm_s16le", wav],
  ]);
  return wav;
}

async function transcriber() {
  const opts = {
    root: join(import.meta.dirname, "../.whisper-test-cache"),
    signal,
  };
  return whisperCpp({
    model: "small",
    modelPath: await ensureModel("small", opts),
    vadModelPath: await ensureModel("silero-v6.2.0", opts),
  });
}

describe.skipIf(!enabled || !canSpeak)("whisperCpp (real whisper)", () => {
  it(
    "returns the spoken words with times on the real clock",
    async () => {
      const wav = await clip(
        "The meeting starts at nine tomorrow morning.",
        2,
        1,
      );
      const whisper = await transcriber();
      const segments = await whisper.transcribe(wav, {
        signal,
        audioSeconds: 6 as Seconds,
      });
      expect(segments.map((s) => s.text).join(" ")).toMatch(/meeting starts/i);
      const first = segments[0]?.words[0]?.start ?? -1;
      expect(first).toBeGreaterThanOrEqual(1.8);
      expect(first).toBeLessThan(3);
    },
    20 * MINUTES,
  );

  it(
    "drops text whisper invents over music after speech",
    async () => {
      const wav = await clip(
        "Thank you all for your hard work this year.",
        0.5,
        30,
      );
      const whisper = await transcriber();
      const segments = await whisper.transcribe(wav, {
        signal,
        audioSeconds: 33 as Seconds,
      });
      expect(segments.length).toBeGreaterThan(0);
      // Speech ends near 3 s. Any word starting later was invented over the music.
      const starts = segments.flatMap((s) => s.words.map((w) => w.start));
      expect(Math.max(...starts)).toBeLessThan(5);
    },
    20 * MINUTES,
  );

  it(
    "ends the last sentence where speech stops, not over the music after it",
    async () => {
      const wav = await clip(
        "Remember to lock the door when you leave.",
        0.5,
        30,
      );
      const whisper = await transcriber();
      const segments = await whisper.transcribe(wav, {
        signal,
        audioSeconds: 33 as Seconds,
      });
      expect(segments.length).toBeGreaterThan(0);
      // Speech ends near 3 s. Unclipped, whisper stretches this sentence to 7 s.
      const ends = segments.flatMap((s) => [
        s.end,
        ...s.words.map((w) => w.end),
      ]);
      expect(Math.max(...ends)).toBeLessThan(5);
    },
    20 * MINUTES,
  );
});
