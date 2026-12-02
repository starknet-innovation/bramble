/**
 * Policy for `ci.yml` under trunk-based development. Split from the general
 * workflow policy, which was at its size limit.
 *
 * CI runs on pull requests into `main` and on pushes to `main` only, never
 * re-runs on a title or body edit, and keeps `pr-guards` advisory. The heavy
 * `release-validation` pipeline runs on same-repository PRs and pushes to
 * `main`, never on a fork PR's code on the self-hosted runner.
 */
import { forbidText, jobBody, requireText } from "./workflow-policy-text";

const GITHUB_EXPRESSION = "$" + "{{";
// The whole aggregator job, pinned: it runs even when a gate fails, and fails
// unless every gate succeeded.
const FAST_CHECKS_JOB = `  fast-checks:
    if: always()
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
  requireText(
    failures,
    source,
    `types: [opened, synchronize, reopened]\n    branches: [main]\n  push:\n    branches: [main]\n\n# A new push to a PR cancels its superseded run, so the self-hosted pipeline\n# does not queue stale work. Pushes to \`main\` group by commit and are never\n# cancelled: each one is the post-merge validation of what actually landed.\nconcurrency:\n  group: ci-${GITHUB_EXPRESSION} github.event.pull_request.number || github.sha }}\n  cancel-in-progress: ${GITHUB_EXPRESSION} github.event_name == 'pull_request' }}\n`,
    "CI must run on pull requests into main and on pushes to main only",
  );
  // `fast-checks` is the required status. A skip would count as a pass, and so
  // would a gate or the aggregator allowed to fail.
  const jobs = ["fast-static", "fast-types", "fast-tests", "fast-checks"].map((job) =>
    jobBody(source, job),
  );
  if (
    jobs.slice(0, 3).some((body) => body.includes("\n    if:")) ||
    jobs.some((body) => body.includes("continue-on-error")) ||
    !(jobs[3] ?? "").startsWith(FAST_CHECKS_JOB)
  ) {
    failures.push("fast-checks is a required gate and must never report a skip");
  }
  forbidText(
    failures,
    guards,
    "setFailed",
    "pr-guards must stay advisory and never fail a pull request",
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
      (github.event_name == 'push' ||
      (github.event_name == 'pull_request' &&
      github.event.pull_request.head.repo.full_name == github.repository &&
      github.event.pull_request.user.login != 'dependabot[bot]'))
`,
    "release-validation must run only on pushes to main and same-repository, non-Dependabot pull requests",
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
