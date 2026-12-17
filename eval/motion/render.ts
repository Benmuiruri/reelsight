// Makes the motion eval clips from settings.json: node eval/motion/render.ts <out folder>
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Easing = "linear" | "easeOut" | "easeIn" | "easeInOut" | "overshoot";
interface Move {
  start: number;
  end: number;
  from: [number, number];
  to: [number, number];
  easing: Easing;
}
interface Shape {
  color: string;
  size: [number, number];
  moves: Move[];
}
interface Clip {
  name: string;
  shapes: Shape[];
}

const SECONDS = 10;
const RATE = 30;

/** ffmpeg expressions for each easing, of `p` from 0 to 1. */
const easings: Record<Easing, (p: string) => string> = {
  linear: (p) => p,
  easeOut: (p) => `(1-pow(1-${p},3))`,
  easeIn: (p) => `pow(${p},3)`,
  easeInOut: (p) => `if(lt(${p},0.5),4*pow(${p},3),1-pow(-2*${p}+2,3)/2)`,
  overshoot: (p) => `(1+2.70158*pow(${p}-1,3)+1.70158*pow(${p}-1,2))`,
};

/** Position on one axis at time `t`: still before and between moves, eased during each. */
function position(moves: Move[], axis: 0 | 1): string {
  const last = moves.at(-1);
  if (last === undefined) throw new Error("a shape needs at least one move");
  return moves.reduceRight((after, move) => {
    const p = `clip((t-${String(move.start)})/${String(move.end - move.start)},0,1)`;
    const from = move.from[axis];
    const distance = move.to[axis] - from;
    return `if(lt(t,${String(move.end)}),${String(from)}+${String(distance)}*${easings[move.easing](p)},${after})`;
  }, String(last.to[axis]));
}

function render(clip: Clip, folder: string): void {
  const length = `r=${String(RATE)}:d=${String(SECONDS)}`;
  const inputs = [
    `color=c=0x202830:s=1280x720:${length}`,
    ...clip.shapes.map(
      (s) => `color=c=${s.color}:s=${s.size.join("x")}:${length}`,
    ),
  ].flatMap((source) => ["-f", "lavfi", "-i", source]);
  const filter = clip.shapes
    .map((shape, i) => {
      const below = i === 0 ? "[0]" : `[v${String(i)}]`;
      const out = i === clip.shapes.length - 1 ? "" : `[v${String(i + 1)}]`;
      return `${below}[${String(i + 1)}]overlay=x='${position(shape.moves, 0)}':y='${position(shape.moves, 1)}'${out}`;
    })
    .join(";");
  execFileSync("ffmpeg", [
    ...["-y", "-v", "error", ...inputs, "-filter_complex", filter],
    ...["-c:v", "libx264", "-pix_fmt", "yuv420p", "-t", String(SECONDS)],
    join(folder, `${clip.name}.mp4`),
  ]);
}

const folder = process.argv[2];
if (folder === undefined) throw new Error("usage: render.ts <out folder>");
mkdirSync(folder, { recursive: true });
const { clips } = JSON.parse(
  readFileSync(new URL("settings.json", import.meta.url), "utf8"),
) as { clips: Clip[] };
for (const clip of clips) render(clip, folder);
