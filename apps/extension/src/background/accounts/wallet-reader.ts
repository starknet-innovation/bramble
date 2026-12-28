/**
 * The narrow wallet service surface background message dispatch consumes, and
 * the adapter that produces it from the privileged vault service (which may
 * have failed to construct).
 *
 * The contract and its only implementation live together so a method cannot be
 * added to one without the other. Every method fails closed with "wallet
 * unavailable" when the service is null, except `status`, which reports an
 * unavailable-but-defined status so the UI can render a locked shell instead of
 * erroring. Holds no state and no secrets; it only forwards already-validated
 * inputs to the service behind the vault boundary.
 */

import type { AccountDerivationInput } from "@bramble/vault/accounts";
import type { NostrApplicationData } from "@bramble/vault/kms-port";
import type {
  MultisigStrk20KeyAccept,
  MultisigStrk20KeyAuthorization,
  MultisigStrk20KeyOffer,
  MultisigStrk20KeyRemoval,
  MultisigStrk20KeyRequest,
  MultisigStrk20KeyState,
} from "@bramble/vault/multisig-strk20-key";
import type { Vault } from "@bramble/vault/schema";
import type {
  AddDerivedAccountInput,
  AddLedgerAccountInput,
  ConnectedSite,
  CreateKeyVaultInput,
  CreateLedgerVaultInput,
  CreateVaultAccountInput,
  DeriveLedgerAccountsInput,
  EnsureNetworkAccountInput,
  ImportRawKeyAccountInput,
  OpenNostrApplicationDataBatchInput,
  OpenNostrApplicationDataInput,
  OriginGrantInput,
  PreviewImportedAccountInput,
  RevokeOriginInput,
  SetActiveAccountInput,
  SignHashInput,
  WalletStatus as VaultStatus,
  WalletVaultService,
  WrapNostrApplicationDataBatchInput,
  WrapNostrApplicationDataInput,
} from "@bramble/vault/service";
import type {
  ListShadowAccountScopesInput,
  RecordShadowAccountScopeInput,
  RecoverVaultAccountsInput,
} from "@bramble/vault/service-types";
import type { ShadowAccountScopeRef } from "@bramble/vault/shadow-account-scopes";
import type { AccountRef, LedgerAccountRef } from "@bramble/wallet-model/accounts";
import type { StarkSignature } from "@bramble/wallet-model/signing";

/**
 * Narrow wallet service surface consumed by background message dispatch.
 */
export type WalletStatusReader = Partial<
  Pick<
    WalletVaultService,
    | "createPqAccount"
    | "preparePqSigner"
    | "previewPqAccount"
    | "clearPqPending"
    | "markPqPending"
    | "readPqPending"
    | "readPqSigners"
    | "readPqState"
    | "recordPqSigner"
    | "signAccountHash"
  >
> & {
  readonly addDerivedAccount: (input: AddDerivedAccountInput) => Promise<AccountRef>;
  /** Stores a co-owner's multisig viewing key. Optional only for partial test stubs. */
  readonly acceptMultisigStrk20Key?: (
    input: MultisigStrk20KeyAuthorization & MultisigStrk20KeyOffer,
  ) => Promise<MultisigStrk20KeyAccept>;
  /** Creates the multisig viewing key when absent. Optional only for partial test stubs. */
  readonly createMultisigStrk20Key?: (
    input: MultisigStrk20KeyAuthorization & MultisigStrk20KeyRequest,
  ) => Promise<"created" | "held">;
  /** Forgets this wallet's copy of a multisig viewing key. Optional for partial stubs. */
  readonly forgetMultisigStrk20Key?: (
    input: MultisigStrk20KeyAuthorization & MultisigStrk20KeyRequest,
  ) => Promise<boolean>;
  /** Forgets every key and conflict mark for one multisig. Optional for partial stubs. */
  readonly forgetMultisigStrk20Keys?: (input: MultisigStrk20KeyRemoval) => Promise<boolean>;
  /** Whether any viewing key is held for one multisig. Optional for partial stubs. */
  readonly holdsMultisigStrk20Key?: WalletVaultService["holdsMultisigStrk20Key"];
  /** Reports whether the multisig viewing key is held. The key is not returned. */
  readonly multisigStrk20KeyStatus?: (
    input: MultisigStrk20KeyRequest,
  ) => Promise<MultisigStrk20KeyState>;
  /** Gift-wrap plaintext for the stored key. Callers must not log or return it. */
  readonly packageMultisigStrk20Key?: (input: MultisigStrk20KeyRequest) => Promise<string | null>;
  /** Stores a keyless Ledger account; optional only for partial test stubs. */
  readonly addLedgerAccount?: (input: AddLedgerAccountInput) => Promise<LedgerAccountRef>;
  readonly createAccount: (input: CreateVaultAccountInput) => Promise<AccountRef>;
  /** Creates a phrase-less vault from one raw key; fails closed over an existing vault. */
  readonly createKeyVault?: (input: CreateKeyVaultInput) => Promise<AccountRef>;
  /** Creates a mnemonic-less Ledger vault; fails closed over an existing vault. */
  readonly createLedgerVault?: (input: CreateLedgerVaultInput) => Promise<LedgerAccountRef>;
  /** Derives Ledger picker candidates; optional only for partial test stubs. */
  readonly deriveLedgerAccounts?: (
    input: DeriveLedgerAccountsInput,
  ) => Promise<readonly LedgerAccountRef[]>;
  /**
   * Derives the account-scoped STRK20 viewing key inside the vault boundary.
   * Optional only for partial test stubs; production fails closed when absent.
   */
  readonly deriveStrk20ViewingKey?: (input: {
    readonly accountId: string;
    readonly chainId: string;
    readonly poolAddress: string;
    readonly vaultPassphrase: string;
  }) => Promise<string>;
  /**
   * Whether a Ready account's stored key predates Krusty 3.0's Argent X fix.
   * Public-key comparison inside the vault. Optional only for partial stubs.
   */
  readonly hasPreFixReadyKey?: (input: {
    readonly accountId: string;
    readonly vaultPassphrase: string;
  }) => Promise<boolean>;
  readonly ensureNetworkAccount: (input: EnsureNetworkAccountInput) => Promise<AccountRef>;
  readonly generateMnemonic: () => Promise<string>;
  /** Derives only the wallet-level public Nostr identity. */
  readonly nostrPublicKey?: (vaultPassphrase: string) => Promise<string>;
  /** Opens one authenticated NIP-59 application event inside Krusty. */
  readonly openNostrApplicationData?: (
    input: OpenNostrApplicationDataInput,
  ) => Promise<NostrApplicationData>;
  /** Opens a bounded Nostr inbox with one encrypted-vault read. */
  readonly openNostrApplicationDataBatch?: (
    input: OpenNostrApplicationDataBatchInput,
  ) => Promise<readonly (NostrApplicationData | null)[]>;
  /**
   * Imports an account from a raw private key. Optional on this narrow dispatch
   * type so partial test stubs stay valid; the wired vault service always
   * provides it.
   */
  readonly importRawKeyAccount?: (input: ImportRawKeyAccountInput) => Promise<AccountRef>;
  /** Imports selected accounts from another phrase; optional only for partial test stubs. */
  readonly importSeedAccounts?: (
    input: RecoverVaultAccountsInput,
  ) => Promise<readonly AccountRef[]>;
  /** Derives public metadata without writing; optional only for partial test stubs. */
  readonly previewAccount?: (input: AccountDerivationInput) => Promise<AccountRef>;
  /** Public viewing key a phrase account would register; optional only for partial test stubs. */
  readonly previewStrk20ViewingPublicKey?: (
    input: AccountDerivationInput & { readonly chainId: string; readonly poolAddress: string },
  ) => Promise<string>;
  /** Raw-key import address and viewing public key; optional only for partial test stubs. */
  readonly previewImportedStrk20ViewingPublicKey?: WalletVaultService["previewImportedStrk20ViewingPublicKey"];
  /**
   * Public viewing key a stored account would register. Optional only for
   * partial test stubs; a privacy check without it retries rather than guessing.
   */
  readonly previewStoredStrk20ViewingPublicKey?: WalletVaultService["previewStoredStrk20ViewingPublicKey"];
  /** Derives a raw key's public account without writing; optional only for partial test stubs. */
  readonly previewImportedAccount?: (input: PreviewImportedAccountInput) => Promise<AccountRef>;
  /**
   * Records a used shadow-account scope in the encrypted vault (#443). Optional
   * only for partial test stubs; every shadow-account path fails closed
   * without it, because an unrecorded shadow account cannot be recovered.
   */
  readonly recordShadowAccountScope?: (input: RecordShadowAccountScopeInput) => Promise<void>;
  /**
   * Whether a scope record would be accepted now, without writing. Optional
   * only for partial test stubs; without it the request is still refused at
   * record time, after approval.
   */
  readonly canRecordShadowAccountScope?: (input: RecordShadowAccountScopeInput) => Promise<boolean>;
  /** Lists recorded shadow-account scopes; optional only for partial test stubs. */
  readonly listShadowAccountScopes?: (
    input: ListShadowAccountScopesInput,
  ) => Promise<readonly ShadowAccountScopeRef[]>;
  /** Atomically restores a confirmed set of phrase-derived accounts. */
  readonly recoverAccounts?: (input: RecoverVaultAccountsInput) => Promise<readonly AccountRef[]>;
  /**
   * Krusty mnemonic check for onboarding. Optional only for partial test stubs;
   * production fails closed when absent.
   */
  readonly validateMnemonic?: (mnemonic: string) => Promise<boolean>;
  readonly getGrantedAccounts: (
    origin: string,
    vaultPassphrase: string,
  ) => Promise<readonly AccountRef[]>;
  readonly grantOrigin: (input: OriginGrantInput) => Promise<readonly AccountRef[]>;
  readonly readVault: (vaultPassphrase: string) => Promise<Vault>;
  /**
   * Checks a vault awaiting recovery without writing. See
   * `WalletVaultService.assertRecoverableVault`. Optional only for partial test
   * stubs; the handler fails closed without it.
   */
  readonly assertRecoverableVault?: (vaultPassphrase: string) => Promise<void>;
  /**
   * Accepts a vault awaiting recovery; see `WalletVaultService.recoverUnverifiedVault`.
   * Optional only for partial test stubs; the handler fails closed without it.
   */
  readonly recoverUnverifiedVault?: (vaultPassphrase: string) => Promise<void>;
  /** Removes origin grants; optional only for partial test stubs. */
  readonly revokeOrigin?: (input: RevokeOriginInput) => Promise<readonly ConnectedSite[]>;
  readonly setActiveAccount: (input: SetActiveAccountInput) => Promise<AccountRef>;
  readonly signHash: (input: SignHashInput) => Promise<StarkSignature>;
  readonly status: () => Promise<VaultStatus>;
  /** Creates one recipient-specific NIP-59 event inside Krusty. */
  readonly wrapNostrApplicationData?: (input: WrapNostrApplicationDataInput) => Promise<string>;
  /** Creates a bounded recipient batch with one encrypted-vault read. */
  readonly wrapNostrApplicationDataBatch?: (
    input: WrapNostrApplicationDataBatchInput,
  ) => Promise<readonly (string | null)[]>;
};

/**
 * Wraps the (possibly null) vault service in the dispatcher's reader interface.
 */
export const createWalletReader = (
  service: Promise<WalletVaultService | null>,
): WalletStatusReader => {
  const required = async (): Promise<WalletVaultService> => {
    const resolved = await service;
    if (!resolved) {
      throw new Error("wallet unavailable");
    }
    return resolved;
  };
  return {
    async acceptMultisigStrk20Key(input) {
      return (await required()).acceptMultisigStrk20Key(input);
    },
    async addDerivedAccount(input) {
      return (await required()).addDerivedAccount(input);
    },
    async createMultisigStrk20Key(input) {
      return (await required()).createMultisigStrk20Key(input);
    },
    // Post-quantum methods (issue 1140): forwarded like every other method,
    // so the background's quantum paths reach the vault in the built extension.
    async createPqAccount(input) {
      return (await required()).createPqAccount(input);
    },
    async preparePqSigner(input) {
      return (await required()).preparePqSigner(input);
    },
    async previewPqAccount(input) {
      return (await required()).previewPqAccount(input);
    },
    async readPqSigners(vaultPassphrase) {
      return (await required()).readPqSigners(vaultPassphrase);
    },
    async readPqPending(vaultPassphrase) {
      return (await required()).readPqPending(vaultPassphrase);
    },
    async readPqState(input) {
      return (await required()).readPqState(input);
    },
    async markPqPending(input) {
      return (await required()).markPqPending(input);
    },
    async clearPqPending(input) {
      return (await required()).clearPqPending(input);
    },
    async recordPqSigner(input) {
      return (await required()).recordPqSigner(input);
    },
    async signAccountHash(input) {
      return (await required()).signAccountHash(input);
    },
    async forgetMultisigStrk20Key(input) {
      return (await required()).forgetMultisigStrk20Key(input);
    },
    async forgetMultisigStrk20Keys(input) {
      return (await required()).forgetMultisigStrk20Keys(input);
    },
    async holdsMultisigStrk20Key(input) {
      return (await required()).holdsMultisigStrk20Key(input);
    },
    async multisigStrk20KeyStatus(input) {
      return (await required()).multisigStrk20KeyStatus(input);
    },
    async packageMultisigStrk20Key(input) {
      return (await required()).packageMultisigStrk20Key(input);
    },
    async addLedgerAccount(input) {
      return (await required()).addLedgerAccount(input);
    },
    async createAccount(input) {
      return (await required()).createAccount(input);
    },
    async createKeyVault(input) {
      return (await required()).createKeyVault(input);
    },
    async createLedgerVault(input) {
      return (await required()).createLedgerVault(input);
    },
    async deriveLedgerAccounts(input) {
      return (await required()).deriveLedgerAccounts(input);
    },
    async deriveStrk20ViewingKey(input) {
      return (await required()).deriveStrk20ViewingKey(input);
    },
    async hasPreFixReadyKey(input) {
      return (await required()).hasPreFixReadyKey(input);
    },
    async ensureNetworkAccount(input) {
      return (await required()).ensureNetworkAccount(input);
    },
    async generateMnemonic() {
      return (await required()).generateMnemonic();
    },
    async nostrPublicKey(vaultPassphrase) {
      return (await required()).nostrPublicKey(vaultPassphrase);
    },
    async openNostrApplicationData(input) {
      return (await required()).openNostrApplicationData(input);
    },
    async openNostrApplicationDataBatch(input) {
      return (await required()).openNostrApplicationDataBatch(input);
    },
    async getGrantedAccounts(origin, vaultPassphrase) {
      return (await required()).getGrantedAccounts(origin, vaultPassphrase);
    },
    async grantOrigin(input) {
      return (await required()).grantOrigin(input);
    },
    async importRawKeyAccount(input) {
      return (await required()).importRawKeyAccount(input);
    },
    async importSeedAccounts(input) {
      return (await required()).importSeedAccounts(input);
    },
    async previewAccount(input) {
      return (await required()).previewAccount(input);
    },
    async previewStrk20ViewingPublicKey(input) {
      return (await required()).previewStrk20ViewingPublicKey(input);
    },
    async previewImportedStrk20ViewingPublicKey(input) {
      return (await required()).previewImportedStrk20ViewingPublicKey(input);
    },
    async previewStoredStrk20ViewingPublicKey(input) {
      return (await required()).previewStoredStrk20ViewingPublicKey(input);
    },
    async previewImportedAccount(input) {
      return (await required()).previewImportedAccount(input);
    },
    async recoverAccounts(input) {
      return (await required()).recoverAccounts(input);
    },
    async recordShadowAccountScope(input) {
      return (await required()).recordShadowAccountScope(input);
    },
    async canRecordShadowAccountScope(input) {
      return (await required()).canRecordShadowAccountScope(input);
    },
    async listShadowAccountScopes(input) {
      return (await required()).listShadowAccountScopes(input);
    },
    async validateMnemonic(mnemonic) {
      return (await required()).validateMnemonic(mnemonic);
    },
    async readVault(vaultPassphrase) {
      return (await required()).readVault(vaultPassphrase);
    },
    async assertRecoverableVault(vaultPassphrase) {
      return (await required()).assertRecoverableVault(vaultPassphrase);
    },
    async recoverUnverifiedVault(vaultPassphrase) {
      return (await required()).recoverUnverifiedVault(vaultPassphrase);
    },
    async revokeOrigin(input) {
      return (await required()).revokeOrigin(input);
    },
    async setActiveAccount(input) {
      return (await required()).setActiveAccount(input);
    },
    async signHash(input) {
      return (await required()).signHash(input);
    },
    async status() {
      const resolved = await service;
      return resolved
        ? resolved.status()
        : { accountCount: 0, activeAccountId: null, hasVault: false, locked: true, ready: false };
    },
    async wrapNostrApplicationData(input) {
      return (await required()).wrapNostrApplicationData(input);
    },
    async wrapNostrApplicationDataBatch(input) {
      return (await required()).wrapNostrApplicationDataBatch(input);
    },
  };
};

/**
 * Lazily loads the public account inventory used for gateway account
 * attribution (`requestAccountAnalytics`). Reads the unlocked vault only when
 * called, so a request that names no candidate account never waits on it.
 * Returns null when locked, when the service is unavailable, or when the
 * session changed during the read; only account refs and provenance leave.
 */
export const analyticsInventoryLoader =
  (service: Promise<WalletVaultService | null>, peekPassphrase: () => string | null) =>
  async (): Promise<{
    readonly accounts: Vault["accounts"];
    readonly provenance: NonNullable<Vault["accountProvenance"]>;
  } | null> => {
    const passphrase = peekPassphrase();
    const vault = passphrase ? await (await service)?.readVault(passphrase) : undefined;
    if (!vault || peekPassphrase() !== passphrase) return null;
    return { accounts: vault.accounts, provenance: vault.accountProvenance ?? {} };
  };
