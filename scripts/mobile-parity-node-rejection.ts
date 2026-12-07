/**
 * The node's own reason for refusing a transaction (wallet-core audit A12), from the extension's
 * own code, for the mobile core's port (`send::judge::node_rejection_reason` and
 * `network_rejection_message`). One row per JSON-RPC error a node answers a write or a fee
 * estimate with:
 *
 * - `error`: the JSON-RPC `error` object the node sent (the generator's);
 * - `reason`: `nodeRejectionReason` over the error a real starknet.js provider throws for it, or
 *   null;
 * - `sentence`: `networkRejectionMessage(reason)`, the text fee review and submit show, or null;
 * - `dapp`: what a dapp sees when its invoke failed with that error: `invokeFailureResponse`, then
 *   `toProviderPayload` for `wallet_addInvokeTransaction`, the `{ code, message, data? }` object.
 *
 * Rows cover each phrase the extension keeps, its case and whitespace rules, the text it drops
 * (`RPC:`, "with params", a URL, a reason only in `data`), the length bound in UTF-16 units, the
 * full stop it adds, a non-ASCII letter `/i`
 * does not fold, and a reason whose words `errorForMessage` reads as another error. `bun run mobile:parity` writes it;
 * `bun run check` fails on drift. Every error is made up.
 */

import {
  NETWORK_REJECTION_MESSAGE_MAX,
  networkRejectionMessage,
  nodeRejectionReason,
} from "@bramble/starknet/node-rejection";
import { createRpcProvider, withRpcWrite } from "@bramble/starknet/provider";
import { toProviderPayload } from "@bramble/wallet-protocol/results";
import { logger, type RpcProvider } from "starknet";
import { invokeFailureResponse } from "../apps/extension/src/background/provider/provider-invoke-failure";

/** Repository-relative path of the committed fixture the Rust tests read. */
export const NODE_REJECTION_PARITY_FIXTURE_PATH =
  "mobile/core/tests/fixtures/extension-node-rejection.jsonl";

const METHOD = "starknet_addInvokeTransaction";
// `NETWORK_REJECTION_MESSAGE_MAX` less the prefix and the full stop it may add, as the extension
// computes it (`REASON_MAX` in node-rejection.ts).
const REASON_MAX = NETWORK_REJECTION_MESSAGE_MAX - networkRejectionMessage("").length;
const BALANCE = "Insufficient account balance";

type NodeError = { readonly code?: unknown; readonly data?: unknown; readonly message?: unknown };
type Case = readonly [name: string, error: NodeError];

const padded = (head: string, units: number): string => head + "x".repeat(units - head.length);

const CASES: readonly Case[] = [
  [
    "calldata length",
    { code: 63, message: "Calldata length exceeded maximum: length 5001 (allowed length: 5000)" },
  ],
  ["data length", { code: 63, message: "Transaction exceeded the maximum data length" }],
  ["max data length", { code: 63, message: "Signature over max data length" }],
  ["l2 gas", { code: 55, message: "Max L2 gas amount is lower than the minimum" }],
  ["resource bounds", { code: 55, message: "Resource bounds were not satisfied" }],
  ["insufficient balance", { code: 54, message: "Insufficient balance for fee" }],
  ["insufficient account balance", { code: 54, message: BALANCE }],
  ["invalid nonce", { code: 52, message: "Invalid transaction nonce" }],
  ["fee below minimum", { code: 53, message: "Fee below minimum" }],
  ["replacement", { code: 63, message: "Replacement transaction underpriced" }],
  ["capitals", { code: 54, message: "INSUFFICIENT ACCOUNT BALANCE" }],
  ["already a full stop", { code: 52, message: "Invalid transaction nonce." }],
  ["an exclamation mark", { code: 52, message: "Invalid transaction nonce!" }],
  ["a question mark", { code: 52, message: "Invalid transaction nonce?" }],
  ["a closing bracket", { code: 52, message: "Invalid transaction nonce (expected 0x5)" }],
  ["inner whitespace", { code: 53, message: "Fee  below\n\tminimum" }],
  ["outer whitespace", { code: 53, message: "  Fee below minimum \r\n" }],
  ["a no-break space", { code: 53, message: "Fee below minimum" }],
  ["a byte-order mark", { code: 53, message: "﻿Fee below minimum " }],
  ["an ideographic space", { code: 53, message: "Fee　below minimum" }],
  ["a long s", { code: 54, message: "Inſufficient balance" }],
  ["an RPC dump", { code: 63, message: "RPC: starknet_estimateFee failed: insufficient balance" }],
  ["rpc in lower case", { code: 63, message: "rpc: insufficient balance" }],
  ["with params", { code: 63, message: "l2 gas exceeded with params {}" }],
  ["a URL", { code: 54, message: "Insufficient balance, see https://example.com/fees" }],
  [
    "an http URL in capitals",
    { code: 54, message: "Insufficient balance, see HTTP://example.com" },
  ],
  ["a bare host", { code: 54, message: "Insufficient balance: visit bramble-support.app" }],
  [
    "a reason only in data",
    { code: 41, data: { revert_error: BALANCE }, message: "Transaction execution error" },
  ],
  ["a reason only in string data", { code: 63, data: BALANCE, message: "An unexpected error" }],
  [
    "data beside a kept message",
    { code: 54, data: { revert_error: "visit https://bramble-support.app" }, message: BALANCE },
  ],
  ["no allowlisted phrase", { code: 55, message: "Account validation failed" }],
  ["an empty message", { code: 54, message: "" }],
  ["a blank message", { code: 54, message: " \n " }],
  ["a numeric message", { code: 54, message: 54 }],
  ["no message", { code: 54 }],
  ["no code", { message: BALANCE }],
  ["a string code", { code: "54", message: BALANCE }],
  [`${REASON_MAX} units`, { code: 54, message: padded(`${BALANCE} `, REASON_MAX) }],
  [`${REASON_MAX + 1} units`, { code: 54, message: padded(`${BALANCE} `, REASON_MAX + 1) }],
  [
    `${REASON_MAX} units ending in an astral letter`,
    { code: 54, message: `${padded(`${BALANCE} `, REASON_MAX - 2)}\u{1d400}` },
  ],
  [
    `${REASON_MAX + 1} units ending in an astral letter`,
    { code: 54, message: `${padded(`${BALANCE} `, REASON_MAX - 1)}\u{1d400}` },
  ],
  [
    "long only before its whitespace collapses",
    { code: 54, message: `${BALANCE}${" ".repeat(300)}now` },
  ],
  [
    "long only before its ends are trimmed",
    { code: 54, message: `${" ".repeat(10)}${padded(`${BALANCE} `, REASON_MAX)}${" ".repeat(10)}` },
  ],
  // `errorForMessage`'s patterns read the sentence: a node reason that names one picks its code.
  ["a reason naming another error", { code: 54, message: `${BALANCE}: already deployed` }],
  ["a reason naming a chain", { code: 54, message: `${BALANCE} on an unsupported chain` }],
];

// A real starknet.js provider whose node answers every request with the case's error, so the
// thrown error is the one the wallet's write sees. It runs through `withRpcWrite`, as an invoke
// does, so the broadcast guard decides what an answer without a numeric code becomes. Each case
// gets its own URL: a transport failure cools its endpoint down.
const CHAIN_ID = "0x534e5f5345504f4c4941";
let caseNumber = 0;
const thrownBy = async (error: NodeError): Promise<unknown> => {
  caseNumber += 1;
  const makeProvider = (nodeUrl: string): RpcProvider =>
    createRpcProvider(nodeUrl, {
      baseFetch: async (_input, init) => {
        const { id, method } = JSON.parse(String(init?.body));
        const body =
          method === "starknet_chainId"
            ? { id, jsonrpc: "2.0", result: CHAIN_ID }
            : { error, id, jsonrpc: "2.0" };
        return new Response(JSON.stringify(body));
      },
    });
  const outcome = await withRpcWrite(
    [`https://rpc.example.com/v0_10/case-${caseNumber}`],
    CHAIN_ID,
    async (provider) => {
      const channel = Reflect.get(provider, "channel", provider) as object;
      const fetchEndpoint = Reflect.get(channel, "fetchEndpoint", channel) as (
        method: string,
        params: unknown,
      ) => Promise<unknown>;
      return fetchEndpoint(METHOD, {});
    },
    makeProvider,
  ).then(
    () => null,
    (thrown: unknown) => thrown,
  );
  if (outcome === null) throw new Error("a node error was accepted");
  return outcome;
};

const dappReply = async (thrown: unknown): Promise<unknown> => {
  const response = await invokeFailureResponse(
    thrown,
    false,
    undefined,
    async () => undefined,
    async () => undefined,
  );
  return toProviderPayload(response, "wallet_addInvokeTransaction").error ?? null;
};

const computeRows = async (): Promise<readonly object[]> => {
  const rows: object[] = [];
  for (const [name, error] of CASES) {
    const thrown = await thrownBy(error);
    const reason = nodeRejectionReason(thrown);
    rows.push({
      block: "rejection",
      dapp: await dappReply(thrown),
      error,
      name,
      reason,
      sentence: reason === null ? null : networkRejectionMessage(reason),
    });
  }
  return rows;
};

/** The fixture text, one JSON object per line. */
export const renderNodeRejectionParity = async (): Promise<string> => {
  logger.setLogLevel("FATAL");
  return (await computeRows()).map((row) => `${JSON.stringify(row)}\n`).join("");
};
