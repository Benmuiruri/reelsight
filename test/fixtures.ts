import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

// Square still at x=20 until 1 s, slides to x=260 by 2 s, then still. Beep 1.5-1.7 s.
const recipes = {
  "red-square.mp4": [
    ["-f", "lavfi", "-i", "color=black:s=320x180:r=30:d=3"],
    ["-f", "lavfi", "-i", "color=red:s=40x40:r=30:d=3"],
    [
      "-f",
      "lavfi",
      "-i",
      "aevalsrc='if(between(t,1.5,1.7),0.5*sin(2*PI*1000*t),0)':s=48000:d=3",
    ],
    [
      "-filter_complex",
      "[0][1]overlay=x='if(lt(t,1),20,if(lt(t,2),20+240*(t-1),260))':y=70",
    ],
    ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"],
  ].flat(),
  "long-picture.mp4": [
    ["-f", "lavfi", "-i", "color=red:s=64x36:r=10:d=5"],
    ["-f", "lavfi", "-i", "sine=d=2"],
    ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"],
  ].flat(),
  "long-picture.mkv": [
    ["-f", "lavfi", "-i", "color=red:s=64x36:r=10:d=5"],
    ["-f", "lavfi", "-i", "sine=d=2"],
    ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"],
  ].flat(),
  "language-tags.mkv": [
    ["-f", "lavfi", "-i", "color=red:s=64x36:r=10:d=5"],
    ["-f", "lavfi", "-i", "sine=d=2"],
    ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-live", "1"],
    ["-metadata:s:v:0", "DURATION-eng=00:00:05.000000000"],
    ["-metadata:s:a:0", "DURATION-eng=00:00:02.000000000"],
  ].flat(),
  // Three 3 s scenes with cuts at 3 s and 6 s.
  "scenes.mp4": [
    ["-f", "lavfi", "-i", "testsrc2=s=160x90:r=10:d=3"],
    ["-f", "lavfi", "-i", "smptebars=s=160x90:r=10:d=3"],
    ["-f", "lavfi", "-i", "rgbtestsrc=s=160x90:r=10:d=3"],
    ["-filter_complex", "[0][1][2]concat=n=3:v=1:a=0"],
    ["-c:v", "libx264", "-pix_fmt", "yuv420p"],
  ].flat(),
  // Still gray with new film grain on every picture, at 10 pictures per second.
  "grain.mp4": [
    ["-f", "lavfi", "-i", "color=gray:s=320x180:r=10:d=3"],
    ["-vf", "noise=alls=20:allf=t"],
    ["-c:v", "libx264", "-pix_fmt", "yuv420p"],
  ].flat(),
  "silent.mp4": [
    ["-f", "lavfi", "-i", "color=red:s=64x36:r=10:d=3"],
    ["-c:v", "libx264", "-pix_fmt", "yuv420p"],
  ].flat(),
  "no-length.h264": [
    ["-f", "lavfi", "-i", "color=red:s=64x36:r=10:d=3"],
    ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-f", "h264"],
  ].flat(),
  "song-with-cover.mp3": [
    ["-f", "lavfi", "-i", "sine=d=2"],
    ["-f", "lavfi", "-i", "color=blue:s=64x64:r=1:d=1"],
    ["-map", "0", "-map", "1", "-c:a", "libmp3lame", "-c:v", "png"],
    ["-disposition:v", "attached_pic"],
  ].flat(),
};

export type FixtureName = keyof typeof recipes;

let dir: Promise<string> | undefined;
const made = new Map<FixtureName, Promise<string>>();

/** Generates a test video once per run and returns its path. */
export function makeFixture(name: FixtureName): Promise<string> {
  let path = made.get(name);
  if (!path) {
    path = build(name);
    made.set(name, path);
  }
  return path;
}

async function build(name: FixtureName): Promise<string> {
  dir ??= mkdtemp(join(tmpdir(), "reelsight-fixtures-"));
  const out = join(await dir, name);
  await exec("ffmpeg", ["-v", "error", "-y", ...recipes[name], out]);
  return out;
}
