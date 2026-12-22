/**
 * Privileged cryptographic capability required by the encrypted vault.
 */
import type { L1AccountKey, L1Scheme } from "@bramble/wallet-model/l1-account";
import type { PqScheme } from "@bramble/wallet-model/post-quantum";
import type { StarkSignature } from "@bramble/wallet-model/signing";

/** Authenticated public application data recovered inside Krusty. */
export type NostrApplicationData = {
  readonly content: string;
  readonly identifier: string;
  readonly senderPublicKey: string;
};

/**
 * Stark key material returned only inside privileged vault flows.
 */
export type StarkKeypair = {
  readonly privateKey: string;
  readonly publicKeyX: string;
  readonly publicKeyY: string;
};

/**
 * X-only Stark key material from derivations whose backend cannot produce an
 * affine Y coordinate (Ready's ETH-seeded scheme). Vault flows only.
 */
export type StarkXOnlyKeypair = {
  readonly privateKey: string;
  readonly publicKeyX: string;
};

/**
 * Minimum cryptographic capability required by the privileged vault. Concrete
 * implementations must validate every input and output and fail closed.
 */
export type KmsPort = {
  readonly deriveNostrPublicKey: (
    mnemonic: string,
    addressIndex: number,
    accountIndex: number,
    passphrase?: string,
  ) => Promise<string>;
  readonly deriveOzAccountAddress: (
    publicKeyX: string,
    classHash: string,
    salt?: string,
  ) => Promise<string>;
  readonly deriveStrk20ViewingKey: (
    privateKey: string,
    chainId: string,
    poolAddress: string,
  ) => Promise<string>;
  readonly deriveArgentLegacyKeypair: (
    mnemonic: string,
    addressIndex: number,
  ) => Promise<StarkXOnlyKeypair>;
  /**
   * Ready's ETH-seeded public key only, for checks that must never hold a
   * private key (e.g. spotting accounts a pre-3.0 Krusty derived differently).
   */
  readonly deriveArgentLegacyPublicKey: (mnemonic: string, addressIndex: number) => Promise<string>;
  readonly deriveStarknetKeypair: (
    mnemonic: string,
    addressIndex: number,
    accountIndex: number,
    passphrase?: string,
  ) => Promise<StarkKeypair>;
  readonly generateMnemonic: (wordCount?: number) => Promise<string>;
  readonly getAccountClassHashes: () => Promise<string>;
  readonly signStarkHash: (privateKey: string, messageHash: string) => Promise<StarkSignature>;
  /**
   * Post-quantum public key felts for `scheme` and the account's ladder index,
   * derived inside Krusty from the phrase (never from the Stark key). Absent
   * when the loaded Krusty build has no post-quantum signers: every caller
   * treats absence as "quantum protection unavailable" and fails closed.
   */
  readonly derivePqPublicKey?: (
    mnemonic: string,
    scheme: PqScheme,
    ladderIndex: number,
    passphrase?: string,
  ) => Promise<readonly string[]>;
  /**
   * Post-quantum signature felts over a Starknet hash, in the exact layout the
   * account contract verifies (without its `[version, scheme]` header). SLH-DSA
   * takes seconds. Absent exactly when {@link KmsPort.derivePqPublicKey} is.
   */
  readonly signPqHash?: (
    mnemonic: string,
    scheme: PqScheme,
    ladderIndex: number,
    messageHash: string,
    passphrase?: string,
  ) => Promise<readonly string[]>;
  /**
   * The Starknet L1 key and address of `scheme` at `accountIndex`, derived
   * inside Krusty from the phrase on L1's own path, so it shares no key with
   * a Starknet account. Returns public values only. Absent when the loaded
   * Krusty build has no L1 exports: every caller treats absence as "Starknet
   * L1 unavailable" and fails closed.
   */
  readonly deriveL1Account?: (
    mnemonic: string,
    scheme: L1Scheme,
    accountIndex: number,
    passphrase?: string,
  ) => Promise<L1AccountKey>;
  readonly openNostrApplicationData: (
    mnemonic: string,
    addressIndex: number,
    accountIndex: number,
    eventJson: string,
    passphrase?: string,
  ) => Promise<NostrApplicationData>;
  readonly validateMnemonic: (mnemonic: string) => Promise<boolean>;
  readonly wrapNostrApplicationData: (
    mnemonic: string,
    addressIndex: number,
    accountIndex: number,
    recipientPublicKey: string,
    identifier: string,
    content: string,
    passphrase?: string,
  ) => Promise<string>;
};
