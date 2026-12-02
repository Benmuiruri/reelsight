# Spike S1: are whisper.cpp word times usable?

Date: 2026-12-02. whisper.cpp 1.9.6 (Homebrew), model `large-v3-turbo`, macOS on Apple silicon.

## Answer

Yes, with DTW (dynamic time warping, whisper.cpp's word-alignment option), but **not together with
whisper.cpp's own VAD** (voice activity detection).

- With `-dtw large.v3.turbo -nfa`, word times are steady. Every word lands inside its own sentence,
  in order, about 0.3 s after it really starts.
- Without DTW, word times are scattered, up to 1 s early.
- With `--vad`, word times count time in the audio after the silences were cut out, not time in the
  real file. whisper-cli gives no stable way to map them back.

Spike S2 decides how silence and VAD are handled. One option it must weigh is splitting the audio at
silences ourselves and transcribing each piece without `--vad`.

## How it was measured

Two 30-second test files were made with macOS `say`. Each word or sentence was recorded on its own,
trimmed of silence, and joined to the others with known gaps (0.15 s to 3 s). So the true start and
end of every piece is known to the millisecond.

- `words.wav`: 33 single words with gaps between them.
- `sentences.wav`: 8 sentences, 64 words of running speech.

Two checks were run:

1. **First-word check:** how far each piece's first word is from its true start.
2. **Inner-word check (sentences):** whether every word inside a sentence falls inside that
   sentence's true start and end, and in order.

## Results against the agreed bar

The bar agreed before the spike was: most words within 0.3 s, times never go backwards, no words
squeezed to zero length.

| Run                                             | Within 0.3 s (first-word check)  | Within 0.5 s     | Backwards | Inner words inside their sentence |
| ----------------------------------------------- | -------------------------------- | ---------------- | --------- | --------------------------------- |
| Plain (`-ojf`, token `offsets`)                 | 17 of 33 words; 5 of 7 sentences | 22 of 33; 7 of 7 | none      | words pile up at segment starts   |
| DTW (`-dtw large.v3.turbo -nfa`, token `t_dtw`) | 17 of 33 words; 6 of 7 sentences | 33 of 33; 7 of 7 | none      | all 64, in order                  |
| VAD + DTW                                       | 3 of 32 words; 0 of 7 sentences  | 4 of 32; 1 of 7  | none      | wrong clock                       |

DTW meets "most within 0.3 s" only on the sentences. Its gain is consistency rather than closeness:
every DTW start was **late**, by 0.13 to 0.47 s (median 0.30 s). That is a spread of about ±0.17 s
around a steady delay. Plain errors went both ways, from 1.04 s early to 0.15 s late.

"Zero length" does not apply to DTW. `t_dtw` is one point in time per token, not a start and an end.
Plain mode often gives zero-length words: the first few words of a segment are piled onto the
segment start ("Please", "bring", "the" all at 3.82 s).

## What we learned

1. **A word's DTW time is a single moment.** 3.2 `parseWhisperJson` must decide where a word ends.
   The plain choice is the next word's time, or the segment end for the last word.
2. **DTW is silently ignored while flash attention is on.** Flash attention is on by default in
   1.9.6. With `-dtw` alone, every `t_dtw` is `-1` and nothing is printed. `-nfa` (no flash
   attention) is required.
3. **Special tokens always have `t_dtw: -1`**, even when DTW works (`[_BEG_]` and the timestamp
   tokens `[_TT_…]`). The "DTW failed" check must look at text tokens only: any text token with
   `t_dtw` of `-1` means DTW did not run.
4. **`t_dtw` is in units of 10 ms.** Token `offsets` are in milliseconds.
5. **VAD moves word times onto a different clock.** Segment `offsets` are mapped back to the real
   file, but token `offsets` and `t_dtw` are not. A single shift per segment does not fix it,
   because one segment can span several speech chunks with silences cut out between them (in
   `words.wav`, "dog" came out 1.1 s early after shifting). The chunk list appears only in
   whisper's debug log on stderr, which is not a stable format.
6. **The DTW preset is tied to the model.** `large.v3.turbo` matches `large-v3-turbo`. ADR 10 offers
   `--model small`, so the adapter must pass the matching preset (`small`) for that model.
7. **Numbers come out as digits.** "nine" is written "9".
8. With `--vad`, VAD itself took 7.5 s on 30 s of audio, which is slow. That is worth noting for S2.

## Facts the spec asked to check

- **VAD model:** `ggml-silero-v6.2.0.bin` (885,098 bytes, SHA-256
  `2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987`), from
  `https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin`. The upstream
  script `models/download-vad-model.sh` also offers `silero-v5.1.2`. Homebrew does not install the
  download scripts.
- **Speech model:** `ggml-large-v3-turbo.bin` (1,624,555,275 bytes, SHA-256
  `1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69`), from
  `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin`.
  Hugging Face publishes the SHA-256 in the `x-linked-etag` header, and both downloads matched it.
- **Audio formats `whisper-cli` accepts:** wav (16 kHz mono 16-bit, 44.1 kHz stereo, 32-bit float),
  mp3 and flac. It refuses ogg and m4a with "input file(s) failed". We keep giving it 16 kHz mono
  16-bit wav made by ffmpeg.

## Limits

- All speech is synthetic (`say`), with clean silences between pieces. Real speech with music, noise
  or people talking over each other may do worse. The first real recording used in Phase 3 should
  be checked the same way.
- The first-word check only measures words that follow a silence. Inner words were checked only for
  "inside the right sentence, in order", not for exact times.
- We do not subtract the steady 0.3 s delay. It was measured on synthetic speech only.

## Effect on the plan

- 3.2 `parseWhisperJson` reads word times from `t_dtw` on text tokens, and ends each word at the next
  word's time.
- 3.4 `speechAround` can use word times directly. No interpolation from segment times is needed.
- 3.5 can use the two SHA-256 values above.
- 3.6 runs `whisper-cli ... -ojf -dtw <preset for the model> -nfa`, refuses output where a text token
  has `t_dtw` of `-1`, and does not pass `--vad` unless S2 finds a way to keep word times on the
  real clock.
