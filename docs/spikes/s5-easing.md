# Spike 5.0: can the centre path tell steady speed from slowing down at the end?

Date: 2026-12-07. ffmpeg (Homebrew), macOS on Apple silicon.

## Answer

Yes, when you compare the start of the move with its end. Not one step at a time.

- In every clip, the steps at the end of a slowing move averaged at most 0.35 of the steps at its start.
  For a steady move, the same comparison gave 1.04 or more. The two groups never came close.
- Single steps are noisy. A step can be off by about 1 pixel of the small gray picture, and slow moves
  only travel 1 to 2 pixels per step. So "every step about the same size" failed for a steady move read
  30 times a second, even though the move was steady.
- Reading faster than the video's own frame rate repeats pictures. A 25 frames-per-second video read 30
  times a second gives a step of 0 every few steps, which looks like stop-and-go movement that is not there.

**Decision:** SKILL.md teaches easing from the centre path, by comparing the size of the steps near the
start of the move with those near its end. It says that single steps are rough, and that the filmstrip
confirms what moved.

**For tasks 5.1 and 5.3:**

- Gray pictures 64 px wide and a brightness step of 10 (out of 255) are enough. 128 px wide halves the
  rounding but gave the same answers.
- `motion` must never read faster than the video's own frame rate. Either limit the rate to it, or drop
  repeated pictures.

## What the number is

The centre of the changed pixels sits between the object's old and new positions, because both places
change. So each step between two centres is an average of two neighbouring moves. It follows speed, but
it is not exact speed.

## How it was measured

A red 40x40 square slides 240 px across a black 320x180 picture, starting at 0.5 s. The clips are 2 s
long, encoded like the other test videos:

```sh
ffmpeg -f lavfi -i color=black:s=320x180:r=RATE:d=2 -f lavfi -i color=red:s=40x40:r=RATE:d=2 \
  -filter_complex "[0][1]overlay=x='20+240*CURVE':y=70" -c:v libx264 -pix_fmt yuv420p out.mp4
```

`p` is `clip((t-0.5)/LENGTH,0,1)`, how far along the move is. CURVE is `p` for steady speed and
`(1-(1-p)*(1-p))` for slowing down at the end. Six clips:

- steady and slowing, each with a 1 s move and a 0.4 s move, at 30 frames per second;
- steady, with a 1 s move and a 0.4 s move, at 25 frames per second.

Each clip was read as gray pictures 64x36, at 12 and at 30 per second:
`-vf fps=RATE,scale=64:36,format=gray -f rawvideo`. A pixel counts as changed when its brightness
changes by more than 10. For each pair of neighbouring pictures, the centre is the average position of
the changed pixels, or none when nothing changed. A step is the distance between two neighbouring
centres. Only steps inside the known move were kept. A missing centre counts as a step of 0.

## Results against the agreed bar

The bar was agreed before measuring:

- Steady: every step, leaving out the first and last, is within 25% of the middle step.
- Slowing: the last third of steps averages under half of the first third.
- Pass means both rules hold for every clip at 12 and 30 per second. A short move that fails at 12 per
  second is recorded as a limit.

| Clip                 | Read per second | Steps | Steady rule (worst step off) | Last third / first third |
| -------------------- | --------------- | ----- | ---------------------------- | ------------------------ |
| steady 1 s, 30 fps   | 12              | 12    | pass (0%)                    | 1.07                     |
| steady 1 s, 30 fps   | 30              | 30    | **fail (33%)**               | 1.14                     |
| steady 0.4 s, 30 fps | 12              | 5     | pass (4%)                    | 1.44                     |
| steady 0.4 s, 30 fps | 30              | 12    | pass (13%)                   | 1.43                     |
| steady 1 s, 25 fps   | 12              | 12    | pass (25%)                   | 1.07                     |
| steady 1 s, 25 fps   | 30              | 30    | **fail (100%)**              | 1.04                     |
| steady 0.4 s, 25 fps | 12              | 5     | pass (5%)                    | 1.45                     |
| steady 0.4 s, 25 fps | 30              | 12    | **fail (100%)**              | 1.12                     |
| slowing 1 s          | 12              | 12    | -                            | pass (0.23)              |
| slowing 1 s          | 30              | 30    | -                            | pass (0.23)              |
| slowing 0.4 s        | 12              | 5     | -                            | pass (0.25)              |
| slowing 0.4 s        | 30              | 12    | -                            | pass (0.33)              |

So the bar as written fails on three readings:

- **steady 1 s at 30 per second:** the steps are 1 to 2 pixels, so 1 pixel of rounding is 33%. At 128 px
  wide the steps double, but the worst step is still 33% off.
- **the two 25 fps clips read 30 times a second:** repeated pictures give steps of 0.

Both failures come from judging single steps. Comparing the start of the move with its end separates
steady from slowing in all twelve readings, which is why the decision above uses that comparison.
