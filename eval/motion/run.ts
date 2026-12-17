// Runs the motion eval: node eval/motion/run.ts <work folder> [--check-tools].
// Needs `pnpm build` and the `claude` command. A run that finished is kept and reused, so running
// again redoes only the runs that failed.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
type Grades = Record<string, { X: string; Y: string; note: string }>;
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

const workArg = process.argv[2];
if (workArg === undefined) {
  throw new Error("usage: run.ts <work folder> [--check-tools]");
}
const work = resolve(workArg);
const questions = JSON.parse(
  readFileSync(join(here, "questions.json"), "utf8"),
) as Question[];
const clips = [...new Set(questions.map((q) => q.clip))];
const skill = readFileSync(join(repo, "skill/SKILL.md"), "utf8");

/** Reads a stream-json transcript: the tools offered, and the final reply. */
function readReply(lines: string): Reply | null {
  const events = lines
    .split("\n")
    .filter(Boolean)
    .map(
      (line) =>
        JSON.parse(line) as {
          type: string;
          subtype?: string;
          tools?: string[];
          is_error?: boolean;
          result?: string;
          total_cost_usd?: number;
          modelUsage?: Record<string, unknown>;
        },
    );
  const tools = events.find((e) => e.subtype === "init")?.tools ?? [];
  const end = events.findLast((e) => e.type === "result");
  if (end?.result === undefined || end.is_error === true) return null;
  return {
    text: end.result,
    cost: end.total_cost_usd ?? 0,
    models: Object.keys(end.modelUsage ?? {}),
    tools,
  };
}

/** One agent run with no built-in tools. A finished run is reused; a failed one is kept aside. */
async function claude(
  name: string,
  prompt: string,
  extra: string[] = [],
): Promise<Reply | null> {
  const folder = join(work, name);
  const done = join(folder, "out.jsonl");
  if (existsSync(done)) return readReply(readFileSync(done, "utf8"));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "prompt.txt"), prompt);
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
  const reply = readReply(stdout);
  writeFileSync(join(folder, reply ? "out.jsonl" : "failed.jsonl"), stdout);
  return reply;
}

function parseJson(reply: Reply | null): unknown {
  const found = reply === null ? undefined : /\{[\s\S]*\}/.exec(reply.text);
  if (found === null || found === undefined) return null;
  try {
    return JSON.parse(found[0]);
  } catch {
    return null;
  }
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

if (process.argv.includes("--check-tools")) {
  for (const arm of armNames) {
    const reply = await claude(
      `check-${arm}`,
      "Reply with the word ok.",
      answerFlags(arm),
    );
    console.log(arm, reply?.tools.join(" ") ?? "failed");
  }
  process.exit(0);
}

execFileSync("node", [join(here, "render.ts"), join(work, "clips")]);

async function answer(arm: Arm, clip: string) {
  const asked = questions
    .filter((q) => q.clip === clip)
    .map((q) => `${q.id}: ${q.question}`)
    .join("\n");
  const reply = await claude(
    `${arm}-${clip}`,
    `Watch the video ${join(work, "clips", `${clip}.mp4`)} with the reelsight tools and answer these questions about it.
Give times in seconds. If you cannot tell, answer "unknown". Answer each in one short sentence, and do not name the tools you used.

${asked}

Reply with JSON only: an object from each question id to your answer.`,
    answerFlags(arm),
  );
  const answers = parseJson(reply) as Answers | null;
  return { arm, clip, answers, cost: reply?.cost ?? 0, models: reply?.models };
}

const runs = await Promise.all(
  armNames.flatMap((arm) => clips.map((clip) => answer(arm, clip))),
);
const failed = runs.filter((r) => r.answers === null);
if (failed.length > 0) {
  for (const r of failed) console.log(`failed: ${r.arm}-${r.clip}`);
  console.log("No verdict. Run again to redo only the failed runs.");
  process.exit(1);
}
const answersOf = (arm: Arm): Answers =>
  Object.fromEntries(
    runs
      .filter((r) => r.arm === arm)
      .flatMap((r) => Object.entries(r.answers ?? {})),
  );

// The grader sees the arms only as X and Y. The mapping is kept so a rerun grades the same way.
const labelFile = join(work, "label.json");
if (!existsSync(labelFile)) {
  const motionIsX = Math.random() < 0.5;
  writeFileSync(
    labelFile,
    JSON.stringify(
      motionIsX
        ? { X: "motion", Y: "noMotion" }
        : { X: "noMotion", Y: "motion" },
    ),
  );
}
const label = JSON.parse(readFileSync(labelFile, "utf8")) as Record<
  "X" | "Y",
  Arm
>;
const sheet = questions.map((q) => ({
  id: q.id,
  question: q.question,
  answer: q.answer,
  accept: q.accept,
  X: answersOf(label.X)[q.id] ?? "(no answer)",
  Y: answersOf(label.Y)[q.id] ?? "(no answer)",
}));
const graded = await claude(
  "grader",
  `Grade two sets of answers, X and Y, against the reference answers. For each question and each set, say "right" if the answer meets "accept", "unknown" if it says it cannot tell, and "wrong" otherwise. Judge each answer on its own.

${JSON.stringify(sheet, null, 2)}

Reply with JSON only: an object from each question id to {"X": grade, "Y": grade, "note": one short sentence}.`,
);
const grades = parseJson(graded) as Grades | null;
if (grades === null || questions.some((q) => grades[q.id] === undefined)) {
  console.log("The grader's reply could not be read. No verdict.");
  process.exit(1);
}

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
  models: [...new Set(runs.flatMap((r) => r.models ?? []))],
  costUsd: runs.reduce((sum, r) => sum + r.cost, graded?.cost ?? 0),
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
