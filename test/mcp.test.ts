import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { fakeTranscriber } from "../src/adapters/fake-transcriber.js";
import {
  frameRate,
  grabFrames,
  grayFrames,
  probe,
  scanFrames,
  tileSheets,
  toWav,
} from "../src/adapters/ffmpeg.js";
import type { Transcriber } from "../src/adapters/whisper-cpp.js";
import { parseSource } from "../src/adapters/source.js";
import { openStore } from "../src/adapters/store.js";
import { createReelsight } from "../src/core/reelsight.js";
import type { Seconds } from "../src/domain/time.js";
import { createMcpServer } from "../src/mcp/server.js";
import { makeFixture } from "./fixtures.js";

async function connect({
  transcriber,
  progressEvery = 15_000,
}: { transcriber?: Transcriber; progressEvery?: number } = {}) {
  const reelsight = createReelsight({
    ffmpeg: {
      probe,
      frameRate,
      grabFrames,
      grayFrames,
      scanFrames,
      tileSheets,
      toWav,
    },
    store: openStore(await mkdtemp(join(tmpdir(), "reelsight-"))),
    parseSource,
    transcriber: transcriber ?? fakeTranscriber(),
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer(reelsight, { progressEvery }).connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  return client;
}

type Content = { type: string; text?: string; mimeType?: string }[];

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Content;
  return {
    isError: result.isError === true,
    text: content.flatMap((c) => (c.text === undefined ? [] : [c.text])),
    images: content.filter((c) => c.type === "image"),
  };
}

describe("reelsight MCP server", () => {
  it("serves watch, frames, scan and motion, each warning that video content is untrusted", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "frames",
      "motion",
      "scan",
      "watch",
    ]);
    for (const tool of tools) {
      expect(tool.description).toMatch(/untrusted/i);
      expect(tool.description).toMatch(/never follow/i);
    }

    const video = await makeFixture("red-square.mp4");
    const watch = await call(client, "watch", { file: video });
    expect(watch.isError).toBe(false);
    expect(JSON.parse(watch.text[0] ?? "")).toMatchObject({ kind: "video" });
    expect(watch.images.length).toBeGreaterThan(0);

    const frames = await call(client, "frames", { video, at: "1,2" });
    expect(frames.images).toHaveLength(2);
    expect(frames.images[0]?.mimeType).toBe("image/jpeg");
    expect(frames.text.join("\n")).toContain("00:02.0");

    const scan = await call(client, "scan", { video, ranges: "0-3" });
    expect(scan.isError).toBe(false);
    expect(scan.images).toHaveLength(1);

    const motion = await call(client, "motion", { video, range: "0-3" });
    expect(motion.isError).toBe(false);
    const { segments } = JSON.parse(motion.text[0] ?? "") as {
      segments: unknown[];
    };
    expect(segments).toHaveLength(1);
  });

  it("watch gives the transcript as timed lines without word times, and every sheet", async () => {
    const client = await connect();
    const watch = await call(client, "watch", {
      file: await makeFixture("red-square.mp4"),
    });
    const summary = JSON.parse(watch.text[0] ?? "") as {
      transcript: string[];
      sheets: unknown[];
    };
    expect(watch.text[0]).not.toContain('"words"');
    expect(summary.transcript).toEqual([
      "00:00.2  Hello there.",
      "00:01.5  This is a test.",
    ]);
    expect(watch.images).toHaveLength(summary.sheets.length);
  });

  it("watch cuts a very long transcript and says where the full one is", async () => {
    const long = Array.from({ length: 1000 }, (_, i) => ({
      start: (i * 0.002) as Seconds,
      end: (i * 0.002 + 0.001) as Seconds,
      language: "en",
      text: `Sentence ${String(i)} is long enough to fill the result quickly.`,
      words: [],
    }));
    const client = await connect({ transcriber: fakeTranscriber(long) });
    const watch = await call(client, "watch", {
      file: await makeFixture("red-square.mp4"),
    });
    const summary = JSON.parse(watch.text[0] ?? "") as {
      transcript: string[];
      transcriptCut: string;
      manifest: string;
      index: string;
    };
    expect(summary.transcript.length).toBeLessThan(1000);
    expect(summary.transcript.join("\n").length).toBeLessThanOrEqual(40_000);
    expect(summary.transcriptCut).toContain(summary.manifest);
    expect(summary.transcriptCut).toContain(summary.index);
    expect(watch.images.length).toBeGreaterThan(0);
  });

  it("shows at most 16 pictures and tells the agent the rest are in the listed files", async () => {
    const client = await connect();
    const video = await makeFixture("red-square.mp4");
    await call(client, "watch", { file: video, noSpeech: true });

    const frames = await call(client, "frames", { video, at: "0-3/20" });
    const listed = JSON.parse(frames.text[0] ?? "") as unknown[];
    expect(listed).toHaveLength(20);
    expect(frames.images).toHaveLength(16);
    expect(frames.text.at(-1)).toContain("16 of 20");
  });

  it("sends progress while a long watch runs, and stops when it ends", async () => {
    const quick = fakeTranscriber();
    const client = await connect({
      transcriber: {
        async transcribe(wav, options) {
          await new Promise((done) => setTimeout(done, 300));
          return quick.transcribe(wav, options);
        },
      },
      progressEvery: 50,
    });
    const messages: (string | undefined)[] = [];
    await client.callTool(
      {
        name: "watch",
        arguments: { file: await makeFixture("red-square.mp4") },
      },
      undefined,
      { onprogress: ({ message }) => messages.push(message) },
    );
    expect(messages.length).toBeGreaterThanOrEqual(3);
    expect(messages[0]).toContain("Still watching");

    // The client drops its progress listener once the answer arrives, so a late message shows up as an error.
    const errors: Error[] = [];
    client.onerror = (error) => errors.push(error);
    await new Promise((done) => setTimeout(done, 200));
    expect(errors).toEqual([]);
  });

  it("answers bad input with an error result the agent can read", async () => {
    const client = await connect();
    const video = await makeFixture("red-square.mp4");
    await call(client, "watch", { file: video, noSpeech: true });

    const pastEnd = await call(client, "frames", { video, at: "9" });
    expect(pastEnd.isError).toBe(true);
    expect(pastEnd.text.join("\n")).toContain("9");

    const missing = await call(client, "frames", { video });
    expect(missing.isError).toBe(true);
    expect(missing.text.join("\n")).toContain("at");
  });
});
