# Measurements

## Motion eval, hard set (Set B), 2026-12-17

**On harder clips, the `motion` tool made Claude Sonnet score worse, not better.** The group with
`motion` got 8 of 12 right, and the group without it got 10 of 12. The bar was a lead of at least 3 for
the `motion` group, so it was **not met**. The `motion` group again cost less, because it looked at fewer
pictures.

| Group            | Right | Wrong | Unknown | Cost     |
| ---------------- | ----- | ----- | ------- | -------- |
| With `motion`    | 8     | 4     | 0       | 0.19 USD |
| Without `motion` | 10    | 2     | 0       | 0.47 USD |

The grader (Claude Opus 5.5) cost about 0.05 USD. A first attempt cost 1.18 USD and gave no verdict,
because the run script rejected an answer written as a bare number. Writing the questions cost 0.11 USD.

### Why the `motion` group lost

Each group's misses, from the results file:

- **With `motion`:** textured-2, textured-3, textured-4 and pan-3.
- **Without `motion`:** pan-1 and pan-3.

**Textured clip: 3 of the `motion` group's 4 misses.** The agent called only `motion all` and answered from
it. It never measured a short range, and never asked for a full picture.

- `motion all` reads 4 pictures per second, so its times are only good to a quarter of a second. It
  answered 4.25 s for 4.5 s, and 5.0 s for 5.5 s.
- It called an overshoot "speeds up then slows down". That move happens while the other square moves too,
  which is when the centre of change means nothing (SKILL.md says so). The agent trusted it anyway.
- On the same clip, the group without `motion` asked for 32 full pictures and got all 4 questions right.

**Pan clip: here `motion` helped once.** The `motion` group got the camera's start time right (2.2 s for
2.0 s). The group without it answered 2.5 s, outside the 0.2 s allowed. Both groups missed when the purple
square stopped moving across the background while the camera was also moving (pan-3).

### What to change

SKILL.md should say that `motion all` is only a map for choosing ranges, never the source of a time or a
speed. Times come from a short range or from frames. When two things move at once, judge from pictures.

### How it was run

The same as the first set below, with these changes:

- **Clips:** `eval/motion/settings-hard.json`, on a still, busy texture. One clip has the camera pan across
  a background wider than the picture, while a square moves across the background at the same time.
  Another has four squares moving at once.
- **Questions:** `eval/motion/questions-hard.json`. Every question about the crowd clip is about a moment
  when two or more squares move.
- **Answer model:** Claude Sonnet 5.5. The grader stayed on Claude Opus 5.5.
- **Run with:** `node eval/motion/run.ts <new work folder> --set hard --model sonnet`. Every answer and
  grade is in `eval/motion/results/2026-12-17-hard.json`.

## Motion eval, first set (Set B), 2026-12-17

**Does the `motion` tool help an agent answer "how does it move?" questions?** Not in score: both groups
got all 12 questions right. The bar was a lead of at least 3 of 12 for the `motion` group, so it was
**not met**. The `motion` group did the same work for **half the cost**.

| Group            | Right | Wrong | Unknown | Cost     |
| ---------------- | ----- | ----- | ------- | -------- |
| With `motion`    | 12    | 0     | 0       | 0.86 USD |
| Without `motion` | 12    | 0     | 0       | 1.72 USD |

The grader cost 0.06 USD, so the whole run cost 2.64 USD. Writing the questions cost about 0.19 USD more.

### Why the group without `motion` scored as well

It asked `frames` for many full pictures close together, 7 to 16 per call, around each move. On these
clips one plain shape moves over a flat background, so a picture every tenth of a second shows each
position clearly. From those it read start and end times to within 0.1 s, and every speed change,
including the overshoot.

The `motion` group started with `motion all`, then measured short ranges, and called `frames` only in 2 of
its 3 runs. It used fewer pictures, which is why it cost half as much.

### What this does not show

- The clips are easy: one or two plain shapes on a flat background, with no camera move. Real videos with
  texture, several movers or camera moves may need `motion` more, or may defeat it (see SKILL.md's limits).
- One run of each group, with one model (Claude Opus 5.5). Normal variation is about 1 point either way.

### How it was run

- **Clips:** three 10-second clips at 1280x720 and 30 pictures per second, made from
  `eval/motion/settings.json` by `eval/motion/render.ts`. Every move's start, end, path and easing is in the
  settings.
- **Questions:** a separate agent wrote 12 questions and answers from the settings file only, 4 per clip.
  Each asks for a start time, an end time, or how the speed changes. Times count as right within 0.2 s. They
  were committed before any answer run (`eval/motion/questions.json`).
- **Answers:** one agent per clip and group, each given the skill guide and reelsight's MCP tools, with no
  shell and no file reading. The group without `motion` could not see that tool.
- **Grading:** one agent saw both groups' answers labelled only X and Y, with the reference answers.
- **Run with:** `node eval/motion/run.ts <new work folder>`. Every answer and grade is in
  `eval/motion/results/2026-12-17.json`.
