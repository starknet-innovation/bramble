/**
 * Runs pr-checklist.yml's real script against PR bodies built from the real
 * template, so each way of slipping past the Checks section (#1134 review) is
 * checked as the workflow ships it, not as a copy.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";

const workflow = parse(await readFile(".github/workflows/pr-checklist.yml", "utf8"));
const script: string = workflow.jobs["pr-checklist"].steps[0].with.script;
const template = await readFile(".github/PULL_REQUEST_TEMPLATE.md", "utf8");
const ticked = template.replaceAll("- [ ]", "- [x]");

const run = async (body: string, login = "someone"): Promise<string[]> => {
  const failed: string[] = [];
  const core = {
    notice: () => undefined,
    error: () => undefined,
    setFailed: (message: string) => void failed.push(message),
  };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  await new AsyncFunction("core", "context", script)(core, {
    payload: { pull_request: { body, user: { login } } },
  });
  return failed;
};

describe("pr-checklist", () => {
  test("passes the template once every box is ticked, and fails it as shipped", async () => {
    expect(await run(ticked)).toEqual([]);
    expect(await run(template)).toHaveLength(1);
  });

  test("accepts N/A with a reason on the box's own line", async () => {
    const body = ticked.replace(
      "- [x] `bun run test:e2e`",
      "- [ ] N/A: docs-only. `bun run test:e2e`",
    );
    expect(await run(body)).toEqual([]);
  });

  test("accepts the template's documented partial-run form", async () => {
    const example = template.match(/"(N\/A: partial[^"]*)"/)?.[1];
    expect(example).toBeDefined();
    const body = ticked.replace(
      "- [x] `bun run check` passes",
      `- [ ] \`bun run check\` ${example}`,
    );
    expect(await run(body)).toEqual([]);
  });

  test("passes Dependabot, whose body has no Checks section", async () => {
    expect(await run("Bumps x from 1 to 2.", "dependabot[bot]")).toEqual([]);
  });

  test.each([
    ["a deleted unticked line", ticked.replace(/^- \[x\] `bun run test:e2e`.*\n/m, "")],
    ["a `*` list marker", ticked.replace("- [x] `bun run test:e2e`", "* [ ] `bun run test:e2e`")],
    [
      "a numbered list marker",
      ticked.replace("- [x] `bun run test:e2e`", "1. [ ] `bun run test:e2e`"),
    ],
    [
      "N/A hidden in a comment",
      ticked.replace("- [x] `bun run test:e2e`", "- [ ] `bun run test:e2e` <!-- N/A: x -->"),
    ],
    ["a second Checks section", `${ticked}\n## Checks\n\n- [ ] \`bun run check\` passes\n`],
    ["a template item left unticked", template],
    ["no Checks section", "Just a description."],
  ])("fails %s", async (_name, body) => {
    expect(await run(body)).toHaveLength(1);
  });

  test("every template item is required, so none can be deleted", async () => {
    const checks = ticked.slice(ticked.indexOf("## Checks"), ticked.indexOf("## Dependencies"));
    const items = checks.split("\n").filter((line) => line.startsWith("- [x]"));
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(await run(ticked.replace(`${item}\n`, ""))).toHaveLength(1);
    }
  });
});
