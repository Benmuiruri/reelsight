import { z } from "zod";
import type { Seconds } from "./time.js";

const seconds = z
  .number()
  .nonnegative()
  .transform((n) => n as Seconds);

const span = { start: seconds, end: seconds };

const segmentSchema = z.object({
  ...span,
  language: z.string(),
  text: z.string(),
  words: z.array(z.object({ ...span, text: z.string() })),
});

const warningSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("repetition"),
    ...span,
    text: z.string(),
    removed: z.number().int(),
  }),
  z.object({
    kind: z.literal("endsEarly"),
    lastSpeech: seconds,
    mediaEnd: seconds,
  }),
]);

const transcriptSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("done"),
    segments: z.array(segmentSchema),
    warnings: z.array(warningSchema),
  }),
  z.object({
    status: z.literal("none"),
    reason: z.enum(["noAudio", "skipped"]),
  }),
]);

const base = {
  schemaVersion: z.literal(1),
  id: z.string(),
  source: z.object({ kind: z.literal("file"), path: z.string() }),
  audioSeconds: seconds.nullable(),
  transcript: transcriptSchema,
  createdAt: z.string(),
};

/** A video manifest always has a picture length and an overview; an audio manifest has neither. */
export const manifestSchema = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("audio") }),
  z.object({
    ...base,
    kind: z.literal("video"),
    pictureSeconds: seconds,
    overview: z.object({
      sheets: z.array(
        z.object({
          path: z.string(),
          tiles: z.array(
            z.object({
              at: seconds,
              position: z.number().int().min(1).max(16),
            }),
          ),
        }),
      ),
      leftOut: z.array(seconds),
    }),
  }),
]);

export type Manifest = z.output<typeof manifestSchema>;
export type VideoManifest = Extract<Manifest, { kind: "video" }>;
