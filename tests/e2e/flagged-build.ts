/**
 * A throwaway copy of the built extension with chosen feature flags bundled on,
 * for suites that exercise a flag-gated surface before a release opts it in.
 *
 * Test-only by construction: nothing under `apps/` or `packages/` changes, the
 * copy lives in the OS temp directory, and `dist/` (the build that is packaged
 * and shipped) is only read. The copy differs from `dist/` in exactly one
 * literal per flag, the bundled default in the background's catalog
 * (`BUNDLED_FLAGS` in `packages/features/flags/src/catalog.ts`), which is where
 * every surface reads flags from. Anything else fails loudly: a flag whose
 * literal is missing or appears more than once means the bundle no longer
 * looks the way this helper assumes, and the suite must not run on a guess.
 */
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { distPath } from "./extension-fixture";

/** A flagged copy of `dist/`, removed by `remove`. */
export type FlaggedBuild = {
  readonly path: string;
  readonly remove: () => Promise<void>;
};

const BACKGROUND_BUNDLE = "background/index.js";

// The minifier writes `{ enabled: false }` as `{enabled:!1}`. Only the opening
// is matched, so a flag's other keys (`remote`, `localOverride`) stay as built.
const bundledOff = (flag: string): string => `${JSON.stringify(flag)}:{enabled:!1`;
const bundledOn = (flag: string): string => `${JSON.stringify(flag)}:{enabled:!0`;

/** Turns `flags` on in `source`, refusing unless each appears exactly once, bundled off. */
export const withFlagsOn = (source: string, flags: readonly string[]): string =>
  flags.reduce((patched, flag) => {
    const occurrences = patched.split(bundledOff(flag)).length - 1;
    if (occurrences !== 1) {
      throw new Error(
        `expected one bundled-off ${flag} in ${BACKGROUND_BUNDLE}, found ${occurrences}; rebuild dist/ or update tests/e2e/flagged-build.ts`,
      );
    }
    return patched.replace(bundledOff(flag), bundledOn(flag));
  }, source);

/** Copies `dist/` to a temp directory and bundles `flags` on there. */
export const flaggedBuild = async (flags: readonly string[]): Promise<FlaggedBuild> => {
  const path = await mkdtemp(join(tmpdir(), "bramble-e2e-flags-"));
  const remove = () => rm(path, { force: true, recursive: true });
  try {
    await cp(distPath, path, { recursive: true });
    const bundle = join(path, BACKGROUND_BUNDLE);
    await writeFile(bundle, withFlagsOn(await readFile(bundle, "utf8"), flags));
  } catch (error) {
    await remove();
    throw error;
  }
  return { path, remove };
};
