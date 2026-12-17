import type {
  frameRate,
  grabFrames,
  grayFrames,
  probe,
  scanFrames,
  tileSheets,
  toWav,
} from "../adapters/ffmpeg.js";
import type { parseSource } from "../adapters/source.js";
import type { openStore } from "../adapters/store.js";
import type {
  TranscribeOptions,
  Transcriber,
} from "../adapters/whisper-cpp.js";
import { ReelsightError } from "../domain/errors.js";
import { planFrames } from "../domain/frames.js";
import {
  manifestSchema,
  type Manifest,
  type VideoManifest,
} from "../domain/manifest.js";
import {
  motionEnergy,
  movementSegments,
  planMotion,
  type Point,
  type Segment as Movement,
} from "../domain/motion.js";
import { layoutSheets, planOverview } from "../domain/overview.js";
import { parseRanges, planScan, sceneEnds } from "../domain/scan.js";
import { formatTime, type Seconds } from "../domain/time.js";
import {
  checkEndsEarly,
  collapseRepetitions,
  DEFAULT_MODEL,
  speechAround,
  SPEECH_MODELS,
  type Segment,
} from "../domain/transcript.js";

export interface Deps {
  ffmpeg: {
    probe: typeof probe;
    frameRate: typeof frameRate;
    grabFrames: typeof grabFrames;
    grayFrames: typeof grayFrames;
    scanFrames: typeof scanFrames;
    tileSheets: typeof tileSheets;
    toWav: typeof toWav;
  };
  transcriber: Transcriber;
  store: ReturnType<typeof openStore>;
  parseSource: typeof parseSource;
}

export interface WatchOptions {
  noSpeech: boolean;
  audioOnly?: boolean;
  fresh?: boolean;
  model?: string | undefined;
  language?: string | undefined;
  prompt?: string | undefined;
  signal?: AbortSignal;
}

const FILE_KEY = /^[0-9a-f]{16}$/;

export function createReelsight({
  ffmpeg,
  store,
  parseSource,
  transcriber,
}: Deps) {
  const readManifest = async (key: string): Promise<Manifest | null> => {
    const text = await store.read(key, "manifest.json");
    if (text === null) return null;
    try {
      const parsed = manifestSchema.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  };

  const findVideo = async (ref: string) => {
    const file = FILE_KEY.test(ref) ? null : await fileOf(ref);
    const key = file ? await store.fileKey(file.path) : ref;
    const manifest = await readManifest(key);
    if (!manifest) {
      throw new ReelsightError(
        "NOT_FOUND",
        `${ref} has not been watched yet. Run reelsight watch first.`,
      );
    }
    const path = file?.path ?? manifest.source.path;
    if (!file) await checkUnchanged(path, key);
    await store.touch(key);
    return { key, manifest, path };
  };

  const fileOf = async (input: string) => {
    const source = await parseSource(input);
    if (source.kind === "url") {
      throw new ReelsightError(
        "BAD_INPUT",
        "Web addresses are not supported yet. Download the video and pass the file.",
      );
    }
    return source;
  };

  const checkUnchanged = async (path: string, key: string) => {
    const changed = new ReelsightError(
      "NOT_FOUND",
      `${path} has moved or changed since it was watched. Run reelsight watch on the file and use the key it gives.`,
    );
    let current: string;
    try {
      current = await store.fileKey((await fileOf(path)).path);
    } catch (error) {
      const { code } = error as { code?: string };
      if (code === "BAD_INPUT" || code === "ENOENT") throw changed;
      throw error;
    }
    if (current !== key) throw changed;
  };

  /** A video watched with --audio-only is stored without its picture length. */
  const pictureLengthOf = async (
    ref: string,
    manifest: Manifest,
    path: string,
    signal: AbortSignal,
  ): Promise<Seconds> => {
    const pictureSeconds =
      manifest.kind === "video"
        ? manifest.pictureSeconds
        : (await ffmpeg.probe(path, signal)).pictureSeconds;
    if (pictureSeconds === null) {
      throw new ReelsightError(
        "BAD_INPUT",
        `${ref} has sound only, so there are no pictures to get.`,
      );
    }
    return pictureSeconds;
  };

  /** Grabs 180 px tiles at `times` into `<folder>tiles` and joins them into 4x4 sheets in `<folder>sheets`. */
  const makeSheets = async (
    path: string,
    key: string,
    folder: string,
    times: Seconds[],
    pictureSeconds: Seconds,
    signal: AbortSignal,
  ): Promise<VideoManifest["overview"]> => {
    const grabbed = await ffmpeg.grabFrames(path, times, {
      height: 180,
      pictureSeconds,
      dir: await store.makeFolder(key, `${folder}tiles`, { empty: true }),
      signal,
    });
    const { sheets, leftOut } = layoutSheets(
      times,
      grabbed.map((frame) => frame.at),
    );
    const pictureAt = new Map(grabbed.map((f) => [f.at, f.path]));
    const sheetPaths = await ffmpeg.tileSheets(
      sheets.map((tiles) => tiles.map((t) => pictureAt.get(t.at) as string)),
      await store.makeFolder(key, `${folder}sheets`, { empty: true }),
      signal,
    );
    return {
      sheets: sheets.map((tiles, i) => ({
        path: sheetPaths[i] as string,
        tiles,
      })),
      leftOut,
    };
  };

  const transcribe = async (
    path: string,
    key: string,
    options: TranscribeOptions,
  ): Promise<Manifest["transcript"]> => {
    const { audioSeconds, signal } = options;
    try {
      const wav = await ffmpeg.toWav(
        path,
        await store.makeFolder(key, "audio", { empty: true }),
        { audioSeconds, signal },
      );
      const { segments, warnings } = collapseRepetitions(
        await transcriber.transcribe(wav, options),
      );
      const endsEarly = checkEndsEarly(segments, audioSeconds);
      return {
        status: "done",
        segments,
        warnings: endsEarly ? [...warnings, endsEarly] : warnings,
      };
    } finally {
      await store.remove(key, "audio");
    }
  };

  return {
    indexFile: (key: string) => `${store.folder(key)}/index.txt`,
    manifestFile: (key: string) => `${store.folder(key)}/manifest.json`,

    async watch(
      input: string,
      {
        noSpeech,
        audioOnly = false,
        fresh = false,
        model = DEFAULT_MODEL,
        language,
        prompt,
        signal = new AbortController().signal,
      }: WatchOptions,
    ): Promise<Manifest> {
      if (audioOnly && noSpeech) {
        throw new ReelsightError(
          "BAD_INPUT",
          "--audio-only with --no-speech would produce nothing.",
        );
      }
      if (!SPEECH_MODELS.includes(model)) {
        throw new ReelsightError(
          "BAD_INPUT",
          `Unknown model "${model}". Choose one of: ${SPEECH_MODELS.join(", ")}.`,
        );
      }
      const source = await fileOf(input);
      const key = await store.fileKey(source.path);
      await store.prune(Date.now());
      const release = await store.lock(key, signal);
      try {
        const cached = fresh ? null : await readManifest(key);
        const lengths =
          cached?.kind === "video"
            ? cached
            : await ffmpeg.probe(source.path, signal);
        checkRun(input, lengths, { noSpeech, audioOnly });
        // A fresh run empties the sheets folder, so a stored manifest left behind would list deleted files.
        if (fresh) await store.remove(key, "manifest.json");
        const { audioSeconds, pictureSeconds } = lengths;
        const stored = cached?.transcript;
        const transcript = await transcriptFor(
          stored,
          audioSeconds,
          noSpeech,
          (seconds) =>
            transcribe(source.path, key, {
              audioSeconds: seconds,
              signal,
              model,
              language,
              prompt,
            }),
        );
        const storedOverview =
          cached?.kind === "video" ? cached.overview : undefined;
        const overview =
          storedOverview ??
          (pictureSeconds !== null && !audioOnly
            ? await makeSheets(
                source.path,
                key,
                "",
                planOverview(pictureSeconds),
                pictureSeconds,
                signal,
              )
            : undefined);
        const shared = {
          schemaVersion: 1 as const,
          id: key,
          source,
          audioSeconds,
          transcript,
          createdAt: cached?.createdAt ?? new Date().toISOString(),
        };
        const manifest: Manifest =
          overview && pictureSeconds !== null
            ? { ...shared, kind: "video", pictureSeconds, overview }
            : { ...shared, kind: "audio" };
        const grew = transcript !== stored || overview !== storedOverview;
        if (grew) {
          await store.write(key, "index.txt", indexText(manifest));
        }
        if (grew || cached?.source.path !== source.path) {
          await store.write(key, "manifest.json", JSON.stringify(manifest));
        }
        await store.touch(key);
        return manifest;
      } finally {
        await release();
      }
    },

    async frames(
      ref: string,
      spec: string,
      { signal = new AbortController().signal }: { signal?: AbortSignal } = {},
    ): Promise<{ at: Seconds; path: string }[]> {
      const { key, manifest, path } = await findVideo(ref);
      const pictureSeconds = await pictureLengthOf(ref, manifest, path, signal);
      return ffmpeg.grabFrames(path, planFrames(spec, pictureSeconds), {
        height: 720,
        pictureSeconds,
        dir: await store.makeFolder(key, "frames", { empty: false }),
        signal,
      });
    },

    /** Sheets of tiles at each scene end in each range, topped up so no gap is over 10 s; each range fills its own sheets. */
    async scan(
      ref: string,
      ranges: string,
      { signal = new AbortController().signal }: { signal?: AbortSignal } = {},
    ): Promise<VideoManifest["overview"]["sheets"]> {
      const { key, manifest, path } = await findVideo(ref);
      const pictureSeconds = await pictureLengthOf(ref, manifest, path, signal);
      const sheets = [];
      for (const range of parseRanges(ranges, pictureSeconds)) {
        const folder = `scan/${String(range.start)}-${String(range.end)}/`;
        const frames = await ffmpeg.scanFrames(path, range, {
          dir: await store.makeFolder(key, `${folder}frames`, { empty: true }),
          signal,
        });
        const times = planScan(range, sceneEnds(frames));
        const made = await makeSheets(
          path,
          key,
          folder,
          times,
          pictureSeconds,
          signal,
        );
        sheets.push(...made.sheets);
      }
      return sheets;
    },

    /** How much moves between gray pictures of one range, and the stretches where something moves. Times count from the video start. */
    async motion(
      ref: string,
      rangeText: string,
      {
        fps: askedFps,
        signal = new AbortController().signal,
      }: { fps?: number | undefined; signal?: AbortSignal },
    ): Promise<{
      fps: number;
      times: Seconds[];
      energy: number[];
      centres: (Point | null)[];
      segments: Movement[];
      sheets: VideoManifest["overview"]["sheets"];
    }> {
      const { key, manifest, path } = await findVideo(ref);
      const pictureSeconds = await pictureLengthOf(ref, manifest, path, signal);
      const { fps, withSheets, ...range } = planMotion(rangeText, {
        pictureSeconds,
        videoFps: await ffmpeg.frameRate(path, signal),
        fps: askedFps,
      });
      const folder = `motion/${String(range.start)}-${String(range.end)}@${String(fps)}/`;
      const frames = await ffmpeg.grayFrames(path, range, {
        fps,
        dir: await store.makeFolder(key, `${folder}frames`, { empty: true }),
        signal,
      });
      const fromStart = (seconds: number) => (range.start + seconds) as Seconds;
      const times = frames.pictures.map((_, i) => fromStart(i / fps));
      const { energy, centres } = motionEnergy(frames);
      const sheets = withSheets
        ? (await makeSheets(path, key, folder, times, pictureSeconds, signal))
            .sheets
        : [];
      return {
        fps,
        times,
        energy,
        centres,
        segments: movementSegments(energy, fps).map((s) => ({
          start: fromStart(s.start),
          end: fromStart(s.end),
          peak: fromStart(s.peak),
        })),
        sheets,
      };
    },
  };
}

type Transcript = Manifest["transcript"];

/** Returns `stored` itself when it can be reused: `watch` rewrites its files only when it gets another object. */
async function transcriptFor(
  stored: Transcript | undefined,
  audioSeconds: Seconds | null,
  noSpeech: boolean,
  transcribe: (audioSeconds: Seconds) => Promise<Transcript>,
): Promise<Transcript> {
  if (stored?.status === "done") return stored;
  if (audioSeconds === null) {
    return stored ?? { status: "none", reason: "noAudio" };
  }
  if (noSpeech) return stored ?? { status: "none", reason: "skipped" };
  return transcribe(audioSeconds);
}

function checkRun(
  input: string,
  {
    audioSeconds,
    pictureSeconds,
  }: { audioSeconds: Seconds | null; pictureSeconds: Seconds | null },
  { noSpeech, audioOnly }: { noSpeech: boolean; audioOnly: boolean },
): void {
  const refuse = (why: string) =>
    new ReelsightError("BAD_INPUT", `${input} ${why}`);
  if (pictureSeconds === null && audioSeconds === null) {
    throw refuse("has no picture and no sound.");
  }
  if (pictureSeconds === null && noSpeech) {
    throw refuse("has no picture, so --no-speech would produce nothing.");
  }
  if (audioSeconds === null && audioOnly) {
    throw refuse("has no sound, so --audio-only would produce nothing.");
  }
}

function indexText(manifest: Manifest): string {
  const segments =
    manifest.transcript.status === "done" ? manifest.transcript.segments : [];
  const lines =
    manifest.kind === "video"
      ? pictureLines(manifest, segments)
      : segments.map((s) => `${formatTime(s.start)}  ${s.text}`);
  return lines.join("\n").concat("\n");
}

function pictureLines(
  { overview, pictureSeconds }: VideoManifest,
  segments: Segment[],
): string[] {
  const pictures =
    overview.sheets.flatMap((sheet) => sheet.tiles).length +
    overview.leftOut.length;
  const halfGap = pictureSeconds / pictures / 2;
  return overview.sheets.flatMap((sheet, i) =>
    sheet.tiles.map((tile) =>
      [
        formatTime(tile.at),
        `sheet ${String(i + 1)}, tile ${String(tile.position)}`,
        speechAround(segments, tile.at, halfGap),
      ]
        .filter(Boolean)
        .join("  "),
    ),
  );
}

export { ReelsightError } from "../domain/errors.js";
export { formatTime } from "../domain/time.js";
export type { TranscriptWarning } from "../domain/transcript.js";
