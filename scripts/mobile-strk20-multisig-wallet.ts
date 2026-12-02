/**
 * The wallets `mobile-strk20-multisig.ts` drives: the extension's real background router
 * (`createMessageHandler`) for each co-owner of the G5 parity multisig (a 2-of-3 over accounts of
 * the published phrase), with every node and paymaster reply scripted here and recorded. Nothing
 * reaches a network.
 *
 * What is not the extension's own code: the vault (an in-memory stub that signs with Krusty and
 * keeps the shared key, as `tests/support/multisig-harness.ts` does), the Nostr relay (gift
 * wraps carry their application data in clear, `tests/support/nostr-coordination-network.ts`),
 * and the privacy SDK's compile and prover. The SDK stand-in follows the SDK's protocol exactly
 * as `tests/support/multisig-strk20-sdk.ts` does (a new random per compile, `signCallSet` over
 * the CallSet digest, `heldProof.hold` before proving), over the ABI-pinned `compile_actions`
 * layout. The relay quote, maturity claim and paymaster bodies run through
 * `createOfficialStrk20Service`, the production service.
 */
import { createKrustyKms } from "@bramble/kms-krusty/adapter";
import type { NostrCoordinationStore } from "@bramble/multisig/coordination";
import { memoryMultisigStore } from "@bramble/multisig/repository";
import { computeStrk20CallSetHash } from "@bramble/privacy/call-set-signer";
import { DEFAULT_STRK20_NETWORKS } from "@bramble/privacy/config";
import { createMultisigStrk20Store } from "@bramble/privacy/multisig-strk20-store";
import {
  createOfficialStrk20Service,
  type PrivacySdkRuntime,
} from "@bramble/privacy/official-sdk-service";
import type {
  Strk20HeldProofRequest,
  Strk20PrepareInput,
  Strk20Service,
} from "@bramble/privacy/service";
import { createPreferencesStore } from "@bramble/settings/preferences";
import {
  ARGENT_ACCOUNT_CONTRACT,
  ARGENT_MULTISIG_CONTRACT,
  argentAccountAddress,
  argentSignerGuid,
} from "@bramble/starknet/account-contracts";
import { resetRpcEndpointCooldownsForTests } from "@bramble/starknet/provider";
import { createMemoryStore } from "@bramble/store/kv";
import { memoryActivityLog } from "@bramble/transactions/activity";
import { memoryAllowanceStore } from "@bramble/transactions/allowance-store";
import type { Vault } from "@bramble/vault/schema";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import {
  canonicalFelt,
  STARKNET_NETWORKS,
  STRK_TOKEN_ADDRESS,
} from "@bramble/wallet-model/networks";
import { hash, num, transaction } from "starknet";
import { createMessageHandler } from "../apps/extension/src/background/routing/messages";
import type { RuntimeRpc } from "../apps/extension/src/background/runtime/runtime-rpc";
import { createUnlockSession } from "../apps/extension/src/background/runtime/session";
import {
  compileActionsCalldata,
  encNote,
  useNote,
  withdraw,
} from "../packages/features/privacy/tests/support/multisig-callset";
import { testExtension } from "../tests/support/background-wallet-stub";
import { multisigStrk20WalletMethods } from "../tests/support/multisig-strk20-wallet";
import type { coordinationNetwork } from "../tests/support/nostr-coordination-network";
import {
  type MultisigSigner,
  multisigRecord,
  multisigSigners,
  signAs,
} from "./mobile-multisig-transactions";
import { PARITY_MNEMONIC } from "./mobile-parity";

/** The fixed clock every wallet reads. */
export const NOW_MS = 1_800_000_000_000;
export const NOW_SECONDS = NOW_MS / 1000;
/** The block every compile is made for, and the pool's proof window. */
export const COMPILED_BLOCK = 7_000_000;
export const VALIDITY_BLOCKS = 100;
/** The pool's per-`apply_actions` fee the relay must quote exactly (STRK route). */
export const POOL_FEE = 42n * 10n ** 15n;
export const FEE_RECIPIENT = "0x7e1a7";
export const RELAY_TX_HASH = "0x5e1a7ed";
const E18 = 10n ** 18n;
/** The private STRK balance the stand-in reports. */
const PRIVATE_BALANCE = 100n * E18;

const route = DEFAULT_STRK20_NETWORKS.SN_MAIN;
if (!route?.paymaster) throw new Error("mainnet STRK20 relay missing");
export const PAYMASTER = route.paymaster;
export const POOL = canonicalFelt(route.poolAddress) ?? "";
export const CHAIN_ID = STARKNET_NETWORKS.SN_MAIN.chainId;
export const STRK = canonicalFelt(STRK_TOKEN_ADDRESS) ?? "";
export const sender = { id: "extension-id", url: "chrome-extension://extension-id/sidepanel.html" };

/** The parity multisig, its signers and the shared scalar (parity phrase, account index 9). */
export const parityParties = async () => {
  const signers = await multisigSigners("SN_MAIN");
  const record = multisigRecord("SN_MAIN", signers);
  const kms = createKrustyKms(await import("@starknetfoundation/krusty-kms-wasm"));
  const { privateKey } = await kms.deriveStarknetKeypair(PARITY_MNEMONIC, 0, 9);
  const scalar = canonicalFelt(await kms.deriveStrk20ViewingKey(privateKey, CHAIN_ID, POOL)) ?? "";
  const current = record.currentConfig;
  if (!current || !scalar) throw new Error("parity multisig incomplete");
  return { current, record, scalar, signers };
};
export type Parties = Awaited<ReturnType<typeof parityParties>>;

/** One recorded exchange: the JSON body sent and the reply, by endpoint. */
export type Exchange = { readonly body: unknown; readonly reply: unknown; readonly to: string };

/** What the scripted node and paymaster answer; a case changes it between steps. */
export type Chain = {
  block: number;
  /** Replaces the paymaster's quote result. */
  quote?: (params: Record<string, unknown>) => unknown;
  signerPublicKeys: readonly string[];
  threshold: number;
};

const selectors: Record<string, string> = {
  [hash.getSelectorFromName("get_fee_amount")]: num.toHex(POOL_FEE),
  [hash.getSelectorFromName("get_proof_validity_blocks")]: num.toHex(VALIDITY_BLOCKS),
};
const selectorKey = (value: unknown) => canonicalFelt(String(value)) ?? "";
for (const key of Object.keys(selectors)) {
  selectors[selectorKey(key)] = selectors[key] ?? "";
}

/** The relay's honest quote for `params`, as AVNU's sponsored-private route answers. */
export const honestQuote = (params: Record<string, unknown>) => ({
  fee: {
    estimated_fee_in_strk: "0x1",
    gas_token_price_in_strk: "0x1",
    suggested_max_fee_in_strk: "0x2",
  },
  fee_action: {
    amount: num.toHex(POOL_FEE),
    recipient: FEE_RECIPIENT,
    token: STRK,
    type: "withdraw",
  },
  parameters: params["parameters"],
  type: "apply_action",
});

/** Installs the scripted node and paymaster as `fetch`, recording into `log`. */
export const scriptedFetch = (chain: Chain, log: Exchange[]) =>
  (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const to = String(input);
    const body = JSON.parse(String(init?.body)) as {
      id: unknown;
      method: string;
      params: Record<string, unknown>;
    };
    let result: unknown;
    if (to === PAYMASTER.url && body.method === "paymaster_buildTransaction") {
      result = (chain.quote ?? honestQuote)(body.params);
    } else if (to === PAYMASTER.url && body.method === "paymaster_executeTransaction") {
      result = { transaction_hash: RELAY_TX_HASH };
    } else if (body.method === "starknet_blockNumber") {
      result = chain.block;
    } else if (body.method === "starknet_chainId") {
      result = CHAIN_ID;
    } else if (body.method === "starknet_call") {
      const request = body.params["request"] as { entry_point_selector: string };
      const answer = selectors[selectorKey(request.entry_point_selector)];
      if (!answer) throw new Error(`unscripted call ${request.entry_point_selector}`);
      result = [answer];
    } else {
      throw new Error(`unscripted ${to} ${body.method}`);
    }
    const reply = { id: body.id, jsonrpc: "2.0", result };
    log.push({ body, reply, to: to === PAYMASTER.url ? "paymaster" : "node" });
    return Response.json(reply);
  }) as typeof fetch;

const accountFor = (signer: MultisigSigner): AccountRef => {
  const address = argentAccountAddress(signer.publicKey);
  return {
    accountContractType: "argent",
    address,
    classHash: ARGENT_ACCOUNT_CONTRACT.classHash,
    derivation: { kind: "imported-raw-key" },
    deploymentSalt: signer.publicKey,
    id: `SN_MAIN:${address}`,
    networkId: "SN_MAIN",
    publicKeyX: signer.publicKey,
  };
};

// The `compile_actions` client actions the SDK builds for one relay batch: a note spent (its
// channel key is this compile's random), then each action, the relay fee withdrawal last.
const relayActions = (input: Strk20PrepareInput, random: string) => [
  useNote(STRK).map((felt, index) => (index === 1 ? random : felt)),
  ...input.actions.map((action) => {
    if (action.type === "withdraw") {
      return withdraw(action.recipient, action.token, BigInt(action.amount));
    }
    if (action.type === "transfer") {
      return encNote(action.recipient, action.token, BigInt(action.amount));
    }
    throw new Error(`no stand-in compile for ${action.type}`);
  }),
];

// The withdrawals in a compiled request's `__execute__` calldata, in the layout `relayActions`
// writes: what the prover proves is the compiled request, not the caller's action list.
const provedWithdrawals = (request: Strk20HeldProofRequest): string[][] => {
  const felts = (request.invocation["calldata"] as string[]).map((felt) => num.toHex(felt));
  const out: string[][] = [];
  for (let at = 11; at < felts.length; ) {
    if (felts[at] === "0x7") out.push(felts.slice(at + 1, at + 4));
    at +=
      felts[at] === "0x7" ? 5 : felts[at] === "0x3" ? 7 : felts[at] === "0x0" ? 2 : felts.length;
  }
  return out;
};

// Per-wallet counters: the compile's random and the proof's fingerprint.
type ProofCounts = { readonly compiled: () => number; readonly proved: () => number };
const proofCounts = (): ProofCounts => {
  let compiles = 0;
  let proofs = 0;
  return { compiled: () => ++compiles, proved: () => ++proofs };
};

// Resumes the held request, or compiles a new one (the next random), has its CallSet signed and
// passes it through `heldProof.hold`, as the SDK does.
const compiledRequest = async (
  input: Strk20PrepareInput,
  counts: ProofCounts,
  actions: (random: string) => readonly (readonly string[])[],
): Promise<Strk20HeldProofRequest> => {
  const resumed = (await input.heldProof?.resume()) ?? null;
  if (resumed) return resumed;
  const scalar = await input.viewingKey();
  const random = num.toHex(0x1000 + counts.compiled());
  const call = {
    calldata: [...compileActionsCalldata(input.account.address, scalar, actions(random))],
    contractAddress: POOL,
    entrypoint: "compile_actions",
  };
  const digest = num.toHex(computeStrk20CallSetHash(input.account.address, [call], CHAIN_ID));
  const signature = (await input.signCallSet?.(digest, [call])) ?? [];
  const compiled: Strk20HeldProofRequest = {
    invocation: {
      calldata: transaction.getExecuteCalldata([call], "1").map((felt) => num.toHex(felt)),
      nonce: "0x0",
      sender_address: input.account.address,
      signature,
      type: "INVOKE",
      version: "0x3",
    },
    provingBlock: COMPILED_BLOCK,
  };
  return input.heldProof ? input.heldProof.hold(compiled) : compiled;
};

// A proof of `request`: its server actions follow the pool's `ServerAction` ABI as
// `mobile-strk20-relay.ts` mocks them (`WriteOnce { slot, [0x1] }`, then a `TransferTo` per
// withdrawal, screening `None`), with the base block at proof fact 4 and a per-proof fingerprint
// as the last fact.
const proofOf = (request: Strk20HeldProofRequest, counts: ProofCounts) => {
  const proof = counts.proved();
  const withdrawals = provedWithdrawals(request).flatMap((felts) => ["0x3", ...felts]);
  const count = num.toHex(1 + withdrawals.length / 4);
  const server = [count, "0x0", num.toHex(0x5100 + proof), "0x1", "0x1", ...withdrawals];
  const base = num.toHex(request.provingBlock);
  return {
    call: { calldata: [...server, "0x1"], contract_address: POOL, entry_point: "apply_actions" },
    proof: {
      data: "cHJvb2Y=",
      output: ["0x55", ...server],
      proof_facts: [
        "0x1",
        "0x2",
        "0x3",
        "0x4",
        base,
        "0x6",
        "0x7",
        "0x1",
        num.toHex(0xf00 + proof),
      ],
    },
  };
};

/** The SDK stand-in over the production service. */
const sdkStandIn = (official: Strk20Service, counts: ProofCounts) =>
  ({
    ...official,
    async privateBalances() {
      return [{ balance: PRIVATE_BALANCE.toString(), token: STRK }];
    },
    async prepare(input: Strk20PrepareInput) {
      return proofOf(await compiledRequest(input, counts, (r) => relayActions(input, r)), counts);
    },
    async prepareRegistration(input: Strk20PrepareInput) {
      const proved = proofOf(
        await compiledRequest({ ...input, actions: [] }, counts, (r) => [["0x0", r]]),
        counts,
      );
      const { calldata, contract_address } = proved.call;
      return {
        allowanceGrants: [],
        calls: [{ calldata, contractAddress: contract_address, entrypoint: "apply_actions" }],
        proof: proved.proof,
      };
    },
  }) as unknown as Strk20Service;

/** One co-owner's extension: its router, stores and the scripted chain it reads. */
export const makeWallet = async (input: {
  readonly chain: Chain;
  readonly coordination: ReturnType<ReturnType<typeof coordinationNetwork>["identity"]>;
  readonly log: Exchange[];
  readonly parties: Parties;
  readonly signer: MultisigSigner;
  readonly checkpoints: NostrCoordinationStore;
}) => {
  const { chain, parties } = input;
  const account = accountFor(input.signer);
  const keys = multisigStrk20WalletMethods();
  const multisigStore = memoryMultisigStore();
  const strk20MultisigStore = createMultisigStrk20Store(createMemoryStore());
  const preferencesStore = createPreferencesStore({ store: createMemoryStore() });
  const session = createUnlockSession();
  session.unlock("correct horse battery staple");
  const counts = proofCounts();
  const http = scriptedFetch(chain, input.log);
  const official = createOfficialStrk20Service({
    http,
    nowSeconds: () => NOW_SECONDS,
    pauseForServiceRetry: async () => undefined,
    sdk: {} as PrivacySdkRuntime,
    waitForAccepted: async () => chain.block,
  });
  const wallet = {
    ...keys,
    async createMultisigStrk20Key(scope: Parameters<typeof keys.createMultisigStrk20Key>[0]) {
      await keys.acceptMultisigStrk20Key({ ...scope, key: parties.scalar });
      return "created" as const;
    },
    async generateMnemonic() {
      return "unused";
    },
    async getGrantedAccounts() {
      return [account];
    },
    async nostrPublicKey() {
      return input.coordination.publicKey;
    },
    async openNostrApplicationData(request: { readonly eventJson: string }) {
      return input.coordination.open(request.eventJson);
    },
    async openNostrApplicationDataBatch(request: {
      readonly eventJsons: readonly string[];
      readonly isAuthorized: () => boolean;
    }) {
      const opened = [];
      for (const eventJson of request.eventJsons) {
        opened.push(await input.coordination.open(eventJson).catch(() => null));
      }
      return opened;
    },
    async readVault() {
      return { accounts: [account], activeAccountId: account.id } as unknown as Vault;
    },
    async signHash(request: { readonly messageHash: string }) {
      return signAs(input.signer, request.messageHash);
    },
    async status() {
      return {
        accountCount: 1,
        activeAccountId: account.id,
        hasVault: true,
        locked: false,
        ready: false,
      };
    },
    async wrapNostrApplicationData(request: {
      readonly content: string;
      readonly identifier: string;
      readonly recipientPublicKey: string;
    }) {
      return input.coordination.wrap(request);
    },
  };
  const multisig = {
    async getConfig() {
      return {
        classHash: ARGENT_MULTISIG_CONTRACT.classHash,
        signerGuids: chain.signerPublicKeys.map(argentSignerGuid),
        threshold: chain.threshold,
      };
    },
    async getNonce() {
      return "0x5";
    },
    async getSignerPublicKeys() {
      return { signerPublicKeys: chain.signerPublicKeys, unsupportedSigners: [] };
    },
    async isClassDeclared() {
      return true;
    },
    async resolveSignerAccount() {
      return {
        accountContractType: "argent",
        address: account.address,
        publicKeyX: account.publicKeyX,
      };
    },
  };
  const handler = createMessageHandler(wallet as never, testExtension, {
    activity: memoryActivityLog(() => NOW_MS),
    allowanceStore: memoryAllowanceStore(),
    multisigStore,
    nostrCoordinationStore: input.checkpoints,
    nostrRelayTransport: input.coordination.transport,
    now: () => NOW_MS,
    preferencesStore,
    runtimeRpc: {
      async getTokenBalances() {
        return [];
      },
      multisig,
      strk20: sdkStandIn(official, counts),
    } as unknown as RuntimeRpc,
    session,
    strk20MultisigStore,
  });
  await multisigStore.upsertMultisig(parties.record);
  const send = async (message: Record<string, unknown>): Promise<unknown> => {
    resetRpcEndpointCooldownsForTests();
    const original = globalThis.fetch;
    globalThis.fetch = http;
    try {
      return JSON.parse(JSON.stringify(await handler(message, sender)));
    } finally {
      globalThis.fetch = original;
    }
  };
  return {
    account,
    multisigStore,
    preferencesStore,
    send,
    session,
    store: strk20MultisigStore,
  };
};
export type Wallet = Awaited<ReturnType<typeof makeWallet>>;
