/**
 * Starknet L1 accounts in the vault (schema v16, issue 1230). Public data
 * only: where on a retained phrase each account was derived, its public key
 * and its address. The key itself is re-derived inside Krusty when needed and
 * is never stored. Kept beside the Starknet accounts rather than among them,
 * so nothing that reads `accounts` (site grants, signing keys, provenance)
 * can be handed an L1 account.
 */
import { hasOnlyKnownKeys, hasUniqueStrings, isRecord } from "@bramble/core/json";
import { isImportedSeedId } from "@bramble/wallet-model/accounts";
import { isL1AccountKey, type L1AccountKey } from "@bramble/wallet-model/l1-account";

/** The most L1 accounts one vault holds. */
const MAX_L1_ACCOUNTS = 64;

/**
 * One Starknet L1 account. `seedId` names the imported phrase it was derived
 * from; without one it comes from the founding phrase.
 */
export type L1AccountRef = L1AccountKey & { readonly seedId?: string };

const isL1AccountRef = (value: unknown): value is L1AccountRef => {
  if (
    !isRecord(value) ||
    !hasOnlyKnownKeys(value, ["accountIndex", "address", "publicKey", "scheme", "seedId"])
  ) {
    return false;
  }
  const { seedId, ...key } = value;
  return (
    (seedId === undefined ? !Object.hasOwn(value, "seedId") : isImportedSeedId(seedId)) &&
    isL1AccountKey(key)
  );
};

// One account per place on a phrase: the same phrase, scheme and index always
// derive the same key, so a second record could only disagree with the first.
const derivationKey = (account: L1AccountRef): string =>
  `${account.seedId ?? ""}:${account.scheme}:${account.accountIndex}`;

/**
 * Checks the L1 accounts against the phrases the vault retains: whether it
 * has its founding phrase, and the ids of its imported ones. Each account
 * must be re-derivable: one without a `seedId` needs the founding phrase, and
 * one with a `seedId` needs that imported phrase. Addresses and derivation
 * places are unique, and the list is bounded. Absent means none.
 */
export const validL1Accounts = (
  value: unknown,
  phrases: { readonly founding: boolean; readonly importedIds: readonly string[] },
): value is readonly L1AccountRef[] | undefined => {
  if (value === undefined) {
    return true;
  }
  if (!Array.isArray(value) || value.length > MAX_L1_ACCOUNTS || !value.every(isL1AccountRef)) {
    return false;
  }
  return (
    hasUniqueStrings(value.map((account) => account.address)) &&
    hasUniqueStrings(value.map(derivationKey)) &&
    value.every((account) =>
      account.seedId === undefined
        ? phrases.founding
        : phrases.importedIds.includes(account.seedId),
    )
  );
};
