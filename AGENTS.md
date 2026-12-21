# Agent Guide — Bramble

Browser-extension wallet for Starknet. Bun + strict TypeScript, no framework. This file is the
operational guide for coding agents; `CONTRIBUTING.md` holds the binding architecture/security
rules and `README.md` the feature-level docs. Treat every change as security-sensitive.

## Setup and commands

```bash
bun install --frozen-lockfile
bun run vendor:argent        # required once before check/build (verifies pinned official contracts)
bun run vendor:privacy       # required once before check/build (builds pinned official privacy SDK)
bun run check                # types + lint + standards + manifest + vendored pins + tests
bun run test:e2e:install     # Playwright Chromium browser (once per machine/CI image)
bun run build                # writes dist/ (loadable as an unpacked Chrome extension)
bun run build:firefox        # writes dist-firefox/ (loadable in Firefox via about:debugging)
bun run build:all            # both targets, from one run of the prerequisite gates
bun run test:e2e             # Playwright extension E2E (requires dist/; egress blocked)
bun run check:firefox        # Mozilla's validator over dist-firefox/ (needs build:firefox first)
bun run test:firefox:smoke   # runs dist-firefox/ in headless Firefox (nightly gate; see below)
bun run package:extension    # writes artifacts/*.zip + .sha256
bun run dev:session          # headed browser on a kept profile, onboards/unlocks itself
bun run verify:sepolia       # live Sepolia import scorecard (needs dist/ + seed file; ~20 min)
bun run verify:sepolia:sends # live Sepolia self-transfer from every S-TXN account (testnet STRK)
bun run verify:sepolia:deploys # live Sepolia first deploy of each account type (testnet STRK)
```

- `bun run dev:session` is development-only: it onboards from the repository's published test phrase,
  so its accounts are public. It switches to Sepolia after onboarding and keeps its wallet in a
  git-ignored `.dev-profile/`. Read the header of `tests/e2e/dev-session.ts` before overriding
  `BRAMBLE_DEV_MNEMONIC`.

- `bun run verify:sepolia [out.json] [previous.json]` imports every Sepolia vendor test account
  through the built extension and scores it. It needs the git-ignored `.env.vendor-seeds.local`
  (password manager only) and live network, so it is not a gate. Agents without that file skip
  it and say so; never ask for, create, or commit the seeds. See `tools/vendor-dataset/README.md`.
- `bun run verify:sepolia:sends` and `bun run verify:sepolia:deploys` spend testnet STRK from the
  S-TXN seed in the same seed file, behind a broadcast firewall (`tests/live/broadcast-firewall.ts`).
  They are not gates either; the nightly runs them when `BRAMBLE_SEPOLIA_TXN_SEED` is set.

- The E2E suite blackholes DNS, so no test can reach a live host; `test:e2e:mainnet` opts back in
  via `BRAMBLE_E2E_LIVE_NETWORK` (set by its own config). The default suite refuses to start if that
  flag is set. Live mainnet CI is `.github/workflows/mainnet-e2e.yml`
  (`docs/MAINNET_E2E_CI.md`), not this suite and not pull-request CI.
- `bun run test:e2e:mainnet:wallet` is a local-only mainnet UI suite (sncast account, dedicated RPC,
  spend caps). It is not part of `bun run check` or CI. Unconfigured, it prints a skip and exits 0.
  See `docs/MAINNET_E2E.md`.
- Krusty KMS is installed as an exact, lockfile-pinned npm package by `bun install`.
  `bun run vendor:argent` needs network access to the pinned official Argent release; and
  `bun run vendor:privacy` needs Node.js 24 + npm. Without the vendored outputs,
  `check:argent`/`check:privacy` and `build` fail — that is expected in offline
  sandboxes; run the rest of the gates and say so.
- Narrower loops while iterating: `bun test tests/<module>/<name>.test.ts`, `bun run check:types`,
  `bun run check:lint`, `bun run test:e2e:build` (build + extension E2E). Always finish with the
  full `bun run check`.
- `bun run format` (Biome) fixes formatting/lint; Biome owns style, don't hand-format.
- CI (`.github/workflows/ci.yml`) is scoped to the PR and kept fast; `DEVELOPMENT.md` has the
  full table. Do not merge around a failing gate.
  - Every PR: the fast gates (lint, standards, types, every test with the coverage floor).
  - Same-repository PRs that can affect the extension: vendoring, `check:vendored`, `build`,
    `package:extension`, the Gecko pair `package:extension:firefox` + `check:firefox`, and
    `check:audit`. A PR that only touches `*.md`, `docs/`, `apps/ui-lab` or `apps/website`
    skips this job.
  - **Pull-request CI does not run `test:e2e`.** You run it; see "Before you open a PR".
  - Every push to `main`, and the nightly: the full `bun run check` and `test:e2e`.
- `bun run check:vendored` is the part of `check` that needs the vendored artifacts: the Krusty,
  Argent, Privacy and Ledger pin checks plus the test suites that skip themselves without them.
  A new `skipIf(` suite must be added to it (`tests/scripts/check-vendored-scope.test.ts` fails
  otherwise).
- The two Firefox gates cover different halves and neither replaces the other. `check:firefox`
  wraps the validator addons.mozilla.org runs at submission, so it fails on anything AMO calls an
  ERROR — but AMO warnings (a missing `data_collection_permissions`, a stray `sidePanel`
  permission) exit zero there. Those are held at source level by
  `tests/scripts/firefox-manifest.test.ts`, which runs inside `bun run check`.

## Branching and merging

Trunk-based: `main` is the only long-lived branch and is always releasable. Full guide:
`DEVELOPMENT.md`; releases: `RELEASING.md`.

- Branch from the latest `origin/main` (`feat/<issue>-<desc>`, `fix/<issue>-<desc>`,
  `chore/<issue>-<desc>`, `docs/<desc>`) and open the PR into `main`. Never push to `main`.
- Keep a PR small and single-purpose; rebase on `main` rather than letting a branch drift.
- Link the issue, include tests, and keep unfinished user-facing work unwired or behind a
  feature flag (`packages/features/flags/src/catalog.ts`, bundled `enabled: false`).
- Never create `release/` or `hotfix/` branches. A hotfix is an ordinary PR into `main`.
- An agent never merges a PR, creates or pushes a tag, or cuts a release unless the user
  explicitly asks for that specific action. Merging and tagging are the developer's call.
- For signing, vault, background, provider, privacy, or workflow changes, say in the PR
  that a human review is recommended before merge.
- Members of the `wallet-merge-team` may merge their own PR without a review once the checks
  are green; everyone else needs one code-owner approval (`DEVELOPMENT.md`, "Review"). That
  changes who presses merge, not the rule above: an agent still merges only when the user
  explicitly asks for that merge, and still recommends a review for the sensitive areas.

## Before you open a PR

CI trusts the author for the slow half. These are yours to run, and to report truthfully.
**The `pr-checklist` check blocks the merge until every box in the PR's Checks section is
ticked or marked `N/A: <reason>`.** It cannot see whether you ran anything; that is on you.

- Run `bun run check`. Finish with the full command, not only the narrower loops.
- Run `bun run test:e2e:build` (build + extension E2E) whenever the change can affect the
  extension: anything under `apps/extension`, `packages`, `tests/e2e`, the build or packaging
  scripts, or dependencies. No CI job runs E2E before merge, so a skipped local run means the
  first run is on `main`.
- Report it in the PR's Checks section. Tick a box only after a passing run of that command on
  the commit you pushed; re-run after any later change to code. If a box truly does not apply,
  leave it unticked and append `N/A: <reason>` on the same line (a docs-only change, or an offline
  sandbox without the vendored outputs). A partial run is unticked too, with what ran and what
  did not: `N/A: partial, every gate but check:argent (offline)`. "Did not get to it" is not a
  reason: run it.
- **Never tick a box for a command you did not run, or that failed.** A false tick is the most
  serious mistake an agent can make in this repository: it ships unverified code to `main` under
  a claim that it was verified. If you cannot run a check, say so plainly.
- A failing E2E is a failing gate: fix it before asking for review, do not retry until it passes.

## Layout

- `apps/extension` — MV3 static pages, entrypoints, browser storage adapter, privileged background
  orchestration, and extension build. This is the only extension composition root.
- `packages/foundation` — environment-independent values, validators, and provider/runtime protocol.
- `packages/platform` — storage, encrypted vault, Krusty, Starknet RPC, and Ledger adapters.
- `packages/features` — permissions, portfolio, transactions, multisig, privacy, and settings.
- `packages/presentation` — UI Kit and the production wallet UI used by the extension and UI Lab.
- `packages/testing/testkit` — shared deterministic test doubles; never a production dependency.
- `scripts/` — packaging, vendoring, and custom standards checks.
- Package unit tests live beside their owner in `packages/**/tests`. Cross-cutting `tests/`
  contains background/integration, conformance, browser E2E, and shared support suites.

## Hard rules (enforced by `bun run check` and review)

- **Never** add fallback signing, key derivation, or mnemonic validation — Krusty KMS owns wallet
  crypto; if it is unavailable, fail closed. Keep its published package pinned exactly in
  `package.json` and `bun.lock`; don't bump it casually.
  The one exception is off-wallet dev tooling that never ships, such as `tools/vendor-dataset`, which
  derives test-vendor keys to record import fixtures. Nothing in `apps/` or `packages/` may import it.
- Never log or persist secrets outside the encrypted vault. Secret-material field names are only
  allowed in the boundary modules whitelisted in `scripts/check-file-standards.ts`.
- Clock/randomness calls live only in explicit boundary modules (inject `clock`/`fetch`/RNG into
  pure code). `Date.now()`/`crypto.getRandomValues()` in pure modules will fail the check.
- Files stay under 500 lines; split by behavior when you approach it.
- No suppressing TypeScript or Biome rules, no weakening `tsconfig.json`.
- Dynamic text renders via `textContent` or `escapeHtml`; string-HTML sinks only in audited files.
- Extension messages are untrusted: validate type, origin, and capability in the background.
- UI reads state only through permissioned stores, never raw browser storage; styling only through
  skin/scale tokens (`packages/presentation/ui-kit/src/theme/skin.ts` and `tokens.ts`), no hard-coded
  colors.
- Exported APIs need doc comments explaining trust boundaries and failure behavior (checked).
- New dependencies: pinned exact, justified in the PR, used immediately. Prefer zero.
- Audit records under `docs/security-audit/` are history. Never alter, reword, downgrade, or
  delete an existing finding, its severity, or an accepted-advisory row. Record a fix by updating
  only the finding's status and linking what shipped; record new evidence as a new entry.
- Never expose an STRK20 viewing key. Software-account viewing keys remain derived on demand and
  unpersisted. A Ledger viewing key may be retained only in encrypted v4 `accountSecrets` through
  the background-only vault service, bound to its exact account, chain, pool, and derivation scheme;
  it must never enter account metadata, preferences, activity, logs, session storage, messages, or
  UI state. Privacy-service responses are untrusted, and only the configured pool's `apply_actions`
  call may carry a prepared proof into submission. A pool-shaped invoke (`apply_actions`, or any
  call to the configured pool) always takes the STRK20 lane; only a dapp's non-pool SNIP-36 proof
  goes out as an ordinary invoke.

## Schema migrations

Vault schema is versioned (`CURRENT_SCHEMA_VERSION` in `packages/platform/vault/src/schema/schema.ts`). To
change stored shape: bump the version, add exactly one adjacent step to `VAULT_MIGRATIONS` in
`packages/platform/vault/src/schema/migrations.ts`, update validators, and add tests for old, current, and
invalid data.
Migrations must be deterministic. See README "Migration Workflow".

## Conventions

- Pure functions by default; classes only where state/browser resources demand them. Avoid
  single-caller speculative abstractions. Explicit return types at exported boundaries.
- Tests document invariants — when changing storage, permissions, signing paths, or migrations,
  the corresponding test file must change too (e.g.
  `tests/background/routing/key-boundary.test.ts` sanctions every path that may expose secret material).
- Commit style follows the existing history: imperative summary line, optional scope prefix like
  `ci:`, body explains the why.

## Writing copy

Anything a user reads is governed by `docs/COPY_STYLE.md`. **Read its "Every word counts"
section before adding or editing a user-facing string** — it is eight rules, each one a habit a
copy review had to delete from this wallet, and the standing feedback is that the extension uses
too many words for people to read any of them.
For any UI, UX or copy change, start with the `bramble-ui-ux` skill (`.claude/skills/bramble-ui-ux/SKILL.md`).

- The short version: say the subject once per screen, keep the user's verb on the control, state
  a consequence rather than collecting a tick, do not narrate the wallet's internals, do not
  reassure in advance, say what to do rather than how it works, label only what is true, and put
  a number in one place. Before adding a sentence, check whether the heading or the control
  already says it, and whether the reader can act on it.
- `bun run check:copy` warns about the mechanical half and **never fails the build** — wording is
  a judgement call. A hit is a question, not a verdict; the patterns live in
  `scripts/copy-policy.ts` and are pinned by `tests/scripts/copy-policy.test.ts` against strings
  this repository actually shipped and deleted.
- Two categories are exempt and must not be tightened: activity summaries (dedup guards match on
  them) and approval/review/signing sentences, which are edited as a reviewed group against "did
  we lose a fact?" rather than "is this shorter?". A mistranslation there is a security bug.
- Changing a string usually breaks a test. That is the intended cost — the assertion is how you
  find every place it is load-bearing. Update it in the same commit.

## Reuse before writing (anti-drift)

This repo has been built by multiple agents in sequence, and every real consistency bug so far
came from one agent re-deriving something another agent had already written. Before writing a
helper, a constant, a validator, or a test stub, **grep for it first** — if something close
exists, use or extend it in place rather than adding a sibling.

- Felt helpers live in `packages/foundation/wallet-model/src/networks/networks.ts` (`sameFelt`, `canonicalFelt`,
  `isStarkFieldElement`, …). Never re-implement numeric felt comparison or `0x` canonicalization
  locally — three drifted copies of `sameFelt` once shipped.
- Cross-layer limits are single-sourced (e.g. `MULTISIG_LIMITS` in
  `packages/features/multisig/src/chain.ts`,
  consumed by inputs, storage, and deploy code). A limit that appears in two files as separate
  literals will eventually desynchronize.
- Background message tests use the shared harness factories in `tests/support/` (e.g.
  `makeMultisigHarness`) instead of re-declaring wallet/RPC stubs per file, and
  `createMessageHandler` takes named options — wire collaborators by key, never positionally.
- Two lists are enforced-derived and will fail tests if you bypass them: the dapp-reachable
  message allowlist (`DAPP_MESSAGES` in `apps/extension/src/background/routing/senders.ts`, checked against the
  provider-bridge sources) and the key-boundary scan catalog
  (`tests/support/key-boundary-messages.ts`, checked against every handled `wallet.*` type). A
  new message type must be added to the catalog (and to `DAPP_MESSAGES` only if deliberately
  dapp-facing).
- Activity summaries are load-bearing: dedup guards match on them (see
  `apps/extension/src/background/multisig/multisig-tx-ops.ts`). Record deterministic, specific summaries, and never
  change one without checking what greps for it.
- Numeric and lexical constants that more than one layer reads are single-sourced too:
  `UINT128_LIMIT` in `src/starknet/networks.ts` (the uint256 limb bound, the unlimited-allowance
  cut-off, and the STRK20 pool-fee ceiling all derive from it — never write `1n << 128n`), the
  lowercase-hex grammar behind `isStarkFieldElement`/`isHexChainId`, and `isNetworkLabel` in
  `src/shared/json.ts` for chain ids and names (bounded on the raw string, since the background
  re-validates untrimmed message text), and `isServiceUrlList` in `src/shared/service-url.ts` for a
  chain's endpoint arrays. `tests/conformance/shared-helper-single-source.test.ts` and its
  `shared-grammar-single-source` sibling fail when a private copy reappears.
- Workflow gates read `.github/workflows` from disk (`scripts/workflow-inventory.ts`), both `.yml`
  and `.yaml` since GitHub runs either; do not add a hand-maintained workflow list. A new workflow
  is checked automatically, and takes the self-hosted runner or a privileged trigger only by gaining
  a reviewed policy in `scripts/workflow-security-policy.ts`. The same module owns the `uses:`
  extraction, which fails closed: a reference it cannot resolve is reported as unpinned.

## Cursor Cloud specific instructions

The VM snapshot already has `bun`, and `bun install --frozen-lockfile` installs the exact published
Krusty KMS package, so no Rust toolchain or Krusty source checkout is needed by this repository.
The pinned Argent and Privacy vendor outputs are already present, so `bun run check`,
`bun run build`, and `bun run package:extension` run out of the box.
- There is **no dev server / watch mode**: this is an MV3 extension. To run/verify it,
  `bun run build` then load the `dist/` folder as an unpacked extension at `chrome://extensions`
  (Developer mode on), and open the side panel from the toolbar action. Re-run `bun run build` and
  reload the extension in Chrome to pick up source changes.
- Firefox: `bun run build:firefox`, then load `dist-firefox/manifest.json` at
  `about:debugging#/runtime/this-firefox` → "Load Temporary Add-on" (removed when Firefox closes).
  `npx web-ext run --source-dir dist-firefox` does the same with auto-reload, and
  `npx web-ext lint --source-dir dist-firefox` runs Mozilla's own validator — including the API
  checks implied by `strict_min_version`, which is how the AMO data-consent requirement surfaced.
  The Gecko manifest is derived, never hand-written: see `apps/extension/firefox-manifest.ts`.
- `bun run test:firefox:smoke` (`tests/firefox/smoke.ts`) is the only thing that *runs* the
  Firefox build: install, background, phrase import, lock, unlock, offline behind a loopback
  proxy. On Linux x64 it fetches the Firefox + geckodriver builds pinned by SHA-256 in
  `tests/firefox/browser.ts`; elsewhere set `BRAMBLE_FIREFOX_BINARY` and `BRAMBLE_GECKODRIVER`
  (on macOS: `/Applications/Firefox.app/Contents/MacOS/firefox`). It needs `openssl` on PATH.
