import { describe, expect, it } from "vitest";
import { planFrames } from "../src/domain/frames.js";
import type { Seconds } from "../src/domain/time.js";

const tenMinutes = 600 as Seconds;

describe("planFrames", () => {
  it("puts range frames in the middle of equal slices and sorts everything", () => {
    expect(planFrames("7:50-8:50,10,1-3/2", tenMinutes)).toEqual([
      1.5, 2.5, 10, 477.5, 492.5, 507.5, 522.5,
    ]);
  });

  it("C4: times that round to the same frame name give one frame, not duplicates", () => {
    expect(planFrames("8:14,8:14.04,494", tenMinutes)).toEqual([494]);
  });
});
