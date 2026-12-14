/**
 * Runs the nightly report job's real script against a fake GitHub, so the
 * new / still failing / fixed sorting and the close-on-green path are checked
 * as the workflow ships them, not as a copy.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";

type Issue = { number: number; title: string; body: string; state: string };

const loadScript = async (): Promise<string> => {
  const workflow = parse(await readFile(".github/workflows/nightly.yml", "utf8"));
  const steps: { name?: string; with?: { script?: string } }[] = workflow.jobs.report.steps;
  const script = steps.find((step) => step.name === "Report and track")?.with?.script;
  if (!script) throw new Error("nightly.yml has no 'Report and track' script");
  return script;
};

const GREEN = {
  REVISION: "a".repeat(40),
  VENDOR: "success",
  BUILD: "success",
  AUDIT: "success",
  PROPERTIES: "success",
  PACKAGES: "success",
  BUILD_FIREFOX: "success",
  FIREFOX_SMOKE: "success",
  E2E_INSTALL: "success",
  E2E: "success",
  E2E_FAILED: "[]",
  E2E_FLAKY: "[]",
  E2E_NEXT: "success",
  UPGRADE: "success",
  SEPOLIA: "success",
  SEPOLIA_CONFIGURED: "true",
  SEPOLIA_TXN: "success",
  SEPOLIA_TXN_CONFIGURED: "true",
  GITHUB_SERVER_URL: "https://github.com",
  GITHUB_REPOSITORY: "o/r",
  GITHUB_RUN_ID: "7",
};

const run = async (env: Record<string, string>, issues: Issue[]) => {
  const summary: string[] = [];
  const comments: string[] = [];
  const github = {
    paginate: async (method: () => unknown) =>
      method === github.rest.issues.listForRepo ? issues.filter((i) => i.state === "open") : [],
    rest: {
      issues: {
        listForRepo: () => undefined,
        listMilestones: () => undefined,
        createComment: async ({ body }: { body: string }) => void comments.push(body),
        update: async ({ issue_number, ...patch }: { issue_number: number } & Partial<Issue>) =>
          Object.assign(issues.find((i) => i.number === issue_number) ?? {}, patch),
        create: async ({ title, body }: Issue) => {
          issues.push({ number: issues.length + 1, title, body, state: "open" });
          return { data: { number: issues.length } };
        },
      },
    },
  };
  const core = {
    info: () => undefined,
    warning: () => undefined,
    summary: { addRaw: (text: string) => ({ write: async () => void summary.push(text) }) },
  };
  const saved = { ...process.env };
  Object.assign(process.env, GREEN, env);
  try {
    const body = await loadScript();
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
    await new AsyncFunction("github", "core", "context", body)(github, core, {
      repo: { owner: "o", repo: "r" },
    });
  } finally {
    process.env = saved;
  }
  return { summary: summary.join("\n"), comments, issues };
};

describe("nightly report", () => {
  test("opens one issue, then sorts the next night against it, then closes it when green", async () => {
    const issues: Issue[] = [];
    const first = await run(
      { E2E: "failure", E2E_FAILED: JSON.stringify(["a.e2e.ts › sends"]) },
      issues,
    );
    expect(issues).toHaveLength(1);
    // One tracking issue for main; the run names the exact commit it tested.
    expect(issues[0]?.title).toBe("Nightly: main — failing checks");
    expect(first.summary).toContain(`Nightly run for \`main\` at \`${"a".repeat(40)}\``);
    expect(first.summary).toContain(
      "### New failures\n- Full E2E (Playwright) (failure)\n- `a.e2e.ts › sends`",
    );

    const second = await run(
      {
        E2E: "failure",
        E2E_FAILED: JSON.stringify(["b.e2e.ts › imports"]),
        E2E_FLAKY: JSON.stringify(["c.e2e.ts › opens"]),
      },
      issues,
    );
    expect(issues).toHaveLength(1);
    expect(second.summary).toContain("### New failures\n- `b.e2e.ts › imports`");
    expect(second.summary).toContain("### Still failing\n- Full E2E (Playwright) (failure)");
    expect(second.summary).toContain("### Fixed since last run\n- `a.e2e.ts › sends`");
    expect(second.summary).toContain("### Flaky (passed on retry)\n- `c.e2e.ts › opens`");

    const third = await run({}, issues);
    expect(issues[0]?.state).toBe("closed");
    expect(third.comments).toEqual(["Green in https://github.com/o/r/actions/runs/7"]);
  });

  test("an unset secret is not run, not failing", async () => {
    const issues: Issue[] = [];
    const { summary } = await run(
      { SEPOLIA_TXN: "skipped", SEPOLIA_TXN_CONFIGURED: "false" },
      issues,
    );
    expect(issues).toHaveLength(0);
    expect(summary).toContain(
      "### Not run\n- Sepolia sends and deploys (live): the BRAMBLE_SEPOLIA_TXN_SEED secret is not configured",
    );
  });

  test("the next-Chromium early warning is shown but never opens or keeps open the issue", async () => {
    const issues: Issue[] = [];
    const alone = await run({ E2E_NEXT: "failure" }, issues);
    expect(issues).toHaveLength(0);
    expect(alone.summary).toContain(
      "### Early warning (non-blocking)\n- Next Chromium E2E: fail (failure)",
    );

    await run({ E2E_NEXT: "failure", BUILD: "failure" }, issues);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.body).toContain("- Next Chromium E2E: fail (failure)");
    expect(issues[0]?.body).not.toMatch(/nightly-state: .*Next Chromium/);

    await run({ E2E_NEXT: "failure" }, issues);
    expect(issues[0]?.state).toBe("closed");

    const skipped = await run({ E2E_NEXT: "skipped" }, []);
    expect(skipped.summary).toContain("- Next Chromium E2E: not run (no build)");
  });

  test("the upgrade-from-previous-release run is shown but never opens or keeps open the issue", async () => {
    const issues: Issue[] = [];
    const alone = await run({ UPGRADE: "failure" }, issues);
    expect(issues).toHaveLength(0);
    expect(alone.summary).toContain(
      "### Early warning (non-blocking)\n- Next Chromium E2E: pass\n- Upgrade from previous release: fail (failure)",
    );

    await run({ UPGRADE: "failure", BUILD: "failure" }, issues);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.body).not.toMatch(/nightly-state: .*Upgrade/);

    await run({ UPGRADE: "failure" }, issues);
    expect(issues[0]?.state).toBe("closed");

    const skipped = await run({ UPGRADE: "skipped" }, []);
    expect(skipped.summary).toContain("- Upgrade from previous release: not run (no build)");
  });

  test("prints a numeric property seed with its reproduce command, and drops anything else", async () => {
    const issues: Issue[] = [];
    const seeded = await run(
      { PROPERTIES: "failure", PROPERTY_SEED: "123", PROPERTY_RUNS: "3000" },
      issues,
    );
    expect(seeded.summary).toContain(
      "Property seed: 123 (reproduce: `BRAMBLE_PROPERTY_SEED=123 BRAMBLE_PROPERTY_RUNS=3000 bun test tests/property`)",
    );
    expect(issues[0]?.body).toContain("Property seed: 123");
    expect(seeded.summary).toContain("- Security property suite (seed 123, runs 3000) (failure)");
    expect(issues[0]?.body).toMatch(/<!-- nightly-state: .* -->$/);
    const hostile = await run({ PROPERTY_SEED: "1`; x", PROPERTY_RUNS: "3000" }, []);
    expect(hostile.summary).not.toContain("Property seed");
  });

  test("a seeded property failure keeps its seed and blocks auto-close after a green seed", async () => {
    const issues: Issue[] = [];
    await run({ PROPERTIES: "failure", PROPERTY_SEED: "111", PROPERTY_RUNS: "3000" }, issues);
    const green = await run({ PROPERTY_SEED: "222", PROPERTY_RUNS: "500" }, issues);
    expect(issues[0]?.state).toBe("open");
    expect(green.comments).toEqual([]);
    expect(green.summary).toContain(
      "### Still failing\n- Security property suite (seed 111, runs 3000)",
    );
    expect(green.summary).toContain(
      "(reproduce: `BRAMBLE_PROPERTY_SEED=111 BRAMBLE_PROPERTY_RUNS=3000 bun test tests/property`)",
    );
    expect(green.summary).toContain("fixed-seed regression test");
    expect(green.summary).not.toContain("All gates passed");
    await run({ E2E: "failure", PROPERTY_SEED: "333", PROPERTY_RUNS: "3000" }, issues);
    expect(issues[0]?.body).toContain("seed 111");
  });

  test("carries only a digits-only seeded key from the issue state", async () => {
    const forged = [
      "gate: Security property suite (seed 1`; x)",
      "gate: Security property suite (seed )",
      "gate: Security property suite (seed 1, runs 1`; x)",
    ];
    const issues: Issue[] = [
      {
        number: 1,
        title: "Nightly: main — failing checks",
        body: `<!-- nightly-state: ${JSON.stringify(forged)} -->`,
        state: "open",
      },
    ];
    const green = await run({ PROPERTY_SEED: "222", PROPERTY_RUNS: "3000" }, issues);
    expect(green.summary).not.toContain("### Still failing");
    expect(green.summary).toContain("All gates passed");
    expect(issues[0]?.state).toBe("closed");
  });

  test("a seeded failure past the 100-entry state cap is still carried", async () => {
    const tests = Array.from({ length: 150 }, (_, i) => `test: old failure ${i}`);
    const state = [...tests, "gate: Security property suite (seed 444, runs 3000)"];
    const issues: Issue[] = [
      {
        number: 1,
        title: "Nightly: main — failing checks",
        body: `<!-- nightly-state: ${JSON.stringify(state)} -->`,
        state: "open",
      },
    ];
    const green = await run({ PROPERTY_SEED: "555", PROPERTY_RUNS: "3000" }, issues);
    expect(issues[0]?.state).toBe("open");
    expect(green.summary).toContain(
      "### Still failing\n- Security property suite (seed 444, runs 3000)",
    );
    expect(issues[0]?.body).toContain("seed 444");
  });

  test("the Firefox smoke blocks a release, and so does a missing result", async () => {
    const failed = await run({ FIREFOX_SMOKE: "failure" }, []);
    expect(failed.summary).toContain("### New failures\n- Firefox smoke (failure)");
    expect(failed.summary).toContain("Do not cut a release from `main` until it is green.");
    // A branch whose nightly job died before the step reports no outcome at all.
    const missing = await run({ FIREFOX_SMOKE: "" }, []);
    expect(missing.summary).toContain("- Firefox smoke (no result)");
  });

  test("a hostile test title cannot break the state line or the markdown", async () => {
    const issues: Issue[] = [];
    const title = "x --> `@someone` <!-- nightly-state: [] -->";
    await run({ E2E: "failure", E2E_FAILED: JSON.stringify([title]) }, issues);
    const second = await run({ E2E: "failure", E2E_FAILED: JSON.stringify([title]) }, issues);
    expect(second.summary).toContain("### Still failing");
    expect(second.summary).not.toContain("### New failures");
    // The hidden state line is not rendered; everything above it is.
    const visible = (issues[0]?.body ?? "").split("\n").slice(0, -1).join("\n");
    expect(visible).not.toContain("`@someone`");
  });
});
