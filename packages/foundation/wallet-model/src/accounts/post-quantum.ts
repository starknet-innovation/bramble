/**
 * Post-quantum ("quantum protection") account values: the scheme and mode ids
 * the Bramble post-quantum account contract stores, its class per network,
 * constructor calldata, and the exact signature layouts it verifies.
 *
 * Pure and public: nothing here holds or derives key material. Krusty KMS owns
 * post-quantum key derivation and signing; this module only fixes the shapes
 * the wallet sends and accepts, so a layout the contract would refuse is
 * rejected before anything is signed or broadcast.
 */

import { WalletError } from "@bramble/core/errors";
import {
  canonicalFelt,
  isStarkFieldElement,
  type StarknetNetworkId,
  sameFelt,
} from "../networks/networks";

/** SLH-DSA-128s with BLAKE2s (hash-based; the default scheme). */
export const PQ_SCHEME_SLH_DSA = 1;
/** Falcon-512 with the standard SHAKE-256 hash-to-point (lattice-based). */
export const PQ_SCHEME_FALCON = 2;

/** A post-quantum scheme id the account contract accepts. */
export type PqScheme = typeof PQ_SCHEME_SLH_DSA | typeof PQ_SCHEME_FALCON;

/** Every transaction needs the Stark signature AND the post-quantum one (default). */
export const PQ_MODE_HYBRID = 1;
/** Every transaction needs only the post-quantum signature; no Stark key is stored. */
export const PQ_MODE_PQ_ONLY = 2;

/** An account mode the contract accepts. */
export type PqMode = typeof PQ_MODE_HYBRID | typeof PQ_MODE_PQ_ONLY;

/**
 * First felt of every post-quantum account signature. Discriminants are
 * written in decimal, like Argent's signer-type prefix, so the dapp-result
 * check can compare them exactly.
 */
export const PQ_SIGNATURE_FORMAT_VERSION = "1";

/** Public-key and signature lengths in felts, per scheme (contract and Krusty agree). */
export const PQ_SCHEME_SHAPES: Readonly<
  Record<PqScheme, { readonly publicKeyFelts: number; readonly signatureFelts: number }>
> = {
  [PQ_SCHEME_SLH_DSA]: { publicKeyFelts: 2, signatureFelts: 491 },
  [PQ_SCHEME_FALCON]: { publicKeyFelts: 29, signatureFelts: 60 },
};

/** Original Sepolia class, retained for signing and recovery. */
export const LEGACY_SEPOLIA_PQ_CLASS =
  "0x11c4e33b11eae2f9d15a04b580ce9b925f37ce863990508e079a1dedbc35908";

const OZ_SHAKE_PQ_ACCOUNT_CLASS =
  "0xa60c75061c9650d7f15e11e1bb687917da5bddf23a36eeddee24b2611d6754";

/** Verified declarations of the current Bramble hybrid class. */
export const PQ_ACCOUNT_CLASS_HASHES: Readonly<Record<StarknetNetworkId, string | null>> = {
  SN_DEVNET: null,
  SN_MAIN: OZ_SHAKE_PQ_ACCOUNT_CLASS,
  SN_SEPOLIA: OZ_SHAKE_PQ_ACCOUNT_CLASS,
};

/**
 * Whether a class is the post-quantum account class on any network: the mark
 * of a created protected account, whose first deployment is its own reviewed
 * step (never folded into another transaction).
 */
export const isPqAccountClass = (classHash: string): boolean => {
  const canonical = canonicalFelt(classHash);
  return (
    canonical !== null &&
    [LEGACY_SEPOLIA_PQ_CLASS, ...Object.values(PQ_ACCOUNT_CLASS_HASHES)].some(
      (pqClass) => pqClass !== null && canonicalFelt(pqClass) === canonical,
    )
  );
};

/** Declared class available to wallet flows on the selected network. */
export const pqAccountClassHash = (networkId: StarknetNetworkId): string | null =>
  PQ_ACCOUNT_CLASS_HASHES[networkId];

/** Validates a scheme id at an untrusted boundary. */
export const isPqScheme = (value: unknown): value is PqScheme =>
  value === PQ_SCHEME_SLH_DSA || value === PQ_SCHEME_FALCON;

/** Validates a mode id at an untrusted boundary. */
export const isPqMode = (value: unknown): value is PqMode =>
  value === PQ_MODE_HYBRID || value === PQ_MODE_PQ_ONLY;

const isCanonicalFeltList = (value: unknown, length: number): value is readonly string[] =>
  Array.isArray(value) &&
  value.length === length &&
  value.every(
    (felt) => typeof felt === "string" && isStarkFieldElement(felt) && canonicalFelt(felt) === felt,
  );

/**
 * Whether `publicKey` has exactly the length a scheme's key has, with every
 * felt canonical. A key of the wrong length is refused by the contract, so it
 * is refused here before it can reach a constructor or `initialize_pq`.
 */
export const isPqPublicKey = (scheme: PqScheme, publicKey: unknown): publicKey is string[] =>
  isCanonicalFeltList(publicKey, PQ_SCHEME_SHAPES[scheme].publicKeyFelts);

/** Whether `signature` is a complete post-quantum signature for `scheme`. */
export const isPqSignature = (scheme: PqScheme, signature: unknown): signature is string[] =>
  isCanonicalFeltList(signature, PQ_SCHEME_SHAPES[scheme].signatureFelts);

/**
 * Constructor calldata for a new post-quantum account:
 * `(stark_public_key, scheme, mode, pq_public_key: Array<felt252>)`. A hybrid
 * account carries its Stark key; a post-quantum-only one carries zero, which
 * the contract requires. Throws on a key whose shape the contract refuses.
 */
export const pqConstructorCalldata = (
  starkPublicKey: string,
  scheme: PqScheme,
  mode: PqMode,
  pqPublicKey: readonly string[],
): readonly string[] => {
  if (!isPqPublicKey(scheme, pqPublicKey)) {
    throw new WalletError("post-quantum public key has the wrong shape");
  }
  const stark = mode === PQ_MODE_HYBRID ? canonicalFelt(starkPublicKey) : "0x0";
  if (stark === null || (mode === PQ_MODE_HYBRID && stark === "0x0")) {
    throw new WalletError("hybrid account needs a Stark public key");
  }
  return [
    stark,
    `0x${scheme.toString(16)}`,
    `0x${mode.toString(16)}`,
    `0x${pqPublicKey.length.toString(16)}`,
    ...pqPublicKey,
  ];
};

/**
 * The account signature the contract verifies:
 * `[1, scheme, r, s, ...pq]` in hybrid mode, `[1, scheme, ...pq]` in
 * post-quantum-only mode. `stark` is required exactly in hybrid mode.
 */
export const composePqAccountSignature = (
  scheme: PqScheme,
  mode: PqMode,
  stark: { readonly r: string; readonly s: string } | null,
  pqSignature: readonly string[],
): readonly string[] => {
  if (!isPqSignature(scheme, pqSignature)) {
    throw new WalletError("post-quantum signature has the wrong shape");
  }
  const header = [PQ_SIGNATURE_FORMAT_VERSION, String(scheme)];
  if (mode === PQ_MODE_PQ_ONLY) {
    if (stark !== null) {
      throw new WalletError("post-quantum-only account takes no Stark signature");
    }
    return [...header, ...pqSignature];
  }
  const r = stark === null ? null : canonicalFelt(stark.r);
  const s = stark === null ? null : canonicalFelt(stark.s);
  if (r === null || s === null) {
    throw new WalletError("hybrid account needs a Stark signature");
  }
  return [...header, r, s, ...pqSignature];
};

/** Total felts in an account signature for a scheme and mode. */
export const pqAccountSignatureLength = (scheme: PqScheme, mode: PqMode): number =>
  2 + (mode === PQ_MODE_HYBRID ? 2 : 0) + PQ_SCHEME_SHAPES[scheme].signatureFelts;

/**
 * Reads the scheme and mode a complete account signature claims, or null when
 * it is not exactly one of the four layouts. Used at the dapp-result boundary,
 * where a signature produced in the background is checked again before a page
 * receives it.
 */
export const parsePqAccountSignature = (
  signature: readonly unknown[],
): { readonly mode: PqMode; readonly scheme: PqScheme } | null => {
  if (signature[0] !== PQ_SIGNATURE_FORMAT_VERSION) {
    return null;
  }
  const scheme =
    signature[1] === "1" ? PQ_SCHEME_SLH_DSA : signature[1] === "2" ? PQ_SCHEME_FALCON : null;
  if (scheme === null) {
    return null;
  }
  for (const mode of [PQ_MODE_HYBRID, PQ_MODE_PQ_ONLY] as const) {
    if (signature.length === pqAccountSignatureLength(scheme, mode)) {
      return { mode, scheme };
    }
  }
  return null;
};

/**
 * L2 gas a post-quantum signature adds per scheme on the current class: its
 * `__validate__` plus the gas the signature's own length is charged, which an
 * estimate with validation skipped (and a short placeholder signature) leaves
 * out. SLH: a Mainnet send (0x1daa1c97…b331) spent 30.0M validating and about
 * 2.7M more on its 495-felt signature, 32.7M in all; the floor keeps about 10%
 * above that for signature-dependent variation. Falcon: the OpenZeppelin SHAKE
 * verifier, about 31.3M for each signature measured, and a 62-felt signature,
 * plus headroom for key-dependent variation. Used as a floor when a node
 * cannot simulate validation, never as the fee itself.
 */
export const PQ_VALIDATION_L2_GAS: Readonly<Record<PqScheme, bigint>> = {
  [PQ_SCHEME_SLH_DSA]: 36_000_000n,
  [PQ_SCHEME_FALCON]: 34_000_000n,
};

/**
 * Falcon validation on the original Sepolia class ({@link LEGACY_SEPOLIA_PQ_CLASS}),
 * whose earlier verifier measured 47M to 51M depending on the key. Accounts
 * still on that class need this higher floor.
 */
export const LEGACY_SEPOLIA_FALCON_VALIDATION_L2_GAS = 54_000_000n;

/**
 * L1 data gas a post-quantum deploy needs at least: a Falcon deploy measured
 * about 3,520 on Sepolia (its constructor writes a 29-felt key), so a bound
 * below this fails. SLH writes a 2-felt key and fits the usual bound.
 */
export const PQ_DEPLOY_MIN_L1_DATA_GAS: Readonly<Record<PqScheme, bigint>> = {
  [PQ_SCHEME_SLH_DSA]: 1_000n,
  [PQ_SCHEME_FALCON]: 4_000n,
};

/**
 * The post-quantum signer recorded on an account the wallet created or
 * upgraded. Public: the key is a public key. `origin` records how protection
 * was turned on, which decides how the address is derived on recovery.
 */
export type PqSignerRef = {
  readonly mode: PqMode;
  readonly origin: "created" | "upgraded";
  readonly publicKey: readonly string[];
  readonly scheme: PqScheme;
};

/** Exact validator for a stored {@link PqSignerRef}. */
export const isPqSignerRef = (value: unknown): value is PqSignerRef => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return (
    keys.join(",") === "mode,origin,publicKey,scheme" &&
    isPqScheme(record["scheme"]) &&
    isPqMode(record["mode"]) &&
    (record["origin"] === "created" || record["origin"] === "upgraded") &&
    isPqPublicKey(record["scheme"], record["publicKey"])
  );
};

/**
 * True when two post-quantum public keys are the same key: equal length and
 * every felt numerically equal (so padding and case never make one key two).
 */
export const samePqPublicKey = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((felt, index) => sameFelt(felt, right[index] ?? ""));
