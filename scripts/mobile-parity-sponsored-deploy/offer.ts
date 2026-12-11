/**
 * The `offer` block: `wallet.deploySponsorship` (`deploySponsorship`) through the background's
 * handler over the shared sponsored-deploy harness, one scenario per rule: the class, the
 * network's relay, the chain, the deploy fee and STRK balance, an earlier attempt in the store,
 * and every quote answer. Each line has the answer, the methods the relay was asked and the
 * store's value after.
 */
import type { Json } from "@bramble/core/json";
import { createMemoryStore, type KeyValueStore } from "@bramble/store/kv";
import { type ActivityLog, memoryActivityLog } from "@bramble/transactions/activity";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import {
  type DeployAccountDeps,
  handleDeploySponsorship,
} from "../../apps/extension/src/background/accounts/deploy-account-ops";
import {
  createPendingDeployments,
  PENDING_DEPLOYMENTS_KEY,
  PENDING_DEPLOYMENTS_LIMIT,
  type PendingDeployments,
} from "../../apps/extension/src/background/accounts/pending-deployments";
import type { RuntimeRpc } from "../../apps/extension/src/background/runtime/runtime-rpc";
import { sponsoredHarness } from "../../tests/support/sponsored-deploy-harness";
import {
  ARGENT,
  BRAAVOS,
  jsonReply,
  LOST,
  OLDER_OZ_CLASS_HASH,
  OZ,
  ozAccountAt,
  type Reply,
  refusal,
  rpcReply,
  type Sent,
  scriptedRelay,
  XVERSE,
} from "./shared";

/** 2026-12-08T12:00:00Z: inside a UTC day, so a budget refusal's window is twelve hours. */
export const NOW = 1_796_731_200_000;

/** What the chain answers: a class at the address, none, or a failed read. */
type Chain = "deployed" | "undeployed" | "fails" | "mismatch";

/** One scenario's inputs, shared by `offer` and `submit`. */
export type Scenario = {
  readonly name: string;
  readonly account?: AccountRef;
  readonly chain?: Chain;
  /** The chain after the broadcast, when it changes there. */
  readonly chainAfterExecute?: Chain;
  /** STRK balance in FRI; null is a failed read. */
  readonly balance?: string | null;
  /** The deploy fee estimate; null is a failed estimate. */
  readonly fee?: { readonly overallFee: string; readonly unit: string } | null;
  /** Entries stored before the call; "unreadable" is a store whose read fails. */
  readonly entries?: readonly object[] | "unreadable";
  /** Store writes reject. */
  readonly writeFails?: true;
  readonly relayOff?: true;
  readonly quote?: Reply;
  readonly execute?: readonly Reply[];
  /** The session locks while the quote is out. */
  readonly locksDuringQuote?: true;
  /** Activity rows held before the call (hash and account). */
  readonly rows?: readonly { readonly accountId: string; readonly hash: string }[];
  /** The activity log rejects writes. */
  readonly activityFails?: true;
  readonly now?: number;
};

const store = (scenario: Scenario): KeyValueStore => {
  const inner = createMemoryStore();
  const entries = scenario.entries;
  let seeded = entries === undefined || entries === "unreadable";
  return {
    get: async (key) => {
      if (!seeded) {
        await inner.set(key, entries as Json);
        seeded = true;
      }
      if (entries === "unreadable") throw new Error("storage unavailable");
      return inner.get(key);
    },
    remove: (key) => inner.remove(key),
    set: async (key, value) => {
      if (scenario.writeFails) throw new Error("storage full");
      await inner.set(key, value);
    },
  };
};

const activityLog = async (scenario: Scenario, now: number): Promise<ActivityLog> => {
  const log = memoryActivityLog(() => now);
  for (const row of scenario.rows ?? []) {
    await log.record({
      accountId: row.accountId,
      hash: row.hash,
      kind: "invoke",
      networkId: "SN_SEPOLIA",
      summary: "Earlier",
    });
  }
  if (!scenario.activityFails) return log;
  return {
    ...log,
    recordIfAbsent: async () => {
      throw new Error("activity unavailable");
    },
  };
};

/** Handler deps for `scenario`, with the relay's record and the store's backing. */
export const scenarioDeps = async (scenario: Scenario) => {
  const now = scenario.now ?? NOW;
  const backing = store(scenario);
  const pending: PendingDeployments = createPendingDeployments(backing);
  const activity = await activityLog(scenario, now);
  const chain: { current: Chain } = { current: scenario.chain ?? "undeployed" };
  const relay = scriptedRelay({
    ...(scenario.execute ? { execute: scenario.execute } : {}),
    ...(scenario.quote ? { quote: scenario.quote } : {}),
  });
  const built = await sponsoredHarness({
    account: scenario.account ?? OZ,
    activity,
    pending,
    relay: { calls: [], http: relay.http },
    ...(scenario.relayOff ? { relayOn: "off" as const } : {}),
  });
  const http = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = (JSON.parse(String(init?.body)) as { method: string }).method;
    const response = await relay.http(url, init);
    if (method === "paymaster_buildTransaction" && scenario.locksDuringQuote) {
      built.session.lock();
    }
    if (method === "paymaster_executeTransaction" && scenario.chainAfterExecute) {
      chain.current = scenario.chainAfterExecute;
    }
    return response;
  };
  const read = () => {
    if (chain.current === "fails") throw new Error("rpc down");
    return chain.current !== "undeployed";
  };
  const runtimeRpc = {
    ...built.runtimeRpc,
    async estimateAccountDeploymentFee() {
      if (scenario.fee === null) throw new Error("estimate failed");
      return scenario.fee ?? { overallFee: "1000", unit: "FRI" };
    },
    async getDeploymentStatus() {
      return read();
    },
    async getTokenBalances({ tokens }: { tokens: readonly object[] }) {
      if (scenario.balance === null) throw new Error("balance read failed");
      return tokens.map((token) => ({
        ...token,
        balance: scenario.balance ?? "0",
        formatted: "0",
      }));
    },
    async verifyAccountClassHash({ expectedClassHash }: { expectedClassHash: string }) {
      if (!read()) return { status: "undeployed" as const };
      return chain.current === "mismatch"
        ? { expectedClassHash, onChainClassHash: "0x1", status: "mismatch" as const }
        : { onChainClassHash: expectedClassHash, status: "verified" as const };
    },
  } as unknown as RuntimeRpc;
  const deps: DeployAccountDeps = {
    ...built.deps,
    now: () => now,
    runtimeRpc,
    ...(scenario.relayOff ? {} : { sponsoredDeploy: { ...built.deps.sponsoredDeploy, http } }),
  };
  const after = async () => ({
    entriesAfter: scenario.writeFails
      ? null
      : compact((await backing.get(PENDING_DEPLOYMENTS_KEY).catch(() => null)) ?? null),
    methods: relay.sent.map((sent: Sent) => (JSON.parse(sent.body) as { method: string }).method),
    rowsAfter: (await activity.list()).map((row) => ({ ...row })),
  });
  return { after, deps };
};

// A long stored list is summarised by its length and last entry: the seed is on the line.
const compact = (stored: unknown): unknown =>
  Array.isArray(stored) && stored.length > 8
    ? { count: stored.length, last: stored[stored.length - 1] }
    : stored;

const entry = (fields: object = {}) => ({
  address: OZ.address,
  holdUntil: NOW + 60_000,
  networkId: "SN_SEPOLIA",
  since: NOW - 120_000,
  ...fields,
});

/** Stored entries every scenario family uses. */
export const ENTRIES = {
  held: [entry()],
  heldWithHash: [entry({ hash: "0x5ab" })],
  mayLand: [entry({ holdUntil: NOW - 1 })],
  refused: [entry({ holdUntil: 0, refusedUntil: NOW + 1, since: NOW - 10 })],
  refusalOver: [entry({ holdUntil: 0, refusedUntil: NOW, since: NOW - 10 })],
  full: Array.from({ length: PENDING_DEPLOYMENTS_LIMIT }, (_, index) => ({
    address: `0x${(index + 1).toString(16)}`,
    holdUntil: 0,
    networkId: "SN_SEPOLIA",
    since: 0,
  })),
};

/** The quote answers that are not a sponsor's echo. */
export const QUOTE_FAILURES: readonly [string, Reply][] = [
  [
    "the gateway switched off (404 sponsored_deploy_disabled)",
    jsonReply({ error: "sponsored_deploy_disabled" }, 404),
  ],
  ["a clean refusal", refusal("sponsorship_budget_exhausted", 403)],
  ["a rate limit (429, plain)", { body: "slow down", status: 429 }],
  ["a 5xx", LOST],
  ["the transport fails", { throws: true }],
  [
    "a quote that switched the fee mode",
    rpcReply({ result: { deployment: {}, parameters: {}, type: "deploy" } }),
  ],
];

const SCENARIOS: readonly Scenario[] = [
  { name: "OpenZeppelin 3.0, short of the fee" },
  { account: ARGENT, name: "Argent 0.4.0, short of the fee" },
  { account: XVERSE, name: "Xverse Argent 0.4.0, short of the fee" },
  { account: ozAccountAt(OLDER_OZ_CLASS_HASH), name: "an older OpenZeppelin class" },
  { account: BRAAVOS, name: "Braavos" },
  { balance: "999", name: "a balance one below the fee" },
  { balance: "1000", name: "a balance equal to the fee" },
  { balance: null, name: "an unread balance" },
  { fee: { overallFee: "1000", unit: "WEI" }, name: "a fee in WEI" },
  { fee: null, name: "a failed estimate" },
  { chain: "deployed", name: "a deployed account" },
  { chain: "fails", name: "an unreadable chain" },
  { name: "sponsorship off for the network", relayOff: true },
  ...QUOTE_FAILURES.map(([name, quote]) => ({ name: `quote: ${name}`, quote })),
  { entries: ENTRIES.held, name: "an attempt inside its hold" },
  { chain: "deployed", entries: ENTRIES.held, name: "an attempt inside its hold, now deployed" },
  { chain: "fails", entries: ENTRIES.held, name: "an attempt inside its hold, chain unreadable" },
  { entries: ENTRIES.mayLand, name: "an attempt after its hold" },
  { entries: ENTRIES.refused, name: "a refusal inside its window" },
  { entries: ENTRIES.refusalOver, name: "a refusal whose window is over" },
  { entries: "unreadable", name: "an unreadable store" },
  { entries: ENTRIES.full, name: "a full store of other accounts" },
];

/** The account a line ran for, as its class and address. */
export const accountOf = (scenario: Scenario) => {
  const account = scenario.account ?? OZ;
  return { account: { address: account.address, classHash: account.classHash } };
};

export const computeOffers = async (): Promise<readonly object[]> => {
  const cases: object[] = [];
  for (const scenario of SCENARIOS) {
    const { after, deps } = await scenarioDeps(scenario);
    const reply = await handleDeploySponsorship(deps, { type: "wallet.deploySponsorship" });
    cases.push({ ...scenario, ...accountOf(scenario), answer: reply, ...(await after()) });
  }
  return cases;
};
