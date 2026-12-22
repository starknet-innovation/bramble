/**
 * Pure vault migrations. Every branch must be deterministic and tested.
 */
import { WalletError } from "@bramble/core/errors";
import { isRecord } from "@bramble/core/json";
import {
  canonicalAccountId,
  canonicalLegacyAccountRef,
  type LegacyAccountRef,
} from "@bramble/wallet-model/accounts";
import { canonicalFelt } from "@bramble/wallet-model/networks";
import {
  CURRENT_SCHEMA_VERSION,
  isVaultV1,
  isVaultV2,
  isVaultV3,
  isVaultV4,
  isVaultV5,
  isVaultV6,
  isVaultV7,
  isVaultV8,
  isVaultV9,
  isVaultV10,
  isVaultV11,
  isVaultV12,
  isVaultV13,
  isVaultV14,
  isVaultV15,
  isVaultV16,
  type Vault,
  type VaultV4,
  type VaultV5,
  type VaultV6,
} from "./schema";

/**
 * Current schema version re-exported for migration tests and callers.
 */
export { CURRENT_SCHEMA_VERSION } from "./schema";

const isLegacyEmptyVault = (value: unknown): boolean =>
  isRecord(value) && Reflect.ownKeys(value).length === 0;

/**
 * Deterministic schema migration from one numbered vault version to the next.
 */
export type VaultMigrationStep = {
  readonly fromVersion: number;
  readonly migrate: (value: unknown) => unknown;
  readonly toVersion: number;
};

/**
 * Ordered vault migration plan. Add one adjacent step per schema version.
 */
export const VAULT_MIGRATIONS: readonly VaultMigrationStep[] = [
  {
    fromVersion: 0,
    migrate(value) {
      if (value === null || value === undefined || isLegacyEmptyVault(value)) {
        return {
          accounts: [],
          activeAccountId: null,
          originGrants: [],
          schemaVersion: 1,
          signingKeys: [],
        };
      }
      throw new WalletError("Unsupported vault schema");
    },
    toVersion: 1,
  },
  {
    fromVersion: 1,
    migrate(value) {
      if (!isVaultV1(value)) {
        throw new WalletError("Unsupported vault schema");
      }
      return { ...value, mnemonic: null, schemaVersion: 2 };
    },
    toVersion: 2,
  },
  {
    fromVersion: 2,
    // The Ledger account variant is additive: a stored v2 vault cannot contain a
    // keyless account, so this rewrites nothing but the version stamp. It stays
    // deterministic and validates the source shape before bumping.
    migrate(value) {
      if (!isVaultV2(value)) {
        throw new WalletError("Unsupported vault schema");
      }
      return { ...value, schemaVersion: 3 };
    },
    toVersion: 3,
  },
  {
    fromVersion: 3,
    // Optional account secrets are new in v4. Existing accounts have none, so
    // the only valid deterministic migration is an empty encrypted collection.
    migrate(value) {
      if (!isVaultV3(value)) {
        throw new WalletError("Unsupported vault schema");
      }
      return { ...value, accountSecrets: [], schemaVersion: 4 };
    },
    toVersion: 4,
  },
  {
    fromVersion: 4,
    // Account ids used to admit leading-zero aliases. Rebuild every identity
    // and dependent reference through the shared canonicalizer. Ambiguous
    // alias collisions remain duplicated and are rejected by the v5 validator
    // rather than silently choosing which account survives.
    migrate(value) {
      if (!isVaultV4(value)) {
        throw new WalletError("Unsupported vault schema");
      }
      return canonicalVault(value);
    },
    toVersion: 5,
  },
  {
    fromVersion: 5,
    // Every historical account was derived, deployed, and signed with
    // OpenZeppelin account semantics. Preserve every identity and dependent
    // reference while making that previously implicit invariant explicit.
    migrate(value) {
      if (!isVaultV5(value)) {
        throw new WalletError("Unsupported vault schema");
      }
      return withAccountContractTypes(value);
    },
    toVersion: 6,
  },
  {
    fromVersion: 6,
    // Bramble's first Argent account release derived every address with the
    // public key as its salt. Retain that exact historical convention while
    // allowing later imports to carry an explicit upstream deployment salt.
    migrate(value) {
      if (!isVaultV6(value)) {
        throw new WalletError("Unsupported vault schema");
      }
      return withArgentDeploymentSalts(value);
    },
    toVersion: 7,
  },
  {
    fromVersion: 7,
    // Multi-seed support: the vault gains an (initially empty) imported-seeds
    // collection; every existing HD account keeps deriving from the founding
    // phrase, so no account record changes.
    migrate(value) {
      if (!isVaultV7(value)) {
        throw new WalletError("Unsupported vault schema");
      }
      return { ...value, importedSeeds: [], schemaVersion: 8 };
    },
    toVersion: 8,
  },
  {
    fromVersion: 8,
    // v9 admits Ready's `argentx` Ledger path scheme beside Bramble's `LedgerW`.
    // No v8 writer ever produced such a record and the v8 validator refuses one,
    // so this rewrites nothing but the version stamp.
    migrate(value) {
      if (!isVaultV8(value)) {
        throw new WalletError("Unsupported vault schema");
      }
      return { ...value, schemaVersion: 9 };
    },
    toVersion: 9,
  },
  {
    fromVersion: 9,
    // v10 admits Braavos accounts, and Argent accounts at any release they could
    // have been deployed with. No v9 writer ever produced either and the v9
    // validator refuses both, so this rewrites nothing but the version stamp —
    // what the bump buys is that an older build meeting a v10 vault refuses it
    // instead of misreading records it cannot validate.
    migrate(value) {
      if (!isVaultV9(value)) {
        throw new WalletError("Unsupported vault schema");
      }
      return { ...value, schemaVersion: 10 };
    },
    toVersion: 10,
  },
  {
    fromVersion: 10,
    // v11 admits accounts derived with Ready's ETH-seeded scheme (issue 505).
    // No v10 writer ever produced the kind and the v10 validator refuses it, so
    // this rewrites nothing but the version stamp — the bump buys an older
    // build refusing a v11 vault instead of misreading records it cannot
    // validate.
    migrate(value) {
      if (!isVaultV10(value)) {
        throw new WalletError("Unsupported vault schema");
      }
      return { ...value, schemaVersion: 11 };
    },
    toVersion: 11,
  },
  {
    fromVersion: 11,
    // v12 keeps an encrypted record of the shadow-account scopes each account
    // used (#443). No v11 vault recorded any, so the only deterministic
    // migration is an empty collection. Shadow accounts from before this build
    // are not in it and are not reachable from it at all: this build derives
    // every scope under the new `bramble/strk20-shadow-account/v1` domain and
    // drops the old `subaccountAnonymizerAddress` setting, so neither a site
    // nor this wallet can name an old-domain account again. Only users who set
    // an anonymizer by hand on v0.8.0–v0.10.5 (none was bundled) can have
    // funded one; recovering it needs an old build plus that old anonymizer.
    migrate(value) {
      if (!isVaultV11(value)) {
        throw new WalletError("Unsupported vault schema");
      }
      return { ...value, schemaVersion: 12, shadowAccountScopes: [] };
    },
    toVersion: 12,
  },
  {
    fromVersion: 12,
    // v13 retains one shared STRK20 viewing key per multisig, chain, and pool
    // (#826). No v12 vault had one: the key is created on this build and shared
    // over Nostr, so the only deterministic migration is two empty collections.
    migrate(value) {
      if (!isVaultV12(value)) {
        throw new WalletError("Unsupported vault schema");
      }
      return {
        ...value,
        multisigStrk20KeyConflicts: [],
        multisigStrk20ViewingKeys: [],
        schemaVersion: 13,
      };
    },
    toVersion: 13,
  },
  {
    fromVersion: 13,
    migrate(value) {
      if (!isVaultV13(value)) throw new WalletError("Unsupported vault schema");
      // No inference from derivation, seed bindings, class or deployment.
      return { ...value, schemaVersion: 14 };
    },
    toVersion: 14,
  },
  {
    fromVersion: 14,
    // v15 records each protected account's post-quantum signer (issue 1140).
    // No v14 vault had one, so the migration adds nothing and infers nothing.
    migrate(value) {
      if (!isVaultV14(value)) throw new WalletError("Unsupported vault schema");
      return { ...value, schemaVersion: 15 };
    },
    toVersion: 15,
  },
  {
    fromVersion: 15,
    // v16 records Starknet L1 accounts (issue 1230). No v15 vault had one, so
    // the migration adds nothing and derives nothing.
    migrate(value) {
      if (!isVaultV15(value)) throw new WalletError("Unsupported vault schema");
      return { ...value, schemaVersion: 16 };
    },
    toVersion: 16,
  },
];

const requiredAccountId = (value: string): string => {
  const canonical = canonicalAccountId(value);
  if (canonical === null) {
    throw new WalletError("Unsupported vault schema");
  }
  return canonical;
};

const requiredAccount = (value: LegacyAccountRef): LegacyAccountRef => {
  const canonical = canonicalLegacyAccountRef(value);
  if (canonical === null) {
    throw new WalletError("Unsupported vault schema");
  }
  return canonical;
};

const withAccountContractTypes = (value: VaultV5): unknown => ({
  ...value,
  accounts: value.accounts.map((account) => ({
    accountContractType: "openzeppelin" as const,
    ...account,
  })),
  schemaVersion: 6,
});

const withArgentDeploymentSalts = (value: VaultV6): unknown => ({
  ...value,
  accounts: value.accounts.map((account) =>
    account.accountContractType === "argent"
      ? { ...account, deploymentSalt: account.publicKeyX }
      : account,
  ),
  schemaVersion: 7,
});

const canonicalVault = (value: VaultV4): unknown => ({
  ...value,
  accounts: value.accounts.map(requiredAccount),
  accountSecrets: value.accountSecrets.map((secret) => ({
    ...secret,
    accountId: requiredAccountId(secret.accountId),
  })),
  activeAccountId: value.activeAccountId === null ? null : requiredAccountId(value.activeAccountId),
  originGrants: value.originGrants.map((grant) => ({
    ...grant,
    accountIds: [...new Set(grant.accountIds.map(requiredAccountId))],
  })),
  schemaVersion: 5,
  signingKeys: value.signingKeys.map((signingKey) => ({
    accountId: requiredAccountId(signingKey.accountId),
    privateKey: canonicalFelt(signingKey.privateKey) ?? signingKey.privateKey,
  })),
});

const schemaVersionOf = (value: unknown): number | null => {
  if (value === null || value === undefined || isLegacyEmptyVault(value)) {
    return 0;
  }

  if (isRecord(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, "schemaVersion");
    if (
      descriptor?.enumerable === true &&
      "value" in descriptor &&
      Number.isSafeInteger(descriptor.value) &&
      Number(descriptor.value) >= 0
    ) {
      return Number(descriptor.value);
    }
  }

  return null;
};

const migrationFrom = (version: number): VaultMigrationStep | undefined =>
  VAULT_MIGRATIONS.find((migration) => migration.fromVersion === version);

/**
 * Migrates unknown decrypted vault data to the current schema or fails closed.
 */
export const migrateVault = (value: unknown): Vault => {
  if (isVaultV16(value)) {
    return value;
  }

  const startVersion = schemaVersionOf(value);
  if (startVersion === null || startVersion > CURRENT_SCHEMA_VERSION) {
    throw new WalletError("Unsupported vault schema");
  }

  let migrated: unknown = value;
  for (let version = startVersion; version < CURRENT_SCHEMA_VERSION; version += 1) {
    const migration = migrationFrom(version);
    if (!migration || migration.toVersion !== version + 1) {
      throw new WalletError("Unsupported vault schema");
    }
    migrated = migration.migrate(migrated);
  }

  if (!isVaultV16(migrated)) {
    throw new WalletError("Unsupported vault schema");
  }

  return migrated;
};
