/**
 * Pull-request CI runs `check:vendored` on the self-hosted runner instead of
 * the full `check`, because the fast gates already ran every other gate on the
 * same commit. That is only sound while `check:vendored` holds everything the
 * fast tier cannot run: the gates that need the vendored artifacts, and every
 * test suite that skips itself when they are absent. These cases fail when
 * either list drifts.
 */
import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { EXPECTED_PACKAGE_SCRIPTS } from "../../scripts/config-standards-policy";
import { readWorkflowSources } from "../../scripts/workflow-inventory";
import { jobBody } from "../../scripts/workflow-policy-text";
import { REPO_DIR } from "../support/workspace-sources";

const SELF = "tests/scripts/check-vendored-scope.test.ts";

const vendored = EXPECTED_PACKAGE_SCRIPTS["check:vendored"] ?? "";
const gatesOf = (script: string): string[] => script.match(/check:[a-z-]+/g) ?? [];

describe("check:vendored scope", () => {
  test("covers every `check` gate the fast CI jobs do not run", async () => {
    const ci = (await readWorkflowSources())["ci.yml"] ?? "";
    const fast = ["fast-static", "fast-types", "fast-tests"]
      .map((job) => jobBody(ci, job))
      .join("");
    const missingFromFast = gatesOf(EXPECTED_PACKAGE_SCRIPTS["check"] ?? "").filter(
      (gate) => !fast.includes(`bun run ${gate}\n`),
    );
    // check:copy warns and never fails (docs/COPY_STYLE.md), so it gates nothing.
    const required = missingFromFast.filter((gate) => gate !== "check:copy");
    expect(required.length).toBeGreaterThan(0);
    expect(gatesOf(vendored)).toEqual(required);
  });

  test("runs every test suite that skips itself without the vendored artifacts", async () => {
    const skipping: string[] = [];
    for (const root of ["tests", "packages"]) {
      for (const entry of await readdir(join(REPO_DIR, root), { recursive: true })) {
        const path = join(root, entry);
        if (!path.endsWith(".test.ts") || path.includes("node_modules") || path === SELF) {
          continue;
        }
        if ((await readFile(join(REPO_DIR, path), "utf8")).includes("skipIf(")) {
          skipping.push(path);
        }
      }
    }
    expect(skipping.length).toBeGreaterThan(0);
    const listed = vendored.split(" ").filter((word) => word.endsWith(".test.ts"));
    expect(listed.sort()).toEqual(skipping.sort());
  });
});
