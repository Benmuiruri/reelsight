import { ReelsightError } from "../domain/errors.js";
import { parseTime, type Seconds } from "../domain/time.js";
import { run } from "./process.js";

interface Stream {
  codec_type: string;
  duration?: string;
  tags?: { DURATION?: string };
  disposition?: { attached_pic?: number };
}

export async function probe(
  path: string,
  signal: AbortSignal,
): Promise<{ audioSeconds: Seconds | null; pictureSeconds: Seconds | null }> {
  const { stdout } = await run(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration:stream=codec_type,duration:stream_disposition=attached_pic:stream_tags=DURATION",
      "-of",
      "json",
      path,
    ],
    { timeout: 30_000, signal },
  );
  const info = JSON.parse(stdout) as {
    format: { duration?: string };
    streams: Stream[];
  };
  const audio = info.streams.find((s) => s.codec_type === "audio");
  const picture = info.streams.find(
    (s) => s.codec_type === "video" && !isCoverArt(s),
  );
  const length = (stream: Stream | undefined): Seconds | null => {
    if (!stream) return null;
    const duration =
      stream.duration ?? stream.tags?.DURATION ?? info.format.duration;
    if (duration === undefined) {
      throw new ReelsightError(
        "BAD_INPUT",
        `ffprobe cannot tell how long ${path} is. Copy it into an mp4 first: ffmpeg -i "${path}" -c copy out.mp4`,
      );
    }
    return parseTime(duration);
  };
  return { audioSeconds: length(audio), pictureSeconds: length(picture) };
}

function isCoverArt(stream: Stream): boolean {
  return stream.disposition?.attached_pic === 1;
}
