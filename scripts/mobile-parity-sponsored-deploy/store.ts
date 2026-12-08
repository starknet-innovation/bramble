/**
 * The attempt store (`background/accounts/pending-deployments.ts`):
 *
 * - `refusalWindow`: `refusalWindowEnd` per refusal reason, around a UTC midnight;
 * - `store`: `createPendingDeployments` over a scripted key-value store, one operation at a time
 *   (each operation's answer, then the value stored after it): invalid entries, a value past the
 *   limit, reservation, shedding expired refusals, `recordRefusal`, `endHold`, `forget`;
 * - `hold`: `sponsoredAttemptState` per entry, chain answer, Activity rows and time, and
 *   `guardDeployments` around a self-paid deploy.
 */
import type { Json } from "@bramble/core/json";
import { createMemoryStore, type KeyValueStore } from "@bramble/store/kv";
import { memoryActivityLog } from "@bramble/transactions/activity";
import {
  createPendingDeployments,
  guardDeployments,
  PENDING_DEPLOYMENTS_KEY,
  PENDING_DEPLOYMENTS_LIMIT,
  refusalWindowEnd,
  SPONSORED_DEPLOY_HOLD_MS,
  sponsoredAttemptState,
} from "../../apps/extension/src/background/accounts/pending-deployments";
import type { RuntimeRpc } from "../../apps/extension/src/background/runtime/runtime-rpc";
import { makeRuntimeRpc } from "../../tests/support/runtime-rpc-stub";
import { ARGENT, OZ, thrown } from "./shared";

const DAY = 86_400_000;
/** 2026-12-08T00:00:00Z. */
const MIDNIGHT = 1_796_688_000_000;

const computeRefusalWindow = (): readonly object[] => {
  const nows = [MIDNIGHT - 1, MIDNIGHT, MIDNIGHT + 1, MIDNIGHT + DAY - 1, 0];
  const reasons = [
    "sponsorship_budget_exhausted",
    "sponsored_deploy_already_attempted",
    "rate_limited",
    "Sponsorship_Budget_Exhausted",
    "",
  ];
  return reasons.flatMap((reason) =>
    nows.map((now) => ({
      name: `${reason || "(empty)"} at ${now}`,
      now,
      reason,
      until: refusalWindowEnd(reason, now),
    })),
  );
};

type Account = { readonly address: string; readonly networkId: "SN_MAIN" | "SN_SEPOLIA" };
const A: Account = { address: OZ.address, networkId: "SN_SEPOLIA" };
const B: Account = { address: ARGENT.address, networkId: "SN_SEPOLIA" };
const A_MAIN: Account = { address: OZ.address, networkId: "SN_MAIN" };
const padded = (account: Account): Account => ({
  ...account,
  address: `0x${account.address.slice(2).padStart(64, "0")}`,
});

type Op =
  | { readonly op: "load" | "readable" | "persist" }
  | { readonly op: "reserve"; readonly account: Account; readonly now: number }
  | { readonly op: "entry" | "endHold" | "forget"; readonly account: Account }
  | { readonly op: "recordHash"; readonly account: Account; readonly hash: string }
  | {
      readonly op: "recordRefusal";
      readonly account: Account;
      readonly now: number;
      readonly until: number;
    };

type StoreCase = {
  readonly name: string;
  /** The value stored before the first load; absent means none. */
  readonly stored?: unknown;
  /** The store's read rejects. */
  readonly readFails?: true;
  /** Writes reject. */
  readonly writeFails?: true;
  readonly ops: readonly Op[];
};

const entry = (address: string, fields: object = {}) => ({
  address,
  holdUntil: 180_000,
  networkId: "SN_SEPOLIA",
  since: 0,
  ...fields,
});
// `n` distinct markers at made-up addresses.
const markers = (n: number, fields: object = {}) =>
  Array.from({ length: n }, (_, index) => entry(`0x${(index + 1).toString(16)}`, fields));

const STORE_CASES: readonly StoreCase[] = [
  {
    name: "an empty store reserves, persists and reads the entry back",
    ops: [
      { op: "load" },
      { op: "readable" },
      { account: A, now: 1000, op: "reserve" },
      { account: A, op: "entry" },
      { op: "persist" },
      { account: A, now: 2000, op: "reserve" },
      { account: padded(A), now: 2000, op: "reserve" },
      { account: A_MAIN, now: 2000, op: "reserve" },
    ],
  },
  {
    name: "a stored value that is not an array loads as empty and readable",
    ops: [{ op: "load" }, { op: "readable" }, { account: A, now: 0, op: "reserve" }],
    stored: { entries: [] },
  },
  {
    name: "invalid entries are dropped one by one",
    ops: [{ op: "load" }, { op: "readable" }, { op: "persist" }],
    stored: [
      entry("0x1"),
      entry("0x0"),
      entry("0xABC"),
      entry("0x2", { networkId: "SN_DEVNET" }),
      entry("0x3", { since: -1 }),
      entry("0x4", { holdUntil: 1.5 }),
      entry("0x5", { hash: "0x0" }),
      entry("0x6", { hash: "0x7" }),
      entry("0x7", { refusedUntil: "1" }),
      entry("0x8", { extra: 1 }),
      entry("0x9", { refusedUntil: 5 }),
      { address: "0xa", holdUntil: 1, networkId: "SN_SEPOLIA" },
      "0xb",
      entry("0x1", { since: 5 }),
    ],
  },
  {
    name: "at the limit a new account is refused, an existing one exists",
    ops: [
      { op: "load" },
      { op: "readable" },
      { account: { address: "0x1", networkId: "SN_SEPOLIA" }, now: 0, op: "reserve" },
      { account: A, now: 0, op: "reserve" },
    ],
    stored: markers(PENDING_DEPLOYMENTS_LIMIT),
  },
  {
    name: "one over the limit is unreadable, never trimmed",
    ops: [
      { op: "load" },
      { op: "readable" },
      { account: A, now: 0, op: "reserve" },
      { account: { address: "0x1", networkId: "SN_SEPOLIA" }, op: "entry" },
    ],
    stored: markers(PENDING_DEPLOYMENTS_LIMIT + 1),
  },
  {
    name: "over the limit counting only valid entries",
    ops: [{ op: "load" }, { op: "readable" }, { account: A, now: 0, op: "reserve" }],
    stored: [...markers(PENDING_DEPLOYMENTS_LIMIT - 1), entry("0x0"), entry("0x0")],
  },
  {
    name: "a full store sheds expired refusals only",
    ops: [
      { op: "load" },
      { account: A, now: 999, op: "reserve" },
      { account: A, now: 1000, op: "reserve" },
      { op: "persist" },
    ],
    stored: [
      ...markers(PENDING_DEPLOYMENTS_LIMIT - 2),
      entry("0xfff1", { holdUntil: 0, refusedUntil: 1000 }),
      entry("0xfff2", { holdUntil: 0, refusedUntil: 5000 }),
    ],
  },
  {
    name: "reserving sheds expired refusals even when not full",
    ops: [{ op: "load" }, { account: A, now: 10, op: "reserve" }, { op: "persist" }],
    stored: [
      entry("0xfff1", { holdUntil: 0, refusedUntil: 10 }),
      entry("0xfff2", { holdUntil: 0, refusedUntil: 11 }),
    ],
  },
  {
    name: "an unreadable store loads empty, refuses to reserve and has no entries",
    ops: [
      { op: "load" },
      { op: "readable" },
      { account: A, now: 0, op: "reserve" },
      { account: A, op: "entry" },
    ],
    readFails: true,
    stored: [entry(OZ.address)],
  },
  {
    name: "recordHash, endHold and forget update and persist",
    ops: [
      { op: "load" },
      { account: A, now: 0, op: "reserve" },
      { account: A, hash: "0x5ab", op: "recordHash" },
      { account: A, op: "endHold" },
      { account: A, op: "entry" },
      { account: B, hash: "0x1", op: "recordHash" },
      { account: B, op: "endHold" },
      { account: A, op: "forget" },
      { account: A, op: "entry" },
    ],
  },
  {
    name: "recordRefusal replaces the entry with a refusal record, or makes one",
    ops: [
      { op: "load" },
      { account: A, now: 0, op: "reserve" },
      { account: A, hash: "0x5ab", op: "recordHash" },
      { account: A, now: 50, op: "recordRefusal", until: 3_600_050 },
      { account: B, now: 60, op: "recordRefusal", until: 70 },
      { account: B, op: "entry" },
    ],
  },
  {
    name: "a failed write still changes the loaded map",
    ops: [
      { op: "load" },
      { account: A, now: 0, op: "reserve" },
      { op: "persist" },
      { account: A, op: "entry" },
    ],
    writeFails: true,
  },
];

// A key-value store whose reads or writes can be made to fail.
const scriptedStore = (item: StoreCase): KeyValueStore => {
  const inner = createMemoryStore();
  let seeded = item.stored === undefined;
  return {
    get: async (key) => {
      if (!seeded) {
        await inner.set(key, item.stored as Json);
        seeded = true;
      }
      if (item.readFails) throw new Error("storage unavailable");
      return inner.get(key);
    },
    remove: (key) => inner.remove(key),
    set: async (key, value) => {
      if (item.writeFails) throw new Error("storage full");
      await inner.set(key, value);
    },
  };
};

const settle = async (run: () => unknown): Promise<unknown> => {
  try {
    const value = await run();
    return value === undefined ? { ok: true } : { ok: value };
  } catch (error) {
    return { error: thrown(error) };
  }
};

// A long stored list is summarised by its length and last entry: the seed is on the case.
const compact = (stored: unknown): unknown =>
  Array.isArray(stored) && stored.length > 8
    ? { count: stored.length, last: stored[stored.length - 1] }
    : stored;

const computeStore = async (): Promise<readonly object[]> => {
  const cases: object[] = [];
  for (const item of STORE_CASES) {
    const backing = scriptedStore(item);
    const pending = createPendingDeployments(backing);
    const steps: object[] = [];
    for (const op of item.ops) {
      const answer = await settle(() => {
        switch (op.op) {
          case "load":
            return pending.load();
          case "readable":
            return pending.readable();
          case "persist":
            return pending.persist();
          case "reserve":
            return pending.reserve(op.account, op.now);
          case "entry":
            return pending.entry(op.account) ?? null;
          case "endHold":
            return pending.endHold(op.account);
          case "forget":
            return pending.forget(op.account);
          case "recordHash":
            return pending.recordHash(op.account, op.hash);
          case "recordRefusal":
            return pending.recordRefusal(op.account, op.now, op.until);
        }
      });
      const stored =
        item.readFails || item.writeFails ? null : await backing.get(PENDING_DEPLOYMENTS_KEY);
      steps.push({ ...op, answer, stored: compact(stored ?? null) });
    }
    cases.push({
      name: item.name,
      readFails: item.readFails ?? false,
      steps,
      stored: item.stored ?? null,
      writeFails: item.writeFails ?? false,
    });
  }
  return cases;
};

type Chain = "deployed" | "undeployed" | "mismatch" | "fails";

type HoldCase = {
  readonly name: string;
  readonly entry: object | null;
  readonly chain: Chain;
  readonly now: number;
  /** Activity rows: a hash and its status. */
  readonly rows?: readonly {
    readonly hash: string;
    readonly status: string;
    readonly accountId: string;
  }[];
};

const INSIDE = 60_000;
const AFTER = SPONSORED_DEPLOY_HOLD_MS;
const REFUSED = { holdUntil: 0, refusedUntil: 100_000 };
const otherRow = { accountId: "SN_SEPOLIA:0x1", hash: "0x5ab", status: "reverted" };

const HOLD_CASES: readonly HoldCase[] = [
  { chain: "undeployed", entry: null, name: "no entry", now: INSIDE },
  { chain: "undeployed", entry: {}, name: "inside the hold", now: INSIDE },
  { chain: "undeployed", entry: {}, name: "at the hold's end", now: AFTER },
  { chain: "deployed", entry: {}, name: "deployed inside the hold", now: INSIDE },
  { chain: "deployed", entry: {}, name: "deployed after the hold", now: AFTER },
  { chain: "mismatch", entry: {}, name: "another class inside the hold", now: INSIDE },
  { chain: "mismatch", entry: {}, name: "another class after the hold", now: AFTER },
  { chain: "fails", entry: {}, name: "an unreadable chain inside the hold", now: INSIDE },
  {
    chain: "undeployed",
    entry: { hash: "0x5ab" },
    name: "a recorded hash still pending",
    now: INSIDE,
    rows: [{ ...otherRow, status: "pending" }],
  },
  {
    chain: "undeployed",
    entry: { hash: "0x5ab" },
    name: "a recorded hash reverted (any account's row)",
    now: INSIDE,
    rows: [otherRow],
  },
  {
    chain: "undeployed",
    entry: { hash: "0x5ab" },
    name: "a recorded hash rejected, padded row",
    now: INSIDE,
    rows: [{ ...otherRow, hash: `0x${"5ab".padStart(64, "0")}`, status: "rejected" }],
  },
  {
    chain: "fails",
    entry: { hash: "0x5ab" },
    name: "a reverted hash while the chain cannot say",
    now: INSIDE,
    rows: [otherRow],
  },
  {
    chain: "undeployed",
    entry: {},
    name: "no hash, a reverted row",
    now: INSIDE,
    rows: [otherRow],
  },
  { chain: "undeployed", entry: REFUSED, name: "a refusal inside its window", now: 99_999 },
  { chain: "undeployed", entry: REFUSED, name: "a refusal at its window's end", now: 100_000 },
  { chain: "deployed", entry: REFUSED, name: "a refusal, deployed", now: 50 },
];

const rpcFor = (chain: Chain, onSubmit?: () => void) =>
  makeRuntimeRpc({
    async submitAccountDeployment() {
      onSubmit?.();
      return { transactionHash: "0x99" };
    },
    async verifyAccountClassHash({ expectedClassHash }) {
      if (chain === "fails") throw new Error("rpc down");
      if (chain === "undeployed") return { status: "undeployed" as const };
      return chain === "deployed"
        ? { onChainClassHash: expectedClassHash, status: "verified" as const }
        : { expectedClassHash, onChainClassHash: "0x1", status: "mismatch" as const };
    },
  }) as RuntimeRpc;

const holdDeps = async (item: HoldCase) => {
  const backing = createMemoryStore();
  if (item.entry) {
    await backing.set(PENDING_DEPLOYMENTS_KEY, [
      {
        address: OZ.address,
        holdUntil: SPONSORED_DEPLOY_HOLD_MS,
        networkId: "SN_SEPOLIA",
        since: 0,
        ...item.entry,
      },
    ] as Json);
  }
  const activity = memoryActivityLog();
  for (const row of item.rows ?? []) {
    await activity.record({
      accountId: row.accountId,
      hash: row.hash,
      kind: "deploy",
      networkId: "SN_SEPOLIA",
      summary: "x",
    });
    await activity.updateStatuses({ [row.hash]: { status: row.status } } as never, {
      accountId: row.accountId,
      networkId: "SN_SEPOLIA",
    });
  }
  return { activity, backing, pending: createPendingDeployments(backing) };
};

const computeHold = async (): Promise<readonly object[]> => {
  const cases: object[] = [];
  for (const item of HOLD_CASES) {
    const state = await holdDeps(item);
    const attempt = await sponsoredAttemptState(
      {
        activity: state.activity,
        pendingDeployments: state.pending,
        runtimeRpc: rpcFor(item.chain),
      },
      OZ,
      ["https://rpc.test"],
      item.now,
    );
    const after = await state.backing.get(PENDING_DEPLOYMENTS_KEY);
    const rows = (await state.activity.list()).map((row) => ({
      hash: row.hash,
      status: row.status,
    }));
    // The same entry, behind the guard a self-paid deploy goes through.
    const guarded = await holdDeps(item);
    let sent = 0;
    const rpc = guardDeployments(
      rpcFor(item.chain, () => (sent += 1)),
      {
        activity: guarded.activity,
        now: () => item.now,
        pendingDeployments: guarded.pending,
      },
    );
    const guard = await rpc
      .submitAccountDeployment({ account: OZ, rpcUrls: ["https://rpc.test"] } as never)
      .then(
        () => ({ sent }),
        (error: unknown) => ({ error: thrown(error), sent }),
      );
    cases.push({ ...item, attempt, entryAfter: after ?? null, guard, rows });
  }
  return cases;
};

export const computeStoreBlocks = async (): Promise<
  readonly (readonly [string, readonly object[]])[]
> => [
  ["refusalWindow", computeRefusalWindow()],
  ["store", await computeStore()],
  ["hold", await computeHold()],
];
