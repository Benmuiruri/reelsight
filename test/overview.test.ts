import { describe, expect, it } from "vitest";
import { layoutSheets, planOverview } from "../src/domain/overview.js";
import type { Seconds } from "../src/domain/time.js";

const s = (n: number) => n as Seconds;

describe("planOverview", () => {
  it("C6: one sheet of 16 tiles per 160 s, halves round up, between 1 and 6 sheets", () => {
    expect(planOverview(s(400))).toHaveLength(48);
    expect(planOverview(s(10))).toHaveLength(16);
    expect(planOverview(s(2000))).toHaveLength(96);

    const tiles = planOverview(s(160));
    expect([tiles[0], tiles[15]]).toEqual([5, 155]);
  });
});

describe("layoutSheets", () => {
  it("C5: a time with no frame is left out and later tiles move up a position", () => {
    const times = Array.from({ length: 18 }, (_, i) => s(i + 1));
    const grabbed = times.filter((t) => t !== 3);

    const { sheets, leftOut } = layoutSheets(times, grabbed);

    expect(leftOut).toEqual([3]);
    expect(sheets[0]?.slice(1, 3)).toEqual([
      { at: 2, position: 2 },
      { at: 4, position: 3 },
    ]);
    expect(sheets[0]).toHaveLength(16);
    expect(sheets[1]).toEqual([{ at: 18, position: 1 }]);
  });
});
