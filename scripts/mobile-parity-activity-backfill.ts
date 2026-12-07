/**
 * The slow pass's receipt-fee backfill (wallet-core audit A13), from the extension's own code, for
 * the mobile core's port (`ActivityLog::fee_backfill`). Each case stores `rows` in one scope and
 * runs `reconcileScope` with the slow tier at `nowMs` against a node whose status read answers
 * nothing (so no due row settles or reads a fee) and whose receipt read answers every hash with a
 * fee. It records:
 *
 * - `statusRead`: the hashes due a status read (`isObserved`), which the backfill skips;
 * - `backfill`: the hashes whose receipt fee was read, in order: the backfill alone;
 * - `after`: each row's status and fee once the pass stored its outcomes.
 *
 * Cases cover each condition of `feeBackfill` (this wallet's row, not sponsor-paid, no `userFee`,
 * no fee yet, an outcome with a receipt, younger than `L1_FINALITY_WINDOW_MS`, not due) and its
 * limit, `TRANSACTION_STATUS_CONCURRENCY`. `bun run mobile:parity` writes it; `bun run check`
 * fails on drift. Every row is made up.
 */
import type { WalletPreferences } from "@bramble/settings/preferences";
import type { TransactionStatusInput } from "@bramble/starknet/rpc";
import { type ActivityEntry, memoryActivityLog } from "@bramble/transactions/activity";
import {
  type ReconcileDeps,
  reconcileScope,
} from "../apps/extension/src/background/transactions/tx-reconcile";
import { SCOPE, SUBMITTED_AT, stored } from "./mobile-parity-activity/shared";

/** Repository-relative path of the committed fixture the Rust tests read. */
export const ACTIVITY_BACKFILL_PARITY_FIXTURE_PATH =
  "mobile/core/tests/fixtures/extension-activity-backfill.jsonl";

const DAY = 24 * 60 * 60 * 1_000;
const WEEK = 7 * DAY;
const FEE = { amount: "0x64", unit: "FRI" } as const;

const hash = (n: number): string => `0x${(0xb000 + n).toString(16)}`;

/** A row of this wallet's, settled `status`, `age` before `NOW`. */
const row = (n: number, overrides: Parameters<typeof stored>[0] = {}, age = DAY): ActivityEntry =>
  stored({ hash: hash(n), status: "reverted", submittedAt: NOW - age, ...overrides });

const NOW = SUBMITTED_AT + 30 * DAY;

type Case = readonly [name: string, rows: readonly ActivityEntry[]];

const CASES: readonly Case[] = [
  ["a reverted send", [row(1)]],
  ["an accepted send final on L1", [row(1, { finalizedOnL1: true, status: "accepted" })]],
  ["an accepted send awaiting L1 is due instead", [row(1, { status: "accepted" })]],
  ["an accepted send past the window", [row(1, { status: "accepted" }, WEEK + 1)]],
  ["a reverted send just inside the window", [row(1, {}, WEEK - 1)]],
  ["a reverted send at the window", [row(1, {}, WEEK)]],
  ["a deployment", [row(1, { kind: "deploy", summary: "Deploy account contract" })]],
  ["a discovered row", [row(1, { origin: undefined })]],
  ["a sponsored row", [row(1, { feePayer: "sponsor" })]],
  ["a gasless row", [row(1, { userFee: { amount: "1", token: "USDC", tokenAddress: "0x53c9" } })]],
  ["a recorded fee", [row(1, { feePaid: FEE })]],
  ["a pending send is due instead", [row(1, { status: "pending" }, 1_000)]],
  ["a stale pending send", [row(1, { status: "pending" })]],
  ["a rejected send", [row(1, { status: "rejected" })]],
  ["a send submitted in the future", [row(1, {}, -DAY)]],
  [
    "more candidates than the limit",
    Array.from({ length: 11 }, (_, n) => row(n + 1, {}, DAY + n * 1_000)),
  ],
  [
    "due rows do not count toward the limit",
    [
      ...Array.from({ length: 3 }, (_, n) => row(n + 1, { status: "accepted" })),
      ...Array.from({ length: 9 }, (_, n) => row(n + 4)),
    ],
  ],
];

const preferences: WalletPreferences = {
  activeNetworkId: "SN_MAIN",
  addressBook: [],
  schemaVersion: 1,
  tokens: [],
};

const runCase = async (rows: readonly ActivityEntry[]) => {
  const activity = memoryActivityLog();
  await activity.replaceScope?.(rows, SCOPE);
  let statusRead: readonly string[] = [];
  let backfill: readonly string[] = [];
  const runtimeRpc = {
    async getTransactionFees({ hashes }: TransactionStatusInput) {
      backfill = [...backfill, ...hashes];
      return Object.fromEntries(hashes.map((h) => [h, FEE]));
    },
    async getTransactionStatuses({ hashes }: { readonly hashes: readonly string[] }) {
      statusRead = [...statusRead, ...hashes];
      return {};
    },
  } as unknown as ReconcileDeps["runtimeRpc"];
  const after = await reconcileScope(
    { activity, preferencesStore: { read: async () => preferences }, runtimeRpc },
    SCOPE,
    NOW,
    true,
  );
  return {
    after: after.map((entry) => ({
      feePaid: entry.feePaid ?? null,
      hash: entry.hash,
      status: entry.status,
    })),
    backfill,
    statusRead,
  };
};

const computeRows = async (): Promise<readonly object[]> => {
  const out: object[] = [];
  for (const [name, rows] of CASES) {
    out.push({ block: "backfill", name, nowMs: NOW, rows, ...(await runCase(rows)) });
  }
  return out;
};

/** The fixture text, one JSON object per line. */
export const renderActivityBackfillParity = async (): Promise<string> =>
  (await computeRows()).map((line) => `${JSON.stringify(line)}\n`).join("");
