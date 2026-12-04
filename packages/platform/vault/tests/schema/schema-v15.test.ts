/**
 * Schema v15: each protected account's post-quantum signer (issue 1140).
 *
 * Old: a v14 vault migrates with no signers and nothing else changed.
 * Current: a signer is accepted only on this wallet's own OpenZeppelin ladder
 * accounts and only in the exact recorded shape. Invalid: a signer for an
 * account the vault does not hold, or for an imported or other-family
 * account, fails the whole vault.
 */
import { describe, expect, test } from "bun:test";
import { createMemoryStore } from "@bramble/store/kv";
import { fakeKms } from "@bramble/testkit/fake-kms";
import { createEncryptedStore } from "@bramble/vault/encrypted-store";
import { migrateVault, VAULT_MIGRATIONS } from "@bramble/vault/migrations";
import { CURRENT_SCHEMA_VERSION, emptyVault, isVaultV14, isVaultV15 } from "@bramble/vault/schema";
import { createWalletVaultService } from "@bramble/vault/service";

const passphrase = "correct horse battery staple";
const mnemonic = "habit hope tip crystal because grunt nation idea electric witness alert like";
const SLH_SIGNER = {
  mode: 1,
  origin: "upgraded",
  publicKey: ["0x1", "0x2"],
  scheme: 1,
} as const;

const vaultWithAccount = async () => {
  const service = createWalletVaultService({
    encryptedStore: createEncryptedStore(createMemoryStore(), "bramble:vault"),
    kms: fakeKms(),
    migrationStore: createEncryptedStore(createMemoryStore(), "bramble:migration"),
  });
  const account = await service.createAccount({
    accountContractType: "openzeppelin",
    mnemonic,
    vaultPassphrase: passphrase,
  });
  return { account, vault: await service.readVault(passphrase) };
};

describe("schema v15 post-quantum signers", () => {
  test("is the current version, one adjacent step from v14", () => {
    expect(CURRENT_SCHEMA_VERSION).toBe(15);
    expect(VAULT_MIGRATIONS.at(-1)).toMatchObject({ fromVersion: 14, toVersion: 15 });
  });

  test("old: a v14 vault migrates with no signers and nothing else", () => {
    const old = { ...emptyVault(), schemaVersion: 14 };
    expect(isVaultV14(old)).toBe(true);
    const current = migrateVault(old);
    expect(current).toEqual({ ...old, schemaVersion: 15 });
    expect(current.pqSigners).toBeUndefined();
    expect(migrateVault(current)).toEqual(current);
  });

  test("current: a signer on an own OpenZeppelin account validates", async () => {
    const { account, vault } = await vaultWithAccount();
    expect(isVaultV15({ ...vault, pqSigners: { [account.id]: SLH_SIGNER } })).toBe(true);
    expect(
      isVaultV15({
        ...vault,
        pqSigners: {
          [account.id]: {
            ...SLH_SIGNER,
            mode: 2,
            origin: "created",
            publicKey: Array(29).fill("0x7"),
            scheme: 2,
          },
        },
      }),
    ).toBe(true);
  });

  test("invalid: unknown account, wrong shape, or extra fields", async () => {
    const { account, vault } = await vaultWithAccount();
    expect(isVaultV15({ ...vault, pqSigners: { "SN_MAIN:0x999": SLH_SIGNER } })).toBe(false);
    expect(
      isVaultV15({ ...vault, pqSigners: { [account.id]: { ...SLH_SIGNER, publicKey: ["0x1"] } } }),
    ).toBe(false);
    expect(
      isVaultV15({ ...vault, pqSigners: { [account.id]: { ...SLH_SIGNER, secret: "0x1" } } }),
    ).toBe(false);
    expect(isVaultV15({ ...vault, pqSigners: [] })).toBe(false);
  });

  test("invalid: a signer on an Argent account", async () => {
    const { account, vault } = await vaultWithAccount();
    const argent = vault.accounts.map((entry) =>
      entry.id === account.id ? { ...entry, accountContractType: "argent" } : entry,
    );
    expect(
      isVaultV15({ ...vault, accounts: argent, pqSigners: { [account.id]: SLH_SIGNER } }),
    ).toBe(false);
  });

  test("a pending turn-on validates only on an own account, with an exact shape", async () => {
    const { account, vault } = await vaultWithAccount();
    const pending = {
      mode: 1,
      publicKey: SLH_SIGNER.publicKey,
      scheme: 1,
      since: 1_000,
      transactionHash: "0x77",
    };
    expect(isVaultV15({ ...vault, pqPending: { [account.id]: pending } })).toBe(true);
    for (const bad of [
      { ...pending, transactionHash: "not-a-hash" },
      { ...pending, since: -1 },
      { ...pending, publicKey: ["0x1"] },
      { ...pending, extra: true },
    ]) {
      expect(isVaultV15({ ...vault, pqPending: { [account.id]: bad } })).toBe(false);
    }
    expect(isVaultV15({ ...vault, pqPending: { "SN_MAIN:0x999": pending } })).toBe(false);
  });
});
