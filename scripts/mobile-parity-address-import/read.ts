/**
 * The `read` block: `getAccountOwner` (`transactions/account-owner.ts`) over a fake node, one
 * endpoint, per case: every JSON-RPC request as sent (`method`, `params`), the answer the node
 * gave, and the reading, or `unreadable` with the error thrown (which the proof answers as
 * "account lookup unavailable").
 */

import { createRpcProvider } from "@bramble/starknet/provider";
import { getAccountOwner } from "@bramble/starknet/rpc";
import {
  ARGENT_ACCOUNT_CLASS_HASH,
  BRAAVOS_DEPLOYMENT_CLASS_HASH,
} from "@bramble/wallet-model/account-families";
import { OPENZEPPELIN_ACCOUNT_CLASS_HASH } from "@bramble/wallet-model/accounts";
import { STARKNET_NETWORKS } from "@bramble/wallet-model/networks";
import { ARGENT_031, BRAAVOS_CURRENT, OWNER_KEY, PASTED } from "./shared";

type Answer = { readonly result: unknown } | { readonly error: object };
// Each method's answers in order; the last one repeats.
type Script = Readonly<Record<string, readonly Answer[]>>;

const CHAIN_ID = STARKNET_NETWORKS.SN_MAIN.chainId;
const BLOCK = { block_hash: "0x4b1c", block_number: 812_345 };
const ok = (result: unknown): readonly Answer[] => [{ result }];
const BLOCK_NOT_FOUND: Answer = { error: { code: 24, message: "Block not found" } };
const CONTRACT_NOT_FOUND: Answer = { error: { code: 20, message: "Contract not found" } };
const REVERT: Answer = { error: { code: 40, message: "Contract error" } };

// A deployed account: chain, block, class, then the family's own reads.
const deployed = (classHash: string, reads: Script = {}): Script => ({
  starknet_blockHashAndNumber: ok(BLOCK),
  starknet_chainId: ok(CHAIN_ID),
  starknet_getClassHashAt: ok(classHash),
  ...reads,
});

const CASES: readonly (readonly [name: string, script: Script])[] = [
  [
    "argent 0.4.0 with a stark owner",
    deployed(ARGENT_ACCOUNT_CLASS_HASH, {
      get_owner: ok([OWNER_KEY]),
      get_owner_type: ok(["0x0"]),
    }),
  ],
  [
    "argent 0.4.0 with another signer type",
    deployed(ARGENT_ACCOUNT_CLASS_HASH, { get_owner_type: ok(["0x2"]) }),
  ],
  [
    "argent 0.4.0 owner type spelled padded",
    deployed(ARGENT_ACCOUNT_CLASS_HASH, {
      get_owner: ok([OWNER_KEY]),
      get_owner_type: ok(["0x00"]),
    }),
  ],
  ["argent 0.3.1 has no owner type", deployed(ARGENT_031, { get_owner: ok([OWNER_KEY]) })],
  [
    "braavos with a stark signer",
    deployed(BRAAVOS_CURRENT, { get_signers: ok(["0x1", OWNER_KEY, "0x0", "0x0"]) }),
  ],
  [
    "braavos 1.0.0 with two stark signers and a strong one",
    deployed(BRAAVOS_DEPLOYMENT_CLASS_HASH, {
      get_signers: ok(["0x2", OWNER_KEY, "0x5", "0x1", "0x7", "0x0"]),
    }),
  ],
  [
    "braavos with no stark signer",
    deployed(BRAAVOS_CURRENT, { get_signers: ok(["0x0", "0x1", "0x7", "0x0"]) }),
  ],
  ["bramble's own openzeppelin class", deployed(OPENZEPPELIN_ACCOUNT_CLASS_HASH)],
  ["an unknown class", deployed("0x1234")],
  ["class zero", deployed("0x0")],
  [
    "no contract at the address",
    { ...deployed("0x0"), starknet_getClassHashAt: [CONTRACT_NOT_FOUND] },
  ],
  [
    "a block the endpoint has not seen, then found",
    {
      ...deployed(ARGENT_031, { get_owner: ok([OWNER_KEY]) }),
      starknet_getClassHashAt: [BLOCK_NOT_FOUND, { result: ARGENT_031 }],
    },
  ],
  [
    "a block not found on every pin",
    { ...deployed(ARGENT_031), starknet_getClassHashAt: [BLOCK_NOT_FOUND] },
  ],
  [
    "a block not found on the owner read, then found",
    deployed(ARGENT_031, { get_owner: [BLOCK_NOT_FOUND, { result: [OWNER_KEY] }] }),
  ],
  ["another chain", { ...deployed(ARGENT_031), starknet_chainId: ok("0x534e5f5345504f4c4941") }],
  ["an owner of two felts", deployed(ARGENT_031, { get_owner: ok([OWNER_KEY, "0x1"]) })],
  ["an owner of zero", deployed(ARGENT_031, { get_owner: ok(["0x0"]) })],
  [
    "an owner type of two felts",
    deployed(ARGENT_ACCOUNT_CLASS_HASH, { get_owner_type: ok(["0x0", "0x0"]) }),
  ],
  [
    "an owner type that is not a felt",
    deployed(ARGENT_ACCOUNT_CLASS_HASH, { get_owner_type: ok(["0xzz"]) }),
  ],
  ["a short signer list", deployed(BRAAVOS_CURRENT, { get_signers: ok(["0x2", OWNER_KEY]) })],
  ["a reverted owner read", deployed(ARGENT_031, { get_owner: [REVERT] })],
  [
    "a malformed block",
    { ...deployed(ARGENT_031), starknet_blockHashAndNumber: ok({ block_number: 1 }) },
  ],
];

// The script key for one request: the method, or the entrypoint a call names.
const keyFor = (method: string, params: unknown, names: Map<string, string>): string => {
  if (method !== "starknet_call") return method;
  const selector = (params as { request: { entry_point_selector: string } }).request
    .entry_point_selector;
  return names.get(selector) ?? selector;
};

const selectorNames = async (): Promise<Map<string, string>> => {
  const { hash } = await import("starknet");
  return new Map(
    ["get_owner", "get_owner_type", "get_signers"].map((name) => [
      hash.getSelectorFromName(name),
      name,
    ]),
  );
};

const runCase = async (script: Script, names: Map<string, string>) => {
  const used = new Map<string, number>();
  const exchanges: { method: string; params: unknown; answer: Answer }[] = [];
  const makeProvider = (nodeUrl: string) =>
    createRpcProvider(nodeUrl, {
      baseFetch: async (_input, init) => {
        const { id, method, params } = JSON.parse(String(init?.body));
        const key = keyFor(method, params, names);
        const answers = script[key];
        if (!answers) throw new Error(`the case has no answer for ${key}`);
        const at = used.get(key) ?? 0;
        used.set(key, at + 1);
        const answer = answers[Math.min(at, answers.length - 1)] as Answer;
        exchanges.push({ answer, method, params: params ?? null });
        return new Response(JSON.stringify({ id, jsonrpc: "2.0", ...answer }));
      },
    });
  const outcome = await getAccountOwner(
    { accountAddress: PASTED, chainId: CHAIN_ID, rpcUrls: ["https://capture.invalid/rpc"] },
    makeProvider,
  ).then(
    (reading) => ({ reading }),
    (error: unknown) => ({ unreadable: error instanceof Error ? error.message : String(error) }),
  );
  return { exchanges, ...outcome };
};

/** One row per case. */
export const computeReads = async (): Promise<readonly object[]> => {
  const names = await selectorNames();
  const rows: object[] = [];
  for (const [name, script] of CASES) {
    rows.push({ address: PASTED, chainId: CHAIN_ID, name, ...(await runCase(script, names)) });
  }
  return rows;
};
