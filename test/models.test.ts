import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ensureModel } from "../src/adapters/models.js";

const body = "pretend model bytes";
const sha256 = createHash("sha256").update(body).digest("hex");
const size = "19 bytes";
let requests = 0;
const server = createServer((request, response) => {
  requests++;
  if (request.url === "/drop") {
    response.write(body.slice(0, 5));
    setTimeout(() => response.socket?.destroy(), 20);
    return;
  }
  response.end(body);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/model.bin`;
afterAll(() => {
  server.close();
});

const options = async () => ({
  root: await mkdtemp(join(tmpdir(), "reelsight-")),
  signal: new AbortController().signal,
});

describe("ensureModel", () => {
  it("refuses a download whose checksum does not match, and leaves nothing behind", async () => {
    const opts = await options();
    const wrong = { tiny: { url, sha256: "0".repeat(64), size } };
    await expect(ensureModel("tiny", opts, wrong)).rejects.toMatchObject({
      code: "MODEL_CHECKSUM",
    });
    expect(await readdir(join(opts.root, "models"))).toEqual([]);
  });

  it("downloads once, then returns the same file without contacting the server", async () => {
    const opts = await options();
    const right = { tiny: { url, sha256, size } };
    const first = await ensureModel("tiny", opts, right);
    expect(await readFile(first, "utf8")).toBe(body);
    const before = requests;
    expect(await ensureModel("tiny", opts, right)).toBe(first);
    expect(requests).toBe(before);
  });

  it("says so before a download starts, and stays quiet when the file is already there", async () => {
    const downloads: string[] = [];
    const opts = {
      ...(await options()),
      onDownload: (name: string) => downloads.push(name),
    };
    const right = { tiny: { url, sha256, size } };
    await ensureModel("tiny", opts, right);
    await ensureModel("tiny", opts, right);
    expect(downloads).toEqual(["tiny"]);
  });

  it("names the model when the connection drops partway, and leaves nothing behind", async () => {
    const opts = await options();
    const dropping = {
      tiny: { url: url.replace("model.bin", "drop"), sha256, size },
    };
    await expect(ensureModel("tiny", opts, dropping)).rejects.toMatchObject({
      code: "PROCESS_FAILED",
      message: expect.stringContaining('model "tiny"') as string,
    });
    expect(await readdir(join(opts.root, "models"))).toEqual([]);
  });
});
