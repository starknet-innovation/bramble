/**
 * Activity upkeep (wallet-core audit A13b and A13c), from the extension's own code, for the
 * mobile core's port (`activity::retention` and `ActivityBook`'s `PendingMerge`). Two blocks:
 *
 * - `record`: `entriesAfterRecord(log, next)`, the rows a record keeps: the scope's owed rows
 *   first, then its newest by `submittedAt` (never by position), and at most
 *   `MAX_ACTIVITY_SCOPES` scopes, ranked owed first, then by their newest row. `kept` lists every
 *   row left as `accountId hash`, sorted, since the stored order says nothing.
 * - `merge`: `mergeReconciledHistory` over a log seeded scope by scope with `replaceScope`, given
 *   on-chain rows and a node whose `getTransactionStatuses` answers `statuses` (or fails when
 *   `statuses` is null). `statusRead` lists the hashes read, in order (`withRevertedChainLegs`:
 *   new outgoing accepted legs only, once each); `merged` is the scope as returned, newest first;
 *   `kept` the whole log after it, as `accountId hash status`, sorted.
 *
 * The byte budget (`withinByteBudget`) is not here: mobile bounds its own file, in its own bytes.
 * `bun run mobile:parity` writes it; `bun run check` fails on drift. Every row is made up.
 */
import type { WalletPreferences } from "@bramble/settings/preferences";
import { type ActivityEntry, memoryActivityLog } from "@bramble/transactions/activity";
import {
  mergeReconciledHistory,
  type ReconcileDeps,
} from "../apps/extension/src/background/transactions/tx-reconcile";
import {
  entriesAfterRecord,
  MAX_ACTIVITY_SCOPES,
  MAX_ENTRIES_PER_SCOPE,
} from "../packages/features/transactions/src/activity/activity-retention";
import { SCOPE, SUBMITTED_AT, stored } from "./mobile-parity-activity/shared";

/** Repository-relative path of the committed fixture the Rust tests read. */
export const ACTIVITY_UPKEEP_PARITY_FIXTURE_PATH =
  "mobile/core/tests/fixtures/extension-activity-upkeep.jsonl";

const MINUTE = 60_000;
const NOW = SUBMITTED_AT + 30 * 24 * 60 * MINUTE;

const hash = (n: number): string => `0x${(0xc000 + n).toString(16)}`;
const account = (n: number): string => `SN_MAIN:0x${(0x3fa000 + n).toString(16)}`;

type Fields = Parameters<typeof stored>[0];

/** A settled send of this wallet's in `SCOPE`, `age` minutes before `NOW`. */
const settled = (n: number, age: number, fields: Fields = {}): ActivityEntry =>
  stored({ hash: hash(n), status: "accepted", submittedAt: NOW - age * MINUTE, ...fields });
/** Still observed: owed. */
const pending = (n: number, age: number, fields: Fields = {}): ActivityEntry =>
  settled(n, age, { status: "pending", ...fields });
/** A failure notice not yet shown: owed. */
const noticeOwed = (n: number, age: number): ActivityEntry =>
  settled(n, age, { failureNotice: "pending", status: "reverted" });
/** Retired, its notice delivered: unresolved but owed nothing (#677). */
const retired = (n: number, age: number): ActivityEntry =>
  settled(n, age, { failureNotice: "delivered", status: "pending" });
/** A row found on chain, not recorded by this wallet. */
const discovered = (n: number, age: number, direction: "in" | "out"): ActivityEntry =>
  settled(n, age, {
    direction,
    origin: undefined,
    summary: direction === "in" ? "Received 1.5 STRK from 0x49d3…4dc7" : "Sent 1.5 STRK",
  });
const inScope = (entry: ActivityEntry, n: number): ActivityEntry => ({
  ...entry,
  accountId: account(n),
});

const next = pending(9_999, 0);

/** A full scope: `MAX_ENTRIES_PER_SCOPE` settled rows, row `n` `n + 1` minutes old. */
const fullScope = (replace: (n: number) => ActivityEntry | undefined = () => undefined) =>
  Array.from({ length: MAX_ENTRIES_PER_SCOPE }, (_, n) => replace(n) ?? settled(n, n + 1));

/** One settled row in each of `count` other scopes, scope `n`'s row `n + 1` hours old. */
const otherScopes = (
  count: number,
  replace: (n: number) => ActivityEntry | undefined = () => undefined,
) =>
  Array.from(
    { length: count },
    (_, n) => replace(n) ?? inScope(settled(5_000 + n, (n + 1) * 60), n),
  );

const RECORD_CASES: readonly (readonly [string, readonly ActivityEntry[]])[] = [
  ["an empty log", []],
  ["a full scope drops its oldest row", fullScope()],
  [
    "a full scope keeps an old pending row",
    fullScope((n) => (n === MAX_ENTRIES_PER_SCOPE - 1 ? pending(n, n + 1) : undefined)),
  ],
  [
    "a full scope keeps an old row owing a notice",
    fullScope((n) => (n === MAX_ENTRIES_PER_SCOPE - 1 ? noticeOwed(n, n + 1) : undefined)),
  ],
  [
    "a retired row whose notice was delivered is not owed",
    fullScope((n) => (n === MAX_ENTRIES_PER_SCOPE - 1 ? retired(n, n + 1) : undefined)),
  ],
  ["age decides, not position", [...fullScope()].reverse()],
  ["a scope past the limit evicts the oldest settled scope", otherScopes(MAX_ACTIVITY_SCOPES)],
  [
    "a scope holding an owed row is evicted last",
    otherScopes(MAX_ACTIVITY_SCOPES, (n) =>
      n === MAX_ACTIVITY_SCOPES - 1 ? inScope(pending(5_000 + n, (n + 1) * 60), n) : undefined,
    ),
  ],
  [
    "every scope owed: the oldest goes",
    otherScopes(MAX_ACTIVITY_SCOPES, (n) => inScope(pending(5_000 + n, (n + 1) * 60), n)),
  ],
  [
    "recording into a kept scope evicts none",
    [...otherScopes(MAX_ACTIVITY_SCOPES - 1), settled(1, 1)],
  ],
];

const pairs = (rows: readonly ActivityEntry[], withStatus = false): readonly string[] =>
  rows.map((e) => [e.accountId, e.hash, ...(withStatus ? [e.status] : [])].join(" ")).sort();

type MergeCase = {
  readonly name: string;
  /** Seeded scope by scope with `replaceScope`, in this order. */
  readonly scopes: readonly (readonly ActivityEntry[])[];
  readonly onChain: readonly ActivityEntry[];
  /** The status read's answer by hash; null when the read fails. */
  readonly statuses: Readonly<Record<string, "accepted" | "reverted">> | null;
};

const MERGE_CASES: readonly MergeCase[] = [
  {
    name: "a new outgoing leg the receipt shows reverted",
    onChain: [discovered(1, 5, "out"), discovered(2, 6, "in")],
    scopes: [],
    statuses: { [hash(1)]: "reverted" },
  },
  {
    name: "a new outgoing leg that succeeded",
    onChain: [discovered(1, 5, "out")],
    scopes: [],
    statuses: { [hash(1)]: "accepted" },
  },
  {
    name: "a failed read stores the legs as found",
    onChain: [discovered(1, 5, "out"), discovered(3, 7, "out")],
    scopes: [],
    statuses: null,
  },
  {
    name: "a hash already stored is not read",
    onChain: [discovered(1, 5, "out"), discovered(3, 7, "out")],
    scopes: [[pending(1, 5)]],
    statuses: { [hash(1)]: "reverted", [hash(3)]: "reverted" },
  },
  {
    name: "a stored hash spelled padded is not read",
    onChain: [discovered(1, 5, "out")],
    scopes: [[pending(1, 5, { hash: `0x${(0xc001).toString(16).padStart(64, "0")}` })]],
    statuses: { [hash(1)]: "reverted" },
  },
  {
    name: "two legs of one transaction are read once",
    onChain: [
      discovered(1, 5, "out"),
      { ...discovered(1, 5, "out"), token: "ETH", summary: "Sent 1.5 ETH" },
    ],
    scopes: [],
    statuses: { [hash(1)]: "reverted" },
  },
  {
    name: "a full scope keeps its owed row when history adds",
    onChain: [discovered(7_001, 0, "in"), discovered(7_002, 0, "in")],
    scopes: [fullScope((n) => (n === MAX_ENTRIES_PER_SCOPE - 1 ? pending(n, n + 1) : undefined))],
    statuses: {},
  },
  {
    name: "a merge into a new scope past the limit evicts the oldest settled scope",
    onChain: [discovered(7_001, 0, "in")],
    scopes: otherScopes(MAX_ACTIVITY_SCOPES, (n) =>
      n === MAX_ACTIVITY_SCOPES - 1 ? inScope(pending(5_000 + n, (n + 1) * 60), n) : undefined,
    ).map((row) => [row]),
    statuses: {},
  },
];

const preferences: WalletPreferences = {
  activeNetworkId: "SN_MAIN",
  addressBook: [],
  schemaVersion: 1,
  tokens: [],
};

const runMerge = async (c: MergeCase) => {
  const activity = memoryActivityLog();
  for (const rows of c.scopes) {
    const first = rows[0];
    if (first !== undefined) {
      await activity.replaceScope?.(rows, { accountId: first.accountId, networkId: "SN_MAIN" });
    }
  }
  let statusRead: readonly string[] = [];
  const runtimeRpc = {
    async getTransactionStatuses({ hashes }: { readonly hashes: readonly string[] }) {
      statusRead = [...statusRead, ...hashes];
      if (c.statuses === null) throw new Error("unreachable node");
      const statuses = c.statuses;
      return Object.fromEntries(
        hashes.flatMap((h) => {
          const status = statuses[h];
          return status === undefined ? [] : [[h, { status }]];
        }),
      );
    },
  } as unknown as ReconcileDeps["runtimeRpc"];
  const merged = await mergeReconciledHistory(
    { activity, preferencesStore: { read: async () => preferences }, runtimeRpc },
    SCOPE,
    c.onChain,
  );
  return {
    kept: pairs(await activity.list(), true),
    merged: merged.map((e) => `${e.hash} ${e.status}`),
    statusRead,
  };
};

const computeRows = async (): Promise<readonly object[]> => {
  const out: object[] = [];
  for (const [name, log] of RECORD_CASES) {
    out.push({ block: "record", kept: pairs(entriesAfterRecord(log, next)), log, name, next });
  }
  for (const c of MERGE_CASES) {
    out.push({ block: "merge", ...c, scope: SCOPE.accountId, ...(await runMerge(c)) });
  }
  return out;
};

/** The fixture text, one JSON object per line. */
export const renderActivityUpkeepParity = async (): Promise<string> =>
  (await computeRows()).map((line) => `${JSON.stringify(line)}\n`).join("");
