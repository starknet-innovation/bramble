/**
 * The mobile core adopts the extension's vault schema (v13), pinned by `vault-v13.json`: a vault
 * the extension's own service wrote, at schema 13 (see `scripts/mobile-parity-vault.ts`). This
 * fails when the committed payload is no longer what the extension writes for the same phrase and
 * accounts, or when the committed envelope no longer opens to it: re-run `bun run mobile:parity`.
 * `vault-v13-imported.json` is held to the same rule for the vault with two raw-key imports
 * (wallet-core P3), and the G7b fixtures (`scripts/mobile-parity-vault-full.ts`) for the vault with
 * every collection filled at 13 and 15, its 13→15 migration, and the vault whose post-quantum maps
 * hold entries (wallet-core P18).
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { migrateVault } from "@bramble/vault/migrations";
import { CURRENT_SCHEMA_VERSION, isVaultV13, isVaultV15 } from "@bramble/vault/schema";
import {
  asV13,
  computeImportedVaultParity,
  computeVaultParity,
  VAULT_IMPORTED_FIXTURE_PATH,
  VAULT_PARITY_FIXTURE_PATH,
  type VaultParity,
} from "../../scripts/mobile-parity-vault";
import {
  computeFullV13VaultParity,
  computePqVaultParity,
  computeV15VaultParity,
  computeVaultMigrationParity,
  VAULT_FULL_FIXTURE_PATHS,
  type VaultMigrationParity,
} from "../../scripts/mobile-parity-vault-full";

const read = async <T>(path: string): Promise<T> => JSON.parse(await readFile(path, "utf8")) as T;
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

// Each case writes a whole wallet through Krusty (and SLH-DSA keys for the v15 ones).
describe("mobile vault parity", () => {
  test("the committed v13 vault is what the extension writes today", async () => {
    const fixture = await read<VaultParity>(VAULT_PARITY_FIXTURE_PATH);
    expect(fixture).toEqual(plain(await computeVaultParity(fixture.sealed)));
    // The extension writes v15; G4 stays at 13, the base wallet-core's own v13 and v15 tests build on.
    expect(CURRENT_SCHEMA_VERSION).toBe(15);
    expect(isVaultV13(fixture.payload)).toBe(true);
  }, 30_000);

  test("the committed imported-key vault (P3) is what the extension writes today", async () => {
    const fixture = await read<VaultParity>(VAULT_IMPORTED_FIXTURE_PATH);
    expect(fixture).toEqual(plain(await computeImportedVaultParity(fixture.sealed)));
    expect(isVaultV13(fixture.payload)).toBe(true);
  }, 30_000);

  test("the full v13 vault (G7b) fills every collection", async () => {
    const fixture = await read<VaultParity>(VAULT_FULL_FIXTURE_PATHS.v13);
    expect(fixture).toEqual(plain(await computeFullV13VaultParity(fixture.sealed)));
    expect(isVaultV13(fixture.payload)).toBe(true);
    const payload = fixture.payload as Record<string, unknown>;
    for (const [key, value] of Object.entries(payload)) {
      if (Array.isArray(value))
        expect({ key, empty: value.length === 0 }).toEqual({ key, empty: false });
    }
    const kinds = (payload["accounts"] as { derivation: { kind: string; seedId?: string } }[]).map(
      ({ derivation }) => (derivation.seedId ? "imported-phrase" : derivation.kind),
    );
    expect(new Set(kinds)).toEqual(
      new Set(["starknet-bip44", "argentx-bip44", "imported-raw-key", "imported-phrase", "ledger"]),
    );
  }, 30_000);

  test("the full v15 vault (G7b) is the service's own payload", async () => {
    const fixture = await read<VaultParity>(VAULT_FULL_FIXTURE_PATHS.v15);
    expect(fixture).toEqual(plain(await computeV15VaultParity(fixture.sealed)));
    expect(isVaultV15(fixture.payload)).toBe(true);
    const payload = fixture.payload as {
      accountProvenance: Record<string, string>;
      pqPending?: object;
      pqSigners?: object;
      schemaVersion: number;
    };
    expect(payload.schemaVersion).toBe(15);
    expect(new Set(Object.values(payload.accountProvenance))).toEqual(
      new Set(["created", "imported"]),
    );
    // The reverted turn-on leaves both maps present and empty.
    expect(payload.pqPending).toEqual({});
    expect(payload.pqSigners).toEqual({});
  }, 30_000);

  test("the post-quantum vault (P18) names protected and pending accounts", async () => {
    const fixture = await read<VaultParity>(VAULT_FULL_FIXTURE_PATHS.pq);
    expect(fixture).toEqual(plain(await computePqVaultParity(fixture.sealed)));
    expect(isVaultV15(fixture.payload)).toBe(true);
    const payload = fixture.payload as {
      accounts: { id: string }[];
      activeAccountId: string;
      pqPending: Record<string, { scheme: number }>;
      pqSigners: Record<string, { origin: string; scheme: number }>;
    };
    const signers = Object.values(payload.pqSigners);
    expect(signers.map(({ origin }) => origin).sort()).toEqual(["created", "upgraded"]);
    expect(Object.keys(payload.pqPending)).toHaveLength(1);
    for (const { scheme } of [...signers, ...Object.values(payload.pqPending)]) {
      expect(scheme).toBe(1);
    }
    const named = new Set([...Object.keys(payload.pqSigners), ...Object.keys(payload.pqPending)]);
    expect(named.size).toBe(3);
    expect(named.has(payload.activeAccountId)).toBe(false);
    expect(payload.accounts).toHaveLength(4);
  }, 30_000);

  test("v13 cannot carry the post-quantum vault's signers", async () => {
    const { payload } = await read<VaultParity>(VAULT_FULL_FIXTURE_PATHS.pq);
    const message = "the vault holds post-quantum signers, which schema 13 cannot carry";
    expect(() => asV13(payload)).toThrow(message);
    // Either map alone is enough to refuse.
    const { pqPending, pqSigners, ...rest } = payload as Record<string, unknown>;
    expect(() => asV13({ ...rest, pqSigners })).toThrow(message);
    expect(() => asV13({ ...rest, pqPending })).toThrow(message);
  });

  test("the committed 13→15 migration is what the extension's migration does", async () => {
    const fixture = await read<VaultMigrationParity>(VAULT_FULL_FIXTURE_PATHS.migration);
    expect(fixture).toEqual(plain(await computeVaultMigrationParity(fixture)));
    expect(isVaultV13(fixture.input.payload)).toBe(true);
    expect(migrateVault(fixture.input.payload)).toEqual(fixture.output.payload as never);
    expect(fixture.output.payload).toMatchObject({ schemaVersion: 15 });
    for (const key of ["accountProvenance", "pqPending", "pqSigners"]) {
      expect(fixture.output.payload).not.toHaveProperty(key);
    }
  }, 30_000);
});
