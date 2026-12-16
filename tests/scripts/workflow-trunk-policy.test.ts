/**
 * Trunk-based development invariants (DEVELOPMENT.md): `main` is the only
 * long-lived branch, every scheduled suite tests `main` at an immutable commit,
 * the heavy self-hosted pipeline never runs fork code, the PR guards are
 * advisory while the PR checklist blocks, and a release tag ships only if its
 * commit is on `main`. Each case mutates one control in the real workflow and
 * expects the policy to name it.
 */
import { describe, expect, test } from "bun:test";
import { readWorkflowSources } from "../../scripts/workflow-inventory";
import { workflowSecurityPolicyFailures } from "../../scripts/workflow-security-policy";

const GITHUB_EXPRESSION = "$" + "{{";

const cases = [
  {
    name: "rejects a nightly that tests a configured branch instead of main",
    workflow: "nightly.yml",
    search: "repos/$GITHUB_REPOSITORY/commits/main",
    replacement: "repos/$GITHUB_REPOSITORY/commits/$ACTIVE_RELEASE_BRANCH",
    failure: "nightly must resolve main to a commit",
  },
  {
    name: "rejects a nightly that accepts an unverified revision",
    workflow: "nightly.yml",
    search: '[[ ! "$revision" =~ ^[0-9a-f]{40}$ ]]',
    replacement: '[[ -z "$revision" ]]',
    failure: "nightly must require main to resolve to an immutable commit",
  },
  {
    name: "rejects reintroducing the active release branch variable",
    workflow: "nightly.yml",
    search: "          EVENT_NAME: ",
    replacement: `          ACTIVE_RELEASE_BRANCH: ${GITHUB_EXPRESSION} vars.ACTIVE_RELEASE_BRANCH }}\n          EVENT_NAME: `,
    failure: "nightly must test main, not a configured release branch",
  },
  {
    name: "rejects a nightly dispatch input that selects the tested ref",
    workflow: "nightly.yml",
    search: "          TRIGGER_REF: ",
    replacement: `          INPUT_BRANCH: ${GITHUB_EXPRESSION} github.event.inputs.branch }}\n          TRIGGER_REF: `,
    failure: "nightly must not accept a dispatch input that selects what it tests",
  },
  {
    name: "rejects nightly manual dispatches from outside main",
    workflow: "nightly.yml",
    search: '[ "$TRIGGER_REF" != "refs/heads/main" ]',
    replacement: '[ -z "$TRIGGER_REF" ]',
    failure: "nightly manual dispatches must reject workflow revisions outside main",
  },
  {
    name: "rejects a release tag that is not checked against main",
    workflow: "release.yml",
    search: 'if ! git merge-base --is-ancestor "$commit_sha" refs/remotes/origin/main; then',
    replacement: "if false; then",
    failure: "releases must refuse a tag whose commit is not reachable from main",
  },
  {
    name: "rejects a main-ancestry check against a stale main",
    workflow: "release.yml",
    search: 'git fetch --no-tags origin "+refs/heads/main:refs/remotes/origin/main"\n',
    replacement: "",
    failure: "release preparation must fetch the current main before checking ancestry",
  },
  {
    name: "rejects CI on pull requests into another branch",
    workflow: "ci.yml",
    search: "types: [opened, synchronize, reopened]\n    branches: [main]\n",
    replacement: 'types: [opened, synchronize, reopened]\n    branches: [main, "release/**"]\n',
    failure: "CI must run on pull requests into main and on pushes to main only",
  },
  {
    name: "rejects cancelling post-merge runs on main",
    workflow: "ci.yml",
    search: `  cancel-in-progress: ${GITHUB_EXPRESSION} github.event_name == 'pull_request' }}\n`,
    replacement: "  cancel-in-progress: true\n",
    failure: "CI must run on pull requests into main and on pushes to main only",
  },
  {
    name: "rejects a blocking PR guard",
    workflow: "ci.yml",
    search: "            await s.write();\n",
    replacement: '            await s.write();\n            core.setFailed("bad branch name");\n',
    failure: "pr-guards must stay advisory and never fail a pull request",
  },
  {
    name: "rejects release validation on any pull request event",
    workflow: "ci.yml",
    search: "      (github.event_name == 'push' ||\n",
    replacement: "      (github.event_name != '' ||\n",
    failure:
      "release-validation must run only on pushes to main and same-repository, non-Dependabot pull requests",
  },
  {
    name: "rejects release validation on Dependabot pull requests",
    workflow: "ci.yml",
    search: " &&\n      github.event.pull_request.user.login != 'dependabot[bot]' &&\n",
    replacement: " &&\n",
    failure:
      "release-validation must run only on pushes to main and same-repository, non-Dependabot pull requests",
  },
  {
    name: "rejects CI re-running on pull request edits",
    workflow: "ci.yml",
    search: "types: [opened, synchronize, reopened]\n",
    replacement: "types: [opened, synchronize, reopened, edited]\n",
    failure: "CI must run on pull requests into main and on pushes to main only",
  },
  {
    name: "rejects a skip condition on fast-checks",
    workflow: "ci.yml",
    search: "  fast-checks:\n    if: always() && github.event_name == 'pull_request'\n",
    replacement: "  fast-checks:\n    if: github.event.action != 'edited'\n",
    failure: "fast-checks is a required gate and must never report a skip",
  },
  {
    name: "rejects a fast-checks aggregator that ignores gate results",
    workflow: "ci.yml",
    search: '          test "$TESTS_RESULT" = success\n',
    replacement: "",
    failure: "fast-checks is a required gate and must never report a skip",
  },
  {
    name: "rejects a fast gate allowed to fail",
    workflow: "ci.yml",
    search: "      - run: bun run check:coverage\n",
    replacement: "      - run: bun run check:coverage\n        continue-on-error: true\n",
    failure: "fast-checks is a required gate and must never report a skip",
  },
  {
    name: "rejects a fast gate that can skip",
    workflow: "ci.yml",
    search: "  fast-tests:\n    if: github.event_name == 'pull_request'\n",
    replacement: "  fast-tests:\n    if: github.event.action != 'edited'\n",
    failure: "fast-checks is a required gate and must never report a skip",
  },
  {
    name: "rejects release validation skipped on pull request edits",
    workflow: "ci.yml",
    search: "    if: >-\n      !cancelled() &&\n      (github.event_name == 'push' ||\n",
    replacement:
      "    if: >-\n      !cancelled() &&\n      github.event.action != 'edited' &&\n      (github.event_name == 'push' ||\n",
    failure:
      "release-validation must run only on pushes to main and same-repository, non-Dependabot pull requests",
  },
  {
    name: "rejects self-hosted release validation that persists the checkout token",
    workflow: "ci.yml",
    search: "        with:\n          persist-credentials: false\n",
    replacement: "",
    failure: "self-hosted release validation must not leave the checkout token in .git/config",
  },
  {
    name: "rejects release validation that skips when the changes job fails",
    workflow: "ci.yml",
    search: "    if: >-\n      !cancelled() &&\n      (github.event_name == 'push' ||\n",
    replacement: "    if: >-\n      (github.event_name == 'push' ||\n",
    failure:
      "release-validation must still run when the changes job fails, is skipped or reports nothing",
  },
  {
    name: "rejects release validation that needs a positive signal to run",
    workflow: "ci.yml",
    search: "needs.changes.outputs.heavy != 'false'))\n",
    replacement: "needs.changes.outputs.heavy == 'true'))\n",
    failure:
      "release-validation must run only on pushes to main and same-repository, non-Dependabot pull requests",
  },
  {
    name: "rejects exempting extension source from release validation",
    workflow: "ci.yml",
    search: "/^apps\\/(ui-lab|website)\\//];\n",
    replacement: "/^apps\\//];\n",
    failure:
      "changes may exempt only documentation and the standalone apps from release-validation",
  },
  {
    name: "rejects a rename out of an exempt path hiding its source",
    workflow: "ci.yml",
    search: "isLight(f.filename) && isLight(f.previous_filename ?? f.filename)",
    replacement: "isLight(f.filename)",
    failure:
      "changes must skip release-validation only when every changed path, and every rename source, is exempt",
  },
  {
    name: "rejects a changes job that checks out pull request code",
    workflow: "ci.yml",
    search: "      - id: scope\n",
    replacement:
      "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n      - id: scope\n",
    failure: "changes must read the file list from the API and never check out pull request code",
  },
  {
    name: "rejects pull request validation without the vendored-artifact gates",
    workflow: "ci.yml",
    search: "        run: bun run check:vendored\n",
    replacement: "        run: bun run check:krusty\n",
    failure: "release-validation must run check:vendored on pull requests",
  },
  {
    name: "rejects a push to main that skips the full check",
    workflow: "ci.yml",
    search: "      - run: bun run check\n        if: github.event_name == 'push'\n",
    replacement: "      - run: bun run check\n        if: false\n",
    failure: "release-validation must run the full check on every push to main",
  },
  {
    name: "rejects skipping the Terminal production build on main or unknown PR scope",
    workflow: "ci.yml",
    search: "if: github.event_name == 'push' || needs.changes.outputs.terminal != 'false'\n",
    replacement: "if: needs.changes.outputs.terminal == 'true'\n",
    failure:
      "release-validation must build Terminal on main and when PR scope does not rule it out",
  },
  {
    name: "rejects release validation without a timeout",
    workflow: "ci.yml",
    search: "    timeout-minutes: 45\n    steps:\n",
    replacement: "    steps:\n",
    failure:
      "release-validation must keep a timeout so a hung run cannot hold the self-hosted runner",
  },
  {
    name: "rejects a push to main that skips the E2E suite",
    workflow: "ci.yml",
    search: "      - run: bun run test:e2e\n        if: github.event_name == 'push'\n",
    replacement: "      - run: bun run test:e2e\n        if: false\n",
    failure: "release-validation must run the E2E suite on every push to main",
  },
  {
    name: "rejects a PR checklist that ignores body edits",
    workflow: "pr-checklist.yml",
    search: "types: [opened, edited, synchronize, reopened]\n",
    replacement: "types: [opened, synchronize, reopened]\n",
    failure: "pr-checklist must re-run when the PR body is edited",
  },
  {
    name: "rejects a PR checklist that can skip",
    workflow: "pr-checklist.yml",
    search: "  pr-checklist:\n    runs-on: ubuntu-latest\n",
    replacement:
      "  pr-checklist:\n    if: github.event.action != 'edited'\n    runs-on: ubuntu-latest\n",
    failure: "pr-checklist is a required gate and must never report a skip",
  },
  {
    name: "rejects a PR checklist that only warns",
    workflow: "pr-checklist.yml",
    search: "if (open.length > 0) {\n              core.setFailed(\n",
    replacement: "if (open.length > 0) {\n              core.warning(\n",
    failure: "pr-checklist must fail a PR whose Checks section is incomplete",
  },
  {
    name: "rejects a PR checklist job with token scopes",
    workflow: "pr-checklist.yml",
    search: "    permissions: {}\n",
    replacement: "    permissions:\n      pull-requests: write\n",
    failure: "pr-checklist must hold no token scopes",
  },
  {
    name: "rejects a PR checklist on a self-hosted runner",
    workflow: "pr-checklist.yml",
    search: "  pr-checklist:\n    runs-on: ubuntu-latest\n",
    replacement: "  pr-checklist:\n    runs-on: self-hosted\n",
    failure: "pr-checklist must run on a hosted runner",
  },
  {
    name: "rejects a self-hosted sibling job in the PR checklist workflow",
    workflow: "pr-checklist.yml",
    search: "jobs:\n",
    replacement: "jobs:\n  other:\n    runs-on: self-hosted\n    steps: []\n",
    failure: "pr-checklist.yml must run every job on a hosted runner",
  },
  {
    name: "rejects a PR checklist on a privileged trigger",
    workflow: "pr-checklist.yml",
    search: "on:\n  pull_request:\n",
    replacement: "on:\n  pull_request_target:\n",
    failure: "pr-checklist must run on the pull_request trigger",
  },
  {
    name: "rejects a PR checklist that adds a workflow_run trigger",
    workflow: "pr-checklist.yml",
    search: "on:\n  pull_request:\n",
    replacement: "on:\n  workflow_run:\n    workflows: [CI]\n  pull_request:\n",
    failure:
      "pr-checklist must never use workflow_run:; it would run with the base repository's privileges",
  },
  {
    name: "rejects a PR checklist that fails Dependabot PRs",
    workflow: "pr-checklist.yml",
    search: 'context.payload.pull_request.user.login === "dependabot[bot]"',
    replacement: 'context.payload.pull_request.user.login === "nobody"',
    failure: "pr-checklist must pass Dependabot PRs, whose bodies have no Checks section",
  },
  {
    name: "rejects a pr-guards that lets a pull request merge over a red main",
    workflow: "ci.yml",
    search: "last && !RED.includes(last.conclusion)) {",
    replacement: "true) {",
    failure: "pr-guards must hold merges while the latest push run on main failed",
  },
  {
    name: "rejects moving the red-main failure into the advisory step",
    workflow: "ci.yml",
    search: "      - name: Hold merges while main is red\n",
    replacement: "",
    failure: "pr-guards must stay advisory and never fail a pull request",
  },
  {
    name: "rejects a pr-guards that exempts a red-main fix by branch name",
    workflow: "ci.yml",
    search: 'const isFix = pr.labels.some((l) => l.name === "fix-main");',
    replacement:
      'const isFix = pr.labels.some((l) => l.name === "fix-main") || pr.head.ref.startsWith("revert-");',
    failure:
      "pr-guards must exempt a red-main fix by its fix-main label only, never by branch name",
  },
] as const;

describe("trunk-based workflow policy", () => {
  for (const item of cases) {
    test(item.name, async () => {
      const sources = await readWorkflowSources();
      const source = sources[item.workflow] ?? "";
      expect(source).toContain(item.search);
      const changed = {
        ...sources,
        [item.workflow]: source.replace(item.search, item.replacement),
      };
      expect(workflowSecurityPolicyFailures(changed)).toContain(item.failure);
    });
  }

  test("no workflow references the retired release-branch model", async () => {
    const sources = await readWorkflowSources();
    for (const name of ["release-integration.yml", "auto-release.yml"]) {
      expect(Object.keys(sources)).not.toContain(name);
    }
    for (const [name, source] of Object.entries(sources)) {
      expect({ name, hit: /ACTIVE_RELEASE_BRANCH|release\/\*\*|hotfix\//.test(source) }).toEqual({
        name,
        hit: false,
      });
    }
  });
});
