import { grabFrames, probe, tileSheets } from "./adapters/ffmpeg.js";
import { parseSource } from "./adapters/source.js";
import { cacheRoot, openStore } from "./adapters/store.js";
import { createReelsight } from "./core/reelsight.js";

export function compose(env: NodeJS.ProcessEnv) {
  return createReelsight({
    ffmpeg: { probe, grabFrames, tileSheets },
    store: openStore(cacheRoot(env)),
    parseSource,
  });
}
