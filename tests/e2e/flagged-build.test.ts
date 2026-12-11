/**
 * The flag-on copy changes exactly the one bundled default it names, and
 * refuses a bundle that does not look the way it assumes (`./flagged-build.ts`).
 */
import { describe, expect, test } from "bun:test";
import { withFlagsOn } from "./flagged-build";

const BUNDLE = 'var a={"pq.accounts":{enabled:!1},"swap.enabled":{enabled:!0,remote:"kill-only"}};';

describe("withFlagsOn", () => {
  test("turns on exactly the named flag and leaves the rest of the bundle as it was", () => {
    expect(withFlagsOn(BUNDLE, ["pq.accounts"])).toBe(
      'var a={"pq.accounts":{enabled:!0},"swap.enabled":{enabled:!0,remote:"kill-only"}};',
    );
  });

  test("keeps the flag's other keys, such as its remote mode", () => {
    const toggled = 'var a={"pq.accounts":{enabled:!1,remote:"toggle"}};';
    expect(withFlagsOn(toggled, ["pq.accounts"])).toBe(
      'var a={"pq.accounts":{enabled:!0,remote:"toggle"}};',
    );
  });

  test("refuses a flag that is missing, already on, or bundled more than once", () => {
    expect(() => withFlagsOn(BUNDLE, ["no.such.flag"])).toThrow("found 0");
    expect(() => withFlagsOn(BUNDLE, ["swap.enabled"])).toThrow("found 0");
    expect(() => withFlagsOn(BUNDLE + BUNDLE, ["pq.accounts"])).toThrow("found 2");
  });
});
