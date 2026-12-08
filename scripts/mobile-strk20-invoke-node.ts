/**
 * The canned JSON-RPC node behind `./mobile-strk20-invoke`: a deployed account at `NONCE`, a pool
 * past maturity, an accepted send. An Argent or Braavos node also answers the account's live
 * class and signer reads at one pinned block, with the wallet's key as sole signer.
 */
import { createRpcProvider } from "@bramble/starknet/provider";
import { hash, type RpcProvider } from "starknet";

export type Family = "openzeppelin" | "argent" | "braavos";
const NONCE = "0x7";
export const LATEST_BLOCK = 1_000_000;
export const ACCEPTED_BLOCK = 1_000_002;

// The canned node's FEE_ESTIMATE for one INVOKE (RPC 0.10, hex quantities).
const INVOKE_ESTIMATE = {
  l1_data_gas_consumed: "0x2c0",
  l1_data_gas_price: "0x5a0",
  l1_gas_consumed: "0x0",
  l1_gas_price: "0x2d5c6b1e1ef",
  l2_gas_consumed: "0x5f5e100",
  l2_gas_price: "0xb2d05e00",
  overall_fee: "0x4563918244f40000",
  unit: "FRI",
};

type Exchange = { body: unknown; reply: unknown };
export type Node = {
  exchanges: Exchange[];
  signed: { hash: string; r: string; s: string }[];
  blocks: number[];
  chainId: string;
  address: string;
  classHash: string;
  family: Family;
  publicKey: string;
};

/** The accepted block an Argent or Braavos account's live class and signers are read at. */
const PINNED_BLOCK = { block_hash: "0x5ea1ed0b10c4", block_number: LATEST_BLOCK - 1 };
const SELECTORS = new Map(
  ["get_owner", "get_owner_type", "get_guardian", "get_signers"].map((name) => [
    BigInt(hash.getSelectorFromName(name)),
    name,
  ]),
);

// An Argent or Braavos account's compatibility reads: the wallet's key as sole signer, no
// guardian, no 2FA. An OpenZeppelin node never answers these, so its lines are unchanged.
const familyAnswer = (
  node: Node,
  method: string,
  params: unknown,
): { result: unknown } | { error: unknown } | undefined => {
  if (node.family === "openzeppelin") return undefined;
  if (method === "starknet_blockHashAndNumber") return { result: PINNED_BLOCK };
  if (method !== "starknet_call") return undefined;
  const request = (params as { request?: { entry_point_selector?: string } })?.request ?? {};
  const name = SELECTORS.get(BigInt(request.entry_point_selector ?? "0x0"));
  if (node.family === "argent") {
    if (name === "get_owner") return { result: [node.publicKey] };
    if (name === "get_owner_type" || name === "get_guardian") return { result: ["0x0"] };
  }
  if (node.family === "braavos" && name === "get_signers") {
    return { result: ["0x1", node.publicKey, "0x0", "0x0"] };
  }
  return { error: { code: 21, message: "Invalid message selector" } };
};

// The canned node: an OpenZeppelin account at `NONCE`, a pool past maturity, an accepted send.
const answer = (node: Node, method: string): { result: unknown } | { error: unknown } => {
  const last = node.signed.at(-1)?.hash;
  switch (method) {
    case "starknet_chainId":
      return { result: node.chainId };
    case "starknet_getClassHashAt":
      return { result: node.classHash };
    case "starknet_getNonce":
      return { result: NONCE };
    case "starknet_estimateFee":
      return { result: [INVOKE_ESTIMATE] };
    case "starknet_blockNumber": {
      const block = node.blocks.shift();
      return block === undefined
        ? { error: { code: -1, message: "unscripted" } }
        : { result: block };
    }
    case "starknet_addInvokeTransaction":
      return { result: { transaction_hash: last } };
    case "starknet_getTransactionStatus":
      return { result: { execution_status: "SUCCEEDED", finality_status: "ACCEPTED_ON_L2" } };
    case "starknet_getTransactionReceipt":
      return {
        result: {
          actual_fee: { amount: "0x1", unit: "FRI" },
          block_hash: "0x1",
          block_number: ACCEPTED_BLOCK,
          events: [],
          execution_resources: { l1_data_gas: 0, l1_gas: 0, l2_gas: 0 },
          execution_status: "SUCCEEDED",
          finality_status: "ACCEPTED_ON_L2",
          messages_sent: [],
          transaction_hash: last,
          type: "INVOKE",
        },
      };
    default:
      return { error: { code: -32601, message: "Method not found" } };
  }
};

export const providerFor =
  (node: Node) =>
  (nodeUrl: string): RpcProvider =>
    createRpcProvider(nodeUrl, {
      baseFetch: (async (_input: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          id: number;
          method: string;
          params?: unknown;
        };
        const answered = familyAnswer(node, body.method, body.params) ?? answer(node, body.method);
        const reply = { id: body.id, jsonrpc: "2.0", ...answered };
        node.exchanges.push({ body, reply });
        return new Response(JSON.stringify(reply), {
          headers: { "content-type": "application/json" },
          status: 200,
        });
      }) as never,
      transactionRetryIntervalFallback: 1,
    });
