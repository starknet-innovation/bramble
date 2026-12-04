/**
 * Vault- and account-creation writes, split from service.ts on the size
 * budget. Background-only like its owner: every method validates through the
 * caller-supplied snapshot reader (which enforces the passphrase), derives via
 * Krusty KMS, and fails closed — first-run creators refuse to write over an
 * existing vault, and duplicate account ids are rejected before any write.
 * Those refusals are `RefusedBeforeWrite`, so the network-mutation guard keeps
 * the session unlocked for them rather than signing the user out.
 */

import { RefusedBeforeWrite, WalletError } from "@bramble/core/errors";
import { type DerivedAccountRef, NO_RECOVERY_PHRASE_REFUSAL } from "@bramble/wallet-model/accounts";
import {
  canonicalFelt,
  isNonZeroStarkFieldElement,
  type StarknetNetworkId,
} from "@bramble/wallet-model/networks";
import {
  deriveAccount,
  deriveImportedAccount,
  deriveLedgerAccount,
  deriveLedgerAccountRefs,
  nextAccountIndex,
  requireOwnLadderAccount,
} from "../accounts/accounts";
import type { EncryptedStore } from "../encrypted-store";
import type { KmsPort } from "../kms-port";
import { CURRENT_SCHEMA_VERSION, isVaultV15, type Vault } from "../schema/schema";
import type { ImportRawKeyAccountInput, WalletVaultService } from "./service-types";
import { requireVaultCapacity } from "./vault-capacity";

/**
 * Validates and persists a vault snapshot. Refuses to write anything that is
 * not a well-formed current-schema vault, so a buggy caller can never persist
 * a partial or downgraded shape, and names a vault past its capacity before
 * any storage is touched. `beforeCommit` runs after encryption, immediately
 * before the envelope's commit starts; throwing there abandons the write with
 * none of it stored. (Reading the previous envelope first may repair its
 * commit records, as any read does.)
 */
export const writeVault = async (
  encryptedStore: EncryptedStore,
  vault: Vault,
  vaultPassphrase: string,
  beforeCommit?: () => void,
): Promise<void> => {
  requireVaultCapacity(vault);
  if (!isVaultV15(vault)) {
    throw new WalletError("Invalid vault");
  }
  await encryptedStore.write(vault, vaultPassphrase, beforeCommit);
};

// The address an address import stores (issue 779), canonical; undefined for
// a derived import. A class without an address, or an address with a release
// list, is refused: neither says which one account to store.
const pastedAddress = (input: Omit<ImportRawKeyAccountInput, "vaultPassphrase">) => {
  if (input.address === undefined && input.classHash === undefined) return undefined;
  const address = input.address === undefined ? null : canonicalFelt(input.address);
  if (
    address === null ||
    !isNonZeroStarkFieldElement(address) ||
    input.classHash === undefined ||
    input.classHashes !== undefined
  ) {
    throw new RefusedBeforeWrite("Invalid account address");
  }
  return address;
};

// Derives one account per picked release (the family default when none is
// named) from a single raw key, refusing any id already stored or picked twice
// before anything is written. Every account signs with the same key. An
// address import derives its key at the recorded class and keeps the address.
const deriveRawKeyAccounts = async (
  kms: KmsPort,
  input: Omit<ImportRawKeyAccountInput, "vaultPassphrase">,
  stored: Vault["accounts"],
): Promise<readonly Awaited<ReturnType<typeof deriveImportedAccount>>[]> => {
  const derived: Awaited<ReturnType<typeof deriveImportedAccount>>[] = [];
  const address = pastedAddress(input);
  const classes = address === undefined ? (input.classHashes ?? [undefined]) : [input.classHash];
  for (const classHash of classes) {
    const keyed = await deriveImportedAccount(kms, {
      accountContractType: input.accountContractType,
      ...(classHash === undefined ? {} : { classHash }),
      ...(input.deploymentSalt === undefined ? {} : { deploymentSalt: input.deploymentSalt }),
      networkId: input.networkId,
      privateKey: input.privateKey,
    });
    const result =
      address === undefined
        ? keyed
        : {
            ...keyed,
            account: { ...keyed.account, address, id: `${keyed.account.networkId}:${address}` },
          };
    const id = result.account.id;
    if (stored.some((account) => account.id === id) || derived.some((d) => d.account.id === id)) {
      throw new RefusedBeforeWrite("Account already exists");
    }
    derived.push(result);
  }
  return derived;
};

type VaultCreationDeps = {
  readonly encryptedStore: EncryptedStore;
  readonly kms: KmsPort;
  readonly readVaultSnapshot: (vaultPassphrase: string) => Promise<Vault>;
};

type VaultCreationMethods = Pick<
  WalletVaultService,
  | "addDerivedAccount"
  | "addLedgerAccount"
  | "createAccount"
  | "createKeyVault"
  | "createLedgerVault"
  | "deriveLedgerAccounts"
  | "importRawKeyAccount"
>;

/**
 * The next free HD account on a network. An index whose derived account is
 * already in the vault under another derivation, such as the raw-key import
 * of that same key, is skipped rather than refused (Sherlock 226): refusing
 * it left every later account on the network failing on the same index. Each
 * skip matches a distinct stored account, so the walk ends within their count.
 * Throws `RefusedBeforeWrite` when no index is free; derives keys, writes nothing.
 */
export const deriveNextFreeAccount = async (
  kms: VaultCreationDeps["kms"],
  vault: Vault,
  input: Omit<Parameters<typeof deriveAccount>[1], "accountIndex" | "networkId"> & {
    readonly networkId: StarknetNetworkId;
  },
): Promise<{ readonly account: DerivedAccountRef; readonly privateKey: string }> => {
  const taken = new Set<number>();
  for (let attempt = 0; attempt <= vault.accounts.length; attempt += 1) {
    const accountIndex = nextAccountIndex(vault.accounts, input.networkId, undefined, taken);
    const { account: derived, privateKey } = await deriveAccount(kms, { ...input, accountIndex });
    const account = requireOwnLadderAccount(derived);
    if (!vault.accounts.some((stored) => stored.id === account.id)) {
      return { account, privateKey };
    }
    taken.add(accountIndex);
  }
  throw new RefusedBeforeWrite("Account already exists");
};

/**
 * The service methods that create vaults or add accounts. Split from the main
 * factory purely by size budget; trust boundaries and failure behavior are
 * unchanged and documented on {@link WalletVaultService}.
 */
export const vaultCreationMethods = ({
  encryptedStore,
  kms,
  readVaultSnapshot,
}: VaultCreationDeps): VaultCreationMethods => ({
  async addDerivedAccount(input) {
    const vault = await readVaultSnapshot(input.vaultPassphrase);
    if (!vault.mnemonic) {
      throw new RefusedBeforeWrite(NO_RECOVERY_PHRASE_REFUSAL);
    }
    const { account, privateKey } = await deriveNextFreeAccount(kms, vault, {
      accountContractType: input.accountContractType,
      mnemonic: vault.mnemonic,
      networkId: input.networkId,
    });

    await writeVault(
      encryptedStore,
      {
        ...vault,
        accounts: [...vault.accounts, account],
        accountProvenance: { ...vault.accountProvenance, [account.id]: "created" },
        activeAccountId: account.id,
        signingKeys: [...vault.signingKeys, { accountId: account.id, privateKey }],
      },
      input.vaultPassphrase,
    );

    return account;
  },
  async createAccount(input) {
    const vault = await readVaultSnapshot(input.vaultPassphrase);
    // Never displace the one recovery phrase the user backed up.
    const displacesStoredSeed =
      vault.mnemonic === null ? vault.accounts.length > 0 : vault.mnemonic !== input.mnemonic;
    if (displacesStoredSeed) {
      throw new RefusedBeforeWrite("Wallet already exists");
    }
    const { account: derived, privateKey } = await deriveAccount(kms, input);
    const account = requireOwnLadderAccount(derived);

    if (vault.accounts.some((stored) => stored.id === account.id)) {
      throw new RefusedBeforeWrite("Account already exists");
    }

    await writeVault(
      encryptedStore,
      {
        ...vault,
        accounts: [...vault.accounts, account],
        accountProvenance: { ...vault.accountProvenance, [account.id]: "created" },
        activeAccountId: vault.activeAccountId ?? account.id,
        mnemonic: vault.mnemonic ?? input.mnemonic,
        schemaVersion: CURRENT_SCHEMA_VERSION,
        signingKeys: [...vault.signingKeys, { accountId: account.id, privateKey }],
      },
      input.vaultPassphrase,
    );

    return account;
  },
  async importRawKeyAccount(input) {
    const vault = await readVaultSnapshot(input.vaultPassphrase);
    const derived = await deriveRawKeyAccounts(kms, input, vault.accounts);
    const [first] = derived;
    if (!first) throw new RefusedBeforeWrite("No account to import");

    // Every picked release lands in one write: none is stored without the rest.
    await writeVault(
      encryptedStore,
      {
        ...vault,
        accounts: [...vault.accounts, ...derived.map(({ account }) => account)],
        accountProvenance: {
          ...vault.accountProvenance,
          ...Object.fromEntries(derived.map(({ account }) => [account.id, "imported" as const])),
        },
        activeAccountId: first.account.id,
        signingKeys: [
          ...vault.signingKeys,
          ...derived.map(({ account, privateKey }) => ({ accountId: account.id, privateKey })),
        ],
      },
      input.vaultPassphrase,
    );

    return first.account;
  },
  async addLedgerAccount(input) {
    const vault = await readVaultSnapshot(input.vaultPassphrase);
    const account = await deriveLedgerAccount(kms, {
      accountContractType: input.accountContractType,
      accountIndex: input.accountIndex,
      ...(input.deploymentSalt === undefined ? {} : { deploymentSalt: input.deploymentSalt }),
      networkId: input.networkId,
      publicKeyX: input.publicKeyX,
      ...(input.eip2645application ? { eip2645application: input.eip2645application } : {}),
    });
    if (vault.accounts.some((stored) => stored.id === account.id)) {
      throw new RefusedBeforeWrite("Account already exists");
    }

    // Ledger accounts have no matching signing-key entry.
    await writeVault(
      encryptedStore,
      { ...vault, accounts: [...vault.accounts, account], activeAccountId: account.id },
      input.vaultPassphrase,
    );

    return account;
  },
  async createKeyVault(input) {
    const vault = await readVaultSnapshot(input.vaultPassphrase);
    // A phrase-less imported-key vault can only be created over a fresh store.
    if (vault.accounts.length > 0 || vault.mnemonic !== null) {
      throw new RefusedBeforeWrite("Wallet already exists");
    }
    const derived = await deriveRawKeyAccounts(kms, input, []);
    const [first] = derived;
    if (!first) throw new RefusedBeforeWrite("No account to import");

    // No recovery phrase exists to retain: the vault stays mnemonic-less. The
    // vault is created holding every picked release at once.
    await writeVault(
      encryptedStore,
      {
        accounts: derived.map(({ account }) => account),
        accountProvenance: Object.fromEntries(
          derived.map(({ account }) => [account.id, "imported" as const]),
        ),
        accountSecrets: [],
        multisigStrk20KeyConflicts: [],
        multisigStrk20ViewingKeys: [],
        shadowAccountScopes: [],
        activeAccountId: first.account.id,
        importedSeeds: [],
        mnemonic: null,
        originGrants: [],
        schemaVersion: CURRENT_SCHEMA_VERSION,
        signingKeys: derived.map(({ account, privateKey }) => ({
          accountId: account.id,
          privateKey,
        })),
      },
      input.vaultPassphrase,
    );

    return first.account;
  },
  async createLedgerVault(input) {
    const vault = await readVaultSnapshot(input.vaultPassphrase);
    // A mnemonic-less Ledger vault can only be created over a fresh store.
    if (vault.accounts.length > 0 || vault.mnemonic !== null) {
      throw new RefusedBeforeWrite("Wallet already exists");
    }
    const account = await deriveLedgerAccount(kms, {
      accountContractType: input.accountContractType,
      accountIndex: input.accountIndex,
      ...(input.deploymentSalt === undefined ? {} : { deploymentSalt: input.deploymentSalt }),
      networkId: input.networkId,
      publicKeyX: input.publicKeyX,
      ...(input.eip2645application ? { eip2645application: input.eip2645application } : {}),
    });

    // Ledger stays keyless: no mnemonic and no signing-key entry.
    await writeVault(
      encryptedStore,
      {
        accounts: [account],
        accountSecrets: [],
        multisigStrk20KeyConflicts: [],
        multisigStrk20ViewingKeys: [],
        shadowAccountScopes: [],
        activeAccountId: account.id,
        importedSeeds: [],
        mnemonic: null,
        originGrants: [],
        schemaVersion: CURRENT_SCHEMA_VERSION,
        signingKeys: [],
      },
      input.vaultPassphrase,
    );

    return account;
  },
  deriveLedgerAccounts(input) {
    return deriveLedgerAccountRefs(kms, {
      accountContractType: input.accountContractType,
      ...(input.deploymentSalt === undefined ? {} : { deploymentSalt: input.deploymentSalt }),
      ...(input.eip2645application === undefined
        ? {}
        : { eip2645application: input.eip2645application }),
      entries: input.entries,
      networkId: input.networkId,
    });
  },
});
