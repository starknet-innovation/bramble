/**
 * Starknet L1 node reader: it sends one bounded JSON-RPC read, takes only the
 * fields it names, and refuses an error, a malformed answer, a number outside
 * its type, and an account that is not the one asked for.
 */
import { describe, expect, test } from "bun:test";
import type { BoundedHttpFetch } from "@bramble/core/http-json";
import { createL1NodeReader } from "@bramble/starknet/l1-node";
import { parseL1Address } from "@bramble/wallet-model/l1-network";

const URL = "https://node.example";
const ADDRESS = parseL1Address(`0x${"ab".repeat(32)}`) as NonNullable<
  ReturnType<typeof parseL1Address>
>;
const NETWORK = {
  fee_params: { min_price: "100000000000", other: "ignored" },
  network_id: "1",
  schemes: ["slh_dsa_sha2_128s", "slh_blake2s_128f"],
};
const ACCOUNT = { address: ADDRESS, balance: "1234", nonce: "7", other: "ignored" };

type Sent = { readonly init: RequestInit; readonly url: string };

const answering =
  (answer: unknown, sent: Sent[] = [], ok = true): BoundedHttpFetch =>
  async (url, init) => {
    sent.push({ init, url });
    return { json: async () => answer, ok, text: async () => JSON.stringify(answer) };
  };

const result = (value: unknown): unknown => ({ id: 1, jsonrpc: "2.0", result: value });

describe("network", () => {
  test("posts one read to the API root and returns the checked fields", async () => {
    const sent: Sent[] = [];
    const reader = createL1NodeReader(answering(result(NETWORK), sent), URL);
    expect(await reader.network()).toEqual({
      minPrice: 100_000_000_000n,
      networkNumber: "1",
      schemes: ["slh_dsa_sha2_128s", "slh_blake2s_128f"],
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("https://node.example/v0");
    expect(sent[0]?.init.method).toBe("POST");
    expect(sent[0]?.init.credentials).toBe("omit");
    expect(sent[0]?.init.redirect).toBe("error");
    expect(sent[0]?.init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(sent[0]?.init.body as string)).toEqual({
      id: 1,
      jsonrpc: "2.0",
      method: "spq_getNetwork",
      params: {},
    });
  });

  test("refuses a malformed network", async () => {
    for (const network of [
      null,
      "network",
      { ...NETWORK, network_id: 1 },
      { ...NETWORK, network_id: "0x1" },
      { ...NETWORK, network_id: "18446744073709551616" },
      { ...NETWORK, schemes: "slh_blake2s_128f" },
      { ...NETWORK, schemes: ["SLH <b>"] },
      { ...NETWORK, schemes: Array(17).fill("slh_blake2s_128f") },
      { ...NETWORK, fee_params: null },
      { ...NETWORK, fee_params: { min_price: 100 } },
      { ...NETWORK, fee_params: { min_price: "-1" } },
      { ...NETWORK, fee_params: { min_price: (1n << 128n).toString() } },
    ]) {
      const reader = createL1NodeReader(answering(result(network)), URL);
      await expect(reader.network()).rejects.toThrow(
        "Starknet L1 node returned an invalid network",
      );
    }
  });
});

describe("account", () => {
  test("asks for the address and returns its balance and nonce as bigints", async () => {
    const sent: Sent[] = [];
    const reader = createL1NodeReader(answering(result(ACCOUNT), sent), URL);
    expect(await reader.account(ADDRESS)).toEqual({ address: ADDRESS, balance: 1234n, nonce: 7n });
    expect(JSON.parse(sent[0]?.init.body as string)).toEqual({
      id: 1,
      jsonrpc: "2.0",
      method: "spq_getAccount",
      params: { address: ADDRESS },
    });
  });

  test("keeps the widest balance and nonce exact", async () => {
    const balance = ((1n << 128n) - 1n).toString();
    const nonce = ((1n << 64n) - 1n).toString();
    const reader = createL1NodeReader(answering(result({ ...ACCOUNT, balance, nonce })), URL);
    expect(await reader.account(ADDRESS)).toEqual({
      address: ADDRESS,
      balance: (1n << 128n) - 1n,
      nonce: (1n << 64n) - 1n,
    });
  });

  test("refuses another account's answer and malformed numbers", async () => {
    for (const account of [
      null,
      { ...ACCOUNT, address: `0x${"cd".repeat(32)}` },
      { ...ACCOUNT, address: ADDRESS.toUpperCase() },
      { ...ACCOUNT, address: undefined },
      { ...ACCOUNT, balance: 1234 },
      { ...ACCOUNT, balance: "01" },
      { ...ACCOUNT, balance: "1e3" },
      { ...ACCOUNT, balance: (1n << 128n).toString() },
      { ...ACCOUNT, nonce: (1n << 64n).toString() },
      { ...ACCOUNT, nonce: undefined },
    ]) {
      const reader = createL1NodeReader(answering(result(account)), URL);
      await expect(reader.account(ADDRESS)).rejects.toThrow(
        "Starknet L1 node returned an invalid account",
      );
    }
  });
});

describe("a node that does not answer the read", () => {
  test("an error, a missing result, or a non-object is a refusal", async () => {
    for (const answer of [
      { error: { code: -32_602, message: "bad params" }, id: 1, jsonrpc: "2.0" },
      { error: null, id: 1, jsonrpc: "2.0", result: NETWORK },
      { id: 1, jsonrpc: "2.0" },
      [result(NETWORK)],
      "ok",
      null,
    ]) {
      const reader = createL1NodeReader(answering(answer), URL);
      await expect(reader.network()).rejects.toThrow("Starknet L1 node refused the request");
    }
  });

  test("a failed HTTP status is an error", async () => {
    const reader = createL1NodeReader(answering(result(NETWORK), [], false), URL);
    await expect(reader.network()).rejects.toThrow("Request failed");
  });
});
