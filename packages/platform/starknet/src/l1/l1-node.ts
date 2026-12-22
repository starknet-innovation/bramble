/**
 * Read-only client for a Starknet L1 node (issue 1230): the network it serves
 * and an account's balance and nonce.
 *
 * The node is untrusted. Every answer is fetched under a byte budget and a
 * deadline, and only the fields named here are read, each checked: the node
 * may add others and they are ignored. Numbers arrive as decimal strings and
 * leave as `bigint`, never as a JavaScript number. Nothing here signs,
 * submits, or holds a key, and the caller supplies `fetch`.
 */
import { WalletError } from "@bramble/core/errors";
import { type BoundedHttpFetch, fetchBoundedJson } from "@bramble/core/http-json";
import { isRecord } from "@bramble/core/json";
import { isL1Address, isL1NetworkNumber, type L1Address } from "@bramble/wallet-model/l1-network";
import { UINT128_LIMIT } from "@bramble/wallet-model/networks";

/** The most bytes of one answer the client reads. */
export const L1_NODE_BODY_LIMIT_BYTES = 256 * 1024;

/** How long one request may take, headers and body together. */
export const L1_NODE_TIMEOUT_MS = 15_000;

const MAX_SCHEMES = 16;
const MAX_UINT64 = (1n << 64n) - 1n;
const DECIMAL_PATTERN = /^(0|[1-9][0-9]{0,38})$/;

/** What a node reports about the network it serves. */
export type L1NodeNetwork = {
  /** The lowest price per unit of gas a transaction may sign, in base units. */
  readonly minPrice: bigint;
  /** The network's number, in decimal: what a transaction hash commits to. */
  readonly networkNumber: string;
  /** The node's names for the signing schemes the network has enabled. */
  readonly schemes: readonly string[];
};

/** An account's spendable state at the node's head. */
export type L1NodeAccount = {
  readonly address: L1Address;
  /** Base units. Zero for an address the chain has no record of. */
  readonly balance: bigint;
  /** The nonce the account's next transaction must carry. */
  readonly nonce: bigint;
};

/** The two reads the wallet makes of a Starknet L1 node. */
export type L1NodeReader = {
  /**
   * The balance and nonce of `address`. Throws a {@link WalletError} when the
   * request fails, the node reports an error, the answer is malformed, or it
   * is about another address.
   */
  readonly account: (address: L1Address) => Promise<L1NodeAccount>;
  /** The node's network. Throws a {@link WalletError} under the same rules. */
  readonly network: () => Promise<L1NodeNetwork>;
};

const boundedDecimal = (value: unknown, limit: bigint): bigint | null => {
  if (typeof value !== "string" || !DECIMAL_PATTERN.test(value)) {
    return null;
  }
  const parsed = BigInt(value);
  return parsed <= limit ? parsed : null;
};

const isSchemeName = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9_]{1,64}$/.test(value);

const readNetwork = (result: unknown): L1NodeNetwork | null => {
  if (!isRecord(result) || !isRecord(result["fee_params"])) {
    return null;
  }
  const networkNumber = result["network_id"];
  const schemes = result["schemes"];
  const minPrice = boundedDecimal(result["fee_params"]["min_price"], UINT128_LIMIT - 1n);
  if (
    !isL1NetworkNumber(networkNumber) ||
    !Array.isArray(schemes) ||
    schemes.length > MAX_SCHEMES ||
    !schemes.every(isSchemeName) ||
    minPrice === null
  ) {
    return null;
  }
  return { minPrice, networkNumber, schemes: [...schemes] };
};

const readAccount = (result: unknown, address: L1Address): L1NodeAccount | null => {
  if (!isRecord(result) || !isL1Address(result["address"]) || result["address"] !== address) {
    return null;
  }
  const balance = boundedDecimal(result["balance"], UINT128_LIMIT - 1n);
  const nonce = boundedDecimal(result["nonce"], MAX_UINT64);
  return balance === null || nonce === null ? null : { address, balance, nonce };
};

/**
 * Builds a reader for the node at `url`, its API root without a trailing
 * slash. The caller has validated `url` as a service URL and supplies the
 * `fetch` to use; no request carries credentials or an identifier.
 */
export const createL1NodeReader = (http: BoundedHttpFetch, url: string): L1NodeReader => {
  const call = async (method: string, params: Record<string, string>): Promise<unknown> => {
    const answer = await fetchBoundedJson(
      http,
      `${url}/v0`,
      L1_NODE_BODY_LIMIT_BYTES,
      L1_NODE_TIMEOUT_MS,
      {
        body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    if (!isRecord(answer) || Object.hasOwn(answer, "error") || !Object.hasOwn(answer, "result")) {
      throw new WalletError("Starknet L1 node refused the request");
    }
    return answer["result"];
  };
  return {
    async account(address) {
      const account = readAccount(await call("spq_getAccount", { address }), address);
      if (account === null) {
        throw new WalletError("Starknet L1 node returned an invalid account");
      }
      return account;
    },
    async network() {
      const network = readNetwork(await call("spq_getNetwork", {}));
      if (network === null) {
        throw new WalletError("Starknet L1 node returned an invalid network");
      }
      return network;
    },
  };
};
