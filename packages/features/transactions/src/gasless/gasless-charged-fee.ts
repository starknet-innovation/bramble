/**
 * The fee a confirmed gasless transaction actually charged (issue 1140).
 *
 * The user signs a fee transfer to the paymaster's forwarder, and that signed
 * amount is a cap: on mainnet the forwarder pays the real fee on to its fee
 * recipient and sends the rest back to the account in the same transaction.
 * The charge is therefore what the account sent the forwarder in the gas
 * token, less what the forwarder sent back.
 *
 * Trust boundary: receipt events are untrusted node output. A charge is
 * returned only when the gas token's own `Transfer` events show the account
 * sending the forwarder exactly the signed cap, and the refund leaves a
 * positive amount no larger than the cap. Anything else (no such transfer, a
 * different total, another token or party, a refund that eats the whole cap)
 * is null, and the caller keeps the signed amount.
 */
import type { ReceiptEvent } from "@bramble/starknet/rpc";
import { sameFelt } from "@bramble/wallet-model/networks";
import { readTransferParties, TRANSFER_EVENT_KEY } from "../history/tx-history";

// The amount one event moves from `from` to `to` in `token`, or 0n when it is
// not that token's well-formed Transfer between exactly those two parties.
const movedBetween = (event: ReceiptEvent, token: string, from: string, to: string): bigint => {
  if (!sameFelt(event.fromAddress, token) || !sameFelt(event.keys[0], TRANSFER_EVENT_KEY)) {
    return 0n;
  }
  const parties = readTransferParties(event);
  return parties !== null && sameFelt(parties.from, from) && sameFelt(parties.to, to)
    ? BigInt(parties.amountRaw)
    : 0n;
};

/**
 * The charged amount in the gas token's base units, or null when the receipt
 * does not prove one. `cap` is the signed fee transfer's amount.
 */
export const chargedGaslessFee = (input: {
  readonly account: string;
  readonly cap: bigint;
  readonly events: readonly ReceiptEvent[];
  readonly forwarder: string;
  readonly gasToken: string;
}): bigint | null => {
  const { account, forwarder, gasToken } = input;
  const total = (from: string, to: string): bigint =>
    input.events.reduce((sum, event) => sum + movedBetween(event, gasToken, from, to), 0n);
  const paid = total(account, forwarder);
  if (input.cap <= 0n || paid !== input.cap) return null;
  const charged = paid - total(forwarder, account);
  return charged > 0n && charged <= input.cap ? charged : null;
};
