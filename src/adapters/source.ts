import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { ReelsightError } from "../domain/errors.js";

export type Source =
  { kind: "url"; url: string } | { kind: "file"; path: string };

export async function parseSource(input: string): Promise<Source> {
  if (URL.canParse(input)) {
    const { protocol } = new URL(input);
    if (protocol === "http:" || protocol === "https:") {
      return { kind: "url", url: input };
    }
  }
  const path = resolve(input);
  const isFile = await stat(path).then(
    (s) => s.isFile(),
    () => false,
  );
  if (!isFile) {
    throw new ReelsightError(
      "BAD_INPUT",
      `"${input}" is not an http(s) web address or an existing file.`,
    );
  }
  return { kind: "file", path };
}
