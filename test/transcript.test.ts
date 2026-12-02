import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parseWhisperJson } from "../src/domain/transcript.js";

const sample = await readFile(
  new URL("whisper-sample.json", import.meta.url),
  "utf8",
);

describe("parseWhisperJson", () => {
  it("builds words from real whisper output: markers skipped, pieces joined, times in seconds", () => {
    const [first, second] = parseWhisperJson(sample);
    expect(first).toEqual({
      start: 0,
      end: 2.6,
      language: "en",
      text: "The meeting starts at 9 tomorrow morning.",
      words: [
        { text: "The", start: 0.58, end: 0.86 },
        { text: "meeting", start: 0.86, end: 1.26 },
        { text: "starts", start: 1.26, end: 1.46 },
        { text: "at", start: 1.46, end: 1.64 },
        { text: "9", start: 1.64, end: 2.08 },
        { text: "tomorrow", start: 2.08, end: 2.58 },
        { text: "morning.", start: 2.58, end: 2.6 },
      ],
    });
    expect(second?.words.at(0)).toEqual({
      text: "Please",
      start: 4.38,
      end: 4.62,
    });
  });

  it("never ends a word before it starts when its time runs past the segment end", () => {
    // Over music, whisper's word times run past the segment end (seen in the language tests).
    const late = sample.replace('"t_dtw": 258', '"t_dtw": 270');
    const morning = parseWhisperJson(late)[0]?.words.at(-1);
    expect(morning).toEqual({ text: "morning.", start: 2.7, end: 2.7 });
  });

  it("refuses output with no word times instead of passing on wrong times", () => {
    // whisper-cli with -dtw but flash attention on writes t_dtw = -1 for every token.
    const noTimes = sample.replace(/"t_dtw": \d+/g, '"t_dtw": -1');
    expect(() => parseWhisperJson(noTimes)).toThrow(
      expect.objectContaining({
        code: "PROCESS_FAILED",
        message: expect.stringContaining("-nfa") as string,
      }) as Error,
    );
  });

  it("gives a clear error for cut-off or unexpected output, not a crash", () => {
    for (const broken of [sample.slice(0, 200), '{"transcription": []}']) {
      expect(() => parseWhisperJson(broken)).toThrow(
        expect.objectContaining({
          code: "PROCESS_FAILED",
          message: expect.stringContaining("could not be read") as string,
        }) as Error,
      );
    }
  });
});
