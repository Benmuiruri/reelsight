# Measurements

## Motion eval (Set B), 2026-12-17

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
