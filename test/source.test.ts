import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { parseSource } from "../src/adapters/source.js";
import { makeFixture } from "./fixtures.js";

describe("parseSource", () => {
  it("rejects --exec=touch /tmp/pwned with BAD_INPUT, and nothing runs", async () => {
    const pwned = join(
      await mkdtemp(join(tmpdir(), "reelsight-test-")),
      "pwned",
    );
    await expect(parseSource(`--exec=touch ${pwned}`)).rejects.toMatchObject({
      code: "BAD_INPUT",
    });
    expect(existsSync(pwned)).toBe(false);
  });

  it("accepts an https address, and turns a relative file path into a full one", async () => {
    await expect(parseSource("https://youtu.be/x")).resolves.toEqual({
      kind: "url",
      url: "https://youtu.be/x",
    });
    const video = await makeFixture("red-square.mp4");
    await expect(parseSource(relative(process.cwd(), video))).resolves.toEqual({
      kind: "file",
      path: video,
    });
  });
});
