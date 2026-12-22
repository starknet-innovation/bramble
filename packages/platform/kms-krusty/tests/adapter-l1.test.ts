/**
 * Starknet L1 half of the Krusty adapter: the capability is absent unless
 * Krusty has both exports, inputs are refused before Krusty is called, and a
 * key or address Krusty returns in any other shape is refused.
 */
import { describe, expect, test } from "bun:test";
import { createKrustyKms } from "@bramble/kms-krusty/adapter";

const MNEMONIC = "habit hope tip crystal because grunt nation idea electric witness alert like";
const KEY = `0x${"2e".repeat(32)}`;
const ADDRESS = `0x${"ab".repeat(32)}`;

// The adapter requires these to exist; no L1 path calls them.
const REQUIRED = [
  "deriveArgentLegacyKeypair",
  "deriveArgentLegacyPublicKey",
  "deriveNostrPublicKey",
  "deriveOzAccountAddress",
  "deriveScopedStrk20ViewingKey",
  "deriveStarknetKeypair",
  "generateMnemonic",
  "getAccountClassHashes",
  "openNostrApplicationData",
  "signStarkHash",
  "validateMnemonic",
  "wrapNostrApplicationData",
] as const;

const createModule = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...Object.fromEntries(REQUIRED.map((name) => [name, () => undefined])),
  ...overrides,
});

const l1Module = (key: unknown, address: unknown, calls: unknown[][] = []) =>
  createModule({
    l1Address: (...args: unknown[]) => {
      calls.push(["l1Address", ...args]);
      return address;
    },
    l1PublicKey: (...args: unknown[]) => {
      calls.push(["l1PublicKey", ...args]);
      return key;
    },
  });

describe("Starknet L1 accounts", () => {
  test("absent when the Krusty build has no L1 exports, or only one", () => {
    expect(createKrustyKms(createModule()).deriveL1Account).toBeUndefined();
    expect(
      createKrustyKms(createModule({ l1PublicKey: () => KEY })).deriveL1Account,
    ).toBeUndefined();
    expect(
      createKrustyKms(createModule({ l1Address: () => ADDRESS })).deriveL1Account,
    ).toBeUndefined();
  });

  test("returns the key and the address Krusty computes from that key", async () => {
    const calls: unknown[][] = [];
    const kms = createKrustyKms(l1Module(KEY, ADDRESS, calls));
    await expect<Promise<unknown> | undefined>(
      kms.deriveL1Account?.(MNEMONIC, 3, 1, "TREZOR"),
    ).resolves.toEqual({
      accountIndex: 1,
      address: ADDRESS,
      publicKey: KEY,
      scheme: 3,
    });
    expect(calls).toEqual([
      ["l1PublicKey", MNEMONIC, 3, 1, "TREZOR"],
      ["l1Address", 3, KEY],
    ]);
  });

  test("refuses bad inputs before calling Krusty", async () => {
    const calls: unknown[][] = [];
    const kms = createKrustyKms(l1Module(KEY, ADDRESS, calls));
    const derive = kms.deriveL1Account as NonNullable<typeof kms.deriveL1Account>;
    for (const attempt of [
      () => derive("", 3, 0),
      () => derive(MNEMONIC, 0 as 1, 0),
      () => derive(MNEMONIC, 5 as 1, 0),
      () => derive(MNEMONIC, "3" as unknown as 1, 0),
      () => derive(MNEMONIC, 3, -1),
      () => derive(MNEMONIC, 3, 1.5),
      () => derive(MNEMONIC, 3, 0x8000_0000),
      () => derive(MNEMONIC, 3, 0, 7 as unknown as string),
    ]) {
      await expect(attempt()).rejects.toThrow("Invalid Starknet L1 key input");
    }
    expect(calls).toEqual([]);
  });

  test("refuses a public key that is not 32 lowercase hex bytes", async () => {
    for (const key of [undefined, 7, "", KEY.slice(0, -2), KEY.toUpperCase(), `${KEY}00`]) {
      const calls: unknown[][] = [];
      const kms = createKrustyKms(l1Module(key, ADDRESS, calls));
      await expect(kms.deriveL1Account?.(MNEMONIC, 3, 0)).rejects.toThrow(
        "Krusty KMS returned an invalid Starknet L1 public key",
      );
      // The address is never asked for a key that was refused.
      expect(calls.map((call) => call[0])).toEqual(["l1PublicKey"]);
    }
  });

  test("refuses an address that is malformed or merely echoes the key", async () => {
    for (const address of [undefined, 7, "", ADDRESS.slice(0, -2), KEY]) {
      const kms = createKrustyKms(l1Module(KEY, address));
      await expect(kms.deriveL1Account?.(MNEMONIC, 3, 0)).rejects.toThrow(
        "Krusty KMS returned an invalid Starknet L1 address",
      );
    }
  });

  test("a Krusty failure reaches the caller", async () => {
    const kms = createKrustyKms(
      createModule({
        l1Address: () => ADDRESS,
        l1PublicKey: () => {
          throw new Error("derivation failed");
        },
      }),
    );
    await expect(kms.deriveL1Account?.(MNEMONIC, 3, 0)).rejects.toThrow("derivation failed");
  });
});
