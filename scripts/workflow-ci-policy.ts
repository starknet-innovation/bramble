/**
 * Policy for `ci.yml` under trunk-based development. Split from the general
 * workflow policy, which was at its size limit.
 *
 * CI runs on pull requests into `main` and on pushes to `main` only, never
 * re-runs on a title or body edit, and keeps `pr-guards` advisory apart from
 * one step that holds merges while `main` is red. The heavy
 * `release-validation` pipeline runs on same-repository PRs and pushes to
 * `main`, never on a fork PR's code on the self-hosted runner. A PR skips it
 * only when `changes` positively reports that no changed path can affect the
 * extension, and a PR run may replace `bun run check` only with
 * `check:vendored`, the part of it the fast gates cannot run. Pull requests do
 * not run the E2E suite (the author runs it locally and reports it), so the
 * push to `main` must, and `pr-checklist.yml` fails a PR whose Checks section
 * is not fully ticked or marked N/A.
 */
import { forbidText, jobBody, requireText } from "./workflow-policy-text";

const GITHUB_EXPRESSION = "$" + "{{";
const RED_MAIN_STEP = "      - name: Hold merges while main is red\n";
// The whole aggregator job, pinned: it runs even when a gate fails, and fails
// unless every gate succeeded.
const FAST_CHECKS_JOB = `  fast-checks:
    if: always() && github.event_name == 'pull_request'
    needs: [fast-static, fast-types, fast-tests]
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - name: Require every fast gate to pass
        env:
          STATIC_RESULT: ${GITHUB_EXPRESSION} needs.fast-static.result }}
          TYPES_RESULT: ${GITHUB_EXPRESSION} needs.fast-types.result }}
          TESTS_RESULT: ${GITHUB_EXPRESSION} needs.fast-tests.result }}
        run: |
          echo "fast-static=$STATIC_RESULT fast-types=$TYPES_RESULT fast-tests=$TESTS_RESULT"
          test "$STATIC_RESULT" = success
          test "$TYPES_RESULT" = success
          test "$TESTS_RESULT" = success
`;

/** Returns every way `source` (the text of `ci.yml`) breaks the trunk CI policy. */
export const ciFailures = (source: string): string[] => {
  const failures: string[] = [];
  const guards = jobBody(source, "pr-guards");
  const validation = jobBody(source, "release-validation");
  const changes = jobBody(source, "changes");
  requireText(
    failures,
    source,
    `types: [opened, synchronize, reopened]\n    branches: [main]\n  push:\n    branches: [main]\n\n# A new push to a PR cancels its superseded run, so the self-hosted pipeline\n# does not queue stale work. Pushes to \`main\` group by commit and are never\n# cancelled: each one is the post-merge validation of what actually landed.\nconcurrency:\n  group: ci-${GITHUB_EXPRESSION} github.event.pull_request.number || github.sha }}\n  cancel-in-progress: ${GITHUB_EXPRESSION} github.event_name == 'pull_request' }}\n`,
    "CI must run on pull requests into main and on pushes to main only",
  );
  // Every fast job runs on every PR. Only the full check runs on main.
  const gates = ["fast-static", "fast-types", "fast-tests"].map((job) => jobBody(source, job));
  const aggregate = jobBody(source, "fast-checks");
  if (
    gates.some(
      (body) =>
        !body.includes("\n    if: github.event_name == 'pull_request'\n") ||
        body.split("\n    if:").length !== 2,
    ) ||
    [...gates, aggregate].some((body) => body.includes("continue-on-error")) ||
    !aggregate.startsWith(FAST_CHECKS_JOB)
  ) {
    failures.push("fast-checks is a required gate and must never report a skip");
  }
  // The advisory step never fails; only the red-main step after it may.
  const [advisory = "", redMain = ""] = guards.split(RED_MAIN_STEP);
  forbidText(
    failures,
    advisory,
    "setFailed",
    "pr-guards must stay advisory and never fail a pull request",
  );
  requireText(
    failures,
    redMain,
    "last && !RED.includes(last.conclusion)) {\n              core.info(`main is green",
    "pr-guards must hold merges while the latest push run on main failed",
  );
  forbidText(
    failures,
    redMain,
    "pr.head.ref",
    "pr-guards must exempt a red-main fix by its fix-main label only, never by branch name",
  );
  requireText(
    failures,
    validation,
    "github.event.pull_request.head.repo.full_name == github.repository",
    "release-validation must reject fork-controlled branches before using the self-hosted runner",
  );
  requireText(
    failures,
    validation,
    `if: >-
      !cancelled() &&
      (github.event_name == 'push' ||
      (github.event_name == 'pull_request' &&
      github.event.pull_request.head.repo.full_name == github.repository &&
      github.event.pull_request.user.login != 'dependabot[bot]' &&
      needs.changes.outputs.heavy != 'false'))
`,
    "release-validation must run only on pushes to main and same-repository, non-Dependabot pull requests",
  );
  // A job whose dependency failed or was skipped is itself skipped unless its
  // condition calls a status function, and a skipped required check passes. So
  // the skip must need the literal "false" from a `changes` job that ran.
  requireText(
    failures,
    validation,
    `    needs: changes
    if: >-
      !cancelled() &&
      (github.event_name == 'push' ||
`,
    "release-validation must still run when the changes job fails, is skipped or reports nothing",
  );
  requireText(
    failures,
    changes,
    `            const LIGHT_PATHS = [/\\.md$/, /^docs\\//, /^apps\\/(ui-lab|website)\\//];
`,
    "changes may exempt only documentation and the standalone apps from release-validation",
  );
  requireText(
    failures,
    changes,
    `            const complete = files.length > 0 && files.length < FILE_LIST_CAP;
            const light =
              complete &&
              files.every((f) => isLight(f.filename) && isLight(f.previous_filename ?? f.filename));
            core.setOutput("heavy", light ? "false" : "true");
`,
    "changes must skip release-validation only when every changed path, and every rename source, is exempt",
  );
  forbidText(
    failures,
    changes,
    "actions/checkout",
    "changes must read the file list from the API and never check out pull request code",
  );
  requireText(
    failures,
    validation,
    `      - name: Vendored-artifact gates (pull requests)
        if: github.event_name == 'pull_request'
        run: bun run check:vendored
`,
    "release-validation must run check:vendored on pull requests",
  );
  requireText(
    failures,
    validation,
    `      - run: bun run check
        if: github.event_name == 'push'
`,
    "release-validation must run the full check on every push to main",
  );
  requireText(
    failures,
    validation,
    `      - run: bun run --filter @bramble/terminal build
        if: github.event_name == 'push' || needs.changes.outputs.terminal != 'false'
`,
    "release-validation must build Terminal on main and when PR scope does not rule it out",
  );
  // E2E left pull-request CI for a local run by the author, so the push to
  // `main` is the first place CI runs it and must never lose it.
  requireText(
    failures,
    validation,
    `      - run: bun run test:e2e
        if: github.event_name == 'push'
`,
    "release-validation must run the E2E suite on every push to main",
  );
  requireText(
    failures,
    validation,
    "\n    timeout-minutes: 45\n",
    "release-validation must keep a timeout so a hung run cannot hold the self-hosted runner",
  );
  forbidText(
    failures,
    validation,
    "\n          ref:",
    "self-hosted release validation must not pass caller-controlled refs to checkout",
  );
  requireText(
    failures,
    validation,
    "persist-credentials: false",
    "self-hosted release validation must not leave the checkout token in .git/config",
  );
  return failures;
};

/**
 * Returns every way `source` (the text of `pr-checklist.yml`) stops failing a
 * pull request whose Checks section is incomplete. The job must re-run on a
 * body edit, never skip (a skipped required check passes), fail through
 * `setFailed`, and hold no token scopes since it reads only the event payload.
 */
export const prChecklistFailures = (source: string): string[] => {
  const failures: string[] = [];
  const job = jobBody(source, "pr-checklist");
  requireText(
    failures,
    source,
    "types: [opened, edited, synchronize, reopened]\n    branches: [main]\n",
    "pr-checklist must re-run when the PR body is edited",
  );
  if (job === "" || job.includes("\n    if:") || job.includes("continue-on-error")) {
    failures.push("pr-checklist is a required gate and must never report a skip");
  }
  requireText(
    failures,
    job,
    "if (open.length > 0) {\n              core.setFailed(",
    "pr-checklist must fail a PR whose Checks section is incomplete",
  );
  requireText(failures, job, "\n    permissions: {}\n", "pr-checklist must hold no token scopes");
  // Named policies skip the baseline runner and trigger guards, so pin them here.
  requireText(
    failures,
    source,
    "\non:\n  pull_request:\n",
    "pr-checklist must run on the pull_request trigger",
  );
  requireText(
    failures,
    job,
    "\n    runs-on: ubuntu-latest\n",
    "pr-checklist must run on a hosted runner",
  );
  // A sibling job added to this fork-reachable file must not escape to a self-hosted runner.
  const runners = source.split("\n").filter((line) => /^\s*runs-on:/.test(line));
  if (!runners.every((line) => line.trim() === "runs-on: ubuntu-latest")) {
    failures.push("pr-checklist.yml must run every job on a hosted runner");
  }
  for (const trigger of ["pull_request_target:", "workflow_run:"]) {
    forbidText(
      failures,
      source,
      trigger,
      `pr-checklist must never use ${trigger}; it would run with the base repository's privileges`,
    );
  }
  requireText(
    failures,
    job,
    'context.payload.pull_request.user.login === "dependabot[bot]"',
    "pr-checklist must pass Dependabot PRs, whose bodies have no Checks section",
  );
  forbidText(
    failures,
    source,
    "actions/checkout",
    "pr-checklist must read the PR body from the event and never check out pull request code",
  );
  return failures;
};
