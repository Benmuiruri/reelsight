import { z } from "zod";
import type { Seconds } from "./time.js";

const seconds = z
  .number()
  .nonnegative()
  .transform((n) => n as Seconds);

export const manifestSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string(),
  kind: z.literal("video"),
  source: z.object({ kind: z.literal("file"), path: z.string() }),
  audioSeconds: seconds.nullable(),
  pictureSeconds: seconds,
  transcript: z.object({
    status: z.literal("none"),
    reason: z.enum(["noAudio", "skipped"]),
  }),
  overview: z.object({
    sheets: z.array(
      z.object({
        path: z.string(),
        tiles: z.array(
          z.object({ at: seconds, position: z.number().int().min(1).max(16) }),
        ),
      }),
    ),
    leftOut: z.array(seconds),
  }),
  createdAt: z.string(),
});

export type Manifest = z.output<typeof manifestSchema>;
