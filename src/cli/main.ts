import { parseArgs } from "node:util";
import { compose } from "../compose.js";
import {
  formatTime,
  ReelsightError,
  type TranscriptWarning,
} from "../core/reelsight.js";

export interface Io {
  env: NodeJS.ProcessEnv;
  /** Stops the running command when aborted (Ctrl-C). */
  signal?: AbortSignal;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const USAGE = `Usage:
  reelsight watch <file> [--no-speech] [--audio-only] [--fresh] [--json]
                  [--model large-v3-turbo|small] [--language <code>] [--prompt <rare words>]
  reelsight frames <key or file> --at <times> [--json]
  reelsight scan <key or file> --ranges <ranges or all> [--json]
  reelsight motion <key or file> --range <range or all> [--fps N] [--json]
`;

const BAD_INPUT_CODES = new Set(["BAD_INPUT", "BAD_TIME", "PAST_END"]);

export async function main(
  argv: string[],
  { env, stdout, stderr, signal = new AbortController().signal }: Io,
  make = compose,
): Promise<number> {
  try {
    const [command, ...args] = argv;
    const reelsight = make(env, stderr);
    if (command === "watch") {
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
          "no-speech": { type: "boolean", default: false },
          "audio-only": { type: "boolean", default: false },
          fresh: { type: "boolean", default: false },
          model: { type: "string" },
          language: { type: "string" },
          prompt: { type: "string" },
          json: { type: "boolean", default: false },
        },
      });
      const manifest = await reelsight.watch(onlyOne(positionals), {
        noSpeech: values["no-speech"],
        audioOnly: values["audio-only"],
        fresh: values.fresh,
        model: values.model,
        language: values.language,
        prompt: values.prompt,
        signal,
      });
      stdout(
        values.json
          ? toJson(manifest)
          : [
              `key: ${manifest.id}`,
              `index: ${reelsight.indexFile(manifest.id)}`,
              ...(manifest.kind === "video"
                ? [
                    "sheets:",
                    ...manifest.overview.sheets.map((s) => `  ${s.path}`),
                  ]
                : []),
              ...(manifest.transcript.status === "done"
                ? manifest.transcript.warnings.map(warningLine)
                : []),
              "",
            ].join("\n"),
      );
      return 0;
    }
    if (command === "frames") {
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
          at: { type: "string" },
          json: { type: "boolean", default: false },
        },
      });
      if (values.at === undefined) throw usage("frames needs --at <times>.");
      const frames = await reelsight.frames(onlyOne(positionals), values.at, {
        signal,
      });
      stdout(
        values.json
          ? toJson(frames)
          : frames.map((f) => `${String(f.at)} s  ${f.path}\n`).join(""),
      );
      return 0;
    }
    if (command === "scan") {
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
          ranges: { type: "string" },
          json: { type: "boolean", default: false },
        },
      });
      if (values.ranges === undefined) {
        throw usage("scan needs --ranges <ranges or all>.");
      }
      const sheets = await reelsight.scan(onlyOne(positionals), values.ranges, {
        signal,
      });
      stdout(
        values.json
          ? toJson(sheets)
          : sheets
              .map(
                (sheet) =>
                  `${sheet.path}\n  ${sheet.tiles.map((t) => formatTime(t.at)).join(" ")}\n`,
              )
              .join(""),
      );
      return 0;
    }
    if (command === "motion") {
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
          range: { type: "string" },
          fps: { type: "string" },
          json: { type: "boolean", default: false },
        },
      });
      if (values.range === undefined) {
        throw usage("motion needs --range <range or all>.");
      }
      const result = await reelsight.motion(
        onlyOne(positionals),
        values.range,
        {
          fps: values.fps === undefined ? undefined : Number(values.fps),
          signal,
        },
      );
      const { fps, times, energy, centres, segments, sheets } = result;
      stdout(
        values.json
          ? toJson(result)
          : [
              `${String(fps)} pictures per second`,
              ...segments.map(
                (s) =>
                  `movement ${formatTime(s.start)}-${formatTime(s.end)}  peak ${formatTime(s.peak)}`,
              ),
              ...(sheets.length > 0
                ? ["sheets:", ...sheets.map((s) => `  ${s.path}`)]
                : []),
              "steps:",
              ...times.slice(0, -1).map((at, i) => {
                const centre = centres[i];
                const where = centre
                  ? `${centre.x.toFixed(2)},${centre.y.toFixed(2)}`
                  : "none";
                return `  ${formatTime(at)}  energy ${(energy[i] ?? 0).toFixed(4)}  centre ${where}`;
              }),
              "",
            ].join("\n"),
      );
      return 0;
    }
    throw usage(
      command === undefined ? "Give a command." : `Unknown command ${command}.`,
    );
  } catch (error) {
    if (signal.aborted) {
      stderr("Stopped.\n");
      return 1;
    }
    if (error instanceof ReelsightError) {
      stderr(`${error.message}\n`);
      return BAD_INPUT_CODES.has(error.code) ? 2 : 1;
    }
    const { code, message } = error as { code?: unknown; message?: string };
    stderr(`${message ?? String(error)}\n`);
    if (typeof code === "string" && code.startsWith("ERR_PARSE_ARGS")) {
      stderr(USAGE);
      return 2;
    }
    return 1;
  }
}

function warningLine(warning: TranscriptWarning): string {
  const s = (seconds: number) => `${String(seconds)} s`;
  return warning.kind === "repetition"
    ? `warning: "${warning.text}" was repeated from ${s(warning.start)} to ${s(warning.end)}; ${String(warning.removed)} repeats were removed`
    : `warning: speech stops at ${s(warning.lastSpeech)}, but the sound runs to ${s(warning.mediaEnd)}`;
}

function onlyOne(positionals: string[]): string {
  const [first] = positionals;
  if (positionals.length !== 1 || first === undefined) {
    throw usage("Give exactly one file or key.");
  }
  return first;
}

function usage(problem: string): ReelsightError {
  return new ReelsightError("BAD_INPUT", `${problem}\n${USAGE}`);
}

function toJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
