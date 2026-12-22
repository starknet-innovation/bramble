/**
 * Starknet L1 network and address model (issue 1230).
 *
 * Starknet L1 is a separate chain from the Starknet networks in `./networks`:
 * its node speaks another JSON-RPC, its addresses are 32-byte hashes rather
 * than field elements, and its network is named by a 64-bit number, not a
 * chain-id felt. Nothing here is a `StarknetNetwork`, so a Starknet helper
 * cannot be handed an L1 value by mistake.
 *
 * Values only: no L1 network is bundled, and no code path reaches one yet.
 */
import { hasOnlyKnownKeys, isNetworkLabel, isRecord } from "@bramble/core/json";
import { isServiceUrl } from "@bramble/core/service-url";

/** Discriminates a Starknet L1 network from every Starknet network record. */
export const L1_NETWORK_FAMILY = "starknet-l1";

/**
 * A Starknet L1 address: `0x` and exactly 64 lowercase hex digits. Only
 * {@link parseL1Address} makes one, so holding the type means the string was
 * checked and is in the one spelling stored records compare by.
 */
export type L1Address = string & { readonly __l1Address: true };

/**
 * A Starknet L1 network the wallet can talk to.
 *
 * `networkNumber` is the unsigned 64-bit number the node reports for its
 * network, in decimal. A transaction hash commits to it, so the wallet must
 * compare it with the node's answer before signing. `rpcUrls` is an ordered
 * failover list; the first entry is the primary.
 */
export type L1Network = {
  readonly family: typeof L1_NETWORK_FAMILY;
  readonly id: string;
  readonly name: string;
  readonly networkNumber: string;
  readonly rpcUrls: readonly [string, ...string[]];
};

const L1_BYTES32_PATTERN = /^0x[0-9a-f]{64}$/;
const MAX_NETWORK_NUMBER = (1n << 64n) - 1n;
const MAX_L1_RPC_URLS = 8;

/**
 * Reads untrusted text as a Starknet L1 address, or returns null.
 *
 * Surrounding whitespace and upper-case digits are accepted, since both
 * spell the same 32 bytes. A shorter spelling is refused rather than padded:
 * an address is a hash, so a missing digit is a truncated paste and never a
 * leading zero left out. Every 32-byte value is an address, zero included.
 */
export const parseL1Address = (value: unknown): L1Address | null => {
  if (typeof value !== "string") {
    return null;
  }
  const lower = value.trim().toLowerCase();
  return L1_BYTES32_PATTERN.test(lower) ? (lower as L1Address) : null;
};

/**
 * Whether an untrusted value is already a canonical Starknet L1 address. The
 * check for stored records, which must not be re-spelled on read.
 */
export const isL1Address = (value: unknown): value is L1Address =>
  typeof value === "string" && L1_BYTES32_PATTERN.test(value);

/**
 * Whether an untrusted value is 32 bytes in the lowercase `0x` spelling every
 * Starknet L1 hash, key and address shares. The one grammar for all three;
 * {@link isL1Address} is this check under the address's own type.
 */
export const isL1Bytes32 = (value: unknown): value is string =>
  typeof value === "string" && L1_BYTES32_PATTERN.test(value);

/** Cuts an L1 address for display as `0x05e1…f2e4`. */
export const l1AddressLabel = (address: L1Address): string =>
  `${address.slice(0, 6)}…${address.slice(-4)}`;

/**
 * Whether an untrusted value is a network number in canonical decimal: no
 * sign, no leading zero, and inside an unsigned 64-bit integer.
 */
export const isL1NetworkNumber = (value: unknown): value is string =>
  typeof value === "string" &&
  /^(0|[1-9][0-9]{0,19})$/.test(value) &&
  BigInt(value) <= MAX_NETWORK_NUMBER;

const isL1RpcUrls = (value: unknown): value is readonly [string, ...string[]] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= MAX_L1_RPC_URLS &&
  value.every(isServiceUrl);

/**
 * Checks an untrusted value is a well-formed Starknet L1 network: the family
 * tag, bounded labels, a canonical network number, and one to eight RPC
 * endpoints that are https, or http on loopback only. Unknown keys are
 * refused, so a Starknet network record never passes.
 */
export const isL1Network = (value: unknown): value is L1Network =>
  isRecord(value) &&
  hasOnlyKnownKeys(value, ["family", "id", "name", "networkNumber", "rpcUrls"]) &&
  value["family"] === L1_NETWORK_FAMILY &&
  isNetworkLabel(value["id"]) &&
  isNetworkLabel(value["name"]) &&
  isL1NetworkNumber(value["networkNumber"]) &&
  isL1RpcUrls(value["rpcUrls"]);
