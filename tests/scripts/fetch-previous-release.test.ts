/**
 * Pins which release the upgrade E2E test starts from.
 */
import { expect, test } from "bun:test";
import { previousReleaseTag, previousReleaseTags } from "../../scripts/fetch-previous-release";

test("picks the newest X.Y.Z tag at or below the package version", () => {
  const tags = ["v0.9.12", "v0.10.9", "v0.10.10", "v0.10.10-rc1", "nightly", "v1.0"];
  // Bumped branch: the newest release is the one live users upgrade from.
  expect(previousReleaseTag(tags, "0.10.11")).toBe("v0.10.10");
  // Unbumped branch (package equals the latest release): still that release, not N-2.
  expect(previousReleaseTag(tags, "0.10.10")).toBe("v0.10.10");
  expect(previousReleaseTag(tags, "0.10.0")).toBe("v0.9.12");
  expect(previousReleaseTag(tags, "0.9.11")).toBeUndefined();
});

test("never picks a pre-release tag, even of the package version itself", () => {
  const tags = ["v0.10.12-rc.1", "v0.10.12-rc.2", "v0.10.11", "v0.10.13-rc.1"];
  // The release of 0.10.12 is not tagged yet: fall back to 0.10.11, not its rc.
  expect(previousReleaseTag(tags, "0.10.12")).toBe("v0.10.11");
  expect(previousReleaseTag([...tags, "v0.10.12"], "0.10.13")).toBe("v0.10.12");
});

test("refuses a package version that is not X.Y.Z", () => {
  expect(() => previousReleaseTag([], "0.10")).toThrow("not X.Y.Z");
});

test("lists the fallback releases newest first, numerically", () => {
  const tags = ["v0.10.9", "v0.10.12-rc.1", "v0.10.11", "v0.9.12", "v0.10.10", "v0.10.12"];
  // An unpublished v0.10.12 falls back to v0.10.11, then v0.10.10: never v0.10.9 first.
  expect(previousReleaseTags(tags, "0.10.12")).toEqual([
    "v0.10.12",
    "v0.10.11",
    "v0.10.10",
    "v0.10.9",
    "v0.9.12",
  ]);
  expect(previousReleaseTags(tags, "0.9.0")).toEqual([]);
});
