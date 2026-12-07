/**
 * Not-found sequences through `reconciledOutcome` (`tx-observation.ts`): when a transaction the
 * node no longer finds is declared rejected. Only one the wallet saw on chain (`seenOnChain`, or a
 * stored pre-confirmed status for rows older than the flag) and that is not accepted is rejected
 * after `NOT_FOUND_FAILURE_THRESHOLD` misses; a found report with a real finality sets the flag.
 * Each sequence folds every outcome into the next step's entry, as the activity log does. One
 * compact row per step (see `columns`) keeps the observation file within the 500-line limit.
 */

import type { TransactionStatusReport } from "@bramble/starknet/rpc";
import type { ActivityEntry } from "@bramble/transactions/activity";
import { reconciledOutcome } from "../apps/extension/src/background/transactions/tx-observation";

const MISS: TransactionStatusReport = {
  finalizedOnL1: false,
  found: false,
  seen: false,
  status: "pending",
};
const found = (status: TransactionStatusReport["status"], seen: boolean) => ({
  finalizedOnL1: false,
  found: true,
  seen,
  status,
});

const entry = (
  status: ActivityEntry["status"],
  extra: Partial<ActivityEntry> = {},
): ActivityEntry => ({
  accountId: "SN_SEPOLIA:0x1",
  hash: "0xabc",
  kind: "transfer",
  networkId: "SN_SEPOLIA",
  status,
  submittedAt: 1_000,
  summary: "Send 1.5 STRK to 0x1…0x1",
  ...extra,
});

const SEQUENCES: readonly (readonly [string, ActivityEntry, readonly TransactionStatusReport[]])[] =
  [
    ["seen, then three misses", entry("pending"), [found("pending", true), MISS, MISS, MISS]],
    ["never seen", entry("pending"), [MISS, MISS, MISS, MISS]],
    ["found but not seen", entry("pending"), [found("pending", false), MISS, MISS, MISS]],
    ["preconfirmed with no flag", entry("preconfirmed"), [MISS, MISS, MISS]],
    ["seen pending flag", entry("pending", { seenOnChain: true }), [MISS, MISS, MISS]],
    ["accepted with misses", entry("accepted", { seenOnChain: true }), [MISS, MISS, MISS, MISS]],
    ["accepted with no flag", entry("accepted"), [MISS, MISS, MISS]],
    [
      "a seen report sets the flag",
      entry("pending", { notFoundCount: 2 }),
      [found("preconfirmed", true), MISS, MISS, MISS],
    ],
  ];

export const computeNotFoundVectors = () => ({
  cases: SEQUENCES.map(([name, start, reports]) => {
    let current = start;
    const steps = reports.map((report) => {
      const outcome = reconciledOutcome(current, report);
      const row = [
        current.status,
        current.seenOnChain ?? null,
        current.notFoundCount ?? null,
        report.found,
        report.seen,
        report.status,
        outcome.status,
        outcome.notFoundCount ?? null,
        outcome.seenOnChain ?? null,
        outcome.failureNotice ?? null,
      ];
      current = { ...current, ...outcome };
      return row;
    });
    return { name, steps };
  }),
  columns: [
    "status",
    "seenOnChain",
    "notFoundCount",
    "found",
    "seen",
    "reportStatus",
    "outcomeStatus",
    "outcomeNotFoundCount",
    "outcomeSeenOnChain",
    "outcomeFailureNotice",
  ],
});
