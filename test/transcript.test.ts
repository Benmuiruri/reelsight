import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  checkEndsEarly,
  clipToSpeech,
  collapseRepetitions,
  keepSpeech,
  parseSpeechRegions,
  parseWhisperJson,
  speechAround,
  type Segment,
} from "../src/domain/transcript.js";
import type { Seconds } from "../src/domain/time.js";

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

/** A segment whose words are 0.5 s apart, starting at `start`. */
function segment(start: number, text: string): Segment {
  const words = text.split(" ").map((word, i) => ({
    text: word,
    start: (start + i * 0.5) as Seconds,
    end: (start + i * 0.5 + 0.5) as Seconds,
  }));
  return {
    start: start as Seconds,
    end: (words.at(-1)?.end ?? start) as Seconds,
    language: "en",
    text,
    words,
  };
}

describe("collapseRepetitions", () => {
  it("C13: cuts a word said 10 times in a row down to 3, with a warning", () => {
    const loop = segment(0, `I said ${Array(10).fill("the").join(" ")} end`);
    const { segments, warnings } = collapseRepetitions([loop]);
    expect(segments[0]?.text).toBe("I said the the the end");
    expect(segments[0]?.words.map((w) => w.start)).toEqual([
      0, 0.5, 1, 1.5, 2, 6,
    ]);
    expect(warnings).toEqual([
      { kind: "repetition", start: 1, end: 6, text: "the", removed: 7 },
    ]);
  });

  it("C13: leaves real speech exactly as spoken, even 9 repeats", () => {
    const real = segment(0, "No, no, no, no, no, no, no, no, no. Stop.");
    expect(collapseRepetitions([real])).toEqual({
      segments: [real],
      warnings: [],
    });
  });

  it("C13: cuts a sentence repeated 12 times in a row down to 3, with a warning", () => {
    const loop = Array.from({ length: 12 }, (_, i) =>
      segment(10 + i, "The train leaves."),
    );
    const { segments, warnings } = collapseRepetitions([
      segment(0, "Hello there."),
      ...loop,
    ]);
    expect(segments.map((s) => s.start)).toEqual([0, 10, 11, 12]);
    expect(warnings).toEqual([
      {
        kind: "repetition",
        start: 10,
        end: 22.5,
        text: "The train leaves.",
        removed: 9,
      },
    ]);
  });
});

describe("checkEndsEarly", () => {
  it("C15: warns when speech stops more than 30 s before the end, and not otherwise", () => {
    const speech = [segment(0, "Hello there.")]; // ends at 1 s
    expect(checkEndsEarly(speech, 31.5 as Seconds)).toEqual({
      kind: "endsEarly",
      lastSpeech: 1,
      mediaEnd: 31.5,
    });
    expect(checkEndsEarly(speech, 31 as Seconds)).toBeNull();
    expect(checkEndsEarly([], 300 as Seconds)).toBeNull();
  });
});

describe("speechAround", () => {
  it("returns the words within 3 s of a moment, and nothing in a pause", () => {
    // Words 0.5 s apart from 0 s: w0 at 0-0.5 ... w19 at 9.5-10. Then silence to 30 s.
    const words = Array.from({ length: 20 }, (_, i) => `w${String(i)}`);
    const talk = [segment(0, words.join(" ")), segment(30, "Back again.")];
    expect(speechAround(talk, 5 as Seconds)).toBe(words.slice(4, 16).join(" "));
    expect(speechAround(talk, 20 as Seconds)).toBe("");
  });

  it("includes a long word still being spoken, as in Japanese where a sentence is one word", () => {
    const sentence: Segment = {
      start: 0 as Seconds,
      end: 20 as Seconds,
      language: "ja",
      text: "明日の朝九時に会議が始まります。",
      words: [
        {
          text: "明日の朝九時に会議が始まります。",
          start: 0 as Seconds,
          end: 20 as Seconds,
        },
      ],
    };
    expect(speechAround([sentence], 10 as Seconds)).toBe(sentence.text);
  });
});

const region = (start: number, end: number) => ({
  start: start as Seconds,
  end: end as Seconds,
});

describe("keepSpeech", () => {
  it("drops sentences outside speech, keeps one spread over short speech regions", () => {
    const real = segment(0, "the quick brown fox jumps over"); // 0-3 s
    const invented = segment(30, "The train leaves every 20 minutes."); // over music
    const empty = { ...segment(10, "Bye."), end: 10 as Seconds };
    // Short regions with pauses between them: each word of the real sentence starts inside one.
    const regions = [
      region(0, 0.7),
      region(1, 1.7),
      region(2, 2.6),
      region(10, 11),
    ];
    expect(keepSpeech([real, empty, invented], regions)).toEqual([real]);
  });

  it("keeps a sentence whose segment starts early, in the silence before the words", () => {
    // whisper often starts a segment in the silence before the speech, so the segment
    // edges understate how much of it is speech. The word times do not.
    const late = {
      ...segment(3, "the meeting starts at nine"),
      start: 0 as Seconds,
      end: 6 as Seconds,
    };
    expect(keepSpeech([late], [region(3, 5.6)])).toEqual([late]);
  });

  it("keeps a short reply whose word time runs late, just after its speech region ends", () => {
    const reply = segment(3.3, "Yes.");
    expect(keepSpeech([reply], [region(1, 3)])).toEqual([reply]);
  });
});

describe("parseSpeechRegions", () => {
  it("reads the speech finder's times, which count hundredths of a second", () => {
    const text = [
      "Detected 2 speech segments:",
      "Speech segment 0: start = 58.00, end = 281.00",
      "Speech segment 1: start = 333.00, end = 585.50",
    ].join("\n");
    expect(parseSpeechRegions(text)).toEqual([
      region(0.58, 2.81),
      region(3.33, 5.855),
    ]);
  });
});

describe("clipToSpeech", () => {
  it("ends a sentence where speech stops, not where whisper stretched it over music", () => {
    const spoken = segment(28.5, "Remember to lock the door when you leave."); // words 28.5-32.5 s
    const stretched = {
      ...spoken,
      end: 59.5 as Seconds,
      words: [
        ...spoken.words.slice(0, -1),
        { text: "leave.", start: 32 as Seconds, end: 59.5 as Seconds },
      ],
    };
    expect(clipToSpeech([stretched], [region(28.5, 32)])).toEqual([spoken]);
  });

  it("cuts a sentence stretched over music back to its own speech, even when talk resumes after", () => {
    // Real run: speech 0.5-2.5 s, 20 s of tones, more speech. whisper ends "leave." at 22.9 s.
    const leave = { text: "leave.", start: 2 as Seconds, end: 22.9 as Seconds };
    const sentence = {
      ...segment(0.5, "Remember"),
      end: leave.end,
      words: [leave],
    };
    const [clipped] = clipToSpeech(
      [sentence],
      [region(0.48, 2.46), region(22.43, 24.99)],
    );
    expect(clipped?.end).toBe(2.96);
  });

  it("cuts a word at the end of the region it starts in, not the one just before it", () => {
    const word = { text: "Hello", start: 1 as Seconds, end: 10 as Seconds };
    const sentence = { ...segment(1, "Hello"), end: word.end, words: [word] };
    const [clipped] = clipToSpeech([sentence], [region(0, 0.7), region(1, 2)]);
    expect(clipped?.end).toBe(2.5);
  });
});
