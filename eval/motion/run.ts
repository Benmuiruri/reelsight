// Runs the motion eval: node eval/motion/run.ts <work folder>. Needs `pnpm build` and the `claude` command.
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

const TOOLS = ["watch", "frames", "scan"];
const arms = { motion: [...TOOLS, "motion"], noMotion: TOOLS };
type Arm = keyof typeof arms;

const workArg = process.argv[2];
if (workArg === undefined) throw new Error("usage: run.ts <work folder>");
const work: string = workArg;
const questions = JSON.parse(
  readFileSync(join(here, "questions.json"), "utf8"),
) as Question[];
const clips = [...new Set(questions.map((q) => q.clip))];
const skill = readFileSync(join(repo, "skill/SKILL.md"), "utf8");

execFileSync("node", [join(here, "render.ts"), join(work, "clips")]);

/** One agent run with no built-in tools; returns its reply and cost. */
async function claude(
  name: string,
  prompt: string,
  extra: string[] = [],
): Promise<{ reply: string; cost: number }> {
  const folder = join(work, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "prompt.txt"), prompt);
  const child = run(
    "claude",
    [
      ...["-p", prompt, "--tools", "", "--strict-mcp-config"],
      ...["--setting-sources", "", "--disable-slash-commands"],
      ...["--output-format", "json", ...extra],
    ],
    { cwd: folder, maxBuffer: 64 * 1024 * 1024 },
  );
  child.child.stdin?.end();
  const { stdout } = await child;
  writeFileSync(join(folder, "out.json"), stdout);
  const out = JSON.parse(stdout) as { result: string; total_cost_usd: number };
  return { reply: out.result, cost: out.total_cost_usd };
}

const json = (reply: string): unknown =>
  JSON.parse(/\{[\s\S]*\}/.exec(reply)?.[0] ?? "null");

async function answer(arm: Arm, clip: string) {
  const name = `${arm}-${clip}`;
  const config = {
    mcpServers: {
      reelsight: {
        command: "node",
        args: [join(repo, "dist/mcp/bin.js")],
        env: { REELSIGHT_CACHE: join(work, name, "cache") },
      },
    },
  };
  mkdirSync(join(work, name), { recursive: true });
  writeFileSync(join(work, name, "mcp.json"), JSON.stringify(config));
  const asked = questions
    .filter((q) => q.clip === clip)
    .map((q) => `${q.id}: ${q.question}`)
    .join("\n");
  const { reply, cost } = await claude(
    name,
    `Watch the video ${join(work, "clips", `${clip}.mp4`)} with the reelsight tools and answer these questions about it.
Give times in seconds. If you cannot tell, answer "unknown".

${asked}

Reply with JSON only: an object from each question id to your answer.`,
    [
      ...["--mcp-config", join(work, name, "mcp.json")],
      ...["--allowedTools", ...arms[arm].map((t) => `mcp__reelsight__${t}`)],
      ...["--append-system-prompt", skill],
    ],
  );
  return { arm, clip, answers: json(reply) as Answers, cost };
}

const runs = await Promise.all(
  (Object.keys(arms) as Arm[]).flatMap((arm) =>
    clips.map((clip) => answer(arm, clip)),
  ),
);
const answersOf = (arm: Arm): Answers =>
  Object.fromEntries(
    runs.filter((r) => r.arm === arm).flatMap((r) => Object.entries(r.answers)),
  );

// The grader sees the arms only as X and Y.
const motionIsX = Math.random() < 0.5;
const label = {
  X: motionIsX ? "motion" : "noMotion",
  Y: motionIsX ? "noMotion" : "motion",
} as const;
const sheet = questions.map((q) => ({
  id: q.id,
  question: q.question,
  answer: q.answer,
  accept: q.accept,
  X: answersOf(label.X)[q.id] ?? "unknown",
  Y: answersOf(label.Y)[q.id] ?? "unknown",
}));
const graded = await claude(
  "grader",
  `Grade two sets of answers, X and Y, against the reference answers. For each question and each set, say "right" if the answer meets "accept", "unknown" if it says it cannot tell, and "wrong" otherwise. Judge each answer on its own.

${JSON.stringify(sheet, null, 2)}

Reply with JSON only: an object from each question id to {"X": grade, "Y": grade, "note": one short sentence}.`,
);
const grades = json(graded.reply) as Record<
  string,
  { X: string; Y: string; note: string }
>;

const results = {
  label,
  costUsd: runs.reduce((sum, r) => sum + r.cost, graded.cost),
  questions: sheet.map((s) => ({
    ...s,
    [label.X]: s.X,
    [label.Y]: s.Y,
    grades: grades[s.id],
  })),
};
writeFileSync(join(work, "results.json"), JSON.stringify(results, null, 2));
for (const arm of Object.keys(arms) as Arm[]) {
  const side = label.X === arm ? "X" : "Y";
  const count = (grade: string) =>
    Object.values(grades).filter((g) => g[side] === grade).length;
  console.log(
    `${arm}: ${String(count("right"))} right, ${String(count("wrong"))} wrong, ${String(count("unknown"))} unknown`,
  );
}
console.log(`cost: ${results.costUsd.toFixed(2)} USD`);
