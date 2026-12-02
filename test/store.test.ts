import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { openStore } from "../src/adapters/store.js";

const newDir = () => mkdtemp(join(tmpdir(), "reelsight-test-"));

describe("openStore", () => {
  it("gives two different files with the same name different keys", async () => {
    const dir = await newDir();
    const paths = ["a", "b"].map((folder) => join(dir, folder, "talk.mp4"));
    for (const [i, path] of paths.entries()) {
      await mkdir(join(path, ".."));
      await writeFile(path, `video ${String(i)}`);
    }
    const store = openStore(await newDir());
    const [first, second] = await Promise.all(
      paths.map((path) => store.fileKey(path)),
    );
    expect(first).not.toBe(second);
  });

  it("never lets a reader see half a file while it is rewritten", async () => {
    const store = openStore(await newDir());
    const versions = ["a", "b"].map((letter) => letter.repeat(8_000_000));
    await store.write("key", "manifest.json", versions[0] as string);
    const path = join(store.folder("key"), "manifest.json");
    const state = { writing: true };
    const writer = (async () => {
      for (let i = 1; i <= 20; i++) {
        await store.write("key", "manifest.json", versions[i % 2] as string);
      }
      state.writing = false;
    })();
    const seen = new Set<string>();
    while (state.writing) seen.add(await readFile(path, "utf8"));
    await writer;
    for (const text of seen) expect(versions).toContain(text);
  });

  it("removes a lock left by a process that has died, and takes it", async () => {
    const store = openStore(await newDir());
    const child = spawn(process.execPath, ["-e", ""]);
    await once(child, "exit");
    await mkdir(store.folder("key"), { recursive: true });
    const lockFile = join(store.folder("key"), "lock");
    await writeFile(lockFile, String(child.pid));
    const release = await store.lock("key", AbortSignal.timeout(2000));
    expect(await readFile(lockFile, "utf8")).toBe(String(process.pid));
    await release();
  });

  it("makes a second lock wait until the first is released", async () => {
    const store = openStore(await newDir());
    const signal = AbortSignal.timeout(2000);
    const releaseFirst = await store.lock("key", signal);
    let secondHeld = false;
    const second = store.lock("key", signal).then((release) => {
      secondHeld = true;
      return release;
    });
    await setTimeout(300);
    expect(secondHeld).toBe(false);
    await releaseFirst();
    await (
      await second
    )();
    expect(secondHeld).toBe(true);
  });

  it("prunes folders unused for 7 days, but never a locked one", async () => {
    const root = await newDir();
    const store = openStore(root);
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    for (const key of ["old", "locked", "recent"]) await store.touch(key);
    for (const key of ["old", "locked"]) {
      const stamp = join(store.folder(key), "last-used");
      await utimes(stamp, eightDaysAgo, eightDaysAgo);
    }
    const release = await store.lock("locked", AbortSignal.timeout(2000));

    await store.prune(Date.now());
    await release();

    expect(existsSync(store.folder("old"))).toBe(false);
    expect(existsSync(store.folder("locked"))).toBe(true);
    expect(existsSync(store.folder("recent"))).toBe(true);
  });

  it("prunes past a stray file in videos/, such as .DS_Store", async () => {
    const root = await newDir();
    const store = openStore(root);
    const stray = join(root, "videos", ".DS_Store");
    await mkdir(join(root, "videos"));
    await writeFile(stray, "");
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    await utimes(stray, eightDaysAgo, eightDaysAgo);
    await expect(store.prune(Date.now())).resolves.toBeUndefined();
  });
});
