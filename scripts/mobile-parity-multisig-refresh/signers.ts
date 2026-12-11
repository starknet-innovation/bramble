/**
 * The `signers` block (wallet-core audit A8): `getArgentMultisigSignerPublicKeys`, the
 * `SignerLinked` read a refresh's `discoverArgentSigners` makes, run with a production starknet.js
 * provider (`createRpcProvider`) whose transport is the canned node. It pins the latest accepted
 * block, checks the class at the pin, bisects `starknet_getClassHashAt` for the deployment block,
 * then pages `starknet_getEvents` from there to the pin. `requests` lists every JSON-RPC request
 * in order with the reply fed; `result` is the decoded keys and unsupported signers, or `error`
 * the refusal's message. The multisig's address and its members' keys are the fixture's; the
 * chain's blocks, events and the non-Stark GUIDs are made up.
 */
import { getArgentMultisigSignerPublicKeys } from "@bramble/multisig/chain";
import { ARGENT_MULTISIG_CONTRACT } from "@bramble/starknet/account-contracts";
import { createRpcProvider, resetRpcEndpointCooldownsForTests } from "@bramble/starknet/provider";
import { hash } from "starknet";
import type { Setup } from "../mobile-parity-multisig-import/shared";
import { PLACEHOLDER_URLS } from "../mobile-transactions-capture";
import { type Answer, type Exchange, recordingFetch } from "./node";

const SIGNER_LINKED = hash.getSelectorFromName("SignerLinked");
const WEBAUTHN_GUID = "0x3c1e1f7e0d4a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4";
const HEAD = { block_hash: "0x5ea1", block_number: 1_000 };
const NEXT_HEAD = { block_hash: "0x5ea2", block_number: 1_001 };
const DEPLOYED_AT = 637;
const BLOCK_NOT_FOUND = { error: { code: 24, message: "Block not found" } };

type Event = { readonly guid: string; readonly data: readonly string[] };

type Chain = {
  /** Successive answers to the head read; the last repeats. */
  readonly heads?: readonly { readonly block_hash: string; readonly block_number: number }[];
  readonly classHash?: string;
  /** Event pages, chained by continuation tokens `page-1`, `page-2`, ... */
  readonly pages: readonly (readonly Event[])[];
  /** A pinned hash the answering node does not know ("Block not found" at it). */
  readonly unknownPin?: string;
};

type Case = {
  readonly name: string;
  /** The GUIDs the authority read returned, in its order. */
  readonly signerGuids: (setup: Setup) => readonly string[];
  readonly chain: (setup: Setup) => Chain;
};

const memberAt = (setup: Setup, index: number) => {
  const signer = setup.signers[index];
  if (!signer) throw new Error(`no signer ${index}`);
  return signer;
};
const stark = (setup: Setup, index: number, key?: number): Event => ({
  data: ["0x0", memberAt(setup, key ?? index).publicKey],
  guid: memberAt(setup, index).guid,
});
const scheme = (guid: string, discriminator: string): Event => ({ data: [discriminator], guid });

const CASES: readonly Case[] = [
  {
    chain: (s) => ({
      pages: [
        [stark(s, 2), scheme(WEBAUTHN_GUID, "0x4"), stark(s, 4)],
        [stark(s, 0), stark(s, 2)],
      ],
    }),
    name: "a Stark key, a webauthn signer, an outsider and a second page",
    signerGuids: (s) => [memberAt(s, 2).guid, WEBAUTHN_GUID, memberAt(s, 0).guid],
  },
  {
    chain: (s) => ({ pages: [[stark(s, 2, 0)]] }),
    name: "a key that does not derive to its GUID",
    signerGuids: (s) => [memberAt(s, 2).guid],
  },
  {
    chain: (s) => ({ pages: [[stark(s, 2)], [scheme(memberAt(s, 2).guid, "0x4")]] }),
    name: "conflicting events for one GUID",
    signerGuids: (s) => [memberAt(s, 2).guid],
  },
  {
    chain: () => ({ pages: [[scheme(WEBAUTHN_GUID, "0x5")]] }),
    name: "an unknown signer scheme",
    signerGuids: () => [WEBAUTHN_GUID],
  },
  {
    chain: () => ({ classHash: "0x1234", pages: [] }),
    name: "another class at the pin",
    signerGuids: (s) => [memberAt(s, 2).guid],
  },
  {
    chain: (s) => ({
      heads: [HEAD, NEXT_HEAD],
      pages: [[stark(s, 2)]],
      unknownPin: HEAD.block_hash,
    }),
    name: "a node that does not know the pinned block re-pins",
    signerGuids: (s) => [memberAt(s, 2).guid],
  },
];

const blockId = (params: Record<string, unknown>): Record<string, unknown> =>
  (params["block_id"] ?? {}) as Record<string, unknown>;

/** The canned node's answer for `chain`, counting head reads across the case. */
const nodeFor = (setup: Setup, chain: Chain) => {
  let headReads = 0;
  const heads = chain.heads ?? [HEAD];
  return (method: string, params: Record<string, unknown>): Answer => {
    if (method === "starknet_blockHashAndNumber") {
      const head = heads[Math.min(headReads, heads.length - 1)];
      headReads += 1;
      return { result: head };
    }
    if (method === "starknet_getClassHashAt") {
      const block = blockId(params);
      if (block["block_hash"] !== undefined) {
        if (block["block_hash"] === chain.unknownPin) return BLOCK_NOT_FOUND;
        return { result: chain.classHash ?? ARGENT_MULTISIG_CONTRACT.classHash };
      }
      return Number(block["block_number"]) < DEPLOYED_AT
        ? { error: { code: 20, message: "Contract not found" } }
        : { result: ARGENT_MULTISIG_CONTRACT.classHash };
    }
    if (method === "starknet_getEvents") {
      const filter = (params["filter"] ?? {}) as Record<string, unknown>;
      const token = filter["continuation_token"];
      const index = typeof token === "string" ? Number(token.replace("page-", "")) : 0;
      const page = chain.pages[index] ?? [];
      return {
        result: {
          events: page.map((event) => ({
            block_hash: HEAD.block_hash,
            block_number: DEPLOYED_AT + index,
            data: event.data,
            from_address: setup.record.address,
            keys: [SIGNER_LINKED, event.guid],
            transaction_hash: "0x7a11",
          })),
          ...(index + 1 < chain.pages.length ? { continuation_token: `page-${index + 1}` } : {}),
        },
      };
    }
    return { error: { code: -32601, message: "Method not found" } };
  };
};

/** Every signers case, in order. */
export const computeSignerReads = async (setup: Setup): Promise<readonly object[]> => {
  const out = [];
  for (const item of CASES) {
    resetRpcEndpointCooldownsForTests();
    const requests: Exchange[] = [];
    const chain = item.chain(setup);
    const respond = nodeFor(setup, chain);
    const signerGuids = item.signerGuids(setup);
    const outcome = await getArgentMultisigSignerPublicKeys({
      address: setup.record.address,
      makeProvider: (nodeUrl) =>
        createRpcProvider(nodeUrl, { baseFetch: recordingFetch(requests, respond) as never }),
      rpcUrls: PLACEHOLDER_URLS,
      signerGuids,
    }).then(
      (result) => ({ result }),
      (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
    );
    out.push({ address: setup.record.address, name: item.name, requests, signerGuids, ...outcome });
  }
  return out;
};
