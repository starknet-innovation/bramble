/**
 * Starknet L1 account values: the four scheme tags the network defines, the
 * hardened account-index range, and the shape of an account's public half.
 */
import { describe, expect, test } from "bun:test";
import {
  isL1AccountIndex,
  isL1AccountKey,
  isL1Scheme,
  L1_MAX_ACCOUNT_INDEX,
  L1_SCHEME_NAMES,
} from "@bramble/wallet-model/l1-account";
import { isL1Bytes32 } from "@bramble/wallet-model/l1-network";

const ACCOUNT = {
  accountIndex: 1,
  address: `0x${"ab".repeat(32)}`,
  publicKey: `0x${"2e".repeat(32)}`,
  scheme: 3,
};

describe("isL1Scheme", () => {
  test("holds for tags 1 to 4 as numbers only", () => {
    expect(Object.keys(L1_SCHEME_NAMES)).toEqual(["1", "2", "3", "4"]);
    for (const tag of [1, 2, 3, 4]) {
      expect(isL1Scheme(tag)).toBe(true);
    }
    for (const tag of [0, 5, 1.5, -1, "1", "toString", null, undefined]) {
      expect(isL1Scheme(tag)).toBe(false);
    }
  });
});

describe("isL1AccountIndex", () => {
  test("holds from zero to the hardened limit", () => {
    expect(isL1AccountIndex(0)).toBe(true);
    expect(isL1AccountIndex(L1_MAX_ACCOUNT_INDEX)).toBe(true);
    for (const index of [-1, 0.5, L1_MAX_ACCOUNT_INDEX + 1, Number.NaN, "0", 0n]) {
      expect(isL1AccountIndex(index)).toBe(false);
    }
  });
});

describe("isL1Bytes32", () => {
  test("holds for 32 lowercase hex bytes only", () => {
    expect(isL1Bytes32(ACCOUNT.publicKey)).toBe(true);
    for (const value of [ACCOUNT.publicKey.toUpperCase(), ACCOUNT.publicKey.slice(2), "0x", 7]) {
      expect(isL1Bytes32(value)).toBe(false);
    }
  });
});

describe("isL1AccountKey", () => {
  test("accepts a well-formed account", () => {
    expect(isL1AccountKey(ACCOUNT)).toBe(true);
  });

  test("refuses a wrong field, a missing one and an extra one", () => {
    expect(isL1AccountKey({ ...ACCOUNT, scheme: 5 })).toBe(false);
    expect(isL1AccountKey({ ...ACCOUNT, accountIndex: -1 })).toBe(false);
    expect(isL1AccountKey({ ...ACCOUNT, address: "0xab" })).toBe(false);
    expect(isL1AccountKey({ ...ACCOUNT, publicKey: "0x2e" })).toBe(false);
    expect(isL1AccountKey({ ...ACCOUNT, privateKey: "0x1" })).toBe(false);
    const { scheme: _scheme, ...withoutScheme } = ACCOUNT;
    expect(isL1AccountKey(withoutScheme)).toBe(false);
    expect(isL1AccountKey(null)).toBe(false);
    expect(isL1AccountKey("account")).toBe(false);
  });
});
