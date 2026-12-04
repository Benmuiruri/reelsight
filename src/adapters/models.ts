import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { ReelsightError } from "../domain/errors.js";

export interface ModelFile {
  url: string;
  sha256: string;
  /** Shown to the person before the download starts. */
  size: string;
}

const WHISPER = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";
const VAD = "https://huggingface.co/ggml-org/whisper-vad/resolve/main";

/** Model files and their pinned SHA-256 (ADR 9). Hugging Face shows each hash in its `x-linked-etag` header. */
export const MODELS: Record<string, ModelFile> = {
  "large-v3-turbo": {
    url: `${WHISPER}/ggml-large-v3-turbo.bin`,
    sha256: "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69",
    size: "1.6 GB",
  },
  small: {
    url: `${WHISPER}/ggml-small.bin`,
    sha256: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
    size: "490 MB",
  },
  "silero-v6.2.0": {
    url: `${VAD}/ggml-silero-v6.2.0.bin`,
    sha256: "2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987",
    size: "1 MB",
  },
};

/**
 * The path of a model file in `<root>/models`, downloading it first if it is not there.
 * A file only reaches that path after its checksum passed, so an existing one is trusted.
 */
export async function ensureModel(
  name: string,
  {
    root,
    signal,
    onDownload,
  }: {
    root: string;
    signal: AbortSignal;
    onDownload?: (name: string, size: string) => void;
  },
  models: Record<string, ModelFile> = MODELS,
): Promise<string> {
  const model = Object.hasOwn(models, name) ? models[name] : undefined;
  if (!model) {
    throw new ReelsightError(
      "BAD_INPUT",
      `Unknown model "${name}". Choose one of: ${Object.keys(models).join(", ")}.`,
    );
  }
  const dir = join(root, "models");
  const path = join(dir, `ggml-${name}.bin`);
  if (await exists(path)) return path;
  await mkdir(dir, { recursive: true });
  onDownload?.(name, model.size);
  // ponytail: two first runs at once both download; each uses its own temp file, so the result is still right.
  const temp = join(dir, `${randomUUID()}.tmp`);
  try {
    const sha256 = await download(model.url, temp, signal).catch(
      (error: unknown) => {
        // A cancel or a disk error (no space, no permission) is not a download problem.
        if (signal.aborted || (error as { syscall?: string }).syscall)
          throw error;
        throw new ReelsightError(
          "PROCESS_FAILED",
          `Downloading model "${name}" from ${model.url} failed: ${reason(error)}. Check the internet connection and try again.`,
        );
      },
    );
    if (sha256 !== model.sha256) {
      throw new ReelsightError(
        "MODEL_CHECKSUM",
        `The download of model "${name}" from ${model.url} does not match its pinned checksum, so it was deleted. Try again; if it keeps failing, the file online has changed.`,
      );
    }
    await rename(temp, path);
    return path;
  } finally {
    await rm(temp, { force: true });
  }
}

/** Streams `url` into `path` and returns the SHA-256 of what arrived. */
async function download(
  url: string,
  path: string,
  signal: AbortSignal,
): Promise<string> {
  const response = await fetch(url, { signal });
  if (!response.ok || !response.body) {
    throw new Error(
      `the server answered ${String(response.status)} ${response.statusText}`,
    );
  }
  const hash = createHash("sha256");
  const file = await open(path, "w");
  try {
    for await (const chunk of response.body) {
      hash.update(chunk);
      await file.writeFile(chunk);
    }
  } finally {
    await file.close();
  }
  return hash.digest("hex");
}

/** The error's message plus its cause, since fetch hides the real reason ("fetch failed") one level down. */
function reason(error: unknown): string {
  const { message, cause } = error as { message?: string; cause?: unknown };
  const detail = (cause as { message?: string } | undefined)?.message;
  return detail ? `${String(message)} (${detail})` : String(message);
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}
