import {
  frameRate,
  grabFrames,
  grayFrames,
  probe,
  scanFrames,
  tileSheets,
  toWav,
} from "./adapters/ffmpeg.js";
import { ensureModel } from "./adapters/models.js";
import { parseSource } from "./adapters/source.js";
import { cacheRoot, openStore } from "./adapters/store.js";
import { whisperCpp } from "./adapters/whisper-cpp.js";
import { createReelsight } from "./core/reelsight.js";

/** `say` receives progress lines for the person waiting, such as the one before a model download. */
export function compose(env: NodeJS.ProcessEnv, say: (text: string) => void) {
  const onDownload = (name: string, size: string) => {
    say(`Downloading the model ${name} (${size}, once)...\n`);
  };
  const root = cacheRoot(env);
  return createReelsight({
    ffmpeg: {
      probe,
      frameRate,
      grabFrames,
      grayFrames,
      scanFrames,
      tileSheets,
      toWav,
    },
    transcriber: whisperCpp((name, signal) =>
      ensureModel(name, { root, signal, onDownload }),
    ),
    store: openStore(root),
    parseSource,
  });
}
