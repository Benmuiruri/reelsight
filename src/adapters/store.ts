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
  const lockFile = (key: string) => join(folder(key), "lock");
  const release = (key: string) => rm(lockFile(key), { force: true });
  const tryLock = async (key: string): Promise<boolean> => {
    const temp = join(root, `lock-${randomUUID()}.tmp`);
    await writeFile(temp, String(process.pid));
    try {
      if (await linkIfFree(temp, lockFile(key))) return true;
      if (!(await holderIsDead(lockFile(key)))) return false;
      // ponytail: two callers clearing the same dead lock can race; fine for one person's machine.
      await rm(lockFile(key), { force: true });
      return await linkIfFree(temp, lockFile(key));
    } finally {
      await rm(temp, { force: true });
    }
  };
  return {
    folder,
    write,
    touch: (key: string) => write(key, "last-used", ""),
    async read(key: string, name: string): Promise<string | null> {
      return readFile(join(folder(key), name), "utf8").catch(
        (error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
          throw error;
        },
      );
    },
    async makeFolder(
      key: string,
      name: string,
      { empty }: { empty: boolean },
    ): Promise<string> {
      const path = join(folder(key), name);
      if (empty) await rm(path, { recursive: true, force: true });
      await mkdir(path, { recursive: true });
      return path;
    },
    remove: (key: string, name: string) =>
      rm(join(folder(key), name), { recursive: true, force: true }),
    async prune(now: number): Promise<void> {
      const videos = join(root, "videos");
      const entries = await readdir(videos, { withFileTypes: true }).catch(
        (error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
          throw error;
        },
      );
      const keys = entries.filter((e) => e.isDirectory()).map((e) => e.name);
      const isOld = (time: number) =>
        now - time > UNUSED_DAYS * 24 * 60 * 60 * 1000;
      for (const key of keys) {
        const lastUsed = await stat(join(folder(key), "last-used"))
          .catch(() => stat(folder(key)))
          .catch(() => null);
        if (lastUsed === null || !isOld(lastUsed.mtimeMs)) continue;
        if (!(await tryLock(key))) continue;
        const stamp = await stat(join(folder(key), "last-used")).catch(
          () => null,
        );
        if (stamp && !isOld(stamp.mtimeMs)) {
          await release(key);
          continue;
        }
        const trash = join(root, `trash-${randomUUID()}`);
        try {
          await rename(folder(key), trash);
        } catch (error) {
          await release(key);
          throw error;
        }
        await rm(trash, { recursive: true, force: true });
      }
    },
    async lock(key: string, signal: AbortSignal): Promise<() => Promise<void>> {
      for (;;) {
        await mkdir(folder(key), { recursive: true });
        if (await tryLock(key)) return () => release(key);
        await setTimeout(100, undefined, { signal });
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
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EEXIST" || code === "ENOENT") return false;
    throw error;
  }
}

async function holderIsDead(lockFile: string): Promise<boolean> {
  const text = await readFile(lockFile, "utf8").catch(() => null);
  if (text === null) return false;
  const pid = Number(text);
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}
