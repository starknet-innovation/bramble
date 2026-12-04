/**
 * Post-quantum signers per account (schema v15, issue 1140). Public data — a
 * scheme, a mode and a public key — kept beside the accounts rather than in
 * the account record, the way {@link validAccountProvenance} keeps origins, so
 * account metadata projected to sites is unchanged by quantum protection.
 */
import { hasOnlyKnownKeys, isRecord } from "@bramble/core/json";
import { isPqSignerRef, type PqSignerRef } from "@bramble/wallet-model/post-quantum";

/** Post-quantum signer of each protected account, keyed by account id. */
export type PqSigners = Readonly<Record<string, PqSignerRef>>;

/**
 * Checks signers against the accounts actually held. Only this wallet's own
 * OpenZeppelin accounts on its own ladder can be protected (an imported
 * Argent or Braavos account cannot turn protection on in place), so a signer
 * for any other account, or for an account the vault does not hold, fails.
 */
export const validPqSigners = (
  value: unknown,
  accounts: readonly {
    readonly accountContractType?: string;
    readonly derivation: { readonly kind: string };
    readonly id: string;
  }[],
): value is PqSigners | undefined =>
  value === undefined ||
  (isRecord(value) &&
    hasOnlyKnownKeys(
      value,
      accounts
        .filter(
          (account) =>
            account.accountContractType === "openzeppelin" &&
            account.derivation.kind === "starknet-bip44",
        )
        .map((account) => account.id),
    ) &&
    Object.values(value).every(isPqSignerRef));
