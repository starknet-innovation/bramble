# Development workflow

This is the canonical guide to how work flows through Bramble: where you
branch from, where pull requests go, how changes reach a release, and what
CI runs at each stage. If you read only one document before opening a PR, read
this one.

It complements — does not replace — the other docs:

- **`CONTRIBUTING.md`** — the binding architecture, security, and code-style rules.
- **`AGENTS.md`** — the operational guide for coding agents (setup, gates, layout).
- **`RELEASING.md`** — the runbook that takes a tagged commit on `main` to a published build.

---

## TL;DR

- Bramble uses **trunk-based development**. `main` is the only long-lived
  branch, and it is **always releasable**.
- Do your work on a **short-lived branch** cut from the latest `main` and open a
  PR **straight into `main`**. Keep it small; merge it within a day or two.
- Anyone can create a branch, push to it and open a PR without approval.
  Members of the **`wallet-merge-team`** may merge their own PR into `main`
  once the checks are green, with no review. Everyone else needs **one
  review**: an approval from a code owner who did not push last (see
  [Review](#review)). PRs are **squash-merged**.
- Unfinished user-facing work must not be reachable by users: leave it unwired
  or put it behind a feature flag.
- A release is a **version-bump PR merged into `main`, then a `vX.Y.Z` tag** on
  that commit. Hotfixes are ordinary PRs into `main` followed by a patch release.
  There are no `release/` or `hotfix/` branches.

---

## Phases and milestones

The GTM roadmap (codename *Pharaoh*) is organized into **8 large, phase-gated
phases** plus an out-of-GTM terminal track. A phase is a big body of work with
its own exit criteria and spans several releases.

| Concept | What it is | Tracked by |
| --- | --- | --- |
| **Phase** | The roadmap "what / why" — a large capability area with phase-gate exit criteria | `phase:N` label + roadmap tracking issue (#79–#87) |
| **Milestone** | A planned release version (`v0.11.0`, …) — a planning bucket for the issues expected to ship in it | GitHub **milestone**; shipped as the matching `vX.Y.Z` tag on `main` |

Milestones are for planning only. They have no branch: work for every milestone
lands on `main`, and the release ships whatever `main` holds when it is tagged.
An issue carries its `phase:N` label (which phase) and, optionally, its
milestone (which release is expected to ship it).

### The roadmap phases

| Phase | Roadmap issue | Theme | Gate note |
| --- | --- | --- | --- |
| 1 | [#79](https://github.com/starknet-innovation/bramble/issues/79) | Core / shell build | |
| 2 | [#80](https://github.com/starknet-innovation/bramble/issues/80) | MVP single-sig wallet | |
| 3 | [#81](https://github.com/starknet-innovation/bramble/issues/81) | Table-stakes parity | |
| 4 | [#82](https://github.com/starknet-innovation/bramble/issues/82) | Wallet recovery | |
| 5 | [#83](https://github.com/starknet-innovation/bramble/issues/83) | Hardening, audit & public release | **Public-release gate** (external security audit) |
| 6 | [#84](https://github.com/starknet-innovation/bramble/issues/84) | Treasury multisig | |
| 7 | [#85](https://github.com/starknet-innovation/bramble/issues/85) | Migration off Braavos/Ready | |
| 8 | [#86](https://github.com/starknet-innovation/bramble/issues/86) | Later / optional | Post-GTM |
| — | [#87](https://github.com/starknet-innovation/bramble/issues/87) | Terminal track (test harness) | Out-of-GTM, in-scope |

---

## The branch model

```
          feat/… fix/… chore/… docs/…   (short-lived, squash-merged)
            ●──●       ●          ●──●──●
           /    \     / \        /       \
main ──●──●──────●───●───●──●───●─────────●──●──▶  (always releasable)
                             ▲                 ▲
                        tag v0.11.0       tag v0.11.1
                 (after chore/release-v0.11.0 PR merges)
```

- **`main`** — the trunk. Protected; reached only through pull requests.
  Every release is a tag on a `main` commit.
- **Working branches** — cut from the latest `main`, merged back into `main`
  through a squash-merged PR, then deleted. Recommended names:

  | Kind | Name | Example |
  | --- | --- | --- |
  | Feature | `feat/<issue>-<desc>` | `feat/28-external-allowances` |
  | Bug fix | `fix/<issue>-<desc>` | `fix/27-price-host-fallback` |
  | Chore / tooling | `chore/<issue>-<desc>` | `chore/94-ci-cache` |
  | Docs only | `docs/<desc>` | `docs/clarify-migration` |
  | Release bump | `chore/release-vX.Y.Z` | `chore/release-v0.11.0` |

  `<issue>` is the GitHub issue number; `<desc>` is a few kebab-case words.
  Naming is advisory: `pr-guards` warns about an unusual name but never fails
  on it.

Do not create `release/` or `hotfix/` branches, and do not keep a branch alive
for weeks. Rebase on (or merge) `main` often — at least daily while a branch is
open — so conflicts stay small.

### Keeping unfinished work away from users

Because every merge to `main` is releasable, a change that is not ready for
users must still be safe to ship. Either:

- **leave it unwired** — land the building blocks with tests, and connect them
  to a screen, message route, or dapp-facing API in a later PR; or
- **put it behind a feature flag** — declare the flag in
  `packages/features/flags/src/catalog.ts` with `enabled: false`. Bundled flags
  stay off until a release deliberately turns them on; a remote document may
  only kill a flag unless it is declared `toggle`, and only flags marked
  `localOverride` appear under Settings › Experimental features. Flags toggle
  code that ships; they never gate signing, key derivation, RPC endpoints,
  contract addresses, fee ceilings, permission checks, or privacy-pool
  parameters (`tests/conformance/feature-flag-isolation.test.ts`).

Storage migrations, permission changes, and anything a user's vault depends on
cannot hide behind a flag: once released they are one-way (RELEASING.md,
section 8). Land them only when they are ready to ship.

---

## Every PR into `main`

A PR should:

1. **Link its issue** — `#N`, or `Closes/Fixes/Resolves #N` when it fully
   closes it. `pr-guards` warns when no issue is linked; docs and small chores
   may go without one.
2. **Be small and focused.** One behavior change per PR. Split large work into
   a series of PRs that are each safe to release.
3. **Include tests** for the behavior it changes. Storage, permissions, signing,
   and migration changes always require tests (see `CONTRIBUTING.md`).
4. **Stay in scope.** New scope found along the way becomes a new issue, not an
   addition to an unrelated PR.
5. **Not expose unfinished work** (see above).

The pull-request template captures these as fields and checkboxes.

### Review

Merging into `main` is how code reaches the product. Who may merge without a
review is decided by one GitHub team:

- **`wallet-merge-team` members** are trusted to merge their own PRs. The
  `main-review` ruleset lets them bypass the approval requirement, for pull
  requests only: they still open a PR. The required checks sit in a separate
  ruleset with no bypass, so they still have to pass.
  Membership of that team is the list; it is not repeated here.
- **Everyone else** needs **one approval** from a code owner before the PR
  merges. The approval must come from someone other than the PR's last pusher,
  and a new push dismisses it.

CODEOWNERS still auto-requests reviewers on every PR. A team member who skips
review owns the outcome: pull-request CI does not run E2E, and code on `main`
later runs in the scheduled jobs that hold the mainnet hot-wallet key and the
Sepolia seeds. So ask for a review anyway when the change touches a
security-sensitive area: signing and key handling, the vault and storage
migrations, the background, content script and provider, value-moving features
(transactions, multisig, privacy), and `.github/workflows` or `scripts/`.

### Merging

- Merge with **squash** once `pr-guards`, `pr-checklist`, `fast-checks`, and
  `release-validation` are green. The branch need not be up to date with
  `main`: GitHub still refuses a PR that conflicts, and the CI run on every
  push to `main` catches two PRs that only break together.
- **A red `main` is fixed before anything else merges.** When CI on `main`
  fails, the next merge is the fix-forward or the revert. `pr-guards` enforces
  it: it fails while the latest push run on `main` is red, or none of the newest ten
  has finished, unless the PR has
  the `fix-main` label (add it to the fix or the revert, then re-run the job;
  a branch name never exempts, since its author chooses it). Once `main` is green, re-run `pr-guards` on any PR it
  blocked. A PR that went green before `main` broke is not re-checked, so
  look at `main` before you merge.
- The author may merge their own PR: a `wallet-merge-team` member once the
  checks are green, anyone else once it also has the approval above. Coding
  agents never merge (see `AGENTS.md`).
- Delete the head branch after merging (automatic when the repository setting
  is on).
- If a merge breaks `main`, fix forward with a new PR or revert it at once;
  `main` must stay releasable.

---

## Layered CI

Files: `.github/workflows/ci.yml`, `mobile.yml`, `nightly.yml`, `ledger-e2e.yml`,
`mainnet-e2e.yml`. Only the `ci.yml` jobs, `pr-checklist` and `mobile-checks` are merge gates.

### 1. PR CI (`ci.yml`)

Trigger: every **`pull_request` into `main`**, and every **`push` to `main`**
(after a merge).

- **`pr-guards`** — advisory checks on a hosted runner: warns when the branch
  name does not follow the recommended pattern or no issue is linked. It never
  fails on naming.
- **`pr-checklist`** (`pr-checklist.yml`) — **blocking**: fails until every box
  in the PR's Checks section is ticked or marked `N/A: <reason>`. Re-runs when
  the PR body is edited. It checks the claim, not the run.
- **`fast-checks`** — the fast, offline-capable gates on a hosted
  `ubuntu-latest` runner: Biome lint (`check:lint`), typecheck (`check:types`),
  the `check:files` standards gate (file and config standards together) and the
  extension-manifest check (`check:extension`), import-layer and cycle checks
  (`check:imports`, `check:cycles`), workspace typechecks and app checks
  (`check:workspaces`), and every unit + conformance test, run once with the
  coverage floor (`check:coverage`). These run as three parallel jobs
  (`fast-static`, `fast-types`, `fast-tests`); `fast-checks` is the required
  status that passes only when all three do. No vendor toolchain, build or E2E,
  so feedback is fast.
- **`changes`** — reads the PR's changed-file list (no checkout). When every
  changed path is documentation (`*.md`, `docs/**`) or a standalone app
  (`apps/ui-lab`, `apps/website`), `release-validation` is
  skipped. The file list also scopes the required Terminal production build to
  changes to Terminal, shared packages, or relevant root and CI configuration.
  Missing or incomplete scope runs both builds. A hosted Terminal build covers
  matching fork and Dependabot PRs.
- **`release-validation`** — the heavy pipeline on the self-hosted CodeBuild
  runner. It vendors Argent and Privacy, builds both extension targets together,
  packages those outputs, validates Firefox (`check:firefox`), and runs the
  dependency audit (`check:audit`). On a
  **push to `main`** it also runs the full `bun run check` (every gate and every
  test, with the coverage floor), the Terminal production build, and the
  Playwright E2E suite (`test:e2e`). The separate fast jobs run only on PRs. On
  a **same-repository PR** it runs `check:vendored` instead: the fast gates have
  already run the rest of `check` on that commit, so only the Krusty, Argent,
  Privacy and Ledger pin checks and the test suites that need the vendored
  artifacts are left. **Pull requests do not run E2E in CI**: the author runs
  `bun run test:e2e` locally and ticks the box in the PR's Checks section, and
  the required `pr-checklist` check (`pr-checklist.yml`) fails until every Checks
  box is ticked or marked `N/A: <reason>`. **Fork PRs skip it** before merge — a fork cannot reach
  the self-hosted runner — and are covered by the post-merge run.

If a vendor step cannot complete (missing access or toolchain drift) it writes
the reason to the run summary and **fails** — it never fakes success. The
self-hosted job has read-only repository permission.

### 2. Nightly — full suite (`nightly.yml`)

Trigger: **scheduled** (`cron: 0 3 * * *`, 03:00 UTC) plus manual
`workflow_dispatch`, against the **current `main` commit**.

Runs the full **E2E (Playwright)** suite, the **dependency audit**
(`bun run check:audit`, re-run against the live advisory database so a new
advisory is caught without a code change), the extension **build**, and the live
**Sepolia** runs: the import-path scorecard (`tools/vendor-dataset/verify-sepolia.ts`,
issue 821; seeds from the `BRAMBLE_SEPOLIA_SEEDS` secret, scoped to that step)
and the sends and first deploys (issue 976; `BRAMBLE_SEPOLIA_TXN_SEED`). Each
Sepolia step is skipped and reported as "Not run" while its secret is unset, and
records and uploads nothing. When E2E fails, the run uploads `test-results/`
(traces, screenshots, video) as `nightly-e2e-debug` for 7 days.

The nightly also runs the **Firefox smoke** (`bun run test:firefox:smoke` after
`build:firefox`): it installs the Gecko package in a pinned, SHA-256-verified
headless Firefox, offline, and walks import, lock and unlock. It is blocking,
like every gate here, and runs before either Sepolia step.

The report job's summary lists **new failures**, **still failing**, **fixed
since last run**, **flaky** (passed on a Playwright retry) and **not run**. The
baseline is the open tracking issue, which keeps a hidden `nightly-state` line.
On failure it creates or updates **one** issue, `Nightly: main — failing checks`,
and closes it on the first green run. Source and dependencies
run in a read-only self-hosted job; a separate hosted job holds the narrow
`issues: write` permission and never checks out wallet code.

### 3. Ledger E2E (`ledger-e2e.yml`)

Runs the Speculos Ledger suite on PRs into `main` that touch Ledger code, on a
nightly schedule against `main`, and on manual dispatch. See
[tests/e2e/ledger/README.md](tests/e2e/ledger/README.md).

### 4. Mainnet E2E — live wallet (`mainnet-e2e.yml`)

Trigger: **scheduled** daily at 06:00 UTC (after nightly) and manual
`workflow_dispatch`, against the **current `main` commit**, once
`vars.MAINNET_E2E_CONFIGURED` is `true`. It runs the live mainnet suites with
spend caps checked before each signature and after the run. A failure upserts
the issue `Mainnet E2E: main — failing checks`, and every run — pass or fail —
posts a short result to Slack when the `SLACK_MAINNET_E2E_WEBHOOK_URL` secret is
set. It is not a merge gate. Setup is in
[docs/MAINNET_E2E_CI.md](docs/MAINNET_E2E_CI.md).

### 5. Mobile (`mobile.yml`)

Trigger: every **`pull_request` into `main`** and every **`push` to `main`**,
on hosted runners only. A `scope` job diffs the change and starts only what it
touches: the Rust core (`cargo fmt`, `clippy`, `test`) for any mobile input, and
the strict linters, the iOS unit tests (macOS) and the Android JVM and
instrumented tests (emulator) for the platforms it changes. A PR with no mobile
input runs only `scope` and `mobile-checks`. Drafts run the core job only; the
macOS jobs start when the PR is ready for review. The SwiftLint analyzer rules
run only on the push to `main`.

**`mobile-checks`** is the required status. It always reports, and passes only
when every mobile job passed or was skipped as out of scope. The iOS UI suite
(`BrambleUITests`) stays local: run it, `bun run mobile:lint` and the platform
unit tests before pushing a mobile change (`mobile/README.md`).

### What runs where

| Check | `fast-checks` (every PR) | `release-validation` (same-repo PRs + push to `main`) | Nightly (`main`) |
| --- | :---: | :---: | :---: |
| Lint, typecheck, file/config + manifest standards, import/cycle, unit/conformance tests, coverage | ✅ | ✅ (push only) | |
| Vendored pin checks and vendor-gated tests (`check:vendored`) | | ✅ | |
| Branch-name / linked-issue warnings (`pr-guards`) | ✅ (advisory) | | |
| Checks section ticked or N/A (`pr-checklist`) | ✅ (blocking) | | |
| Verify Krusty package, vendor Argent/Privacy, extension build, package | | ✅ | ✅ (build) |
| Firefox package + AMO validation | | ✅ | |
| Firefox build + smoke (`test:firefox:smoke`) | | | ✅ |
| Full E2E (Playwright); on PRs the author runs it locally | | ✅ (push only) | ✅ |
| Dependency audit (`bun audit`) | | ✅ | ✅ (live DB) |
| Live Sepolia import, sends, deploys | | | ✅ |
| Perf / regression | | | ⚠️ placeholder (no suite exists yet) |

---

## Releasing

Releases are cut from `main`. `RELEASING.md` is the runbook; in short:

1. **Bump.** Open a `chore/release-vX.Y.Z` PR that bumps `package.json` and
   `apps/extension/public/manifest.json` to `X.Y.Z` in lockstep and fills the
   `CHANGELOG.md` `[X.Y.Z]` section (`bun run changelog`). Run
   `bun run check:release-version` and
   `bun test tests/conformance/release-version-single-source.test.ts`.
2. **Merge** it once its checks are green, and confirm nightly is green on `main`
   (no open `Nightly: main — failing checks` issue that blocks the release).
   The branch need not be up to date, so the bump's PR checks may not have run
   on the tree that lands.
3. **Tag.** Wait for the push-to-`main` CI run on the bump's merge commit to
   finish green; the release build does not run the full test suite. Then a
   maintainer tags that merge commit and pushes the tag:

   ```sh
   git tag -s vX.Y.Z <sha>
   git push origin vX.Y.Z
   ```

   `release.yml` calls `release-build.yml`, which re-checks the tag against the
   version, builds and packages both browser targets, writes checksums, and
   creates the GitHub Release. It refuses a tag whose commit is not on `main`.
4. **Publish (optional).** The Chrome Web Store publish is a separate, gated
   manual dispatch (RELEASING.md, sections 5–7).
5. Close the matching milestone, if there is one.

Release-candidate tags (`vX.Y.Z-rc.N`) are not built by `release.yml`: it
ignores hyphenated tags. Validate a candidate by running the checks in
RELEASING.md section 0 against the `main` commit you intend to tag.

### Hotfixes

There is no hotfix branch. Fix the bug on `main` through a normal PR
(`fix/<issue>-<desc>`), then cut a patch release (`vX.Y.Z+1`) the same way.
Always fix forward: never re-tag, re-publish or roll back to an older version
(RELEASING.md, section 8).

### Moving off a release branch

A `release/*` branch still open when this model lands is wound down once:

1. Retarget its open PRs to `main`. CI runs only on PRs into `main`, so a PR
   left on the release branch gets no checks.
2. Merge the release branch into `main` through one PR (squash or merge
   commit), then cut its version from `main` as above: bump PR if needed,
   then tag. Nothing releases automatically on that merge any more.
3. Delete the branch and the `release/*` ruleset.

---

## Branch protection & repository security settings

CI, CODEOWNERS, templates, and the workflow-security policy in
`bun run check:files` live in the repository. Merge enforcement lives in two
GitHub rulesets for `main`, which repository administrators must keep aligned
with this baseline. **When this model was adopted, admins had to update the
live rulesets to match** (drop any `release/*` ruleset, and delete the
`ACTIVE_RELEASE_BRANCH` repository variable, which nothing reads any more).

### `main` — rulesets

A bypass actor bypasses every rule in its ruleset, so the checks, the review
requirement and the review of the most sensitive paths live in three separate
rulesets. Only `main-review` has a bypass list. Putting the checks in the same
ruleset would let the trusted team merge on red checks.

**`main-development` — applies to everyone, no bypass actors.**

- **Require status checks to pass:** `pr-guards`, `pr-checklist`, `fast-checks`,
  `release-validation`, and `mobile-checks`. **Branches need not be up to date**
  with `main` (see "Merging"); `pr-guards` holds merges while `main` is red instead. A job
  skipped by a [job-level conditional reports success][skipped-job], so a fork
  PR or a documentation-only PR that skips `release-validation` stays mergeable.
- **Block force-pushes and deletions** of `main`.
- **Empty bypass list.** Nobody merges on a red or pending required check.

**`main-review` — the review requirement, bypassable by the trusted team.**

- **Require a pull request before merging.**
- **Required approvals: 1**, with **Code Owner review** and **approval of the
  most recent push** required, stale approvals dismissed on push, and
  conversations resolved.
- **Bypass list: the `wallet-merge-team` team only, in "For pull requests
  only" mode.** Its members can merge a PR without the approval, by ticking the
  bypass box in the merge dialog; the mode does not let them push to `main`
  directly. Add or remove a trusted developer by changing the team's
  membership, not the ruleset. No other bypass actor.

**`main-sensitive-paths` — a second person on the CI and mainnet-key code, no
bypass actors.**

- **Required reviewer: one approval from a `wallet-merge-team` member** for any
  PR that changes `.github/workflows/**` or `scripts/mainnet-e2e-workflow-*`.
  GitHub does not count the author's own approval, so a second team member has
  to read the change. Stale approvals are dismissed on push.
- **Empty bypass list.** The trusted team's bypass on `main-review` does not
  reach this ruleset, so nobody merges a change to those paths alone.
- The required reviewer is a team because a ruleset cannot name CODEOWNERS for
  a subset of paths. A code owner outside the team can review, but that
  approval does not satisfy this rule.

- **Require signed commits** if it is the org norm (`CONTRIBUTING.md` asks for
  signed commits).

The bypass applies to whoever merges, whoever wrote the PR. A team member can
merge an outside contributor's or an agent's PR without an approval, so do not
merge someone else's PR unreviewed.

The mainnet E2E workflow pin (`scripts/mainnet-e2e-workflow-pin.ts`) is only a
second-person control when someone else reads the new hash, and the `v0.9.1`
audit finding `MCW-V091-009` was closed on the basis that the ruleset had no
bypass actors. `main-sensitive-paths` keeps that second reader for the
workflows and the pin scripts. It does not cover the rest of the code the
mainnet job runs (the test suites and the wallet itself): a team member's
change there can still reach `main` unreviewed, and for it the environment
approval in `docs/MAINNET_E2E_CI.md` is the only enforced check before the code
holds the hot-wallet key.

### Claude Approvals

`.claude/approvals.yml` is the Claude Approvals policy: every change takes two
people (the author and one more), and Claude only comments. It is in observe
mode, so its `Claude Approvals` check reports what it would decide and blocks
nothing. Making it merge-blocking takes deleting the `mode: observe` line and
adding `Claude Approvals` as a required check on the `main-development` ruleset, with the
Claude app as its source.

The policy file is judged by the copy on `main`, so a change to it takes effect
only once merged. Changes under `.claude/` take two people, and so do changes
to dependency, toolchain and vendored-code pins (`package.json`, `bun.lock`,
`bunfig.toml`, `.npmrc`, `Scarb.toml`, `Scarb.lock`, `.tool-versions`, the
`scripts/vendor-*.ts` and `scripts/*-pins.ts` revisions, and the CI workflows
that pin Bun). Those two rules hold even if a later edit lets Claude approve
elsewhere. Claude Code Review is `advisory`: it follows the repository's Code
Review settings and is billed to the Claude organization.

### Repository settings

- Keep default workflow token permissions **read-only** and prevent Actions from
  approving pull requests.
- Require every third-party action to use a **full commit SHA**.
- Keep **secret scanning** and **push protection** enabled.
- Keep the `chrome-web-store` environment restricted to protected branches.
  The current private-repository plan does not support required-reviewer
  protection; do not add CWS credentials until the plan supports it or a second
  eligible maintainer can be configured. The release workflow independently
  rejects publish dispatches not run from `main`.
- Keep **automatically delete head branches** enabled.
- **Default merge strategy: squash.**

> **What CI can and cannot enforce.** The guards, CODEOWNERS, and templates take
> effect from the repository. Required checks, push restrictions, signed
> commits, auto-delete, and the merge strategy are **admin-only settings**; each
> release audit reads them back rather than inferring them from YAML.

[skipped-job]: https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks
