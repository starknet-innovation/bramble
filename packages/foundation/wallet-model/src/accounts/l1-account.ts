/**
 * Starknet L1 account values (issue 1230): the signing schemes the network
 * names, and the public half of an account derived from the recovery phrase.
 *
 * Pure and public: nothing here holds or derives key material. Krusty KMS owns
 * L1 key derivation and signing; this module fixes the shapes the wallet sends
 * and accepts.
 */
import { isL1Address, isL1Bytes32, type L1Address } from "../networks/l1-network";

/**
 * The network's one-byte scheme tags and their names. All four are
 * hash-based (SLH-DSA parameter sets); the `s` sets sign slowly and small,
 * the `f` sets fast and large.
 */
export const L1_SCHEME_NAMES = {
  1: "SLH-DSA-SHA2-128s",
  2: "SLH-BLAKE2s-128s",
  3: "SLH-BLAKE2s-128f",
  4: "SLH-DSA-SHA2-128f",
} as const;

/** A scheme tag Starknet L1 defines. An address commits to its scheme. */
export type L1Scheme = keyof typeof L1_SCHEME_NAMES;

/** Whether an untrusted value is a scheme tag Starknet L1 defines. */
export const isL1Scheme = (value: unknown): value is L1Scheme =>
  typeof value === "number" && Object.hasOwn(L1_SCHEME_NAMES, value);

/** The highest account index L1 derivation accepts: its path element is hardened. */
export const L1_MAX_ACCOUNT_INDEX = 0x7fff_ffff;

/** Whether an untrusted value is an account index L1 derivation accepts. */
export const isL1AccountIndex = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value <= L1_MAX_ACCOUNT_INDEX;

/**
 * The public half of a Starknet L1 account: where on the phrase it was
 * derived, its 32-byte public key, and the address that key controls under
 * the network's default account. Holds no secret.
 */
export type L1AccountKey = {
  readonly accountIndex: number;
  readonly address: L1Address;
  readonly publicKey: string;
  readonly scheme: L1Scheme;
};

/** Checks an untrusted value is a well-formed {@link L1AccountKey}. */
export const isL1AccountKey = (value: unknown): value is L1AccountKey => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).length === 4 &&
    isL1AccountIndex(record["accountIndex"]) &&
    isL1Address(record["address"]) &&
    isL1Bytes32(record["publicKey"]) &&
    isL1Scheme(record["scheme"])
  );
};
