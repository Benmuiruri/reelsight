import { z } from "zod";
import { ReelsightError } from "./errors.js";
import type { Seconds } from "./time.js";

export interface Word {
  start: Seconds;
  end: Seconds;
  text: string;
}

export interface Segment {
  start: Seconds;
  end: Seconds;
  language: string;
  text: string;
  words: Word[];
}

export const DEFAULT_MODEL = "large-v3-turbo";

/** The models `watch` can transcribe with (ADR 10). */
export const SPEECH_MODELS: string[] = [DEFAULT_MODEL, "small"];

const tokenSchema = z.object({ text: z.string(), t_dtw: z.number() });
type Token = z.infer<typeof tokenSchema>;

const whisperSchema = z.object({
  result: z.object({ language: z.string() }),
  transcription: z.array(
    z.object({
      offsets: z.object({ from: z.number(), to: z.number() }),
      text: z.string(),
      tokens: z.array(tokenSchema),
    }),
  ),
});

/**
 * Reads `whisper-cli -ojf -dtw <preset> -nfa` output. Without `-nfa` (flash attention off),
 * whisper silently writes no word times.
 */
export function parseWhisperJson(json: string): Segment[] {
  const { result, transcription } = readWhisperJson(json);
  return transcription.map((segment) => {
    const end = (segment.offsets.to / 1000) as Seconds;
    return {
      start: (segment.offsets.from / 1000) as Seconds,
      end,
      language: result.language,
      text: segment.text.trim(),
      words: wordsOf(segment.tokens, end),
    };
  });
}

/**
 * A token starting with a space begins a word; others ("ly", ".") join the word before.
 * A word ends where the next one starts, the last at the segment end, and never before it starts.
 */
// ponytail: a word before a short pause counts as spoken through it; `clipToSpeech` only cuts ends back to the
// speech regions, and the speech finder joins short pauses into one region.
// ponytail: languages written without spaces (Japanese, Chinese) become one word per segment; split per token there (#53).
function wordsOf(tokens: Token[], segmentEnd: Seconds): Word[] {
  const words: { text: string; start: Seconds }[] = [];
  for (const token of tokens) {
    if (isMarker(token.text)) continue;
    const last = words.at(-1);
    if (last && !token.text.startsWith(" ")) {
      last.text += token.text;
      continue;
    }
    if (token.t_dtw < 0) {
      throw new ReelsightError(
        "PROCESS_FAILED",
        "whisper-cli gave no word times. Run it with -dtw and -nfa: word times need flash attention off.",
      );
    }
    words.push({
      text: token.text.trim(),
      start: (token.t_dtw / 100) as Seconds,
    });
  }
  return words.map((word, i) => {
    const next = words[i + 1]?.start ?? segmentEnd;
    return { ...word, end: Math.max(next, word.start) as Seconds };
  });
}

function readWhisperJson(json: string) {
  try {
    return whisperSchema.parse(JSON.parse(json));
  } catch (error) {
    const reason =
      error instanceof z.ZodError
        ? z.prettifyError(error)
        : (error as Error).message;
    throw new ReelsightError(
      "PROCESS_FAILED",
      `whisper-cli output could not be read: ${reason}`,
    );
  }
}

function isMarker(text: string): boolean {
  return /^\[_[A-Z]+(_\d+)?_?\]$/.test(text);
}

export type TranscriptWarning =
  | {
      kind: "repetition";
      start: Seconds;
      end: Seconds;
      text: string;
      removed: number;
    }
  | { kind: "endsEarly"; lastSpeech: Seconds; mediaEnd: Seconds };

const LOOP_LENGTH = 10;
const KEEP = 3;

/** Cuts whisper's repeat loops (the same word, or the same segment, 10+ times in a row) to their first 3 (C13). */
export function collapseRepetitions(segments: Segment[]): {
  segments: Segment[];
  warnings: TranscriptWarning[];
} {
  const warnings: TranscriptWarning[] = [];
  // ponytail: word loops are found inside one segment only; a loop crossing segments is missed.
  const unique = collapse(segments, warnings);
  const cleaned = unique.map((segment) => {
    const words = collapse(segment.words, warnings);
    return words.length === segment.words.length
      ? segment
      : { ...segment, text: words.map((w) => w.text).join(" "), words };
  });
  return { segments: cleaned, warnings };
}

/** Keeps the first 3 of every run of 10+ items with the same text, and records a warning per run. */
function collapse<T extends { text: string; start: Seconds; end: Seconds }>(
  items: T[],
  warnings: TranscriptWarning[],
): T[] {
  const runs: T[][] = [];
  for (const item of items) {
    const run = runs.at(-1);
    if (run?.[0] && comparable(run[0].text) === comparable(item.text)) {
      run.push(item);
    } else {
      runs.push([item]);
    }
  }
  return runs.flatMap((run) => {
    const [first] = run;
    const last = run.at(-1);
    if (run.length < LOOP_LENGTH || !first || !last) return run;
    warnings.push({
      kind: "repetition",
      start: first.start,
      end: last.end,
      text: first.text,
      removed: run.length - KEEP,
    });
    return run.slice(0, KEEP);
  });
}

function comparable(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

const ENDS_EARLY_SECONDS = 30;

/** Warns when speech stops more than 30 s before the audio ends (C15). No speech at all is not a cut-off. */
export function checkEndsEarly(
  segments: Segment[],
  audioSeconds: Seconds,
): TranscriptWarning | null {
  const lastSpeech = segments.at(-1)?.end;
  if (lastSpeech === undefined) return null;
  return audioSeconds - lastSpeech > ENDS_EARLY_SECONDS
    ? { kind: "endsEarly", lastSpeech, mediaEnd: audioSeconds }
    : null;
}

const AROUND_SECONDS = 3;

/**
 * The words being spoken within 3 s either side of `at`, for one line of `index.txt`. Empty in a pause.
 * `most` narrows the 3 s, so lines for pictures close together do not repeat each other's words.
 */
export function speechAround(
  segments: Segment[],
  at: Seconds,
  most = Infinity,
): string {
  const reach = Math.min(AROUND_SECONDS, most);
  const from = at - reach;
  const to = at + reach;
  return segments
    .flatMap((segment) => segment.words)
    .filter((word) => word.end > from && word.start < to)
    .map((word) => word.text)
    .join(" ");
}

export interface SpeechRegion {
  start: Seconds;
  end: Seconds;
}

/** Reads `whisper-vad-speech-segments` output: `Speech segment 0: start = 58.00, end = 281.00`, in hundredths of a second. */
export function parseSpeechRegions(text: string): SpeechRegion[] {
  return [...text.matchAll(/start = ([\d.]+), end = ([\d.]+)/g)].map(
    ([, start, end]) => ({
      start: (Number(start) / 100) as Seconds,
      end: (Number(end) / 100) as Seconds,
    }),
  );
}

/** Word times run up to 0.47 s late (whisper test S1), so a word may start just after its region ends. */
const WORD_DELAY_SECONDS = 0.5;

/**
 * Keeps a sentence only if at least half of its words start inside a speech region. Drops text
 * whisper invents over music (ADR 11) and sentences with no length. Word times are used, not the
 * segment's edges, because whisper often starts a segment in the silence before the speech.
 */
export function keepSpeech(
  segments: Segment[],
  regions: SpeechRegion[],
): Segment[] {
  const inSpeech = (at: Seconds) =>
    regions.some(
      (region) => at >= region.start && at <= region.end + WORD_DELAY_SECONDS,
    );
  return segments.filter(
    (segment) =>
      segment.end > segment.start &&
      segment.words.length > 0 &&
      segment.words.filter((word) => inSpeech(word.start)).length * 2 >=
        segment.words.length,
  );
}

/** Cuts word and sentence ends back to where speech stops: whisper stretches them over music that follows. */
export function clipToSpeech(
  segments: Segment[],
  regions: SpeechRegion[],
): Segment[] {
  return segments.map((segment) => {
    const words = segment.words.map((word) => {
      // ponytail: cut at the end of the region the word starts in. A Japanese sentence is one word (#53), so
      // one that runs over several regions loses its later part until #53 splits it.
      const region = regions.findLast(
        (r) =>
          word.start >= r.start && word.start <= r.end + WORD_DELAY_SECONDS,
      );
      // ponytail: a word outside every region keeps whisper's end; it is in a sentence kept for its other words.
      if (!region) return word;
      const end = Math.min(
        word.end,
        region.end + WORD_DELAY_SECONDS,
      ) as Seconds;
      return { ...word, end };
    });
    return { ...segment, end: words.at(-1)?.end ?? segment.end, words };
  });
}
