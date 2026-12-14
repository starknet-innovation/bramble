/**
 * The row blocks, over the background's `gasless-charged-activity.ts` and the activity store:
 *
 * - `wants`: `wantsChargedFee(row, status)`, one case per condition;
 * - `summary`: `chargedGaslessSummary(summary, signed, charged)`, the rewritten summary or null;
 * - `read`: `chargedGaslessFees` with a stub `getTransactionEvents` (`reader`: `events` answers
 *   by hash, `throws` rejects, `absent` has no reader); `reads` lists each call's hashes and
 *   `outcomes` what it returns, keyed by hash;
 * - `merge`: `updateStatuses({ [hash]: outcome })` on a log holding `row`, and the row after it.
 */
import type { ReceiptEvent } from "@bramble/starknet/rpc";
import {
  type ActivityEntry,
  type ActivityOutcome,
  memoryActivityLog,
} from "@bramble/transactions/activity";
import {
  chargedGaslessFees,
  chargedGaslessSummary,
  wantsChargedFee,
} from "../../apps/extension/src/background/transactions/gasless-charged-activity";
import { gaslessFeeSummary } from "../../apps/extension/src/background/transactions/gasless-review";
import {
  ACCOUNT,
  BASE,
  CAP,
  CHARGED,
  FORWARDER,
  gaslessRow,
  HASH,
  REAL_EVENTS,
  SCOPE,
  SIGNED,
  STRANGER,
  STRK,
  transfer,
  USDC,
} from "./shared";

const SIGNED_SUMMARY = gaslessFeeSummary(BASE, SIGNED);
const CHARGED_SUMMARY = gaslessFeeSummary(BASE, { ...SIGNED, amount: CHARGED.toString() });

/** A plain send's row: no `userFee` key at all. */
const plainRow = (): ActivityEntry => gaslessRow({ summary: BASE, userFee: undefined });

const STATUSES: readonly ActivityOutcome["status"][] = [
  "accepted",
  "preconfirmed",
  "pending",
  "rejected",
  "reverted",
];

const WANTS_CASES: readonly (readonly [string, ActivityEntry])[] = [
  ["a wallet gasless row", gaslessRow()],
  ["a discovered row", gaslessRow({ origin: undefined })],
  ["a row without a signed fee", plainRow()],
  ["a row already read", gaslessRow({ chargedFeeRead: true })],
  ["a row already accepted and L1-final", gaslessRow({ finalizedOnL1: true, status: "accepted" })],
];

export const computeWants = () =>
  WANTS_CASES.flatMap(([name, row]) =>
    STATUSES.map((status) => ({ name, row, status, wants: wantsChargedFee(row, status) })),
  );

type Signed = Parameters<typeof chargedGaslessSummary>[1];

const SUMMARY_CASES: readonly (readonly [string, string, Signed, bigint])[] = [
  ["the summary written for the signed fee", SIGNED_SUMMARY, SIGNED, CHARGED],
  ["a charge equal to the cap", SIGNED_SUMMARY, SIGNED, CAP],
  ["a charge of one base unit", SIGNED_SUMMARY, SIGNED, 1n],
  ["a summary without the fee", BASE, SIGNED, CHARGED],
  ["a summary written with other decimals", SIGNED_SUMMARY, { ...SIGNED, decimals: 6 }, CHARGED],
  ["a summary written for another token", SIGNED_SUMMARY, { ...SIGNED, token: "ETH" }, CHARGED],
  ["a summary written for another amount", SIGNED_SUMMARY, { ...SIGNED, amount: "1" }, CHARGED],
  ["a clamped summary", gaslessFeeSummary("x".repeat(220), SIGNED), SIGNED, CHARGED],
  [
    "a summary that fits but whose rewrite is clamped",
    gaslessFeeSummary("x".repeat(170), { ...SIGNED, amount: "2000000000000000000" }),
    { ...SIGNED, amount: "2000000000000000000" },
    1_234_567_891_234_567_891n,
  ],
  [
    "a base that itself ends with the fee",
    gaslessFeeSummary(SIGNED_SUMMARY, SIGNED),
    SIGNED,
    CHARGED,
  ],
  [
    "a USDC fee",
    gaslessFeeSummary(BASE, { amount: "2500000", decimals: 6, token: "USDC" }),
    { amount: "2500000", decimals: 6, token: "USDC" },
    1_250_000n,
  ],
];

export const computeSummaries = () =>
  SUMMARY_CASES.map(([name, summary, signed, charged]) => ({
    charged: charged.toString(),
    name,
    rewritten: chargedGaslessSummary(summary, signed, charged),
    signed,
    summary,
  }));

type Reader = Readonly<Record<string, readonly ReceiptEvent[]>> | "throws" | "absent";

const OTHER_HASH = "0x6d3c0de1f2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4";

const READ_CASES: readonly (readonly [string, readonly ActivityEntry[], Reader])[] = [
  ["a receipt that proves the charge", [gaslessRow()], { [HASH]: REAL_EVENTS }],
  [
    "a receipt that proves no charge is still read",
    [gaslessRow()],
    { [HASH]: [transfer(ACCOUNT, FORWARDER, CHARGED)] },
  ],
  ["a receipt with no events", [gaslessRow()], { [HASH]: [] }],
  ["a missing receipt", [gaslessRow()], {}],
  ["a reader that throws", [gaslessRow()], "throws"],
  ["no reader", [gaslessRow()], "absent"],
  ["no candidates", [], { [HASH]: REAL_EVENTS }],
  [
    "a receipt keyed by another spelling of the hash",
    [gaslessRow()],
    { [`0x00${HASH.slice(2)}`]: REAL_EVENTS },
  ],
  [
    "a fee token the network does not know",
    [gaslessRow({ userFee: { amount: CAP.toString(), token: "XYZ", tokenAddress: STRANGER } })],
    { [HASH]: [transfer(ACCOUNT, FORWARDER, CAP, STRANGER)] },
  ],
  [
    "a network without a forwarder",
    [
      gaslessRow({
        accountId: SCOPE.accountId.replace("SN_MAIN", "SN_SEPOLIA"),
        networkId: "SN_SEPOLIA",
      }),
    ],
    { [HASH]: REAL_EVENTS },
  ],
  [
    "a summary not written for the signed fee",
    [gaslessRow({ summary: BASE })],
    { [HASH]: REAL_EVENTS },
  ],
  [
    "a USDC fee",
    [
      gaslessRow({
        summary: gaslessFeeSummary(BASE, { amount: "2500000", decimals: 6, token: "USDC" }),
        userFee: { amount: "2500000", token: "USDC", tokenAddress: USDC },
      }),
    ],
    {
      [HASH]: [
        transfer(ACCOUNT, FORWARDER, 2_500_000n, USDC),
        transfer(FORWARDER, ACCOUNT, 1_250_000n, USDC),
      ],
    },
  ],
  [
    "two rows, one receipt found",
    [gaslessRow(), gaslessRow({ hash: OTHER_HASH })],
    { [HASH]: REAL_EVENTS },
  ],
];

const readCharged = async (candidates: readonly ActivityEntry[], reader: Reader) => {
  const reads: string[][] = [];
  const read =
    reader === "absent"
      ? undefined
      : async ({ hashes }: { readonly hashes: readonly string[] }) => {
          reads.push([...hashes]);
          if (reader === "throws") throw new Error("node unavailable");
          return reader;
        };
  const outcomes = await chargedGaslessFees(read, ["https://parity.invalid/rpc"], candidates);
  return { outcomes, reads };
};

export const computeReads = async () => {
  const cases = [];
  for (const [name, rows, reader] of READ_CASES) {
    cases.push({
      name,
      reader: typeof reader === "string" ? reader : { events: reader },
      rows,
      ...(await readCharged(rows, reader)),
    });
  }
  return cases;
};

const accepted = (chargedFee: ActivityOutcome["chargedFee"], read = true): ActivityOutcome => ({
  ...(chargedFee === undefined ? {} : { chargedFee }),
  ...(read ? { chargedFeeRead: true as const } : {}),
  status: "accepted",
});
const fee = (amount: string, summary = CHARGED_SUMMARY) => ({ amount, summary });

const MERGE_CASES: readonly (readonly [string, ActivityEntry, ActivityOutcome])[] = [
  ["a proven charge", gaslessRow(), accepted(fee(CHARGED.toString()))],
  ["a charge equal to the cap", gaslessRow(), accepted(fee(CAP.toString(), SIGNED_SUMMARY))],
  ["a charge above the cap is refused", gaslessRow(), accepted(fee((CAP + 1n).toString()))],
  ["a zero charge is refused", gaslessRow(), accepted(fee("0"))],
  ["a negative charge is refused", gaslessRow(), accepted(fee("-1"))],
  ["a fractional charge is refused", gaslessRow(), accepted(fee("1.5"))],
  ["a leading zero is refused", gaslessRow(), accepted(fee("01"))],
  ["a hex charge is refused", gaslessRow(), accepted(fee("0x1"))],
  ["an empty charge is refused", gaslessRow(), accepted(fee(""))],
  ["a row without a signed fee takes none", plainRow(), accepted(fee("1"))],
  ["a long charged summary is clamped", gaslessRow(), accepted(fee("1", "y".repeat(250)))],
  [
    "an empty charged summary is dropped, the status kept",
    gaslessRow(),
    accepted(fee(CHARGED.toString(), "")),
  ],
  ["read, no charge", gaslessRow(), accepted(undefined)],
  ["a charge without the read mark", gaslessRow(), accepted(fee(CHARGED.toString()), false)],
  [
    "read stays read",
    gaslessRow({ chargedFeeRead: true, status: "accepted" }),
    accepted(undefined, false),
  ],
  [
    "a charge still lands on a row already read",
    gaslessRow({ chargedFeeRead: true, status: "accepted" }),
    accepted(fee(CHARGED.toString()), false),
  ],
  [
    "a lower charge lands on a row already charged",
    gaslessRow({
      chargedFeeRead: true,
      status: "accepted",
      summary: CHARGED_SUMMARY,
      userFee: { amount: CHARGED.toString(), token: "STRK", tokenAddress: STRK },
    }),
    accepted(fee("1")),
  ],
  [
    "a pending outcome still carries the charge",
    gaslessRow(),
    { chargedFee: fee(CHARGED.toString()), status: "pending" },
  ],
  [
    "an outcome that would not revalidate drops the charge with it",
    gaslessRow(),
    { ...accepted(fee(CHARGED.toString())), notFoundCount: -1 },
  ],
];

const merged = async (row: ActivityEntry, outcome: ActivityOutcome): Promise<unknown> => {
  const activity = memoryActivityLog();
  await activity.replaceScope?.([row], SCOPE);
  const [after] = await activity.updateStatuses({ [row.hash]: outcome }, SCOPE);
  return after ?? null;
};

export const computeMerges = async () => {
  const cases = [];
  for (const [name, row, outcome] of MERGE_CASES) {
    cases.push({ after: await merged(row, outcome), name, outcome, row });
  }
  return cases;
};
