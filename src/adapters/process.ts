import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ReelsightError } from "../domain/errors.js";

const exec = promisify(execFile);

export async function run(
  cmd: string,
  args: string[],
  {
    timeout,
    signal,
    cwd,
  }: { timeout: number; signal: AbortSignal; cwd?: string },
): Promise<{ stdout: string; stderr: string }> {
  try {
    return await exec(cmd, args, { timeout: Math.ceil(timeout), signal, cwd });
  } catch (error) {
    if (signal.aborted) throw error;
    const failure = error as {
      code?: string | number | null;
      signal?: string | null;
      killed?: boolean;
      stderr?: string;
      message: string;
    };
    if (failure.code === "ENOENT") {
      throw new ReelsightError(
        "MISSING_TOOL",
        `${cmd} is not installed. ${installHint(cmd)}`,
      );
    }
    if (typeof failure.code === "string") {
      throw new ReelsightError(
        "PROCESS_FAILED",
        `${cmd} could not run: ${failure.message}`,
      );
    }
    if (failure.killed) {
      throw new ReelsightError(
        "PROCESS_FAILED",
        `${cmd} was stopped after ${String(timeout / 1000)} s without finishing.`,
      );
    }
    const ended = failure.signal
      ? `killed by ${failure.signal}`
      : `exit code ${String(failure.code)}`;
    const lastLines = (failure.stderr ?? "").trimEnd().split("\n").slice(-10);
    throw new ReelsightError(
      "PROCESS_FAILED",
      `${cmd} failed (${ended}). The end of its error output:\n${lastLines.join("\n")}`,
    );
  }
}

const installHints: Record<string, Partial<Record<NodeJS.Platform, string>>> = {
  ffmpeg: {
    darwin: "Install it with: brew install ffmpeg",
    linux: "Install it with: sudo apt-get install -y ffmpeg",
  },
  "whisper-cli": {
    darwin: "Install it with: brew install whisper-cpp",
    linux:
      "There is no apt package; build whisper.cpp from source (see the README).",
  },
  "whisper-vad-speech-segments": {
    darwin: "It comes with whisper.cpp: brew install whisper-cpp",
    linux:
      "It comes with whisper.cpp; build whisper.cpp from source (see the README).",
  },
};

function installHint(cmd: string): string {
  return (
    installHints[cmd]?.[process.platform] ??
    `Install ${cmd} and make sure it is on your PATH.`
  );
}
