/**
 * What a confirmed gasless transaction actually charged (issue 1140, PR #1143 and the retry in
 * `5539b0350`), from the extension's own code, for the mobile core's port (wallet-core audit
 * A21). The signed fee transfer is a cap; the forwarder refunds what the real fee did not use, and
 * reconciliation records the difference. Blocks:
 *
 * - `fee`: `chargedGaslessFee` over direct receipt events, one case per branch;
 * - `receiptEvents`: what `getTransactionEvents` yields for one receipt reply through starknet.js
 *   (succeeded only, every event well shaped, the receipt's own hash);
 * - `wants`, `summary`, `read`: the background's `wantsChargedFee`, `chargedGaslessSummary` and
 *   `chargedGaslessFees` (with a stub events reader);
 * - `merge`: the activity store's `updateStatuses` applying a charged-fee outcome to a row;
 * - `reconcile`: `reconcileScope` over one or more passes: which rows it reads, the retry until a
 *   receipt is found, the slow-pass backfill, and what it stores.
 *
 * Not covered: the 1,000-event cap in `readReceiptEvents` (a reply that size does not belong in a
 * fixture), the RPC failover and fan-out of `readTransactionReceipts` (shared with the receipt
 * fees in `extension-activity.jsonl`), and the reconciliation queue's concurrency. A line carrying
 * `knownExtensionBug` pins an extension defect as it behaves today; the port must not copy it.
 * `bun run mobile:parity` writes it; the drift test fails when the extension's code changes it.
 * Every address, amount and hash is made up but for the tracked tokens and the pinned mainnet
 * forwarder.
 */
import { computeFees, computeReceiptEvents } from "./fee";
import { computeReconcile } from "./reconcile";
import { computeMerges, computeReads, computeSummaries, computeWants } from "./rows";

/** Repository-relative path of the committed fixture the Rust tests read. */
export const GASLESS_CHARGED_PARITY_FIXTURE_PATH =
  "mobile/core/tests/fixtures/extension-gasless-charged.jsonl";

/**
 * Runs the extension's code for every case (deterministic) and renders one JSON line per case,
 * `{"block": <block>, "name": .., ...}`, so the formatter never reflows generated data.
 */
export const renderGaslessChargedParity = async (): Promise<string> => {
  const blocks: readonly (readonly [string, readonly object[]])[] = [
    ["fee", computeFees()],
    ["receiptEvents", await computeReceiptEvents()],
    ["wants", computeWants()],
    ["summary", computeSummaries()],
    ["read", await computeReads()],
    ["merge", await computeMerges()],
    ["reconcile", await computeReconcile()],
  ];
  return blocks
    .flatMap(([block, cases]) => cases.map((item) => `${JSON.stringify({ block, ...item })}\n`))
    .join("");
};
