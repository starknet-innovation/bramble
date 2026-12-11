/**
 * Event reads for the activity feed: the events a succeeded transaction's
 * receipt reports, so reconciliation can see what a gasless transaction
 * actually moved (issue 1140). Every field is untrusted node output; this
 * module only checks the shape, and callers decide what an event proves.
 */
import { ownField } from "@bramble/core/json";
import { canonicalFelt, isStarkFieldElement } from "@bramble/wallet-model/networks";
import type { RpcProvider } from "starknet";
import { readTransactionReceipts } from "./transaction-fee";
import type { TransactionStatusInput } from "./transaction-status";

/**
 * One event from a receipt. `fromAddress` is the emitting contract as a
 * canonical felt; `keys` and `data` are the raw felt strings, unparsed.
 */
export type ReceiptEvent = {
  readonly data: readonly string[];
  readonly fromAddress: string;
  readonly keys: readonly string[];
};

const MAX_RECEIPT_EVENTS = 1_000;

const isStringList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const readEvent = (value: unknown): ReceiptEvent | undefined => {
  const from = ownField(value, "from_address");
  const keys = ownField(value, "keys");
  const data = ownField(value, "data");
  const fromAddress = typeof from === "string" ? canonicalFelt(from) : null;
  if (fromAddress === null || !isStarkFieldElement(fromAddress)) return undefined;
  return isStringList(keys) && isStringList(data)
    ? { data: [...data], fromAddress, keys: [...keys] }
    : undefined;
};

/**
 * The events of one untrusted receipt, read through own data fields only
 * ({@link ownField}). Undefined unless the receipt reports `SUCCEEDED`
 * execution and an events list whose every entry has the event shape: a
 * reverted transaction's events are not the ones its calls would have emitted,
 * and a malformed or oversized list is dropped whole rather than partly read.
 */
export const readReceiptEvents = (receipt: unknown): readonly ReceiptEvent[] | undefined => {
  if (ownField(receipt, "execution_status") !== "SUCCEEDED") return undefined;
  const events = ownField(receipt, "events");
  if (!Array.isArray(events) || events.length > MAX_RECEIPT_EVENTS) return undefined;
  const read = events.map(readEvent);
  return read.every((event) => event !== undefined) ? read : undefined;
};

/**
 * Reads the events of each succeeded transaction's receipt, with the bounded
 * fan-out and failover of the fee reads. A hash whose receipt is missing, not
 * succeeded, or malformed is absent from the result; a transport failure on
 * every endpoint throws.
 */
export const getTransactionEvents = (
  input: TransactionStatusInput,
  makeProvider?: (nodeUrl: string) => RpcProvider,
): Promise<Readonly<Record<string, readonly ReceiptEvent[]>>> =>
  readTransactionReceipts(input, readReceiptEvents, makeProvider);
