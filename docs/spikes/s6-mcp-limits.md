# Spike 6.0: how many pictures Claude Code takes from a tool, and whether progress keeps a call alive

Date: 2026-12-14. Claude Code 2.1.346, MCP TypeScript SDK 1.32.2, macOS on Apple silicon.

## Answer

- **Pictures:** with the default output limit, a tool result can carry about 20 full pictures of 1280x720.
  Past that, Claude Code cuts the result: it keeps 15 pictures, shrinks one to 400x225, leaves out the
  rest, and adds the last one at the end. The text lines between the pictures no longer match the
  pictures they were written for. Four sheets of 4x4 tiles (64 tiles) arrive whole, and every tile
  number on them could be read.
- **Progress:** Claude Code asked for progress on every call of the test `wait` tool, and took the
  messages without error.
  But progress does **not** extend a time limit. A call stopped at the limit whether or not it sent
  progress. When it stops, Claude Code tells the server to cancel, so the call's stop signal fires.
- **Import:** the SDK has `StdioServerTransport`, imported from
  `@modelcontextprotocol/sdk/server/stdio.js`. There is no `serveStdio`.

**Decision (settles D6, Ben to confirm):**

- Tools return pictures as image content, with their times as text, as D6 planned.
- One rule for every MCP tool: one result shows at most 16 pictures, sheets and frames counted together.
  That leaves room for the text and stays under the cut with a margin. Any pictures past 16 are returned
  as file paths with their times, which is the fallback D6 chose. reelsight already keeps every picture
  on disk, so the agent can open the rest itself.
- The rule matters because the number of pictures depends on the request:
  - `watch` makes up to 6 sheets.
  - `motion` makes up to 4 sheets for one range, and none for `all`.
  - `frames` returns up to 40 frames for each range in `--at`.
  - `scan` has no cap: about one sheet per 160 s of video, and several ranges add up. `scan all` on a
    1-hour video makes about 23 sheets.
- Long `watch` (task 6.2) sends progress messages and returns its result in the same call. No job id and
  no `watch_status` tool. The documentation gives about 28 hours as the default limit on a tool call.
  The 30-minute idle limit could not be made to fire (see below), so whether progress keeps a call
  past 30 minutes is not proven. SKILL.md tells agents to watch a very long video with the command
  line, which has no limit.

## What the limit is

Claude Code's default output limit is 25,000 tokens (`MAX_MCP_OUTPUT_TOKENS`). The documentation does
not say what one picture costs. Measured: 20 pictures of 1280x720 fit and 24 do not. A rough estimate
that fits this is width x height / 750 tokens, 1,229 for 1280x720.

Only 1280x720 pictures were measured. Real frames are 720 high with the width set by the video's shape,
and sheets are four tiles of 180 px high. So a video wider than 16:9 gives larger pictures, and the
margin under 16 shrinks. That case was not measured.

Raising `MAX_MCP_OUTPUT_TOKENS` to 80,000 let all 40 full pictures through. That setting belongs to the
person running Claude Code, so reelsight cannot count on it.

Each picture also arrives with a text line naming a copy that Claude Code saved in the session's
`tool-results` folder.

## Time limits

| Setting                               | Result for a 20 s call, limit 8 s | With progress every 2 s |
| ------------------------------------- | --------------------------------- | ----------------------- |
| `MCP_TOOL_TIMEOUT=8000` (all servers) | stopped at 8 s                    | stopped at 8 s          |
| `"timeout": 8000` on the server       | not run                           | stopped at 8 s          |

The idle limit `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT` (30 minutes by default, says the documentation) never
fired. A 20 s call with no progress finished, whether the setting was 5 or 5000. So this run could not
show whether progress resets the idle limit. The documentation says a call fails when it is idle "with no
response or progress", which suggests that progress counts. `watch` sends progress anyway, so it is
covered if that is true.

## How it was measured

A small MCP server, outside the repo, had two tools:

- `pictures`: returns a chosen number of 1280x720 JPEG pictures (133-151 KB each) or sheets (4x4 tiles
  of 320x180, 109-134 KB). Each picture shows a different number in a white box, so the answer proves
  the model saw it. A text line "Picture N:" comes before each picture.
- `wait`: runs for a chosen time, can send a progress message every few seconds, and logs the progress
  token it was given and any cancel.

Each case was one `claude -p` run, with only this server loaded and its two tools allowed:

```sh
claude -p "<ask for the tool, then list the numbers read>" --mcp-config mcp.json --strict-mcp-config \
  --allowedTools "mcp__probe__pictures,mcp__probe__wait" --output-format stream-json --verbose
```

The tool result was read back from the `stream-json` output, to see what Claude Code passed on, and the
size of each picture in it.

| Asked for               | Arrived                                                       |
| ----------------------- | ------------------------------------------------------------- |
| 1, 4, 16 frames         | all, full size, every number read                             |
| 18, 20 frames           | all, full size, none shrunk or left out                       |
| 24 frames               | 15 full, 1 at 400x225, 8 left out, last one added at the end  |
| 30 frames               | 15 full, 1 at 400x225, 14 left out, last one added at the end |
| 40 frames               | 15 full, 1 at 400x225, 24 left out, last one added at the end |
| 40 frames, limit 80,000 | all, full size                                                |
| 1 sheet, 4 sheets       | all, all 16 or 64 tile numbers read                           |

17 runs cost about 4.40 USD in all.
