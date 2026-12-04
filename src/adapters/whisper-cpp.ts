import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Seconds } from "../domain/time.js";
import {
  clipToSpeech,
  keepSpeech,
  parseSpeechRegions,
  parseWhisperJson,
  type Segment,
} from "../domain/transcript.js";
import { run } from "./process.js";

export interface TranscribeOptions {
  signal: AbortSignal;
  audioSeconds: Seconds;
  model: string;
  language?: string | undefined;
  prompt?: string | undefined;
}

export interface Transcriber {
  transcribe(wav: string, options: TranscribeOptions): Promise<Segment[]>;
}

const SPEECH_FINDER_MODEL = "silero-v6.2.0";

/**
 * The real transcriber (ADR 11): one whisper-cli run over the whole file, then `keepSpeech` drops
 * text outside the speech regions found by whisper-vad-speech-segments, and `clipToSpeech` cuts
 * word ends back to them.
 */
export function whisperCpp(
  modelPath: (name: string, signal: AbortSignal) => Promise<string>,
): Transcriber {
  return {
    async transcribe(
      wav,
      { signal, audioSeconds, model, language = "auto", prompt },
    ) {
      const speechModel = await modelPath(model, signal);
      const speechFinder = await modelPath(SPEECH_FINDER_MODEL, signal);
      const timeout = Math.max(60, audioSeconds * 3) * 1000;
      const dir = await mkdtemp(join(tmpdir(), "reelsight-whisper-"));
      try {
        const output = join(dir, "transcript");
        await run(
          "whisper-cli",
          [
            ["-m", speechModel, "-f", wav, "-l", language],
            // Word times need -dtw with the model's preset, and flash attention off (-nfa).
            ["-dtw", model.replaceAll("-", "."), "-nfa"],
            ["-sns", "-nf", "-ojf", "-of", output],
            prompt === undefined ? [] : ["--prompt", prompt],
          ].flat(),
          { timeout, signal },
        );
        const segments = parseWhisperJson(
          await readFile(`${output}.json`, "utf8"),
        );
        const { stdout } = await run(
          "whisper-vad-speech-segments",
          ["-vm", speechFinder, "-f", wav],
          { timeout, signal },
        );
        const regions = parseSpeechRegions(stdout);
        return clipToSpeech(keepSpeech(segments, regions), regions);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
