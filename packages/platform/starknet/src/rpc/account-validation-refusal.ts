/**
 * Whether a failed estimate or submission was the ACCOUNT refusing the
 * transaction in `__validate__` (issue 1140), as opposed to anything else a
 * node can answer.
 *
 * Trust boundary: the error is untrusted node text. The answer only decides
 * whether the wallet spends a few chain reads checking if an own account has
 * since been protected; it never authorises anything, so a false positive
 * costs reads and a false negative leaves the original error in place.
 *
 * Failure behaviour: anything not positively a validation refusal is false.
 * In particular an {@link IndeterminateRpcWriteError} (the transaction may be
 * in the mempool) is never a refusal, nor are transport failures and the
 * node's own limit, fee, balance and nonce answers, which share JSON-RPC code
 * 55 with real validation failures.
 */
import { isRecord } from "@bramble/core/json";
import { IndeterminateRpcWriteError } from "./provider";

// JSON-RPC 55: the node ran the account's validation and refused.
const VALIDATION_FAILURE = 55;
// JSON-RPC 40/41: a contract or transaction execution error; a refusal only
// when the failing entry point is the account's own `__validate__`.
const EXECUTION_ERRORS = new Set([40, 41]);
// sn_keccak("__validate__").
const VALIDATE_SELECTOR = "0x162da33a4585851fe8d3af3c2a9c60b557814e221e0d4f30ff0b2189d9c7775";

// The node-side answers that also arrive as code 55 but are not the account's
// own check: they must keep their own error.
const NODE_SIDE = /resource bounds|insufficient|balance|nonce|fee|gas price/i;
// Addresses, class hashes and selectors in the node's text are hex, and hex
// digits spell words like "fee"; only the prose is tested.
const HEX_TOKEN = /0x[0-9a-f]+/gi;

const text = (value: unknown): string => {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
};

/**
 * True only when `error` is the node reporting that the sending account's
 * `__validate__` refused the transaction (see the module comment). Never true
 * for an indeterminate write, a transport failure, or a limit, fee, balance or
 * nonce refusal.
 */
export const isAccountValidationRefusal = (error: unknown): boolean => {
  if (!(error instanceof Error) || error instanceof IndeterminateRpcWriteError) return false;
  const base = (error as { readonly baseError?: unknown }).baseError;
  if (!isRecord(base) || typeof base["code"] !== "number") return false;
  const data = text(base["data"]);
  if (base["code"] === VALIDATION_FAILURE) return !NODE_SIDE.test(data.replace(HEX_TOKEN, " "));
  if (!EXECUTION_ERRORS.has(base["code"])) return false;
  const lower = data.toLowerCase();
  return lower.includes("__validate__") || lower.includes(VALIDATE_SELECTOR);
};
