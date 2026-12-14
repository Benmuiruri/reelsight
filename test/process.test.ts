import { describe, expect, it } from "vitest";
import { run } from "../src/adapters/process.js";

const node = process.execPath;
const options = { timeout: 5000, signal: new AbortController().signal };

describe("run", () => {
  it("passes a file name with ; and $(...) as one argument, never to a shell", async () => {
    const name = "a; echo pwned $(echo hi).mp4";
    const { stdout } = await run(
      node,
      ["-e", "process.stdout.write(process.argv[1])", name],
      options,
    );
    expect(stdout).toBe(name);
  });

  it("accepts a time limit worked out from a video length, like 149210.794 ms", async () => {
    const { stdout } = await run(node, ["-e", "process.stdout.write('ok')"], {
      timeout: 149_210.794,
      signal: new AbortController().signal,
    });
    expect(stdout).toBe("ok");
  });

  it.each([
    [
      "timeout",
      { timeout: 200, signal: new AbortController().signal },
      {
        code: "PROCESS_FAILED",
        message: expect.stringMatching(/0\.2 s/) as string,
      },
    ],
    [
      "abort",
      { timeout: 5000, signal: AbortSignal.timeout(200) },
      { name: "AbortError" },
    ],
  ])("stops a program that hangs when the %s fires", async (_, opts, error) => {
    const started = Date.now();
    await expect(
      run(node, ["-e", "setTimeout(() => {}, 10_000)"], opts),
    ).rejects.toMatchObject(error);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("puts the last lines of stderr in the error when a program fails", async () => {
    const script =
      "for (let i = 1; i <= 30; i++) console.error('line ' + i); process.exit(3)";
    const failure = run(node, ["-e", script], options);
    await expect(failure).rejects.toMatchObject({
      code: "PROCESS_FAILED",
      message: expect.stringMatching(/exit code 3[\s\S]*line 30/) as string,
    });
    await expect(failure).rejects.not.toMatchObject({
      message: expect.stringContaining("line 1\n") as string,
    });
  });

  it("says MISSING_TOOL with the program's name when it is not installed", async () => {
    await expect(
      run("reelsight-no-such-tool", [], options),
    ).rejects.toMatchObject({
      code: "MISSING_TOOL",
      message: expect.stringContaining("reelsight-no-such-tool") as string,
    });
  });

  it("gives Node's reason when a program is stopped for writing more than 1 MB", async () => {
    await expect(
      run(node, ["-e", "process.stdout.write('x'.repeat(2e6))"], options),
    ).rejects.toMatchObject({
      code: "PROCESS_FAILED",
      message: expect.stringContaining("maxBuffer length exceeded") as string,
    });
  });
});
