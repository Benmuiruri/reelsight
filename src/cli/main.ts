import { parseArgs } from "node:util";
import { compose } from "../compose.js";
import { ReelsightError } from "../core/reelsight.js";

export interface Io {
  env: NodeJS.ProcessEnv;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const USAGE = `Usage:
  reelsight watch <file> [--no-speech] [--audio-only] [--json]
  reelsight frames <key or file> --at <times> [--json]
`;

const BAD_INPUT_CODES = new Set(["BAD_INPUT", "BAD_TIME", "PAST_END"]);

export async function main(
  argv: string[],
  { env, stdout, stderr }: Io,
): Promise<number> {
  try {
    const [command, ...args] = argv;
    const reelsight = compose(env);
    if (command === "watch") {
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
          "no-speech": { type: "boolean", default: false },
          "audio-only": { type: "boolean", default: false },
          json: { type: "boolean", default: false },
        },
      });
      const manifest = await reelsight.watch(onlyOne(positionals), {
        noSpeech: values["no-speech"],
        audioOnly: values["audio-only"],
      });
      stdout(
        values.json
          ? toJson(manifest)
          : [
              `key: ${manifest.id}`,
              "sheets:",
              ...manifest.overview.sheets.map((sheet) => `  ${sheet.path}`),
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
      const frames = await reelsight.frames(onlyOne(positionals), values.at);
      stdout(
        values.json
          ? toJson(frames)
          : frames.map((f) => `${String(f.at)} s  ${f.path}\n`).join(""),
      );
      return 0;
    }
    throw usage(
      command === undefined ? "Give a command." : `Unknown command ${command}.`,
    );
  } catch (error) {
    if (error instanceof ReelsightError) {
      stderr(`${error.message}\n`);
      return BAD_INPUT_CODES.has(error.code) ? 2 : 1;
    }
    const { code, message } = error as { code?: string; message?: string };
    stderr(`${message ?? String(error)}\n`);
    if (code?.startsWith("ERR_PARSE_ARGS")) {
      stderr(USAGE);
      return 2;
    }
    return 1;
  }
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
