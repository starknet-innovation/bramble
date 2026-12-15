/**
 * Inputs every gasless-charged block shares: the activity fixture's made-up account and hash, the
 * tracked mainnet STRK and USDC (canonical, as stored rows hold them), the pinned mainnet
 * forwarder, a `Transfer` event builder, and a wallet-recorded gasless row.
 */
import type { ReceiptEvent } from "@bramble/starknet/rpc";
import type { ActivityEntry } from "@bramble/transactions/activity";
import { gaslessRoute } from "@bramble/transactions/gasless-config";
import { TRANSFER_EVENT_KEY } from "@bramble/transactions/tx-history";
import {
  canonicalFelt,
  STRK_TOKEN_ADDRESS,
  UINT128_LIMIT,
  USDC_TOKEN_ADDRESS,
} from "@bramble/wallet-model/networks";
import { gaslessFeeSummary } from "../../apps/extension/src/background/transactions/gasless-review";
import { type Overrides, SCOPE, stored } from "../mobile-parity-activity/shared";

export { HASH, PREFERENCES, SCOPE, SUBMITTED_AT } from "../mobile-parity-activity/shared";
export { TRANSFER_EVENT_KEY };

/** The scope's account address (`SCOPE.accountId` without its network prefix). */
export const ACCOUNT = SCOPE.accountId.slice(SCOPE.networkId.length + 1);

/** Tracked mainnet tokens, canonical. */
export const STRK = canonicalFelt(STRK_TOKEN_ADDRESS) ?? "";
export const USDC = canonicalFelt(USDC_TOKEN_ADDRESS) ?? "";

/** The pinned mainnet forwarder, `gaslessRoute("SN_MAIN").forwarder`. */
export const FORWARDER = gaslessRoute("SN_MAIN")?.forwarder ?? "";

/** A made-up fee recipient the forwarder pays, and a made-up stranger. */
export const FEE_RECIPIENT = "0x56be89cb8e575d0e7778b3c3192708aa2969c6f22ee8a40f7f5b0dee33ad589";
export const STRANGER = "0x7a3c1e5f9b2d4a6c8e0f1a3b5c7d9e1f2a4b6c8d0e2f4a6b8c0d2e4f6a8b0c1";

/** The signed cap (2.74 STRK) and the charge the mainnet shape leaves (1.68 STRK). */
export const CAP = 2_740_000_000_000_000_000n;
export const CHARGED = 1_680_000_000_000_000_000n;

/** The text a gasless send's summary starts with. */
export const BASE = "Sent 5 USDC to 0x1234…5678";

/** The signed fee, as `gaslessFeeSummary` is given it. */
export const SIGNED = { amount: CAP.toString(), decimals: 18, token: "STRK" } as const;

const hex = (value: bigint): string => `0x${value.toString(16)}`;

/** A Cairo 1 `Transfer` of `amount` (low, high limbs) emitted by `token`. */
export const transfer = (
  from: string,
  to: string,
  amount: bigint,
  token: string = STRK,
): ReceiptEvent => ({
  data: [hex(amount % UINT128_LIMIT), hex(amount / UINT128_LIMIT)],
  fromAddress: token,
  keys: [TRANSFER_EVENT_KEY, from, to],
});

/** The mainnet shape: the cap in, the fee on to its recipient, the rest back. */
export const REAL_EVENTS: readonly ReceiptEvent[] = [
  transfer(ACCOUNT, FORWARDER, CAP),
  transfer(FORWARDER, FEE_RECIPIENT, CHARGED),
  transfer(FORWARDER, ACCOUNT, CAP - CHARGED),
];

/** A gasless send this wallet recorded: the signed STRK cap and the summary written for it. */
export const gaslessRow = (overrides: Overrides<ActivityEntry> = {}): ActivityEntry =>
  stored({
    amount: "5",
    summary: gaslessFeeSummary(BASE, SIGNED),
    token: "USDC",
    tokenAddress: USDC,
    userFee: { amount: CAP.toString(), token: "STRK", tokenAddress: STRK },
    ...overrides,
  });

/** A bigint result as the fixture spells it: decimal text, or null. */
export const decimal = (value: bigint | null): string | null =>
  value === null ? null : value.toString();

/** A stub `getTransactionEvents` answer: receipt events by hash, a rejection, or no reader. */
export type Reader = Readonly<Record<string, readonly ReceiptEvent[]>> | "throws" | "absent";

/** `reader` as the fixture spells it. */
export const readerJson = (reader: Reader) =>
  typeof reader === "string" ? reader : { events: reader };

/** A `getTransactionEvents` stub answering `reader` and logging each call's hashes into `reads`. */
export const eventsReader = (reader: Reader, reads: string[][]) =>
  reader === "absent"
    ? undefined
    : async ({ hashes }: { readonly hashes: readonly string[] }) => {
        reads.push([...hashes]);
        if (reader === "throws") throw new Error("node unavailable");
        return reader;
      };
