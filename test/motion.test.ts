import { describe, expect, it } from "vitest";
import { motionEnergy } from "../src/domain/motion.js";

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
