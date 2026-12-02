import type { grabFrames, probe, tileSheets } from "../adapters/ffmpeg.js";
import type { parseSource } from "../adapters/source.js";
import type { openStore } from "../adapters/store.js";
import { ReelsightError } from "../domain/errors.js";
import { planFrames } from "../domain/frames.js";
import { manifestSchema, type Manifest } from "../domain/manifest.js";
import { layoutSheets, planOverview } from "../domain/overview.js";
import { formatTime, type Seconds } from "../domain/time.js";

export interface Deps {
  ffmpeg: {
    probe: typeof probe;
    grabFrames: typeof grabFrames;
    tileSheets: typeof tileSheets;
  };
  store: ReturnType<typeof openStore>;
  parseSource: typeof parseSource;
}

export interface WatchOptions {
  noSpeech: boolean;
  audioOnly?: boolean;
  signal?: AbortSignal;
}

const FILE_KEY = /^[0-9a-f]{16}$/;

export function createReelsight({ ffmpeg, store, parseSource }: Deps) {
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

  const makeOverview = async (
    path: string,
    key: string,
    pictureSeconds: Seconds,
    signal: AbortSignal,
  ): Promise<Manifest["overview"]> => {
    const times = planOverview(pictureSeconds);
    const grabbed = await ffmpeg.grabFrames(path, times, {
      height: 180,
      pictureSeconds,
      dir: await store.makeFolder(key, "tiles", { empty: true }),
      signal,
    });
    const { sheets, leftOut } = layoutSheets(
      times,
      grabbed.map((frame) => frame.at),
    );
    const pictureAt = new Map(grabbed.map((f) => [f.at, f.path]));
    const sheetPaths = await ffmpeg.tileSheets(
      sheets.map((tiles) => tiles.map((t) => pictureAt.get(t.at) as string)),
      await store.makeFolder(key, "sheets", { empty: true }),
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

  return {
    async watch(
      input: string,
      {
        noSpeech,
        audioOnly = false,
        signal = new AbortController().signal,
      }: WatchOptions,
    ): Promise<Manifest> {
      if (audioOnly && noSpeech) {
        throw new ReelsightError(
          "BAD_INPUT",
          "--audio-only with --no-speech would produce nothing.",
        );
      }
      const source = await fileOf(input);
      const key = await store.fileKey(source.path);
      await store.prune(Date.now());
      const release = await store.lock(key, signal);
      try {
        const cached = await readManifest(key);
        const lengths = cached ?? (await ffmpeg.probe(source.path, signal));
        const pictureSeconds = checkRun(input, lengths, {
          noSpeech,
          audioOnly,
        });
        if (cached) {
          const current = { ...cached, source };
          if (cached.source.path !== source.path) {
            await store.write(key, "manifest.json", JSON.stringify(current));
          }
          await store.touch(key);
          return current;
        }
        const { audioSeconds } = lengths;
        const overview = await makeOverview(
          source.path,
          key,
          pictureSeconds,
          signal,
        );
        const manifest: Manifest = {
          schemaVersion: 1,
          id: key,
          kind: "video",
          source,
          audioSeconds,
          pictureSeconds,
          transcript: {
            status: "none",
            reason: audioSeconds === null ? "noAudio" : "skipped",
          },
          overview,
          createdAt: new Date().toISOString(),
        };
        await store.write(key, "index.txt", indexText(manifest));
        await store.write(key, "manifest.json", JSON.stringify(manifest));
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
      return ffmpeg.grabFrames(
        path,
        planFrames(spec, manifest.pictureSeconds),
        {
          height: 720,
          pictureSeconds: manifest.pictureSeconds,
          dir: await store.makeFolder(key, "frames", { empty: false }),
          signal,
        },
      );
    },
  };
}

function checkRun(
  input: string,
  {
    audioSeconds,
    pictureSeconds,
  }: { audioSeconds: Seconds | null; pictureSeconds: Seconds | null },
  { noSpeech, audioOnly }: { noSpeech: boolean; audioOnly: boolean },
): Seconds {
  const refuse = (why: string) =>
    new ReelsightError("BAD_INPUT", `${input} ${why}`);
  if (pictureSeconds === null && audioSeconds === null) {
    throw refuse("has no picture and no sound.");
  }
  if (audioSeconds !== null && !noSpeech) {
    const advice =
      pictureSeconds !== null && !audioOnly ? " Pass --no-speech for now." : "";
    throw refuse(`has sound, and speech arrives in a later version.${advice}`);
  }
  if (pictureSeconds === null) {
    throw refuse("has no picture, so --no-speech would produce nothing.");
  }
  if (audioOnly) {
    throw refuse("has no sound, so --audio-only would produce nothing.");
  }
  return pictureSeconds;
}

function indexText(manifest: Manifest): string {
  return manifest.overview.sheets
    .flatMap((sheet, i) =>
      sheet.tiles.map(
        (tile) =>
          `${formatTime(tile.at)}  sheet ${String(i + 1)}, tile ${String(tile.position)}`,
      ),
    )
    .join("\n")
    .concat("\n");
}

export { ReelsightError } from "../domain/errors.js";
