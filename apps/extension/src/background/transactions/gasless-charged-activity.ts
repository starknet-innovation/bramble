/**
 * Records what a confirmed gasless transaction actually charged (issue 1140).
 *
 * A gasless row is recorded with the fee transfer the user signed, which is a
 * cap: the paymaster's forwarder sends back what the real fee did not use.
 * Once reconciliation sees such a row accepted, this module reads its receipt
 * and turns a proven charge into an outcome that replaces the row's
 * `userFee.amount` and the fee in its summary, together.
 *
 * Fails closed: a missing reader, a failed or absent receipt, an unproven
 * charge (`chargedGaslessFee`), an unknown fee token, or a summary that is not
 * exactly the one `gaslessFeeSummary` wrote for the signed fee all leave the
 * row as recorded. A row is read until a receipt is found (`chargedFeeRead`),
 * so a failed or missing read is retried on a later pass.
 */
import { knownTokensForNetwork } from "@bramble/portfolio/token-registry";
import type { ActivityEntry, ActivityOutcome } from "@bramble/transactions/activity";
import { chargedGaslessFee } from "@bramble/transactions/gasless-charged-fee";
import { gaslessRoute } from "@bramble/transactions/gasless-config";
import { canonicalFelt, sameFelt } from "@bramble/wallet-model/networks";
import type { RuntimeRpc } from "../runtime/runtime-rpc";
import { gaslessFeeSummary } from "./gasless-review";

type ChargedFee = NonNullable<ActivityOutcome["chargedFee"]>;

/** What one read receipt settles for its row. */
export type ChargedFeeOutcome = Pick<ActivityOutcome, "chargedFee" | "chargedFeeRead">;

/**
 * Whether a reconciled row should have its charged fee read: a gasless row
 * this wallet submitted, accepted, whose receipt has not been read yet.
 */
export const wantsChargedFee = (entry: ActivityEntry, status: ActivityOutcome["status"]): boolean =>
  entry.origin === "wallet" &&
  entry.userFee !== undefined &&
  entry.chargedFeeRead !== true &&
  status === "accepted";

/**
 * The summary a gasless row gets when its fee is `charged`, or null when
 * `summary` is not exactly what {@link gaslessFeeSummary} wrote for the
 * signed fee (a clamped, legacy or foreign summary is never rewritten).
 */
export const chargedGaslessSummary = (
  summary: string,
  signed: { readonly amount: string; readonly decimals: number; readonly token: string },
  charged: bigint,
): string | null => {
  const suffix = gaslessFeeSummary("", signed);
  if (!summary.endsWith(suffix)) return null;
  const base = summary.slice(0, summary.length - suffix.length);
  if (gaslessFeeSummary(base, signed) !== summary) return null;
  return gaslessFeeSummary(base, { ...signed, amount: charged.toString() });
};

// The charged fee for one row from its receipt events, or null when they do
// not prove one. Pure; see the module comment for every refusal.
const chargedFeeFor = (
  entry: ActivityEntry,
  events: Parameters<typeof chargedGaslessFee>[0]["events"],
): ChargedFee | null => {
  const fee = entry.userFee;
  const forwarder = gaslessRoute(entry.networkId)?.forwarder ?? null;
  // An account id is `<networkId>:<address>`; the row validator holds that shape.
  const account = canonicalFelt(entry.accountId.slice(entry.networkId.length + 1));
  if (fee === undefined || forwarder === null || account === null) return null;
  const token = knownTokensForNetwork(entry.networkId).find((known) =>
    sameFelt(known.address, fee.tokenAddress),
  );
  if (token === undefined) return null;
  const charged = chargedGaslessFee({
    account,
    cap: BigInt(fee.amount),
    events,
    forwarder,
    gasToken: fee.tokenAddress,
  });
  if (charged === null) return null;
  const summary = chargedGaslessSummary(
    entry.summary,
    { amount: fee.amount, decimals: token.decimals, token: fee.token },
    charged,
  );
  return summary === null ? null : { amount: charged.toString(), summary };
};

/**
 * Reads the receipts of `candidates` (one network) and returns, keyed by hash,
 * an outcome for each row whose receipt was found: marked read, with the
 * charged fee when the receipt proves one. A missing reader, a failed read or
 * a missing receipt returns nothing for that row, so it is read again later.
 */
export const chargedGaslessFees = async (
  read: RuntimeRpc["getTransactionEvents"],
  rpcUrls: readonly string[],
  candidates: readonly ActivityEntry[],
): Promise<Readonly<Record<string, ChargedFeeOutcome>>> => {
  if (read === undefined || candidates.length === 0) return {};
  const events = await read({ hashes: candidates.map((entry) => entry.hash), rpcUrls }).catch(
    () => ({}) as Awaited<ReturnType<NonNullable<RuntimeRpc["getTransactionEvents"]>>>,
  );
  return Object.fromEntries(
    candidates.flatMap((entry) => {
      const found = events[entry.hash];
      if (found === undefined) return [];
      const chargedFee = chargedFeeFor(entry, found);
      const outcome: ChargedFeeOutcome =
        chargedFee === null ? { chargedFeeRead: true } : { chargedFee, chargedFeeRead: true };
      return [[entry.hash, outcome] as const];
    }),
  );
};
