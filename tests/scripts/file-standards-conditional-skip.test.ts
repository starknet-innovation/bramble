/**
 * Runs the real `check-file-standards` gate over a throwaway fixture tree: a
 * file in `CONDITIONAL_SKIP_FILES` may skip on a runtime condition, but a
 * skip that parks a test (no condition, or a test body) still fails the gate there.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const CHECKER = join(REPO_ROOT, "scripts/check-file-standards.ts");
// The git-ignored fixture parent the other file-standards tests use.
const FIXTURE_PARENT = join(REPO_ROOT, "output");
const FILE = "tests/e2e/upgrade-from-previous.e2e.ts";
const SKIP = ["test", "skip"].join(".");
const roots: string[] = [];

const runChecker = async (source: string) => {
  await mkdir(FIXTURE_PARENT, { recursive: true });
  const root = await mkdtemp(join(FIXTURE_PARENT, "file-standards-skip-"));
  roots.push(root);
  await mkdir(dirname(join(root, FILE)), { recursive: true });
  await writeFile(join(root, FILE), source);
  const run = Bun.spawnSync([process.execPath, "run", "--no-install", CHECKER], { cwd: root });
  return { exitCode: run.exitCode, stderr: run.stderr.toString() };
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

test.each([
  '!process.env.X,\n    "why (see the setup)"',
  'isCi() && !flag("a, b")',
  '!enabled, "function unavailable => later"',
  "!previous, `needs ${NAME}`",
])("an allowlisted file may skip on a condition: %s", async (condition) => {
  const result = await runChecker(`test("t", () => {\n  ${SKIP}(\n    ${condition},\n  );\n});\n`);
  expect(result.stderr).not.toContain("skipped tests");
});

test.each([
  '"parked", () => {}',
  "'parked', () => {}",
  "`parked`, () => {}",
  "TITLE, async () => {}",
  "title(), function () {}",
  '"parked", testBody',
  'cond, "reason", extra',
  '"parked \\" )", () => {}',
  "/* temporarily disabled */",
  "",
])("an allowlisted file may not park a test: skip(%s)", async (args) => {
  const result = await runChecker(`${SKIP}(${args});\n`);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).toContain(`${FILE} must not commit focused or skipped tests`);
});

test("an allowlisted file may not pass skip around uncalled", async () => {
  const result = await runChecker(`const park = ${SKIP};\npark("parked", () => {});\n`);
  expect(result.exitCode).not.toBe(0);
});
