import { access } from "node:fs/promises";
import type { Seconds } from "../domain/time.js";
import type { Segment } from "../domain/transcript.js";
import type { TranscribeOptions, Transcriber } from "./whisper-cpp.js";

const at = (seconds: number) => seconds as Seconds;

export const FAKE_SEGMENTS: Segment[] = [
  {
    start: at(0.2),
    end: at(1),
    language: "en",
    text: "Hello there.",
    words: [
      { start: at(0.2), end: at(0.6), text: "Hello" },
      { start: at(0.6), end: at(1), text: "there." },
    ],
  },
  {
    start: at(1.5),
    end: at(2.6),
    language: "en",
    text: "This is a test.",
    words: [
      { start: at(1.5), end: at(1.8), text: "This" },
      { start: at(1.8), end: at(2), text: "is" },
      { start: at(2), end: at(2.1), text: "a" },
      { start: at(2.1), end: at(2.6), text: "test." },
    ],
  },
];

/** A transcriber that needs no model: it returns fixed sentences and records each call in `calls`. */
export function fakeTranscriber(
  segments: Segment[] = FAKE_SEGMENTS,
): Transcriber & { calls: TranscribeOptions[] } {
  const calls: TranscribeOptions[] = [];
  return {
    calls,
    async transcribe(wav, options) {
      await access(wav);
      calls.push(options);
      return segments;
    },
  };
}
