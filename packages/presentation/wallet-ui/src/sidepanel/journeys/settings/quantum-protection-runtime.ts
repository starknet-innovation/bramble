/**
 * Strict runtime client for Settings > Quantum protection (issue 1140): reads
 * the active account's protection, prepares the turn-on (key, proof, calls and
 * a frozen fee) and submits that one preparation.
 *
 * The background is the authority: it reads the account's class and scheme
 * back from the chain before it ever answers "on". Every reply is validated
 * here before it reaches render state; a malformed one becomes the caller's
 * reviewed-copy error rather than a rendered value.
 */
import { hasOnlyKnownKeys, isRecord } from "@bramble/core/json";
import { type FeeEstimate, isFeeEstimate } from "@bramble/starknet/fee-bounds";
import { isCreateAccountResponse } from "../../../popup/responses/responses";
import { relabelLostReply, responseError } from "../../runtime/runtime-errors";

/** Scheme id the account contract stores: 1 SLH-DSA (default), 2 Falcon-512. */
export type QuantumScheme = 1 | 2;

/** The active account's protection, as the background read it from the chain. */
export type QuantumStatus =
  | { readonly kind: "imported"; readonly scheme: QuantumScheme }
  | { readonly kind: "off"; readonly scheme: QuantumScheme }
  | { readonly kind: "on"; readonly scheme: QuantumScheme }
  | { readonly kind: "unavailable" }
  | { readonly kind: "unknown" };

/** A turn-on the background priced and froze for one confirm. */
export type QuantumPreparation = {
  readonly fee: FeeEstimate;
  readonly id: string;
  readonly scheme: QuantumScheme;
};

// Bounds the preparation id before it is echoed back to the background.
const MAX_PREPARATION_ID = 200;
const TX_HASH = /^0x[0-9a-fA-F]{1,64}$/;

const isScheme = (value: unknown): value is QuantumScheme => value === 1 || value === 2;

const readStatus = (value: unknown): QuantumStatus | null => {
  if (!isRecord(value) || typeof value["kind"] !== "string") return null;
  const kind = value["kind"];
  if (kind === "unavailable" || kind === "unknown") {
    return hasOnlyKnownKeys(value, ["kind"]) ? { kind } : null;
  }
  if (
    (kind === "imported" || kind === "off" || kind === "on") &&
    hasOnlyKnownKeys(value, ["kind", "scheme"]) &&
    isScheme(value["scheme"])
  ) {
    return { kind, scheme: value["scheme"] };
  }
  return null;
};

const readStatusReply = (response: unknown): QuantumStatus | null =>
  isRecord(response) && hasOnlyKnownKeys(response, ["ok", "quantum"]) && response["ok"] === true
    ? readStatus(response["quantum"])
    : null;

const readPreparationReply = (response: unknown): QuantumPreparation | null => {
  if (
    !isRecord(response) ||
    !hasOnlyKnownKeys(response, ["ok", "quantumPreparation"]) ||
    response["ok"] !== true ||
    !isRecord(response["quantumPreparation"])
  ) {
    return null;
  }
  const value = response["quantumPreparation"];
  return hasOnlyKnownKeys(value, ["id", "reviewedFee", "scheme"]) &&
    typeof value["id"] === "string" &&
    value["id"].length > 0 &&
    value["id"].length <= MAX_PREPARATION_ID &&
    isFeeEstimate(value["reviewedFee"]) &&
    isScheme(value["scheme"])
    ? { fee: value["reviewedFee"], id: value["id"], scheme: value["scheme"] }
    : null;
};

const readSubmittedHash = (response: unknown): string | null =>
  isRecord(response) &&
  hasOnlyKnownKeys(response, ["ok", "transactionHash"]) &&
  response["ok"] === true &&
  typeof response["transactionHash"] === "string" &&
  TX_HASH.test(response["transactionHash"])
    ? response["transactionHash"]
    : null;

/**
 * Creates the Quantum protection client. Each method throws a reviewed-copy
 * error when the background refuses or answers malformed; a turn-on whose
 * outcome is unknown throws a `SubmissionUnknownError`, never a plain failure.
 */
export const createQuantumProtectionClient = (
  sendMessage: (message: unknown) => Promise<unknown>,
) => ({
  async loadQuantumStatus(): Promise<QuantumStatus> {
    const response = await sendMessage({ type: "wallet.quantumStatus" });
    const status = readStatusReply(response);
    if (status === null) throw responseError(response, "quantum protection unavailable");
    return status;
  },
  async prepareQuantumProtection(scheme: QuantumScheme): Promise<QuantumPreparation> {
    const response = await sendMessage({ scheme, type: "wallet.quantumPrepare" });
    const preparation = readPreparationReply(response);
    if (preparation === null) throw responseError(response, "quantum protection unavailable");
    return preparation;
  },
  /**
   * Creates a new protected account (hybrid, at the phrase's next free index)
   * on `networkId` and makes it active; resolves with its id. It still needs
   * its first deployment. Refused for a network with no post-quantum class.
   */
  async createQuantumAccount(networkId: string, scheme: QuantumScheme): Promise<string> {
    const response = await sendMessage({ networkId, scheme, type: "wallet.quantumCreate" });
    if (isCreateAccountResponse(response) && response.account.networkId === networkId) {
      return response.account.id;
    }
    throw responseError(response, "add account failed");
  },
  /** Submits a preparation once; resolves with the transaction hash. */
  async turnOnQuantumProtection(preparationId: string): Promise<string> {
    const response = await sendMessage({ preparationId, type: "wallet.quantumExecute" }).catch(
      (error: unknown) => {
        throw relabelLostReply(error, "quantum protection status unknown");
      },
    );
    const hash = readSubmittedHash(response);
    if (hash === null) throw responseError(response, "quantum protection failed");
    return hash;
  },
});
