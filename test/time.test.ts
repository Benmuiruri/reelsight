import { describe, expect, it } from "vitest";
import { formatTime, parseTimeSpec, type Seconds } from "../src/domain/time.js";

const s = (n: number) => n as Seconds;
const hour = { duration: s(3600) };
const fails = (code: string, message: RegExp) =>
  expect.objectContaining({
    code,
    message: expect.stringMatching(message) as string,
  }) as Error;

describe("formatTime", () => {
  it("C1: rounds to tenths before splitting, so 119.97 s is 02:00.0 not 01:60.0", () => {
    expect(formatTime(s(119.97))).toBe("02:00.0");
    expect(parseTimeSpec(formatTime(s(119.97)), hour)).toEqual([
      { kind: "at", at: 120 },
    ]);
  });

  it("prints tenths, and keeps counting minutes past an hour", () => {
    expect(formatTime(s(494.3))).toBe("08:14.3");
    expect(formatTime(s(3725))).toBe("62:05.0");
  });
});

describe("parseTimeSpec", () => {
  it("reads plain seconds, m:ss and h:mm:ss.s as seconds", () => {
    expect(parseTimeSpec("494,8:14,1:02:05.5", { duration: s(7200) })).toEqual([
      { kind: "at", at: 494 },
      { kind: "at", at: 494 },
      { kind: "at", at: 3725.5 },
    ]);
  });

  it("C2: rejects an srt comma (1:02:05,500) and says to use a dot, instead of reading 500 as a second time", () => {
    expect(() => parseTimeSpec("1:02:05,500", { duration: s(7200) })).toThrow(
      fails("BAD_TIME", /use a dot/),
    );
  });

  it("reads A-B as a range of 4 frames", () => {
    expect(parseTimeSpec("7:50-8:50", hour)).toEqual([
      { kind: "range", start: 470, end: 530, count: 4 },
    ]);
  });

  it("C3: compares the /N count as a number, so /12 gives 12 frames and /5 is not over the 40 limit", () => {
    expect(
      parseTimeSpec("10:00-20:00/12,1:00-2:00/5,3:00-4:00/40", hour),
    ).toEqual([
      { kind: "range", start: 600, end: 1200, count: 12 },
      { kind: "range", start: 60, end: 120, count: 5 },
      { kind: "range", start: 180, end: 240, count: 40 },
    ]);
  });

  it.each(["1:00-2:00/0", "1:00-2:00/41", "1:00-2:00/2.5", "1:00-2:00/"])(
    "rejects %j, a count that is not a whole number from 1 to 40",
    (spec) => {
      expect(() => parseTimeSpec(spec, hour)).toThrow(
        fails("BAD_TIME", /whole number from 1 to 40/),
      );
    },
  );

  it.each(["8:14/3", "1:00-2:00/3/4"])(
    "rejects %j, which is not one /count after a range",
    (spec) => {
      expect(() => parseTimeSpec(spec, hour)).toThrow(
        fails("BAD_TIME", /one \/count after a range/),
      );
    },
  );

  it.each(["8:50-7:50", "8:00-8:00"])(
    "rejects %j, a range that does not move forward",
    (spec) => {
      expect(() => parseTimeSpec(spec, hour)).toThrow(
        fails("BAD_TIME", /must end after it starts/),
      );
    },
  );

  it("accepts the end as printed: 5:00 on a 299.97 s video (shown as 05:00.0)", () => {
    expect(parseTimeSpec("4:00-5:00", { duration: s(299.97) })).toEqual([
      { kind: "range", start: 240, end: 300, count: 4 },
    ]);
  });

  it.each(["99:00", "4:00-6:00"])(
    "rejects %j on a 5-minute video with PAST_END naming the length, instead of clamping",
    (spec) => {
      expect(() => parseTimeSpec(spec, { duration: s(300) })).toThrow(
        fails("PAST_END", /05:00\.0/),
      );
    },
  );

  it.each(["1:60", "abc", "8:14,,9:00", "-5", "1:2:3:4", ""])(
    "rejects %j with BAD_TIME instead of guessing a time",
    (spec) => {
      expect(() => parseTimeSpec(spec, hour)).toThrow(
        fails("BAD_TIME", /is not a time/),
      );
    },
  );
});
