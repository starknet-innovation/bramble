/**
 * The wallet gateway's coded refusal of a broadcast (wallet-core audit A3), from the extension's
 * own code, for the mobile core's port (`send::judge::write_refusal` and
 * `gateway_refusal_message`). One row per HTTP answer to `starknet_addInvokeTransaction`:
 *
 * - `gateway`: whether `rpcEndpointClass` calls the answering URL the wallet gateway, which is
 *   what the transport passes to `gatewayBroadcastRefusal`;
 * - `refusal`: `gatewayBroadcastRefusal`'s answer for that endpoint, status and body: null, or
 *   the code and the curated sentence it carries;
 * - `transport`: what `timedRpcFetch` does with the answer: `gateway` (it throws that refusal),
 *   `refused` (`RpcRefusedError`: HTTP 429 or JSON-RPC -32005) or `response` (it hands the body on
 *   to starknet.js);
 * - `write`: the error text `withRpcWrite` ends with, over a real starknet.js provider whose
 *   chain-id probe answers normally, so the whole write path from one canned answer.
 *
 * The six documented code and status pairs come first, then answers the extension does not read
 * as the gateway's refusal: a known code on another status, another endpoint, an extra key, a body
 * over 256 bytes, a code outside the grammar, an unknown code, `http:`. `bun run mobile:parity`
 * writes it; `bun run check` fails on drift. Every body is made up.
 */
import {
  createRpcProvider,
  resetRpcEndpointCooldownsForTests,
  timedRpcFetch,
  withRpcWrite,
} from "@bramble/starknet/provider";
import { rpcEndpointClass } from "@bramble/starknet/rpc-diagnostics";
import {
  gatewayBroadcastRefusal,
  RpcGatewayRefusalError,
} from "@bramble/starknet/rpc-gateway-refusal";
import { RpcRefusedError } from "@bramble/starknet/rpc-transport";
import { logger, type RpcProvider } from "starknet";

/** Repository-relative path of the committed fixture the Rust tests read. */
export const GATEWAY_REFUSAL_PARITY_FIXTURE_PATH =
  "mobile/core/tests/fixtures/extension-gateway-refusal.jsonl";

const CHAIN_ID = "0x534e5f4d41494e";
const GATEWAY = "https://wallet.nodes.starknet.org/rpc/mainnet/v0_10";
const METHOD = "starknet_addInvokeTransaction";

const coded = (code: string): string => JSON.stringify({ error: code });

type Case = readonly [name: string, url: string, status: number, body: string];

const CASES: readonly Case[] = [
  ["transaction_rejected at 400", GATEWAY, 400, coded("transaction_rejected")],
  ["invalid_screening_transaction at 400", GATEWAY, 400, coded("invalid_screening_transaction")],
  ["address_not_allowed at 403", GATEWAY, 403, coded("address_not_allowed")],
  ["screening_denied at 403", GATEWAY, 403, coded("screening_denied")],
  ["screening_pending at 503", GATEWAY, 503, coded("screening_pending")],
  ["screening_unavailable at 503", GATEWAY, 503, coded("screening_unavailable")],
  [
    "the Sepolia gateway path",
    "https://wallet.nodes.starknet.org/rpc/sepolia/v0_10",
    403,
    coded("screening_denied"),
  ],
  [
    "the gateway's host in capitals",
    "https://WALLET.nodes.starknet.org/rpc/mainnet/v0_10",
    403,
    coded("screening_denied"),
  ],
  ["a known code on another 4xx", GATEWAY, 400, coded("screening_denied")],
  ["a 503 code at 403", GATEWAY, 403, coded("screening_pending")],
  ["a 400 code at 503", GATEWAY, 503, coded("transaction_rejected")],
  ["a screening hold at 500", GATEWAY, 500, coded("screening_pending")],
  ["a screening hold at 502", GATEWAY, 502, coded("screening_unavailable")],
  ["a known code at 200", GATEWAY, 200, coded("screening_denied")],
  [
    "a foundation node",
    "https://mainnet.nodes.starknet.org/rpc/v0_10",
    403,
    coded("screening_denied"),
  ],
  ["a custom node", "https://rpc.example.com/v0_10", 403, coded("screening_denied")],
  [
    "a lookalike host",
    "https://wallet.nodes.starknet.org.example.com/rpc",
    403,
    coded("screening_denied"),
  ],
  [
    "http: on the gateway's host",
    "http://wallet.nodes.starknet.org/rpc/mainnet/v0_10",
    403,
    coded("screening_denied"),
  ],
  ["an extra key", GATEWAY, 403, JSON.stringify({ error: "screening_denied", message: "x" })],
  [
    "a JSON-RPC envelope around the code",
    GATEWAY,
    403,
    JSON.stringify({ error: "screening_denied", id: 1, jsonrpc: "2.0" }),
  ],
  [
    "the code as a JSON-RPC error object",
    GATEWAY,
    403,
    JSON.stringify({ error: { code: 403, message: "screening_denied" } }),
  ],
  [
    "a body of 256 bytes",
    GATEWAY,
    403,
    `${coded("screening_denied")}${" ".repeat(256 - coded("screening_denied").length)}`,
  ],
  [
    "a body of 257 bytes",
    GATEWAY,
    403,
    `${coded("screening_denied")}${" ".repeat(257 - coded("screening_denied").length)}`,
  ],
  ["a code in capitals", GATEWAY, 403, coded("Screening_Denied")],
  ["a code with a hyphen", GATEWAY, 403, coded("screening-denied")],
  ["a code of 65 characters", GATEWAY, 403, coded("a".repeat(65))],
  ["an empty code", GATEWAY, 403, coded("")],
  ["an unknown code", GATEWAY, 403, coded("brand_new_code")],
  ["not JSON", GATEWAY, 403, "screening_denied"],
  ["an empty body", GATEWAY, 503, ""],
  ["HTTP 429 from the gateway", GATEWAY, 429, coded("screening_denied")],
  ["HTTP 429 from a custom node", "https://rpc.example.com/v0_10", 429, ""],
];

const transportOutcome = async (url: string, status: number, body: string): Promise<string> => {
  const outcome = await timedRpcFetch(1_000, async () => new Response(body, { status }))(url, {
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: METHOD }),
    method: "POST",
  }).catch((error: unknown) => error);
  if (outcome instanceof RpcGatewayRefusalError) return "gateway";
  if (outcome instanceof RpcRefusedError) return "refused";
  if (outcome instanceof Response) return "response";
  throw new Error(`unexpected transport outcome: ${String(outcome)}`);
};

// A real starknet.js provider over a canned endpoint: the chain-id probe answers normally and the
// broadcast gets the case's answer.
const cannedProvider =
  (status: number, body: string) =>
  (nodeUrl: string): RpcProvider =>
    createRpcProvider(nodeUrl, {
      baseFetch: timedRpcFetch(1_000, async (_input, init) => {
        const method = JSON.parse(String(init?.body)).method;
        if (method === "starknet_chainId") {
          return new Response(JSON.stringify({ id: 0, jsonrpc: "2.0", result: CHAIN_ID }));
        }
        return new Response(body, { status });
      }),
    });

const writeOutcome = async (url: string, status: number, body: string): Promise<string> => {
  resetRpcEndpointCooldownsForTests();
  const outcome = await withRpcWrite(
    [url],
    CHAIN_ID,
    (provider) => {
      const fetchEndpoint = Reflect.get(provider.channel, "fetchEndpoint") as (
        method: string,
        params: unknown,
      ) => Promise<unknown>;
      return fetchEndpoint.call(provider.channel, METHOD, {});
    },
    cannedProvider(status, body),
  ).catch((error: unknown) => error);
  if (!(outcome instanceof Error)) throw new Error(`a canned refusal was accepted: ${url}`);
  return outcome.message;
};

const computeRows = async (): Promise<readonly object[]> => {
  const rows: object[] = [];
  for (const [name, url, status, body] of CASES) {
    const gateway = rpcEndpointClass(url) === "wallet-gateway";
    const refusal = gatewayBroadcastRefusal(gateway, status, body);
    rows.push({
      block: "refusal",
      body,
      gateway,
      name,
      refusal: refusal === null ? null : { code: refusal.code, message: refusal.message },
      status,
      transport: await transportOutcome(url, status, body),
      url,
      write: await writeOutcome(url, status, body),
    });
  }
  return rows;
};

/** The fixture text, one JSON object per line. */
export const renderGatewayRefusalParity = async (): Promise<string> => {
  logger.setLogLevel("FATAL");
  return (await computeRows()).map((row) => `${JSON.stringify(row)}\n`).join("");
};
