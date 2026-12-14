/**
 * The `reconcile` block: which rows `reconcileScope` reads a charged fee for, and what it stores,
 * over one or more passes. Each case seeds `rows` into a log; each pass runs `reconcileScope` at
 * `now` (`slow`: the slow pass, which adds the receipt backfill) against a node whose statuses
 * answer `status` for every hash and whose `getTransactionEvents` answers `reader` (`events` by
 * hash, `throws`, or `absent` for no reader). A pass records the hashes each read asked for
 * (`statusReads`, `eventReads`, `feeReads`) and the scope's rows after it, newest first.
 */
import type {
  ReceiptEvent,
  TransactionStatusInput,
  TransactionStatusReport,
} from "@bramble/starknet/rpc";
import { type ActivityEntry, memoryActivityLog } from "@bramble/transactions/activity";
import { L1_FINALITY_WINDOW_MS } from "../../apps/extension/src/background/transactions/tx-observation";
import {
  type ReconcileDeps,
  reconcileScope,
} from "../../apps/extension/src/background/transactions/tx-reconcile";
import {
  ACCOUNT,
  CHARGED,
  FORWARDER,
  gaslessRow,
  HASH,
  PREFERENCES,
  REAL_EVENTS,
  SCOPE,
  SUBMITTED_AT,
  transfer,
} from "./shared";

type Reader = Readonly<Record<string, readonly ReceiptEvent[]>> | "throws" | "absent";

type Pass = {
  readonly now: number;
  readonly reader: Reader;
  readonly slow: boolean;
  readonly status: TransactionStatusReport["status"];
  /** The receipt fee `getTransactionFees` reports for every hash asked, or none. */
  readonly receiptFee?: { readonly amount: string; readonly unit: "FRI" };
};

const NOW = SUBMITTED_AT + 60_000;
const FOUND: Reader = { [HASH]: REAL_EVENTS };
const UNPROVEN: Reader = { [HASH]: [transfer(ACCOUNT, FORWARDER, CHARGED)] };
const pass = (reader: Reader, fields: Partial<Pass> = {}): Pass => ({
  now: NOW,
  reader,
  slow: true,
  status: "accepted",
  ...fields,
});

const settled = gaslessRow({ finalizedOnL1: true, status: "accepted" });

// The slow pass hands every backfill row to the receipt-fee read, not only those `wantsFee`
// picks, so a gasless row backfilled for its charge also takes the receipt's fee, which the
// relayer paid (tx-reconcile's own comment on `wantsFee` says it must not).
const BACKFILL_FEE_BUG =
  "feeBackfill rows all go to receiptFees: a gasless row read for its charge also stores feePaid";

const CASES: readonly (readonly [string, readonly ActivityEntry[], readonly Pass[], string?])[] = [
  [
    "accepted with a proving receipt, then read no more",
    [gaslessRow()],
    [pass(FOUND), pass(FOUND)],
  ],
  [
    "a reader that throws is retried until a receipt is found",
    [gaslessRow()],
    [pass("throws"), pass(FOUND), pass(FOUND)],
  ],
  [
    "a missing receipt is retried until one is found",
    [gaslessRow()],
    [pass({}), pass(FOUND), pass(FOUND)],
  ],
  ["no reader leaves the signed cap", [gaslessRow()], [pass("absent")]],
  ["a receipt that proves no charge is read once", [gaslessRow()], [pass(UNPROVEN), pass(FOUND)]],
  ["still pending: not read", [gaslessRow()], [pass(FOUND, { status: "pending" })]],
  ["pre-confirmed: not read", [gaslessRow()], [pass(FOUND, { status: "preconfirmed" })]],
  ["reverted: not read", [gaslessRow()], [pass(FOUND, { status: "reverted" })]],
  ["accepted on the fast pass is read too", [gaslessRow()], [pass(FOUND, { slow: false })]],
  [
    "a settled row is left by the fast pass and backfilled by the slow one",
    [settled],
    [pass(FOUND, { slow: false }), pass(FOUND), pass(FOUND)],
  ],
  [
    "a settled row past the L1 window is not backfilled",
    [settled],
    [pass(FOUND, { now: SUBMITTED_AT + L1_FINALITY_WINDOW_MS })],
  ],
  ["a discovered row is not read", [gaslessRow({ origin: undefined })], [pass(FOUND)]],
  [
    "a row without a signed fee is not read for a charge",
    [gaslessRow({ summary: "Sent 5 USDC to 0x1234…5678", userFee: undefined })],
    [pass(FOUND)],
  ],
  [
    "a settled row backfilled while the node reports a receipt fee",
    [settled],
    [pass(FOUND, { receiptFee: { amount: "0x2386f26fc10000", unit: "FRI" } })],
    BACKFILL_FEE_BUG,
  ],
  [
    "an observed row accepted while the node reports a receipt fee",
    [gaslessRow()],
    [pass(FOUND, { receiptFee: { amount: "0x2386f26fc10000", unit: "FRI" } })],
  ],
];

const runCase = async (rows: readonly ActivityEntry[], passes: readonly Pass[]) => {
  const activity = memoryActivityLog();
  await activity.replaceScope?.(rows, SCOPE);
  const results = [];
  for (const current of passes) {
    const statusReads: string[][] = [];
    const eventReads: string[][] = [];
    const feeReads: string[][] = [];
    const report: TransactionStatusReport = {
      finalizedOnL1: false,
      found: true,
      seen: true,
      status: current.status,
    };
    const { reader } = current;
    const runtimeRpc = {
      async getTransactionFees({ hashes }: TransactionStatusInput) {
        feeReads.push([...hashes]);
        const paid = current.receiptFee;
        return paid === undefined ? {} : Object.fromEntries(hashes.map((hash) => [hash, paid]));
      },
      async getTransactionStatuses({ hashes }: TransactionStatusInput) {
        statusReads.push([...hashes]);
        return Object.fromEntries(hashes.map((hash) => [hash, report]));
      },
      ...(reader === "absent"
        ? {}
        : {
            async getTransactionEvents({ hashes }: TransactionStatusInput) {
              eventReads.push([...hashes]);
              if (reader === "throws") throw new Error("node unavailable");
              return reader;
            },
          }),
    } as unknown as ReconcileDeps["runtimeRpc"];
    const deps: ReconcileDeps = {
      activity,
      preferencesStore: { read: async () => PREFERENCES },
      runtimeRpc,
    };
    const after = await reconcileScope(deps, SCOPE, current.now, current.slow);
    results.push({
      after,
      eventReads,
      feeReads,
      now: current.now,
      reader: typeof reader === "string" ? reader : { events: reader },
      ...(current.receiptFee === undefined ? {} : { receiptFee: current.receiptFee }),
      slow: current.slow,
      status: current.status,
      statusReads,
    });
  }
  return results;
};

export const computeReconcile = async () => {
  const cases = [];
  for (const [name, rows, passes, bug] of CASES) {
    cases.push({
      ...(bug === undefined ? {} : { knownExtensionBug: bug }),
      name,
      passes: await runCase(rows, passes),
      rows,
    });
  }
  return cases;
};
