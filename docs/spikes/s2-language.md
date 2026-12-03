# Spike S2: does whisper.cpp `-l auto` detect language per file or per piece?

Date: 2026-12-02. whisper.cpp 1.9.6 (Homebrew), model `large-v3-turbo`, macOS on Apple silicon.
All runs used `-dtw large.v3.turbo -nfa`, as spike S1 requires.

## Answer

**Once per file.** whisper-cli reports one detected language per file. The label itself does
little harm: a whole file in the "wrong" language still comes out correctly. The harm comes when the
language **changes within one run**: then whisper translates or drops the speech after the change.

**Decision (Ben, 2026-12-02): one language per video for now.** Transcribe the whole file in one
run with `-l auto`. Then keep a segment only if at least half of its words start inside a speech
region found by `whisper-vad-speech-segments` (see the correction below). A zero-length segment is
always dropped. This handles any video in a single language, at about a third of
real time, with precise word times. Videos that switch language partway through are a known limit:
the speech after the switch may come out translated or missing. Splitting per speech region fixes
that (see below) but runs at about twice real time, so it is left for later (C14 is deferred).

**Correction (2026-12-03, #21): the filter now counts words, not segment overlap.** A sentence is
kept when at least half of its words start inside a speech region (allowing 0.5 s for the late word
times measured in S1). The overlap rule below was fragile: whisper often starts a segment in the
silence before the speech, so real sentences reached only 52% to 61% overlap, and one was dropped
when a clip had 2 s of silence before it. With the word rule, every real word in the retests
started inside speech, and the invented lines over tones had none. The retests used both the `small`
and the default `large-v3-turbo` model. The results below were measured
with the overlap rule and are kept as they were.

## How it was measured

Test audio was made with macOS `say` (the voice Samantha for English, Thomas for French). Each
sentence was recorded on its own and joined with 0.6 s gaps, so every sentence's true start is known.

- `en-fr-music.wav` (94 s): 10 English sentences, 10 French sentences, then 30 s of tones standing in
  for music.
- `fr-en.wav` (63 s): the same 10 French sentences, then the 10 English ones.
- `en-music.wav` (61 s): the 10 English sentences, then 30 s of tones.

## Results

The "One run, `-l auto -sns`" row is the setup now chosen, before the speech-region guard in point 7
is applied. It fails only on the mixed-language files.

| Setup                                               | English then French                | French then English                                     | Tones after speech                                |
| --------------------------------------------------- | ---------------------------------- | ------------------------------------------------------- | ------------------------------------------------- |
| One run, `-l auto`                                  | French **translated into English** | **27 s of English lost** (one line kept)                | one sentence repeated 20 to 22 times, plus "Bye." |
| One run, `-l auto -sns`                             | same as above                      | same as above                                           | same as above                                     |
| One run, `-l auto -mc 0` (no previous-text context) | correct                            | **English still lost**                                  | one invented "Thank you."                         |
| One run, `--vad -sns`                               | correct                            | correct                                                 | nothing written (correct)                         |
| One piece per speech region                         | correct                            | correct                                                 | nothing written (correct)                         |
| Pieces of up to 30 s                                | correct                            | **English lost** in the piece that mixes both languages | nothing written (correct)                         |

Word times with one piece per region were on the real clock: every first word landed 0.08 to 0.48 s
after its true start, the same steady DTW delay as in S1.

## What we learned

1. **A language change within one run is what goes wrong, not the language label.** Forcing the
   wrong language on a single-language clip did no harm: 30 s of English under `-l fr`, and 30 s of
   French under `-l en`, both came out correct. But in one continuous run, French after English was
   translated, and English after French was dropped. The `--vad` run reported French for a file that
   opens in English and still wrote both languages correctly. `-mc 0` fixed the English-then-French
   case but not the French-then-English case, so it is not a fix.
2. **whisper's own `--vad` gets the text right but breaks word times.** With `--vad`, both languages
   came out correctly and the tones were dropped. But S1 showed that word times under `--vad` count
   time in the shortened audio, and whisper-cli gives no stable way to map them back.
3. **Splitting ourselves gets both.** `whisper-vad-speech-segments` (installed by Homebrew next to
   `whisper-cli`) prints the speech regions on stdout, one line each:
   `Speech segment 0: start = 58.00, end = 281.00`. The numbers are in units of 10 ms. It found the
   20 sentences and nothing in the tones. Cutting one wav per region (with 0.2 s of padding on each
   side) and transcribing each with `-l auto` gave the right language for every piece. It also held
   for regions of single words (0.3 to 0.9 s, 24 regions from S1's `words.wav`): all were detected
   as English and the words were right, except "the", which came out as "Duh.".
4. **A piece that mixes two languages loses speech.** Grouping regions into pieces of up to 30 s
   was faster but brought the bug back inside the mixed piece, even though that piece was detected
   as English. Keeping each region as its own piece avoids that.
5. **Loops repeat whole sentences, not only words.** Over the tones, whisper repeated "The train to
   the city leaves every 20 minutes." 20 times as separate segments. C13 as written looks for one
   word 10 or more times in a row and would miss this. **Proposal for Ben:** widen C13 so 3.3
   `findRepetitions` also catches the same segment text repeated many times in a row. Splitting at
   speech regions stopped the loops in these tests, so this is a guard, not a fix.
6. **`-sns` (suppress non-speech tokens) changed nothing** in the one-run tests without VAD. It
   was not compared on its own with VAD or with pieces. It costs nothing, so 3.6 still passes it as
   the spec's guard against invented text.
7. **A speech-region guard removes invented text cheaply.** After one normal run, a segment was
   kept only if its overlap with all speech regions, added up, was at least half its length (a
   zero-length segment was dropped). Adding up matters: in `words.wav` one segment spans many
   one-word regions. On `en-music.wav` this kept all 10
   real sentences and dropped all 23 invented lines over the tones. On `en-fr-music.wav` it kept all
   20 sentences and dropped all 20 invented lines. On S1's `sentences.wav` and `words.wav` it kept
   everything. Finding the regions took 3.4 s for 63 s of audio.
8. With several files in one call, whisper-cli writes `<input>.json` next to each input and
   detects the language separately for each file. All 20 pieces of `fr-en.wav` were checked: the
   10 French ones were detected as `fr` and the 10 English ones as `en`. `-of` names a single output, so it is not used.

## Cost

On this Mac, for the 63-second `fr-en.wav`:

| Setup                                               | Time  |
| --------------------------------------------------- | ----- |
| One run, whole file                                 | 18 s  |
| Find speech regions (`whisper-vad-speech-segments`) | 3.4 s |
| 20 pieces, one `whisper-cli` call                   | 120 s |
| 20 pieces, one call each                            | 210 s |

whisper always works on a 30-second window, so every piece costs a full window however short it is.
One piece per region is therefore about 6 s per piece here, roughly twice the length of
fast-paced speech: a 30-minute talk would take about an hour. One run plus the speech-region
guard takes about 21 s for the same file, so a 30-minute talk takes about 10 minutes. That speed is
why one language per video was chosen for now.

## Limits

- Synthetic speech in two languages, with clean gaps. Real videos switch language less often, have
  music under speech, and have longer pauses. The first real recording used in Phase 3 should be
  checked the same way.
- Short pieces give whisper less context: "After lunch" came out as "After launch" in one piece.
- The guard was tested only where invented text sat on its own over tones. A segment that mixes
  real speech with invented text, or invented text over music with singing, may slip through. The
  repetition check (3.3) stays as a second guard.

## Effect on the plan

- 3.3 `findRepetitions` also catches repeated segments, if Ben agrees to widen C13.
- 3.5 `ensureModel` also fetches the VAD model `ggml-silero-v6.2.0.bin` (checksum in S1).
- 3.6 runs `whisper-cli -l auto -nfa -dtw <preset> -sns -ojf` once on the whole file, runs
  `whisper-vad-speech-segments`, and keeps each segment only if at least half of its words start
  inside a speech region (zero-length segments are dropped). It does not pass `--vad`. A file with no
  speech regions gives no transcript, which is the existing "no speech" case.
- C14 (language per piece) is deferred to a later phase, tracked as issue #50.
- The decision is recorded as ADR 11 (local).
