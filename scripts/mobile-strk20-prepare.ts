/**
 * The STRK20 proof preparation vectors for wallet-core (`privacy::prepare`): the extension's
 * `prepareWith` (`official-sdk-preparation.ts`) run as production runs it, with the maturity
 * runtime, against a recording JSON-RPC node with scripted replies. The SDK's builder and prover
 * are replaced at the seams `prepareWith` already takes (`builderForTransfers`, the runtime's
 * `executeWithInvocation`): they record the block they were asked for and answer, or throw the
 * SDK's own failure text (`Indexer API <path> failed (<status>): <body>`, `Proving service HTTP
 * <status>: <body>`). What the job does inside them is `extension-strk20-jobs.jsonl`'s.
 *
 * Each line is one run: its inputs, then `events` in order — every node request with its reply,
 * each maturity poll pause, each round pause (`pauseForServiceRetry`'s attempt, its hint and the
 * delay the default pause would sleep), each `beforeProof`, each build and prove with the block
 * it was given — and the outcome (the proving block, or the error's class and message).
 *
 * The account is the published E2E phrase's (`TRANSACTION_MNEMONIC`), OpenZeppelin, index 0; no
 * key is used, since the builder is replaced.
 */
import { createKrustyKms } from "@bramble/kms-krusty/adapter";
import { DEFAULT_STRK20_NETWORKS, STRK20_MAINNET_POOL } from "@bramble/privacy/config";
import { memoryStrk20MaturityStore } from "@bramble/privacy/maturity";
import { createStrk20MaturityRuntime } from "@bramble/privacy/official-sdk-maturity";
import { type HistoricalState, prepareWith } from "@bramble/privacy/official-sdk-preparation";
import type { PrivacySdkRuntime } from "@bramble/privacy/official-sdk-runtime";
import { createRpcProvider, resetRpcEndpointCooldownsForTests } from "@bramble/starknet/provider";
import { deriveAccount } from "@bramble/vault/accounts";
import { STARKNET_NETWORKS } from "@bramble/wallet-model/networks";
import { logger, type RpcProvider } from "starknet";
import { STRK, TRANSACTION_MNEMONIC } from "./mobile-transactions-capture";

logger.setLogLevel("FATAL");

/** Repository-relative path of the committed vectors, one JSON line each. */
export const STRK20_PREPARE_PATH = "mobile/core/tests/fixtures/extension-strk20-prepare.jsonl";

const RPC_URL = "https://capture.invalid/rpc";
const CLOCK_MS = 1_800_000_000_000;
const pool = STRK20_MAINNET_POOL;

type RpcAnswer = { result: unknown } | { error: { code: number; message: string } };
type Build = "ok" | "rate-limited" | "failed";
type Prove = "ok" | "rate-limited" | "failed";

type PrepareCase = {
  readonly id: string;
  readonly actions: readonly { type: "deposit"; token: string; amount: string }[];
  readonly historicalState?: HistoricalState;
  readonly simulate?: boolean;
  /** Replies, in order, per method; an unscripted call fails the run. */
  readonly node: Partial<
    Record<"starknet_blockNumber" | "starknet_getClassHashAt" | "starknet_call", RpcAnswer[]>
  >;
  readonly builds: Build[];
  readonly proves: Prove[];
};

const ok = (result: unknown): RpcAnswer => ({ result });
const throttled: RpcAnswer = { error: { code: -32005, message: "rate limit exceeded" } };
const missing: RpcAnswer = { error: { code: 20, message: "Contract not found" } };
const deposit = (amount: string) => ({
  type: "deposit" as const,
  token: STRK("SN_MAIN").address,
  amount,
});
const CLASS = ok("0x61dac032f228abef9c6626f995015233097ae253a7f72d68552db02f2971b8f");

const CASES: readonly PrepareCase[] = [
  {
    // A registration: the class at the candidate block, the gate, then build and prove there.
    actions: [],
    builds: ["ok"],
    historicalState: "registration",
    id: "registration",
    node: { starknet_blockNumber: [ok(1_000_010)], starknet_getClassHashAt: [CLASS] },
    proves: ["ok"],
  },
  {
    // Deposits summed per token (5 + 6): short at the first candidate, polled past, then ready.
    actions: [deposit("5"), deposit("6")],
    builds: ["ok"],
    id: "deposits-polled-past",
    node: {
      starknet_blockNumber: [ok(1_000_010), ok(1_000_011)],
      starknet_call: [ok(["0xa", "0x0"]), ok(["0xb", "0x0"])],
    },
    proves: ["ok"],
  },
  {
    // A first shield: no balance read while the class is missing.
    actions: [deposit("5")],
    builds: ["ok"],
    historicalState: "first-shield",
    id: "first-shield-class-first",
    node: {
      starknet_blockNumber: [ok(1_000_010), ok(1_000_011)],
      starknet_call: [ok(["0x5", "0x0"])],
      starknet_getClassHashAt: [missing, CLASS],
    },
    proves: ["ok"],
  },
  {
    // Three rounds: the tip read throttled, then discovery, then the prover; the last is final.
    actions: [],
    builds: ["rate-limited", "ok"],
    id: "throttled-rounds",
    node: { starknet_blockNumber: [throttled, ok(1_000_010), ok(1_000_010)] },
    proves: ["rate-limited"],
  },
  {
    // A simulation: no gate, and the proof is blanked.
    actions: [],
    builds: ["ok"],
    id: "simulate",
    node: { starknet_blockNumber: [ok(1_000_010)] },
    proves: ["ok"],
    simulate: true,
  },
  {
    // Any other failure is final at once.
    actions: [],
    builds: ["failed"],
    id: "failure-final",
    node: { starknet_blockNumber: [ok(1_000_010)] },
    proves: [],
  },
];

const errorRecord = (error: unknown) => ({
  class: error instanceof Error ? error.constructor.name : typeof error,
  message: error instanceof Error ? error.message : String(error),
});

const kms = createKrustyKms(await import("@starknetfoundation/krusty-kms-wasm"));

const run = async (spec: PrepareCase) => {
  const derived = await deriveAccount(kms, {
    accountContractType: "openzeppelin",
    accountIndex: 0,
    mnemonic: TRANSACTION_MNEMONIC,
    networkId: "SN_MAIN",
  });
  const account = derived.account;
  const events: unknown[] = [];
  const replies = Object.fromEntries(
    Object.entries(spec.node).map(([method, answers]) => [method, [...answers]]),
  ) as Record<string, RpcAnswer[]>;
  const builds = [...spec.builds];
  const proves = [...spec.proves];
  let provedAt: number | null = null;
  const providerFor = (nodeUrl: string): RpcProvider =>
    createRpcProvider(nodeUrl, {
      baseFetch: (async (_input: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { id: number; method: string };
        const answer = replies[body.method]?.shift();
        if (!answer) throw new Error(`${spec.id}: unscripted ${body.method}`);
        const reply = { id: body.id, jsonrpc: "2.0", ...answer };
        events.push({ request: body, reply });
        return new Response(JSON.stringify(reply), {
          headers: { "content-type": "application/json" },
          status: 200,
        });
      }) as never,
      transactionRetryIntervalFallback: 1,
    });
  const sdk = {
    createPrivateTransfers: () => ({
      executeWithInvocation: async (_invocation: unknown, block: number) => {
        const outcome = proves.shift();
        events.push({ prove: block, outcome });
        provedAt = block;
        if (outcome === "rate-limited") throw new Error("Proving service HTTP 429: ");
        if (outcome !== "ok") throw new Error("Proving service HTTP 500: oops");
        return {
          callAndProof: {
            call: { calldata: ["0x1"], contractAddress: pool, entrypoint: "apply_actions" },
            proof: { data: "cHJvb2Y=", output: ["0x1"], proofFacts: ["0x1"] },
          },
          warnings: [],
        };
      },
    }),
  } as unknown as PrivacySdkRuntime;
  const builder = () =>
    ({
      createProofInvocation: async ({ provingBlockId }: { provingBlockId: number }) => {
        const outcome = builds.shift();
        events.push({ build: provingBlockId, outcome });
        if (outcome === "rate-limited") {
          throw new Error("Indexer API /v1/sync/outgoing_state failed (429): Too Many Requests");
        }
        if (outcome !== "ok")
          throw new Error("Indexer API /v1/sync/outgoing_state failed (500): oops");
        return { invocation: { recorded: true }, registry: null, warnings: [] };
      },
    }) as never;
  const maturity = createStrk20MaturityRuntime({
    pause: async () => {
      events.push({ pause: "maturity" });
    },
    store: memoryStrk20MaturityStore(),
  });
  const input = {
    account,
    actions: spec.actions,
    config: DEFAULT_STRK20_NETWORKS.SN_MAIN ?? null,
    isAuthorized: () => true,
    rpcUrls: [RPC_URL],
    signHash: () => Promise.reject(new Error("no signing")),
    simulate: spec.simulate === true,
    viewingKey: () => Promise.reject(new Error("no viewing key")),
  } as never;
  const saved = { fetch: globalThis.fetch, now: Date.now };
  globalThis.fetch = (() => Promise.reject(new Error("no network"))) as unknown as typeof fetch;
  Date.now = () => CLOCK_MS;
  resetRpcEndpointCooldownsForTests();
  let outcome: unknown;
  try {
    const proof = await prepareWith(
      sdk,
      input,
      maturity,
      providerFor,
      async (attempt, retryAfterMilliseconds) => {
        // `defaultServiceRetryPause`'s delay, recorded instead of slept.
        events.push({
          pause: "round",
          attempt,
          retryAfterMilliseconds: retryAfterMilliseconds ?? null,
          delayMs: retryAfterMilliseconds ?? attempt * 1_000,
        });
      },
      async () => {
        events.push({ gate: true });
      },
      builder,
      spec.historicalState,
    );
    outcome = { provingBlock: provedAt, proof: proof.proof };
  } catch (error) {
    outcome = { error: errorRecord(error) };
  } finally {
    globalThis.fetch = saved.fetch;
    Date.now = saved.now;
  }
  const left = [...Object.values(replies).flat(), ...builds, ...proves];
  if (left.length > 0) throw new Error(`${spec.id}: unused script ${JSON.stringify(left)}`);
  return {
    kind: "prepare",
    id: spec.id,
    source: "extension:prepareWith",
    chainId: STARKNET_NETWORKS.SN_MAIN.chainId,
    account: account.address,
    pool,
    actions: spec.actions,
    historicalState: spec.historicalState ?? null,
    simulate: spec.simulate === true,
    provingBlockDepth: 10,
    events,
    outcome,
  };
};

/** Every vector, one compact JSON line each. */
export const renderStrk20Prepare = async (): Promise<string> => {
  const lines: unknown[] = [];
  for (const spec of CASES) lines.push(await run(spec));
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
};
