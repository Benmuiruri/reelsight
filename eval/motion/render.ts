// Makes the motion eval clips: node eval/motion/render.ts <out folder> [settings file]
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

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
  canvas?: [number, number];
  camera?: Move[];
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

/** A still, blotchy texture: the noise pattern is the same in every picture. */
const texture = (width: number, height: number) =>
  `noise=alls=100:allf=u,scale=${String(width / 16)}:${String(height / 16)}:flags=neighbor,scale=${String(width)}:${String(height)}:flags=bicubic`;

function render(clip: Clip, folder: string, textured: boolean): void {
  const length = `r=${String(RATE)}:d=${String(SECONDS)}`;
  const [width, height] = clip.canvas ?? [1280, 720];
  const background = textured
    ? `color=c=0x305a30:s=${String(width)}x${String(height)}:${length},${texture(width, height)}`
    : `color=c=0x202830:s=${String(width)}x${String(height)}:${length}`;
  const inputs = [
    background,
    ...clip.shapes.map(
      (s) => `color=c=${s.color}:s=${s.size.join("x")}:${length}`,
    ),
  ].flatMap((source) => ["-f", "lavfi", "-i", source]);
  const filter = clip.shapes
    .map((shape, i) => {
      const below = i === 0 ? "[0]" : `[v${String(i)}]`;
      return `${below}[${String(i + 1)}]overlay=x='${position(shape.moves, 0)}':y='${position(shape.moves, 1)}'[v${String(i + 1)}]`;
    })
    .concat(
      `[v${String(clip.shapes.length)}]` +
        (clip.camera
          ? `crop=w=1280:h=720:x='${position(clip.camera, 0)}':y='${position(clip.camera, 1)}'`
          : "null"),
    )
    .join(";");
  execFileSync("ffmpeg", [
    ...["-y", "-v", "error", ...inputs, "-filter_complex", filter],
    ...["-c:v", "libx264", "-pix_fmt", "yuv420p", "-t", String(SECONDS)],
    join(folder, `${clip.name}.mp4`),
  ]);
}

const [
  folder,
  settingsFile = new URL("settings.json", import.meta.url).pathname,
] = process.argv.slice(2);
if (folder === undefined) {
  throw new Error("usage: render.ts <out folder> [settings file]");
}
mkdirSync(folder, { recursive: true });
const { clips, background } = JSON.parse(
  readFileSync(resolve(settingsFile), "utf8"),
) as { clips: Clip[]; background?: "texture" };
for (const clip of clips) render(clip, folder, background === "texture");
