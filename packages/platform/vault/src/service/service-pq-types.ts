/**
 * Types of the post-quantum vault methods (issue 1140), split from
 * service-pq.ts so the service type can name them without an import cycle.
 */
import type { DerivedAccountRef, RecoverableAccountRef } from "@bramble/wallet-model/accounts";
import type { StarknetNetworkId } from "@bramble/wallet-model/networks";
import type { PqScheme, PqSignerRef } from "@bramble/wallet-model/post-quantum";
import type { PqPendingActivation, PqPendingActivations, PqSigners } from "../schema/schema-pq";

/** A new post-quantum signer and the proof the contract checks before using it. */
type PreparedPqSigner = {
  readonly proof: readonly string[];
  readonly publicKey: readonly string[];
};

/** Post-quantum vault methods, composed into the wallet vault service. */
export type PqVaultMethods = {
  /**
   * Adds a new protected account (hybrid mode) at the next free index of the
   * stored phrase: its address is the post-quantum class's, its signer is
   * recorded at once (the address commits to the key) and it becomes active.
   * Refused before any write when the vault has no phrase or the network has
   * no post-quantum class. The account still needs its first deployment.
   */
  readonly createPqAccount: (input: {
    readonly networkId: StarknetNetworkId;
    readonly scheme: PqScheme;
    readonly vaultPassphrase: string;
  }) => Promise<DerivedAccountRef>;
  /**
   * Read-only discovery preview of the created protected account at a
   * coordinate of `mnemonic`: its address and the post-quantum key of
   * `scheme` it commits to. Stateless like `previewAccount`; refused when
   * Krusty has no post-quantum signer or the network no post-quantum class.
   */
  readonly previewPqAccount: (input: {
    readonly accountIndex: number;
    readonly mnemonic: string;
    readonly networkId: StarknetNetworkId;
    readonly scheme: PqScheme;
  }) => Promise<{ readonly account: RecoverableAccountRef; readonly publicKey: readonly string[] }>;
  /** The recorded signer of every protected account. */
  readonly readPqSigners: (vaultPassphrase: string) => Promise<PqSigners>;
  /** Turn-ons broadcast but not yet settled against the chain, by account id. */
  readonly readPqPending: (vaultPassphrase: string) => Promise<PqPendingActivations>;
  /**
   * Records a turn-on the moment it is broadcast, so the account signs nothing
   * Stark-only until it is settled. Re-derives the key and refuses a record
   * whose key is not this account's key for that scheme.
   */
  readonly markPqPending: (input: {
    readonly accountId: string;
    readonly pending: PqPendingActivation;
    readonly vaultPassphrase: string;
  }) => Promise<void>;
  /**
   * Drops a pending turn-on that reverted, was rejected or expired. Only the
   * record for that exact transaction is dropped; a later one stays.
   */
  readonly clearPqPending: (input: {
    readonly accountId: string;
    readonly transactionHash: string;
    readonly vaultPassphrase: string;
  }) => Promise<void>;
  /**
   * Derives the account's post-quantum key for `scheme` and signs the
   * proof-of-possession message for `chainId`. Writes nothing: the signer is
   * recorded only after the chain confirms protection.
   */
  readonly preparePqSigner: (input: {
    readonly accountId: string;
    readonly chainId: string;
    readonly scheme: PqScheme;
    readonly vaultPassphrase: string;
  }) => Promise<PreparedPqSigner>;
  /**
   * Records a signer the chain has confirmed, settling any pending turn-on of
   * the account in the same write. Re-derives the key and refuses a record
   * whose public key is not this account's key for that scheme.
   */
  readonly recordPqSigner: (input: {
    readonly accountId: string;
    readonly signer: PqSignerRef;
    readonly vaultPassphrase: string;
  }) => Promise<void>;
  /**
   * The full account signature `[1, scheme, (r, s)?, ...pq]` for a protected
   * account. Throws for an account with no recorded signer; SLH-DSA signing
   * takes seconds.
   */
  readonly signAccountHash: (input: {
    readonly accountId: string;
    readonly messageHash: string;
    readonly vaultPassphrase: string;
  }) => Promise<readonly string[]>;
};
