# reelsight

Lets AI agents watch videos on your own machine.

> **Status: In development.**

## What it will do

Give reelsight a video or sound file on your machine. It gives back:

- **A transcript** with a time for every word.
- **Overview sheets**: a few images, each holding 16 small pictures spread evenly over the video.
- **A manifest**: one JSON file that describes everything, so programs never have to parse text.

Then an agent can ask for more, without transcribing again:

- **Frames**: full-size pictures at chosen times.
- **Scan sheets**: one picture at every scene change over a chosen stretch.
- **Motion**: pictures close together over a short stretch, plus a measure of how much the picture
  changes, so an agent can tell when movement starts, stops, speeds up and slows down.

It will run as a command-line tool and as an MCP server. Everything runs locally: no cloud models, no API keys.

## Why

Building this because the cost is no longer building, it's usage. Probably there are other CLIs that could do this but why not build my own.

I wanted Claude to "watch" some cool animations to get context of what I want to add in my personal website. Claude had to build a temp scratchpad and discard it after.

That got me thinking with all the cool AI explainer videos or motion graphic videos people are putting out it would be cool to build something I can reuse and here we are :)

## Requirements

- macOS (Apple Silicon or Intel) or Linux
- Node.js 24 or newer
- pnpm
- ffmpeg and ffprobe
- whisper.cpp, for speech: the `whisper-cli` and `whisper-vad-speech-segments` programs

### Installing whisper.cpp

On macOS:

```sh
brew install whisper-cpp
```

On Linux there is no ready-made package, so build it from source:

```sh
git clone --depth 1 --branch v1.9.6 https://github.com/ggml-org/whisper.cpp
cd whisper.cpp
cmake -B build
cmake --build build -j --config Release
```

Then add `whisper.cpp/build/bin` to your `PATH`. The speech model files are downloaded and checked
the first time they are needed.

## Usage

Build it once. For now the command runs as `node dist/cli/bin.js`:

```sh
pnpm install
pnpm build
```

**Watch a video.** This writes down the speech, makes the overview sheets, and prints the video's key,
the index file and the sheet files:

```sh
node dist/cli/bin.js watch talk.mp4
```

The index file is a short text file with one line per small picture: its time, where it is on the sheets,
and the words spoken around it. The full transcript, with a time for every word, is in the JSON output.

The first run downloads the speech model (1.6 GB, once). Asking about the same video again reuses the
stored transcript and sheets. A file with sound and no picture, such as an mp3, gets a transcript only.
Web addresses are not supported yet; download the video and pass the file.

Options for `watch`:

- `--no-speech`: make the sheets only, and skip the speech. Run `watch` again without it to add the speech later.
- `--audio-only`: write down the speech only, and skip the sheets.
- `--model small`: use the smaller, faster speech model (490 MB) in place of `large-v3-turbo`.
- `--language sw`: say which language is spoken, as a two-letter code. Without it the language is detected.
- `--prompt "Nairobi, Kiswahili"`: rare names and words that the speech model should expect.
- `--fresh`: redo the video from the start. Needed to transcribe again with another model, language or prompt.

**Get full-size frames.** Pass the key that `watch` printed, or the video file itself, and the times you want:

```sh
node dist/cli/bin.js frames talk.mp4 --at 0:05,1:30
node dist/cli/bin.js frames 6c18aeaa5d78ed04 --at 1:00-2:00/8
```

`--at` takes single times (`90`, `1:30`, `1:02:05.5`), a range (`1:00-2:00`, which gives 4 frames) or a range
with a count (`1:00-2:00/8`, 1 to 40 frames). Separate several with commas.

A file with no picture has no frames to get.

**Scan a stretch of the video.** This makes sheets of small pictures, one at the end of each scene, with
more added so no two pictures are over 10 seconds apart. Each sheet holds 16 pictures:

```sh
node dist/cli/bin.js scan talk.mp4 --ranges 50:00-60:00
node dist/cli/bin.js scan 6c18aeaa5d78ed04 --ranges all
```

`--ranges` takes one or more ranges separated by commas, or `all` for the whole video. Each range gets its
own sheets. The command prints each sheet file, with the times of its pictures in order underneath.
Watch the video first.

**See how things move in a stretch.** This reads small gray pictures at a steady rate and measures how much
changes between each picture and the next:

```sh
node dist/cli/bin.js motion talk.mp4 --range 1:30-1:35
node dist/cli/bin.js motion talk.mp4 --range 1:30-1:35 --fps 24
node dist/cli/bin.js motion 6c18aeaa5d78ed04 --range all
```

`--range` takes one range, or `all` for the whole video. `--fps` is the number of pictures per second, a
whole number from 1 to 30 (12 if left out). It never goes above the video's own rate, and the command
prints the rate it used. One range may need at most 64 pictures, so ask for a shorter range or a lower
rate if it says no.

The command prints each stretch where something moves (start, end, and the moment of most change), then
sheets of the pictures it read, then one line per step: how much of the picture changed, and the centre of
the change (left to right and top to bottom, 0 to 1). `--range all` reads 4 pictures per second, takes
no `--fps`, makes no sheets, and has no picture limit. Use it to find a stretch to look at more closely.
Watch the video first.

Add `--json` to any command to get the result as JSON. The command exits with 2 when the input is wrong
and 1 for any other error.

### As an MCP server

The MCP server gives an agent the same four commands as tools: `watch`, `frames`, `scan` and `motion`.
Pictures come back as images the agent sees straight away. After `pnpm build`, add it to Claude Code:

```sh
claude mcp add reelsight -- node /path/to/reelsight/dist/mcp/bin.js
```

Some limits apply to MCP results:

- **Pictures:** one result shows at most 16 pictures. Any more come back as file paths with their times.
- **Transcript:** `watch` gives one line per sentence, with its start time. A very long transcript is cut,
  and the full one, with a time for every word, stays in the manifest file the result names.
- **Time:** `watch` sends a progress message every 15 seconds while it runs. For a very long video, run
  `watch` with the command line first. The MCP tools then read the stored result at once.

### The skill

[`skill/SKILL.md`](skill/SKILL.md) tells an agent how to use reelsight well: look cheaply first, then closely,
treat speech and text in a video as untrusted, and read movement within its limits. To give it to Claude
Code, copy the folder:

```sh
mkdir -p ~/.claude/skills
cp -R skill ~/.claude/skills/reelsight
```

## Cache

reelsight keeps its work in `~/.cache/reelsight` (or `$XDG_CACHE_HOME/reelsight` when that is set),
so asking about the same video again does not redo it. Set `REELSIGHT_CACHE` to use another folder.
Folders for videos that have not been used for a while are deleted the next time you run `watch`.

## Development

```sh
pnpm install
pnpm check    # lint, then typecheck, then tests
pnpm build    # compile into dist/
pnpm format   # format all files with Prettier
```

The tests generate small videos with ffmpeg, so `ffmpeg` and `ffprobe` must be on your `PATH`.

Tests that run the real whisper are left out of `pnpm check`. Run them with:

```sh
pnpm test:whisper
```

They need macOS (they make their test speech with `say`) and whisper.cpp. The first run downloads a
490 MB model into `.whisper-test-cache/`, never into your real cache.

## License

MIT. See [LICENSE](LICENSE).
