/**
 * Schema v16: the public records of Starknet L1 accounts (issue 1230).
 *
 * Old: a v15 vault migrates with no L1 account and nothing else changed.
 * Current: an L1 account is accepted only in its exact public shape, once per
 * address and per place on a phrase, and only while the phrase it was derived
 * from is retained. Invalid: any other record fails the whole vault.
 */
import { describe, expect, test } from "bun:test";
import { migrateVault, VAULT_MIGRATIONS } from "@bramble/vault/migrations";
import { CURRENT_SCHEMA_VERSION, emptyVault, isVaultV15, isVaultV16 } from "@bramble/vault/schema";

const mnemonic = "habit hope tip crystal because grunt nation idea electric witness alert like";
const hex = (byte: string): string => `0x${byte.repeat(32)}`;
const ACCOUNT = { accountIndex: 0, address: hex("ab"), publicKey: hex("2e"), scheme: 3 };
const SECOND = { accountIndex: 1, address: hex("cd"), publicKey: hex("3f"), scheme: 3 };
const vault = { ...emptyVault(), mnemonic };
const withAccounts = (l1Accounts: unknown, base: object = vault): unknown => ({
  ...base,
  l1Accounts,
});

describe("schema v16 Starknet L1 accounts", () => {
  test("is the current version, one adjacent step from v15", () => {
    expect(CURRENT_SCHEMA_VERSION).toBe(16);
    expect(VAULT_MIGRATIONS.at(-1)).toMatchObject({ fromVersion: 15, toVersion: 16 });
  });

  test("old: a v15 vault migrates with no L1 account and nothing else", () => {
    const old = { ...vault, schemaVersion: 15 };
    expect(isVaultV15(old)).toBe(true);
    const current = migrateVault(old);
    expect(current).toEqual({ ...old, schemaVersion: 16 });
    expect(current.l1Accounts).toBeUndefined();
    expect(migrateVault(current)).toEqual(current);
  });

  test("old: a v15 vault that already names L1 accounts is refused", () => {
    expect(() => migrateVault({ ...vault, l1Accounts: [ACCOUNT], schemaVersion: 15 })).toThrow(
      "Unsupported vault schema",
    );
  });

  test("current: accounts from the founding phrase validate, with or without the list", () => {
    expect(isVaultV16(vault)).toBe(true);
    expect(isVaultV16(withAccounts([]))).toBe(true);
    expect(isVaultV16(withAccounts([ACCOUNT, SECOND]))).toBe(true);
    expect(isVaultV16(withAccounts([ACCOUNT, { ...SECOND, accountIndex: 0, scheme: 1 }]))).toBe(
      true,
    );
  });

  test("current: an account from an imported phrase needs that phrase retained", () => {
    const seeded = { ...vault, importedSeeds: [{ id: "phrase-1", mnemonic }] };
    const imported = { ...ACCOUNT, seedId: "phrase-1" };
    expect(isVaultV16(withAccounts([imported], seeded))).toBe(true);
    // The same place on another phrase is another account.
    expect(isVaultV16(withAccounts([imported, { ...SECOND, accountIndex: 0 }], seeded))).toBe(true);
    expect(isVaultV16(withAccounts([imported]))).toBe(false);
    expect(isVaultV16(withAccounts([{ ...ACCOUNT, seedId: "phrase-2" }], seeded))).toBe(false);
  });

  test("invalid: a founding-phrase account in a vault with no phrase", () => {
    expect(isVaultV16(withAccounts([ACCOUNT], emptyVault()))).toBe(false);
  });

  test("invalid: a repeated address or a repeated place on the phrase", () => {
    expect(isVaultV16(withAccounts([ACCOUNT, { ...SECOND, address: ACCOUNT.address }]))).toBe(
      false,
    );
    expect(isVaultV16(withAccounts([ACCOUNT, { ...SECOND, accountIndex: 0 }]))).toBe(false);
  });

  test("invalid: a malformed record, a secret field, or a list that is not one", () => {
    for (const bad of [
      { ...ACCOUNT, scheme: 5 },
      { ...ACCOUNT, accountIndex: -1 },
      { ...ACCOUNT, address: "0xab" },
      { ...ACCOUNT, address: ACCOUNT.address.toUpperCase() },
      { ...ACCOUNT, publicKey: 7 },
      { ...ACCOUNT, privateKey: hex("01") },
      { ...ACCOUNT, seedId: undefined },
      { ...ACCOUNT, seedId: 7 },
      { accountIndex: 0, address: hex("ab"), scheme: 3 },
      null,
    ]) {
      expect(isVaultV16(withAccounts([bad]))).toBe(false);
    }
    expect(isVaultV16(withAccounts({ 0: ACCOUNT }))).toBe(false);
    expect(isVaultV16(withAccounts(null))).toBe(false);
  });

  test("invalid: more accounts than the vault holds", () => {
    const many = (count: number): unknown[] =>
      Array.from({ length: count }, (_, index) => ({
        ...ACCOUNT,
        accountIndex: index,
        address: `0x${index.toString(16).padStart(64, "0")}`,
      }));
    expect(isVaultV16(withAccounts(many(64)))).toBe(true);
    expect(isVaultV16(withAccounts(many(65)))).toBe(false);
  });
});
