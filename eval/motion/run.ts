// Runs the motion eval: node eval/motion/run.ts <work folder> [--set hard] [--model sonnet] [--check-tools].
// --set picks settings-<set>.json and questions-<set>.json; --model is for the answer agents only.
// Needs `pnpm build` and the `claude` command. Use a new work folder for each run.
import { parseArgs } from "node:util";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const repo = new URL("../../", import.meta.url).pathname;
const here = new URL("./", import.meta.url).pathname;

interface Question {
  id: string;
  clip: string;
  question: string;
  answer: string;
  accept: string;
}
type Answers = Record<string, string>;
const GRADES = ["right", "wrong", "unknown"];
type Grades = Record<string, { X: string; Y: string; note?: string }>;
interface Reply {
  text: string;
  cost: number;
  models: string[];
  tools: string[];
}

const TOOLS = ["watch", "frames", "scan"];
const arms = { motion: [...TOOLS, "motion"], noMotion: TOOLS };
type Arm = keyof typeof arms;
const armNames = Object.keys(arms) as Arm[];

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    set: { type: "string" },
    model: { type: "string" },
    "check-tools": { type: "boolean", default: false },
  },
});
const [workArg] = positionals;
if (workArg === undefined) {
  throw new Error(
    "usage: run.ts <work folder> [--set hard] [--model sonnet] [--check-tools]",
  );
}
const work = resolve(workArg);
const suffix = options.set === undefined ? "" : `-${options.set}`;
const modelFlags =
  options.model === undefined ? [] : ["--model", options.model];
const questions = JSON.parse(
  readFileSync(join(here, `questions${suffix}.json`), "utf8"),
) as Question[];
const clips = [...new Set(questions.map((q) => q.clip))];
const skill = readFileSync(join(repo, "skill/SKILL.md"), "utf8");

/** Reads a stream-json transcript: the tools offered, and the final reply. Null if any line is broken. */
function readReply(lines: string): Reply | null {
  let events: {
    type?: string;
    subtype?: string;
    tools?: string[];
    is_error?: boolean;
    result?: string;
    total_cost_usd?: number;
    modelUsage?: Record<string, unknown>;
  }[];
  try {
    events = lines
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as (typeof events)[number]);
  } catch {
    return null;
  }
  const end = events.findLast((e) => e.type === "result");
  if (end?.result === undefined || end.is_error === true) return null;
  return {
    text: end.result,
    cost: end.total_cost_usd ?? 0,
    models: Object.keys(end.modelUsage ?? {}),
    tools: events.find((e) => e.subtype === "init")?.tools ?? [],
  };
}

function parseJson(text: string): unknown {
  const found = /\{[\s\S]*\}/.exec(text);
  if (found === null) return null;
  try {
    return JSON.parse(found[0]);
  } catch {
    return null;
  }
}

/**
 * One agent run with no built-in tools. `check` reads the reply and returns null when its format is
 * wrong; that run is tried once more. Every transcript is kept, and none is read back later.
 */
async function claude<T>(
  name: string,
  prompt: string,
  extra: string[],
  check: (reply: Reply) => T | null,
): Promise<{ value: T; cost: number; models: string[] } | null> {
  const folder = join(work, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "prompt.txt"), prompt);
  let cost = 0;
  for (const attempt of [1, 2]) {
    let stdout: string;
    try {
      const child = run(
        "claude",
        [
          ...["-p", prompt, "--tools", "", "--strict-mcp-config"],
          ...["--setting-sources", "", "--disable-slash-commands"],
          ...["--output-format", "stream-json", "--verbose", ...extra],
        ],
        { cwd: folder, maxBuffer: 256 * 1024 * 1024 },
      );
      child.child.stdin?.end();
      ({ stdout } = await child);
    } catch (error) {
      stdout = (error as { stdout?: string }).stdout ?? "";
    }
    writeFileSync(join(folder, `attempt-${String(attempt)}.jsonl`), stdout);
    const reply = readReply(stdout);
    cost += reply?.cost ?? 0;
    const value = reply === null ? null : check(reply);
    if (reply !== null && value !== null) {
      return { value, cost, models: reply.models };
    }
  }
  return null;
}

function answerFlags(arm: Arm): string[] {
  mkdirSync(join(work, "config"), { recursive: true });
  const config = join(work, "config", `${arm}.json`);
  writeFileSync(
    config,
    JSON.stringify({
      mcpServers: {
        reelsight: {
          command: "node",
          args: [join(repo, "dist/mcp/bin.js")],
          env: { REELSIGHT_CACHE: join(work, "cache", arm) },
        },
      },
    }),
  );
  return [
    ...["--mcp-config", config],
    ...["--allowedTools", ...arms[arm].map((t) => `mcp__reelsight__${t}`)],
    ...(arm === "noMotion"
      ? ["--disallowedTools", "mcp__reelsight__motion"]
      : []),
    ...["--append-system-prompt", skill],
  ];
}

if (options["check-tools"]) {
  for (const arm of armNames) {
    const checked = await claude(
      `check-${arm}`,
      "Reply with the word ok.",
      [...answerFlags(arm), ...modelFlags],
      (reply) => reply.tools,
    );
    console.log(
      arm,
      checked?.models.join(" ") ?? "",
      checked?.value.join(" ") ?? "failed",
    );
  }
  process.exit(0);
}

execFileSync("node", [
  join(here, "render.ts"),
  join(work, "clips"),
  join(here, `settings${suffix}.json`),
]);

async function answer(arm: Arm, clip: string) {
  const asked = questions.filter((q) => q.clip === clip);
  const result = await claude(
    `${arm}-${clip}`,
    `Watch the video ${join(work, "clips", `${clip}.mp4`)} with the reelsight tools and answer these questions about it.
Give times in seconds. If you cannot tell, answer "unknown". Answer each in one short sentence, and do not name the tools you used.

${asked.map((q) => `${q.id}: ${q.question}`).join("\n")}

Reply with JSON only: an object from each question id to your answer.`,
    [...answerFlags(arm), ...modelFlags],
    (reply) => {
      // An agent may give a time as a bare number.
      const raw = parseJson(reply.text) as Record<string, unknown> | null;
      const answers: Answers = {};
      for (const q of asked) {
        const value = raw?.[q.id];
        if (typeof value !== "string" && typeof value !== "number") return null;
        answers[q.id] = String(value);
      }
      return answers;
    },
  );
  return { arm, clip, result };
}

const runs = await Promise.all(
  armNames.flatMap((arm) => clips.map((clip) => answer(arm, clip))),
);
const failed = runs.filter((r) => r.result === null);
if (failed.length > 0) {
  for (const r of failed) console.log(`failed: ${r.arm}-${r.clip}`);
  console.log("No verdict. Run again in a new work folder.");
  process.exit(1);
}
const answersOf = (arm: Arm): Answers =>
  Object.assign(
    {},
    ...runs.filter((r) => r.arm === arm).map((r) => r.result?.value),
  ) as Answers;

// The grader sees the groups only as X and Y.
const label: Record<"X" | "Y", Arm> =
  Math.random() < 0.5
    ? { X: "motion", Y: "noMotion" }
    : { X: "noMotion", Y: "motion" };
const sheet = questions.map((q) => ({
  id: q.id,
  question: q.question,
  answer: q.answer,
  accept: q.accept,
  X: answersOf(label.X)[q.id],
  Y: answersOf(label.Y)[q.id],
}));
const graded = await claude(
  "grader",
  `Grade two sets of answers, X and Y, against the reference answers. For each question and each set, say "right" if the answer meets "accept", "unknown" if it says it cannot tell, and "wrong" otherwise. Judge each answer on its own.

${JSON.stringify(sheet, null, 2)}

Reply with JSON only: an object from each question id to {"X": grade, "Y": grade, "note": one short sentence}.`,
  [],
  (reply) => {
    const grades = parseJson(reply.text) as Grades | null;
    const complete = questions.every((q) => {
      const g = grades?.[q.id];
      return GRADES.includes(g?.X ?? "") && GRADES.includes(g?.Y ?? "");
    });
    return complete ? grades : null;
  },
);
if (graded === null) {
  console.log("failed: grader\nNo verdict. Run again in a new work folder.");
  process.exit(1);
}
const grades = graded.value;

const score = (arm: Arm) => {
  const side = label.X === arm ? "X" : "Y";
  const count = (grade: string) =>
    questions.filter((q) => grades[q.id]?.[side] === grade).length;
  return {
    right: count("right"),
    wrong: count("wrong"),
    unknown: count("unknown"),
  };
};
const results = {
  label,
  models: [...new Set(runs.flatMap((r) => r.result?.models ?? []))],
  costUsd: runs.reduce((sum, r) => sum + (r.result?.cost ?? 0), graded.cost),
  scores: { motion: score("motion"), noMotion: score("noMotion") },
  questions: sheet.map((s) => ({
    id: s.id,
    question: s.question,
    answer: s.answer,
    [label.X]: s.X,
    [label.Y]: s.Y,
    grades: { [label.X]: grades[s.id]?.X, [label.Y]: grades[s.id]?.Y },
    note: grades[s.id]?.note,
  })),
};
writeFileSync(join(work, "results.json"), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results.scores));
console.log(`cost: ${results.costUsd.toFixed(2)} USD`);
