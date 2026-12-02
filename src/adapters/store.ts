import { createHash, randomUUID } from "node:crypto";
import {
  link,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

const EDGE_BYTES = 4 * 1024 * 1024;
const UNUSED_DAYS = 7;

export function cacheRoot(env: NodeJS.ProcessEnv): string {
  if (env.REELSIGHT_CACHE) return env.REELSIGHT_CACHE;
  return join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "reelsight");
}

export function openStore(root: string) {
  const folder = (key: string) => join(root, "videos", key);
  const write = async (key: string, name: string, data: string) => {
    await mkdir(folder(key), { recursive: true });
    const path = join(folder(key), name);
    const temp = `${path}.${randomUUID()}.tmp`;
    await writeFile(temp, data);
    await rename(temp, path);
  };
  return {
    folder,
    write,
    touch: (key: string) => write(key, "last-used", ""),
    async prune(now: number): Promise<void> {
      const videos = join(root, "videos");
      const keys = await readdir(videos).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      });
      for (const key of keys) {
        if (await isHeld(join(folder(key), "lock"))) continue;
        const lastUsed = await stat(join(folder(key), "last-used"))
          .catch(() => stat(folder(key)))
          .catch(() => null);
        if (lastUsed === null) continue;
        if (now - lastUsed.mtimeMs > UNUSED_DAYS * 24 * 60 * 60 * 1000) {
          await rm(folder(key), { recursive: true, force: true });
        }
      }
    },
    async lock(key: string, signal: AbortSignal): Promise<() => Promise<void>> {
      await mkdir(folder(key), { recursive: true });
      const lockFile = join(folder(key), "lock");
      const temp = `${lockFile}.${randomUUID()}.tmp`;
      await writeFile(temp, String(process.pid));
      try {
        for (;;) {
          if (await linkIfFree(temp, lockFile)) {
            return () => rm(lockFile, { force: true });
          }
          if (await isHeld(lockFile)) {
            await setTimeout(100, undefined, { signal });
          } else {
            // ponytail: two waiters clearing the same stale lock can race; fine for one person's machine.
            await rm(lockFile, { force: true });
          }
        }
      } finally {
        await rm(temp, { force: true });
      }
    },
    async fileKey(path: string): Promise<string> {
      const file = await open(path);
      try {
        const { size } = await file.stat();
        const hash = createHash("sha256").update(String(size));
        for (const start of new Set([0, Math.max(0, size - EDGE_BYTES)])) {
          const { buffer, bytesRead } = await file.read({
            buffer: Buffer.alloc(EDGE_BYTES),
            position: start,
          });
          hash.update(buffer.subarray(0, bytesRead));
        }
        return hash.digest("hex").slice(0, 16);
      } finally {
        await file.close();
      }
    },
  };
}

async function linkIfFree(from: string, to: string): Promise<boolean> {
  try {
    await link(from, to);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

async function isHeld(lockFile: string): Promise<boolean> {
  const text = await readFile(lockFile, "utf8").catch(() => null);
  if (text === null) return false;
  const pid = Number(text);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
