/**
 * The charged fee of a confirmed gasless transaction (issue 1140).
 *
 * A gasless row is recorded with the signed fee transfer, which is a cap: the
 * paymaster's forwarder returns what the real fee did not use, in the same
 * transaction (seen on mainnet: the account sends the forwarder the cap, the
 * forwarder pays its fee recipient and refunds the account the rest). Once the
 * row is seen accepted, reconciliation reads its receipt and records the
 * charge in `userFee.amount` and the summary together. Anything the receipt
 * does not prove keeps the signed amount; a failed or missing read is retried
 * on a later pass until a receipt is found.
 */
import { describe, expect, test } from "bun:test";
import type { WalletPreferences } from "@bramble/settings/preferences";
import type { ReceiptEvent, TransactionStatusReport } from "@bramble/starknet/rpc";
import { type ActivityEntry, memoryActivityLog } from "@bramble/transactions/activity";
import { chargedGaslessFee } from "@bramble/transactions/gasless-charged-fee";
import { GASLESS_FORWARDER_ADDRESS } from "@bramble/transactions/gasless-config";
import { mergeActivity, TRANSFER_EVENT_KEY } from "@bramble/transactions/tx-history";
import {
  canonicalFelt,
  STRK_TOKEN_ADDRESS as STRK_PADDED,
  USDC_TOKEN_ADDRESS as USDC_PADDED,
} from "@bramble/wallet-model/networks";
import { chargedGaslessSummary } from "../../../apps/extension/src/background/transactions/gasless-charged-activity";
import { gaslessFeeSummary } from "../../../apps/extension/src/background/transactions/gasless-review";
import {
  type ReconcileDeps,
  reconcileScope,
} from "../../../apps/extension/src/background/transactions/tx-reconcile";

// Stored rows hold canonical felts.
const STRK_TOKEN_ADDRESS = canonicalFelt(STRK_PADDED) ?? "";
const USDC_TOKEN_ADDRESS = canonicalFelt(USDC_PADDED) ?? "";
const ADDRESS = "0x378e44e9a7649527e45f92ae889da0d08005f5d2796ea7c74312076e8beb070";
const ACCOUNT = `SN_MAIN:${ADDRESS}`;
const SCOPE = { accountId: ACCOUNT, networkId: "SN_MAIN" } as const;
const FORWARDER = GASLESS_FORWARDER_ADDRESS.SN_MAIN ?? "";
const FEE_RECIPIENT = "0x56be89cb8e575d0e7778b3c3192708aa2969c6f22ee8a40f7f5b0dee33ad589";
const CAP = 2_740_000_000_000_000_000n;
const CHARGED = 1_680_000_000_000_000_000n;
const NOW = 1_700_000_100_000;
const BASE = "Sent 5 USDC to 0x1234…5678";
const SIGNED = { amount: CAP.toString(), decimals: 18, token: "STRK" } as const;

const transfer = (
  from: string,
  to: string,
  amount: bigint,
  token: string = STRK_TOKEN_ADDRESS,
): ReceiptEvent => ({
  data: [`0x${amount.toString(16)}`, "0x0"],
  fromAddress: token,
  keys: [TRANSFER_EVENT_KEY, from, to],
});

// The mainnet shape: cap in, fee on to the recipient, the rest back.
const REAL_EVENTS: readonly ReceiptEvent[] = [
  transfer(ADDRESS, FORWARDER, CAP),
  transfer(FORWARDER, FEE_RECIPIENT, CHARGED),
  transfer(FORWARDER, ADDRESS, CAP - CHARGED),
];

const charged = (events: readonly ReceiptEvent[], cap: bigint = CAP): bigint | null =>
  chargedGaslessFee({
    account: ADDRESS,
    cap,
    events,
    forwarder: FORWARDER,
    gasToken: STRK_TOKEN_ADDRESS,
  });

describe("chargedGaslessFee", () => {
  test("is the cap less the forwarder's refund", () => {
    expect(charged(REAL_EVENTS)).toBe(CHARGED);
  });

  test("is the cap when nothing comes back", () => {
    expect(charged([transfer(ADDRESS, FORWARDER, CAP)])).toBe(CAP);
  });

  test("ignores transfers of another token, sender or recipient", () => {
    const decoys = [
      transfer(ADDRESS, FORWARDER, CAP),
      transfer(FORWARDER, ADDRESS, CAP - CHARGED, USDC_TOKEN_ADDRESS),
      transfer("0x999", FORWARDER, CAP),
      transfer(FORWARDER, "0x999", CAP - CHARGED),
      { ...transfer(FORWARDER, ADDRESS, CAP - CHARGED), keys: ["0x1", FORWARDER, ADDRESS] },
    ];
    expect(charged(decoys)).toBe(CAP);
    expect(charged([transfer(ADDRESS, FORWARDER, CAP, USDC_TOKEN_ADDRESS)])).toBeNull();
    expect(charged([transfer(ADDRESS, "0x999", CAP)])).toBeNull();
  });

  test("refuses when the account sent the forwarder more or less than the cap", () => {
    expect(charged([...REAL_EVENTS, transfer(ADDRESS, FORWARDER, 1n)])).toBeNull();
    expect(charged(REAL_EVENTS, CAP - 1n)).toBeNull();
    expect(charged([transfer(ADDRESS, FORWARDER, CHARGED)])).toBeNull();
  });

  test("refuses a refund that leaves nothing charged", () => {
    expect(
      charged([transfer(ADDRESS, FORWARDER, CAP), transfer(FORWARDER, ADDRESS, CAP)]),
    ).toBeNull();
    expect(charged([])).toBeNull();
  });
});

describe("chargedGaslessSummary", () => {
  const signed = gaslessFeeSummary(BASE, SIGNED);

  test("swaps the fee and keeps the rest, the same way every time", () => {
    const first = chargedGaslessSummary(signed, SIGNED, CHARGED);
    expect(signed).toBe(`${BASE} (network fee 2.74 STRK)`);
    expect(first).toBe(`${BASE} (network fee 1.68 STRK)`);
    expect(first).toBe(gaslessFeeSummary(BASE, { ...SIGNED, amount: CHARGED.toString() }));
    expect(chargedGaslessSummary(signed, SIGNED, CHARGED)).toBe(first);
  });

  test("never rewrites a summary it did not write for that fee", () => {
    expect(chargedGaslessSummary(BASE, SIGNED, CHARGED)).toBeNull();
    expect(chargedGaslessSummary(signed, { ...SIGNED, decimals: 6 }, CHARGED)).toBeNull();
    const clamped = gaslessFeeSummary("x".repeat(220), SIGNED);
    expect(chargedGaslessSummary(clamped, SIGNED, CHARGED)).toBeNull();
  });
});

const preferences: WalletPreferences = {
  activeNetworkId: "SN_MAIN",
  addressBook: [],
  schemaVersion: 1,
  tokens: [],
};

const gaslessRow = (overrides: Partial<ActivityEntry> = {}): ActivityEntry => ({
  accountId: ACCOUNT,
  amount: "5",
  counterparty: "0x1234",
  direction: "out",
  hash: "0xabc",
  kind: "transfer",
  networkId: "SN_MAIN",
  origin: "wallet",
  status: "pending",
  submittedAt: NOW - 60_000,
  summary: gaslessFeeSummary(BASE, SIGNED),
  token: "USDC",
  tokenAddress: USDC_TOKEN_ADDRESS,
  userFee: { amount: CAP.toString(), token: "STRK", tokenAddress: STRK_TOKEN_ADDRESS },
  ...overrides,
});

// A plain send's row: no `userFee` key at all.
const plainRow = (): ActivityEntry => {
  const { userFee: _signed, ...row } = gaslessRow({ summary: BASE });
  return row;
};

type EventsAnswer = Readonly<Record<string, readonly ReceiptEvent[]>> | "throws" | "absent";

const harness = async (seed: ActivityEntry, first: EventsAnswer) => {
  let answer = first;
  const activity = memoryActivityLog();
  await activity.replaceScope?.([seed], SCOPE);
  const reads: string[][] = [];
  const feeReads: string[][] = [];
  const report: TransactionStatusReport = {
    finalizedOnL1: false,
    found: true,
    seen: true,
    status: "accepted",
  };
  const runtimeRpc = {
    async getTransactionStatuses({ hashes }: { readonly hashes: readonly string[] }) {
      return Object.fromEntries(hashes.map((hash) => [hash, report]));
    },
    async getTransactionFees({ hashes }: { readonly hashes: readonly string[] }) {
      feeReads.push([...hashes]);
      return {};
    },
    ...(first === "absent"
      ? {}
      : {
          async getTransactionEvents({ hashes }: { readonly hashes: readonly string[] }) {
            reads.push([...hashes]);
            if (answer === "throws") throw new Error("node unavailable");
            return answer;
          },
        }),
  } as unknown as ReconcileDeps["runtimeRpc"];
  const deps: ReconcileDeps = {
    activity,
    preferencesStore: { read: async () => preferences },
    runtimeRpc,
  };
  const answerWith = (next: EventsAnswer) => {
    answer = next;
  };
  return { activity, answerWith, deps, feeReads, reads };
};

describe("reconciliation", () => {
  test("records the charged fee in the amount and summary once the row is accepted", async () => {
    const { activity, deps, feeReads, reads } = await harness(gaslessRow(), {
      "0xabc": REAL_EVENTS,
    });
    await reconcileScope(deps, SCOPE, NOW, true);
    const rows = await activity.list();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("accepted");
    expect(rows[0]?.userFee).toEqual({
      amount: CHARGED.toString(),
      token: "STRK",
      tokenAddress: STRK_TOKEN_ADDRESS,
    });
    expect(rows[0]?.summary).toBe(`${BASE} (network fee 1.68 STRK)`);
    expect(rows[0]?.feePaid).toBeUndefined();
    expect(reads).toEqual([["0xabc"]]);
    expect(feeReads).toEqual([]);

    // Already accepted: the receipt is not read again and nothing changes.
    await reconcileScope(deps, SCOPE, NOW, true);
    expect(reads).toEqual([["0xabc"]]);
    expect(await activity.list()).toEqual(rows);
  });

  test("keeps the signed cap when the receipt is missing, unreadable or unproven", async () => {
    for (const answer of [
      {},
      "throws",
      "absent",
      { "0xabc": [transfer(ADDRESS, FORWARDER, CHARGED)] },
    ] as const) {
      const { activity, deps } = await harness(gaslessRow(), answer);
      await reconcileScope(deps, SCOPE, NOW, true);
      const row = (await activity.list())[0];
      expect(row?.status).toBe("accepted");
      expect(row?.userFee?.amount).toBe(CAP.toString());
      expect(row?.summary).toBe(gaslessFeeSummary(BASE, SIGNED));
    }
  });

  test("reads again after a failed or missing read, and stops once a receipt is found", async () => {
    for (const miss of [{}, "throws"] as const) {
      const { activity, answerWith, deps, reads } = await harness(gaslessRow(), miss);
      await reconcileScope(deps, SCOPE, NOW, true);
      expect((await activity.list())[0]?.chargedFeeRead).toBeUndefined();

      answerWith({ "0xabc": REAL_EVENTS });
      await reconcileScope(deps, SCOPE, NOW, true);
      const row = (await activity.list())[0];
      expect(row?.userFee?.amount).toBe(CHARGED.toString());
      expect(row?.summary).toBe(`${BASE} (network fee 1.68 STRK)`);
      expect(row?.chargedFeeRead).toBe(true);

      await reconcileScope(deps, SCOPE, NOW, true);
      expect(reads).toEqual([["0xabc"], ["0xabc"]]);
    }
  });

  test("a receipt that proves no charge is read once and keeps the signed cap", async () => {
    const { activity, deps, reads } = await harness(gaslessRow(), {
      "0xabc": [transfer(ADDRESS, FORWARDER, CHARGED)],
    });
    await reconcileScope(deps, SCOPE, NOW, true);
    await reconcileScope(deps, SCOPE, NOW, true);
    const row = (await activity.list())[0];
    expect(row?.userFee?.amount).toBe(CAP.toString());
    expect(row?.chargedFeeRead).toBe(true);
    expect(reads).toEqual([["0xabc"]]);
  });

  test("backfills the charge of a row no longer under observation", async () => {
    const settled = gaslessRow({ finalizedOnL1: true, status: "accepted" });
    const { activity, deps, reads } = await harness(settled, { "0xabc": REAL_EVENTS });
    // The fast pass leaves a settled row alone; the slow pass backfills it.
    await reconcileScope(deps, SCOPE, NOW, false);
    expect(reads).toEqual([]);
    await reconcileScope(deps, SCOPE, NOW, true);
    const row = (await activity.list())[0];
    expect(row?.userFee?.amount).toBe(CHARGED.toString());
    expect(row?.chargedFeeRead).toBe(true);
    expect(row?.finalizedOnL1).toBe(true);
    await reconcileScope(deps, SCOPE, NOW, true);
    expect(reads).toEqual([["0xabc"]]);
  });

  test("reads nothing for a row without a signed fee or one it did not submit", async () => {
    const { origin: _wallet, ...unknownOrigin } = gaslessRow();
    for (const seed of [plainRow(), unknownOrigin]) {
      const { activity, deps, reads } = await harness(seed, { "0xabc": REAL_EVENTS });
      await reconcileScope(deps, SCOPE, NOW, true);
      expect(reads).toEqual([]);
      expect((await activity.list())[0]?.summary).toBe(seed.summary);
    }
  });

  test("a chain-discovered leg of the same transaction still adds no row", async () => {
    const { activity, deps } = await harness(gaslessRow(), { "0xabc": REAL_EVENTS });
    await reconcileScope(deps, SCOPE, NOW, true);
    const local = await activity.list();
    const leg: ActivityEntry = {
      accountId: ACCOUNT,
      amount: "1.06",
      counterparty: FORWARDER,
      direction: "in",
      hash: "0x0abc",
      kind: "transfer",
      networkId: "SN_MAIN",
      status: "accepted",
      submittedAt: NOW,
      summary: "Received 1.06 STRK from 0x1270…584f",
      token: "STRK",
      tokenAddress: STRK_TOKEN_ADDRESS,
    };
    expect(mergeActivity(local, [leg])).toEqual(local);
  });
});

describe("the activity store", () => {
  const apply = async (amount: string, seed: ActivityEntry = gaslessRow()) => {
    const activity = memoryActivityLog();
    await activity.replaceScope?.([seed], SCOPE);
    await activity.updateStatuses(
      {
        "0xabc": {
          chargedFee: { amount, summary: "Sent (network fee 0.1 STRK)" },
          status: "accepted",
        },
      },
      SCOPE,
    );
    return (await activity.list())[0];
  };

  test("never raises the signed amount or takes a malformed one", async () => {
    for (const amount of [(CAP + 1n).toString(), "0", "-1", "1.5", ""]) {
      const row = await apply(amount);
      expect(row?.status).toBe("accepted");
      expect(row?.userFee?.amount).toBe(CAP.toString());
      expect(row?.summary).toBe(gaslessFeeSummary(BASE, SIGNED));
    }
  });

  test("never gives a fee to a row that had none", async () => {
    const row = await apply("1", plainRow());
    expect(row?.userFee).toBeUndefined();
    expect(row?.summary).toBe(BASE);
  });
});
