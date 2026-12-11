import { describe, expect, it } from "vitest";
import { motionEnergy, movementSegments } from "../src/domain/motion.js";

const width = 6;
const height = 4;

const picture = (pixel: (row: number, column: number) => number) =>
  Uint8Array.from({ length: width * height }, (_, i) =>
    pixel(Math.floor(i / width), i % width),
  );

describe("motionEnergy", () => {
  it("still pictures that only flicker give energy 0 and no centre", () => {
    const dim = picture(() => 100);
    const flicker = picture(() => 110);

    expect(
      motionEnergy({ width, height, pictures: [dim, flicker, dim] }),
    ).toEqual({ energy: [0, 0], centres: [null, null] });
  });

  it("a block that moves gives the share of changed pixels and a centre between its old and new place", () => {
    const blockAt = (left: number) =>
      picture((row, column) =>
        row >= 2 && column >= left && column < left + 2 ? 255 : 0,
      );

    const { energy, centres } = motionEnergy({
      width,
      height,
      pictures: [blockAt(0), blockAt(3)],
    });

    expect(energy).toEqual([8 / 24]);
    expect(centres).toHaveLength(1);
    expect(centres[0]?.x).toBeCloseTo(2.5 / 6);
    expect(centres[0]?.y).toBeCloseTo(3 / 4);
  });
});

describe("movementSegments", () => {
  it("a range that is all movement gives one segment covering it", () => {
    expect(movementSegments([0.03, 0.04, 0.03, 0.04], 4)).toEqual([
      { start: 0, end: 1, peak: 0.375 },
    ]);
  });

  it("film grain on a still picture gives no segment", () => {
    // Measured at 12 per second, 64x36, from a still gray clip with `noise=alls=20:allf=t`.
    const grain = [
      0.0013, 0.0017, 0.0039, 0.0026, 0.003, 0.0009, 0.0017, 0.0009, 0.0009,
      0.0013, 0.0026, 0.0035, 0.0052, 0.003, 0.0022, 0.0048, 0.0026, 0.0009,
    ];

    expect(movementSegments(grain, 12)).toEqual([]);
  });

  it("a move in the middle gets its own times, and a single step of change is not a move", () => {
    const energy = [0, 0.03, 0, 0, 0.02, 0.05, 0.03, 0];

    expect(movementSegments(energy, 4)).toEqual([
      { start: 1, end: 1.75, peak: 1.375 },
    ]);
  });
});
