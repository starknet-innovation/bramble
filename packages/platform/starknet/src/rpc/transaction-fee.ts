/**
 * Fee reads for the activity feed: the `actual_fee` a transaction's receipt
 * reports, so a row can show what the account paid rather than the estimate it
 * reviewed. Read once per transaction, after reconciliation has seen it reach
 * an outcome that has a receipt; a missing or malformed fee stays missing.
 */
import { hasOnlyKnownKeys, isRecord, ownField } from "@bramble/core/json";
import { canonicalFelt, isStarkFieldElement, sameFelt } from "@bramble/wallet-model/networks";
import type { RpcProvider } from "starknet";
import { isTransportRpcError, withRpcFallback } from "./provider";
import { TRANSACTION_STATUS_CONCURRENCY, type TransactionStatusInput } from "./transaction-status";

/**
 * The fee a receipt reports, in the unit the chain charged it in: `FRI` for
 * STRK-paid (v3) transactions, `WEI` for ETH-paid legacy ones. `amount` is a
 * canonical hex felt.
 */
export type TransactionFee = {
  readonly amount: string;
  readonly unit: "FRI" | "WEI";
};

/** Checks a stored or reported fee before it is trusted. */
export const isTransactionFee = (value: unknown): value is TransactionFee =>
  isRecord(value) &&
  hasOnlyKnownKeys(value, ["amount", "unit"]) &&
  (value["unit"] === "FRI" || value["unit"] === "WEI") &&
  typeof value["amount"] === "string" &&
  isStarkFieldElement(value["amount"]) &&
  canonicalFelt(value["amount"]) === value["amount"];

/**
 * Reads the fee from one untrusted receipt. A plain JSON-RPC body and
 * starknet.js's `ReceiptTx` both work, and only own data fields are read, so no
 * getter runs ({@link ownField}). `ReceiptTx` needs no unwrapping: starknet.js
 * copies the body onto it as own fields (and drops it for an unknown
 * `execution_status`, which reads as no fee). Only the RPC 0.7+ shape (`{ amount, unit }`) is accepted; a bare felt carries no unit and
 * is dropped rather than guessed. A missing or malformed fee is undefined.
 */
export const readReceiptFee = (receipt: unknown): TransactionFee | undefined => {
  const fee = ownField(receipt, "actual_fee");
  const unit = ownField(fee, "unit");
  const amount = ownField(fee, "amount");
  const canonical = typeof amount === "string" ? canonicalFelt(amount) : null;
  if (canonical === null || !isStarkFieldElement(canonical) || (unit !== "FRI" && unit !== "WEI")) {
    return undefined;
  }
  return { amount: canonical, unit };
};

/** `read(receipt)`, only when the untrusted `receipt` names `transactionHash` as its own. */
const readOwnReceipt = <T>(
  receipt: unknown,
  transactionHash: string,
  read: (receipt: unknown) => T | undefined,
): T | undefined =>
  sameFelt(ownField(receipt, "transaction_hash"), transactionHash) ? read(receipt) : undefined;

/**
 * Reads one value from each transaction's receipt with a bounded fan-out and
 * the same transport failover as status reads. `read` sees the untrusted
 * receipt only when its `transaction_hash` is the requested one, so an endpoint
 * cannot answer with another transaction's receipt; a hash whose receipt is
 * missing, not yet available, for another transaction, or for which `read`
 * returns undefined is simply absent from the result. A transport
 * failure fails over to the next endpoint and throws when none answers.
 */
export const readTransactionReceipts = async <T>(
  { hashes, rpcUrls }: TransactionStatusInput,
  read: (receipt: unknown) => T | undefined,
  makeProvider?: (nodeUrl: string) => RpcProvider,
): Promise<Readonly<Record<string, T>>> =>
  withRpcFallback(
    rpcUrls,
    async (provider) => {
      const receiptEntry = async (
        transactionHash: string,
      ): Promise<readonly [string, T] | undefined> => {
        try {
          const receipt = await provider.getTransactionReceipt(transactionHash);
          const value = readOwnReceipt(receipt, transactionHash, read);
          return value === undefined ? undefined : [transactionHash, value];
        } catch (error) {
          if (isTransportRpcError(error)) {
            throw error;
          }
          return undefined;
        }
      };
      const uniqueHashes = [...new Set(hashes)];
      const entries: (readonly [string, T])[] = [];
      for (let offset = 0; offset < uniqueHashes.length; offset += TRANSACTION_STATUS_CONCURRENCY) {
        const batch = uniqueHashes.slice(offset, offset + TRANSACTION_STATUS_CONCURRENCY);
        const results = await Promise.all(batch.map(receiptEntry));
        entries.push(...results.filter((entry) => entry !== undefined));
      }
      return Object.fromEntries(entries);
    },
    makeProvider,
  );

/**
 * Reads receipt fees with the same bounded fan-out and transport failover as
 * status reads. A hash whose receipt is missing, not yet available, or carries
 * no usable fee is simply absent from the result.
 */
export const getTransactionFees = async (
  input: TransactionStatusInput,
  makeProvider?: (nodeUrl: string) => RpcProvider,
): Promise<Readonly<Record<string, TransactionFee>>> =>
  readTransactionReceipts(input, readReceiptFee, makeProvider);
