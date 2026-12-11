/**
 * Removing a guardian or Braavos 2FA, and Home's signability read (wallet-core audit A14), from
 * the extension's own code, for wallet-core's escape-state read, `SignabilityRead` and recovery
 * plan:
 *
 * - `escape`: `readEscapeState` over the escape, period and backup answers (see `./argent.ts`);
 * - `argentReview`, `argentSubmit`: the Ready guardian escape's review and submit handlers
 *   (see `./argent.ts`);
 * - `braavosReview`, `braavosSubmit`: the Braavos 2FA removal's (see `./braavos.ts`);
 * - `signability`: the Home flag's `wallet.accountSignability` (see `./signability.ts`).
 *
 * Every JSON-RPC request goes to a canned node (`./node.ts`) and is recorded with the reply fed;
 * signatures are Krusty's RFC-6979 over keys of the published E2E phrase, so every run is
 * identical. `bun run mobile:parity` writes it; `tests/conformance/mobile-account-recovery-parity.test.ts`
 * fails on drift.
 */
import { computeArgentReviews, computeArgentSubmits, computeEscapes } from "./argent";
import { computeBraavosReviews, computeBraavosSubmits } from "./braavos";
import { NOW_SECONDS } from "./node";
import { computeSignability } from "./signability";

/** Repository-relative path of the committed fixture the Rust tests read. */
export const ACCOUNT_RECOVERY_FIXTURE_PATH =
  "mobile/core/tests/fixtures/extension-account-recovery.jsonl";

/** The fixture text, one JSON object per line, `{"block": <block>, "name": .., ...}`. */
export const renderAccountRecoveryParity = async (): Promise<string> => {
  const blocks: readonly (readonly [string, readonly object[]])[] = [
    ["setup", [{ name: "the chain clock every block read answers", nowSeconds: NOW_SECONDS }]],
    ["escape", await computeEscapes()],
    ["argentReview", await computeArgentReviews()],
    ["argentSubmit", await computeArgentSubmits()],
    ["braavosReview", await computeBraavosReviews()],
    ["braavosSubmit", await computeBraavosSubmits()],
    ["signability", await computeSignability()],
  ];
  return blocks
    .flatMap(([block, cases]) => cases.map((item) => `${JSON.stringify({ block, ...item })}\n`))
    .join("");
};
