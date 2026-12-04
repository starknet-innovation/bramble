/**
 * Post-quantum signers per account (schema v15, issue 1140). Public data — a
 * scheme, a mode and a public key — kept beside the accounts rather than in
 * the account record, the way {@link validAccountProvenance} keeps origins, so
 * account metadata projected to sites is unchanged by quantum protection.
 */
import { hasOnlyKnownKeys, isRecord } from "@bramble/core/json";
import { isStarkFieldElement } from "@bramble/wallet-model/networks";
import {
  isPqMode,
  isPqPublicKey,
  isPqScheme,
  isPqSignerRef,
  type PqMode,
  type PqScheme,
  type PqSignerRef,
} from "@bramble/wallet-model/post-quantum";

/** Post-quantum signer of each protected account, keyed by account id. */
export type PqSigners = Readonly<Record<string, PqSignerRef>>;

// The accounts a signer or pending turn-on may name.
type ProtectableAccounts = readonly {
  readonly accountContractType?: string;
  readonly derivation: { readonly kind: string };
  readonly id: string;
}[];

const protectableIds = (accounts: ProtectableAccounts): string[] =>
  accounts
    .filter(
      (account) =>
        account.accountContractType === "openzeppelin" &&
        account.derivation.kind === "starknet-bip44",
    )
    .map((account) => account.id);

/**
 * Checks signers against the accounts actually held. Only this wallet's own
 * OpenZeppelin accounts on its own ladder can be protected (an imported
 * Argent or Braavos account cannot turn protection on in place), so a signer
 * for any other account, or for an account the vault does not hold, fails.
 */
const validPqSigners = (
  value: unknown,
  accounts: ProtectableAccounts,
): value is PqSigners | undefined =>
  value === undefined ||
  (isRecord(value) &&
    hasOnlyKnownKeys(value, protectableIds(accounts)) &&
    Object.values(value).every(isPqSignerRef));

/**
 * A turn-on that was broadcast but is not yet confirmed (issue 1140): the
 * signer it installs and the transaction that installs it. While it stands the
 * account signs nothing Stark-only; it is settled against the chain, either
 * into a recorded signer or, after a revert, back to unprotected. `since` is
 * when it was broadcast, so a turn-on the network never accepts expires.
 */
export type PqPendingActivation = {
  readonly mode: PqMode;
  readonly publicKey: readonly string[];
  readonly scheme: PqScheme;
  readonly since: number;
  readonly transactionHash: string;
};

/** Pending turn-ons, keyed by account id. */
export type PqPendingActivations = Readonly<Record<string, PqPendingActivation>>;

/** Exact validator for a stored {@link PqPendingActivation}. */
export const isPqPendingActivation = (value: unknown): value is PqPendingActivation =>
  isRecord(value) &&
  hasOnlyKnownKeys(value, ["mode", "publicKey", "scheme", "since", "transactionHash"]) &&
  isPqScheme(value["scheme"]) &&
  isPqMode(value["mode"]) &&
  isPqPublicKey(value["scheme"], value["publicKey"]) &&
  typeof value["since"] === "number" &&
  Number.isSafeInteger(value["since"]) &&
  value["since"] >= 0 &&
  typeof value["transactionHash"] === "string" &&
  isStarkFieldElement(value["transactionHash"]);

/** Checks pending turn-ons against the accounts that can carry protection. */
const validPqPending = (
  value: unknown,
  accounts: ProtectableAccounts,
): value is PqPendingActivations | undefined =>
  value === undefined ||
  (isRecord(value) &&
    hasOnlyKnownKeys(value, protectableIds(accounts)) &&
    Object.values(value).every(isPqPendingActivation));

/** Signers and pending turn-ons, each only on accounts that can be protected. */
export const validPqState = (
  signers: unknown,
  pending: unknown,
  accounts: ProtectableAccounts,
): boolean => validPqSigners(signers, accounts) && validPqPending(pending, accounts);
