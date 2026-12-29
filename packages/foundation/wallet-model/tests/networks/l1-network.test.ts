/**
 * Starknet L1 network and address model: an address is exactly 32 bytes in one
 * stored spelling, a network number is a canonical unsigned 64-bit decimal,
 * and a Starknet network record is never an L1 network.
 */
import { describe, expect, test } from "bun:test";
import {
  isL1Address,
  isL1Network,
  isL1NetworkNumber,
  l1AddressLabel,
  parseL1Address,
} from "@bramble/wallet-model/l1-network";
import { STARKNET_NETWORKS } from "@bramble/wallet-model/networks";

const ADDRESS = `0x${"ab".repeat(32)}`;
const NETWORK = {
  family: "starknet-l1",
  id: "SNL1_DEVNET",
  name: "Starknet L1 Devnet",
  networkNumber: "1",
  rpcUrls: ["http://127.0.0.1:9545/v0"],
};

describe("parseL1Address", () => {
  test("accepts 32 bytes in either case and stores them lowercase", () => {
    expect<string | null>(parseL1Address(ADDRESS)).toBe(ADDRESS);
    expect<string | null>(parseL1Address(`  0X${"AB".repeat(32)}\n`)).toBe(ADDRESS);
  });

  test("admits values a field element cannot hold, and zero", () => {
    expect<string | null>(parseL1Address(`0x${"f".repeat(64)}`)).toBe(`0x${"f".repeat(64)}`);
    expect<string | null>(parseL1Address(`0x${"0".repeat(64)}`)).toBe(`0x${"0".repeat(64)}`);
  });

  test("refuses a truncated, over-long, unprefixed or non-hex spelling", () => {
    for (const value of [
      `0x${"ab".repeat(31)}`,
      `0x${"ab".repeat(31)}a`,
      `0x${"ab".repeat(33)}`,
      "ab".repeat(32),
      `0x${"zz".repeat(32)}`,
      "",
      "0x",
    ]) {
      expect(parseL1Address(value)).toBeNull();
    }
  });

  test("refuses anything that is not a string", () => {
    for (const value of [undefined, null, 7, 7n, [ADDRESS], { address: ADDRESS }]) {
      expect(parseL1Address(value)).toBeNull();
    }
  });
});

describe("isL1Address", () => {
  test("holds only for the canonical spelling", () => {
    expect(isL1Address(ADDRESS)).toBe(true);
    expect(isL1Address(ADDRESS.toUpperCase())).toBe(false);
    expect(isL1Address(` ${ADDRESS}`)).toBe(false);
    expect(isL1Address(7)).toBe(false);
  });
});

describe("l1AddressLabel", () => {
  test("keeps the first four and last four digits", () => {
    const address = parseL1Address(`0x05e1${"0".repeat(56)}f2e4`);
    expect(address).not.toBeNull();
    expect(l1AddressLabel(address as NonNullable<typeof address>)).toBe("0x05e1…f2e4");
  });
});

describe("isL1NetworkNumber", () => {
  test("accepts canonical decimals up to the 64-bit limit", () => {
    for (const value of ["0", "1", "18446744073709551615"]) {
      expect(isL1NetworkNumber(value)).toBe(true);
    }
  });

  test("refuses a leading zero, a sign, hex, overflow and non-strings", () => {
    for (const value of ["01", "+1", "-1", "0x1", "1.0", "", " 1", "18446744073709551616", 1, 1n]) {
      expect(isL1NetworkNumber(value)).toBe(false);
    }
  });
});

describe("isL1Network", () => {
  test("accepts a well-formed network", () => {
    expect(isL1Network(NETWORK)).toBe(true);
    expect(
      isL1Network({ ...NETWORK, rpcUrls: ["https://a.example/v0", "https://b.example/v0"] }),
    ).toBe(true);
  });

  test("refuses a Starknet network record", () => {
    for (const network of Object.values(STARKNET_NETWORKS)) {
      expect(isL1Network(network)).toBe(false);
    }
  });

  test("refuses a wrong family, an unknown key, and a bad number", () => {
    expect(isL1Network({ ...NETWORK, family: "starknet" })).toBe(false);
    expect(isL1Network({ ...NETWORK, chainId: "0x1" })).toBe(false);
    expect(isL1Network({ ...NETWORK, networkNumber: "0x1" })).toBe(false);
    expect(isL1Network({ ...NETWORK, id: "" })).toBe(false);
    expect(isL1Network(null)).toBe(false);
  });

  test("refuses no endpoint, too many, plain http off loopback, and a non-list", () => {
    expect(isL1Network({ ...NETWORK, rpcUrls: [] })).toBe(false);
    expect(isL1Network({ ...NETWORK, rpcUrls: Array(9).fill("https://a.example") })).toBe(false);
    expect(isL1Network({ ...NETWORK, rpcUrls: ["http://node.example/v0"] })).toBe(false);
    expect(isL1Network({ ...NETWORK, rpcUrls: "https://a.example" })).toBe(false);
  });
});
