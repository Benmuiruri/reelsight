#!/usr/bin/env node
import { main } from "./main.js";

const stop = new AbortController();
// `once`: a second Ctrl-C ends the process the usual way if stopping hangs.
process.once("SIGINT", () => {
  stop.abort();
});

process.exitCode = await main(process.argv.slice(2), {
  env: process.env,
  signal: stop.signal,
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
});
