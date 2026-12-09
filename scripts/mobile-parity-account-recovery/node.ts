/**
 * The canned JSON-RPC node every block of the account-recovery fixture reads through: one
 * account's chain, answered by method and, for `starknet_call`, by the entry point's selector.
 * It rides on `../mobile-transactions-capture`'s recording transport, so every request is
 * recorded in order with the reply fed, and every hash the extension signs is recorded with its
 * signature. Nothing reaches a network.
 */
import { createKrustyKms } from "@bramble/kms-krusty/adapter";
import { createPreferencesStore } from "@bramble/settings/preferences";
import { resetRpcEndpointCooldownsForTests } from "@bramble/starknet/provider";
import * as rpc from "@bramble/starknet/rpc";
import { createMemoryStore } from "@bramble/store/kv";
import { memoryActivityLog } from "@bramble/transactions/activity";
import { deriveAccount } from "@bramble/vault/accounts";
import { BRAAVOS_DEPLOYMENT_CLASS_HASH } from "@bramble/wallet-model/account-families";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import { STARKNET_NETWORKS } from "@bramble/wallet-model/networks";
import { hash } from "starknet";
import { createUnlockSession } from "../../apps/extension/src/background/runtime/session";
import {
  type CapturedExchange,
  type CapturedSignature,
  CONTRACT_NOT_FOUND,
  INVOKE_ESTIMATE,
  PLACEHOLDER_URLS,
  providerFactory,
  type Recorder,
  reply,
  TRANSACTION_MNEMONIC,
} from "../mobile-transactions-capture";

const NETWORK = "SN_SEPOLIA";
const CHAIN_ID = STARKNET_NETWORKS[NETWORK].chainId;

/** The accepted block every pinned read names. */
const ACCEPTED_BLOCK = { block_hash: "0xb7aa05", block_number: 812_345 };
/** The chain's clock: every block read answers this timestamp. */
export const NOW_SECONDS = 1_760_000_000;

/** An answer the node gives a view: its felts, or a JSON-RPC error. */
export type View = readonly string[] | { readonly error: unknown };

/** One account's chain as the node reports it. */
export type Chain = {
  /** The class the account runs; `null` when nothing is deployed there. */
  readonly classHash: string | null;
  /** `starknet_call` answers by entry point name; an unlisted one answers a contract error. */
  readonly views: Readonly<Record<string, View>>;
  /** The estimate's one entry, or its error. */
  readonly estimate?: object | { readonly error: unknown };
  readonly nonce?: string;
  /** Requests whose fetch fails outright, by method or by `starknet_call` entry point. */
  readonly transport?: readonly string[];
};

export const CONTRACT_ERROR = { code: 40, message: "Contract error" };

const ENTRY_POINTS = [
  "get_owner",
  "get_owner_type",
  "get_guardian",
  "get_guardian_backup",
  "get_escape_and_status",
  "get_escape_security_period",
  "get_last_owner_trigger_escape_attempt",
  "get_last_owner_escape_attempt",
  "get_signers",
  "get_deferred_remove_signers",
  "get_execution_time_delay",
] as const;
const SELECTORS = new Map(
  ENTRY_POINTS.map((name) => [BigInt(hash.getSelectorFromName(name)), name]),
);

/** The entry point a `starknet_call` names, if it is one the fixture knows. */
const entryPoint = (params: Record<string, unknown> | undefined): string | undefined => {
  const request = (params?.["request"] ?? {}) as { readonly entry_point_selector?: string };
  return SELECTORS.get(BigInt(request.entry_point_selector ?? "0x0"));
};

/** An estimate entry spending `l2GasPrice` per unit of the canned estimate's L2 gas. */
export const estimateAt = (l2GasPrice: string): object => ({
  ...INVOKE_ESTIMATE,
  l2_gas_price: l2GasPrice,
});

const answer = (
  chain: () => Chain,
  recorder: Recorder,
  method: string,
  params: Record<string, unknown> | undefined,
  account: { readonly address: string; readonly classHash: string },
): { readonly result: unknown } | { readonly error: unknown } => {
  const now = chain();
  switch (method) {
    case "starknet_chainId":
      return { result: CHAIN_ID };
    case "starknet_blockHashAndNumber":
      return { result: ACCEPTED_BLOCK };
    case "starknet_getBlockWithTxHashes":
      return { result: { ...ACCEPTED_BLOCK, timestamp: NOW_SECONDS, transactions: [] } };
    case "starknet_getClassHashAt":
      return now.classHash === null ? { error: CONTRACT_NOT_FOUND } : { result: now.classHash };
    case "starknet_getNonce":
      return { result: now.nonce ?? "0x4" };
    case "starknet_call": {
      if (now.classHash === null) return { error: CONTRACT_NOT_FOUND };
      const view = now.views[entryPoint(params) ?? ""];
      if (view === undefined) return { error: CONTRACT_ERROR };
      return "error" in view ? { error: view.error } : { result: view };
    }
    case "starknet_estimateFee": {
      const estimate = now.estimate ?? INVOKE_ESTIMATE;
      return "error" in estimate ? { error: estimate.error } : { result: [estimate] };
    }
    default:
      return reply(recorder, method, params, account, CHAIN_ID);
  }
};

/** What one case runs against: the account's provider and signer, and what they recorded. */
export type Bench = {
  readonly makeProvider: ReturnType<typeof providerFactory>;
  readonly recorder: Recorder;
  readonly signHash: (messageHash: string) => Promise<{ r: string; s: string }>;
  /** Moves the chain to `next` (a submit after its review). */
  readonly setChain: (next: Chain) => void;
  /** The requests recorded since the last call, in order. */
  readonly take: () => CapturedExchange[];
  /** Every hash signed so far, with its signature. */
  readonly signatures: () => readonly CapturedSignature[];
};

/** A bench for `account` (its key `privateKey`, `null` for one without) over `chain`. */
export const bench = async (
  account: AccountRef,
  privateKey: string | null,
  chain: Chain,
): Promise<Bench> => {
  resetRpcEndpointCooldownsForTests();
  const kms = createKrustyKms(await import("@starknetfoundation/krusty-kms-wasm"));
  let current = chain;
  const recorder: Recorder = {
    events: new Set(),
    exchanges: [],
    signatures: [],
    state: { deployed: chain.classHash !== null, nonce: chain.nonce ?? "0x4" },
  };
  recorder.inject = (method, params) => {
    const named = method === "starknet_call" ? entryPoint(params) : method;
    return named !== undefined && current.transport?.includes(named) ? "transport" : undefined;
  };
  const makeProvider = providerFactory(recorder, account, CHAIN_ID, (r, method, params, acct) =>
    answer(() => current, r, method, params, acct),
  );
  return {
    makeProvider,
    recorder,
    setChain: (next) => {
      current = next;
    },
    signatures: () => recorder.signatures,
    signHash: async (messageHash) => {
      if (privateKey === null) throw new Error("this account holds no key");
      const signature = await kms.signStarkHash(privateKey, messageHash);
      recorder.signatures.push({ hash: messageHash, r: signature.r, s: signature.s });
      return signature;
    },
    take: () => recorder.exchanges.splice(0),
  };
};

/** Account 0 of the published phrase on Sepolia, of `family`, with its key. */
export const phraseAccount = async (
  family: "argent" | "braavos" | "openzeppelin",
  classHash?: string,
): Promise<{ readonly account: AccountRef; readonly privateKey: string }> => {
  const kms = createKrustyKms(await import("@starknetfoundation/krusty-kms-wasm"));
  const { account, privateKey } = await deriveAccount(kms, {
    accountContractType: family,
    accountIndex: 0,
    // A Braavos record names its class: the modern deployment class unless the case says.
    ...(family === "braavos" ? { classHash: classHash ?? BRAAVOS_DEPLOYMENT_CLASS_HASH } : {}),
    mnemonic: TRANSACTION_MNEMONIC,
    networkId: NETWORK,
  });
  return { account, privateKey };
};

/** The same account held on a Ledger: the record a device import writes, with no key. */
export const onLedger = (account: AccountRef): AccountRef =>
  ({
    ...account,
    derivation: {
      accountIndex: 0,
      eip2645application: "LedgerW",
      kind: "ledger",
      path: "m/2645'/1195502025'/1148870696'/0'/0'/0",
    },
  }) as unknown as AccountRef;

const URLS = PLACEHOLDER_URLS;

/** The fixed instant the session and activity log read. */
const NOW_MS = 1_790_000_000_000;
const PASSPHRASE = "parity-session";

/**
 * The background's collaborators for one case: memory stores, an unlocked session on a fixed
 * clock, a vault whose active account is `account` (signing with `privateKey` through the
 * bench), and the production recovery reads and writes, each over the bench's provider.
 */
export const walletDeps = async (bench: Bench, account: AccountRef) => {
  const preferencesStore = createPreferencesStore({ store: createMemoryStore() });
  await preferencesStore.setActiveNetwork(NETWORK);
  const session = createUnlockSession({ now: () => NOW_MS });
  session.unlock(PASSPHRASE);
  const activity = memoryActivityLog(() => NOW_MS);
  const over =
    <I extends { readonly rpcUrls: readonly string[] }, O>(
      run: (input: I, makeProvider: Bench["makeProvider"]) => Promise<O>,
    ) =>
    (input: I): Promise<O> =>
      run({ ...input, rpcUrls: URLS }, bench.makeProvider);
  const deps = {
    activity,
    preferencesStore,
    runtimeRpc: {
      getArgentRecoveryState: over(rpc.getArgentRecoveryState),
      getArgentSigningRestriction: over(rpc.getArgentSigningRestriction),
      getBraavosRecoveryState: over(rpc.getBraavosRecoveryState),
      getBraavosSigningRestriction: over(rpc.getBraavosSigningRestriction),
      getDeploymentStatus: over(rpc.getDeploymentStatus),
      reviewArgentRecovery: over(rpc.reviewArgentRecovery),
      reviewBraavosRecovery: over(rpc.reviewBraavosRecovery),
      submitArgentRecovery: over(rpc.submitArgentRecovery),
      submitBraavosRecovery: over(rpc.submitBraavosRecovery),
    },
    session,
    wallet: {
      async readVault(passphrase: string) {
        if (passphrase !== PASSPHRASE) throw new Error("wrong passphrase");
        return { accounts: [account], activeAccountId: account.id };
      },
      async signHash(input: { readonly messageHash: string }) {
        return { ...(await bench.signHash(input.messageHash)), publicKey: account.publicKeyX };
      },
    },
  };
  return { activity, deps: deps as never };
};

/** A value as JSON would carry it. */
export const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown;

/** A handler's answer, or the message of what it threw. */
export const settled = async (run: () => Promise<unknown>): Promise<object> => {
  try {
    return { response: plain(await run()) };
  } catch (error) {
    return { thrown: error instanceof Error ? error.message : String(error) };
  }
};
