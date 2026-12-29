/**
 * The reviewed security pins for transitive dependencies used by build/terminal tooling, held in
 * `package.json` `overrides`. Each is the first release without the advisory it closes.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";

// domutils (web-ext via addons-linter's cheerio, which asks for ^3): 4.1.0 is the first release
// without GHSA-42h4-gpjh-8xhf or GHSA-67qx-9g9r-35qr; no 3.x has the fix.
// 4.x stopped re-exporting domhandler's type guards, which cheerio-select 2 and css-select 5 call,
// so patches/domutils@4.1.0.patch adds them back. Drop both once cheerio takes domutils 4.
// source-map-js (postcss via vite, jsdom, web-ext's addons-linter, and madge):
// 1.2.2 is the first release without GHSA-68fv-2mgg-jv7q. sharp (wrangler/miniflare):
// 0.35.5 is the first release without GHSA-wq5f-xc86-pv6w. shell-quote (web-ext via
// fx-runner, which pins 1.10.0): 1.11.0 is the first release without GHSA-pqg4-j6r4-53mv.
// moment (terminal private-swap route via @avnu/avnu-sdk ^2.30.1): 2.31.0 is the first
// release without GHSA-4p3w-j4w9-5jqw (moderate, so the high-level audit gate would not
// catch it). happy-dom (vitest optional peer and @happy-dom/global-registrator): 21.0.4
// is the first release without GHSA-834v-8h66-3h79. vite (vitest, Storybook, Vite plugins;
// ^8 ranges had kept 8.2.2): 8.3.7, the direct pin, is the first 8.3 release without
// GHSA-587h-7wmj-h5pm or GHSA-p4f5-76q4-ffq7. zod (starknet, @avnu/avnu-sdk, knip; ^4 ranges): 4.6.6 is the
// first release without GHSA-mrhx-c7xc-m3w5. undici (miniflare exact 7.29.1; also jsdom's
// already-patched ^8.10.2): 7.30.1 is the first 7.x without GHSA-xjj6-f33q-929c. An 8.x
// pin would move miniflare off 7.x. Drop it once miniflare no longer pins 7.29.1.
// parse5 (jsdom ^8; web-ext's addons-linter via cheerio ^7.3.0): 8.1.1 is the first release
// without GHSA-wp8c-jm64-5g84, and no 7.x carries the fix, so cheerio moves to 8.x.
const REVIEWED_OVERRIDES = {
  domutils: "4.1.0",
  "happy-dom": "21.0.4",
  moment: "2.31.0",
  parse5: "8.1.1",
  qs: "6.16.0",
  sharp: "0.35.5",
  "shell-quote": "1.11.0",
  "source-map-js": "1.2.2",
  undici: "7.30.1",
  vite: "8.3.7",
  ws: "8.23.0",
  zod: "4.6.6",
} as const;

/**
 * Failures when `package.json` `overrides` is anything but exactly the reviewed pins: a missing,
 * extra, or changed entry fails, so a new override cannot land without review here.
 */
export const dependencyOverrideFailures = (overrides: unknown): string[] =>
  isDeepStrictEqual(overrides, REVIEWED_OVERRIDES)
    ? []
    : ["package.json must retain the reviewed security overrides"];

/** The reviewed dependency patches: each `package.json` `patchedDependencies` file, by sha256. */
const REVIEWED_PATCHES = {
  "domutils@4.1.0": {
    path: "patches/domutils@4.1.0.patch",
    sha256: "e25cd664d0439707d454857e11fb6756af27add6e09e8cdcd0d755ffdc5b416c",
  },
} as const;

/**
 * Failures when `patchedDependencies` is anything but exactly the reviewed patches, or a patch
 * file's bytes changed: a patch rewrites installed code, so neither can land without review here.
 */
export const dependencyPatchFailures = async (patched: unknown): Promise<string[]> => {
  const reviewed = Object.entries(REVIEWED_PATCHES);
  const paths = Object.fromEntries(reviewed.map(([name, patch]) => [name, patch.path]));
  if (!isDeepStrictEqual(patched, paths)) {
    return ["package.json must retain the reviewed dependency patches"];
  }
  const failures: string[] = [];
  for (const [, { path, sha256 }] of reviewed) {
    const bytes = await readFile(path);
    if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
      failures.push(`${path} differs from its reviewed sha256`);
    }
  }
  return failures;
};
