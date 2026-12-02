import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli/main.js";
import { makeFixture } from "./fixtures.js";

async function runCli(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const env = { REELSIGHT_CACHE: await mkdtemp(join(tmpdir(), "reelsight-")) };
  const code = await main(argv, {
    env,
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
  });
  return { code, stdout: out.join(""), stderr: err.join("") };
}

describe("reelsight CLI", () => {
  it("exits 2 on bad input and 1 on other errors, with the message on stderr", async () => {
    const bad = await runCli(["watch", "--", "--exec=touch /tmp/pwned"]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain("--exec=touch /tmp/pwned");

    const unknownOption = await runCli(["watch", "--exec=touch /tmp/pwned"]);
    expect(unknownOption.code).toBe(2);

    const missing = await runCli(["frames", "0123456789abcdef", "--at", "1"]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("not been watched");
  });

  it("prints the manifest as JSON with --json", async () => {
    const video = await makeFixture("silent.mp4");
    const { code, stdout } = await runCli(["watch", video, "--json"]);
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({
      kind: "video",
      source: { path: video },
    });
  });
});
