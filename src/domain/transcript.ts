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
