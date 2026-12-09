/**
 * The curated held-token scan (issue 663) for the token upkeep fixture
 * (`mobile-parity-tokens-upkeep.ts`). Blocks:
 *
 * - `heldRegistry`: each curated entry through the scan's own gates (`buildTokenRecord`, then
 *   `isCuratedToken` and `isLikelySpam` over the record), showing which skips the current
 *   registry can reach.
 * - `held`: `readAccountPortfolio` (the balance read that runs the scan) over a seeded store,
 *   given `balances` (address to raw balance; an address left out is a read that failed), or
 *   `trackHeldCuratedTokens` itself given `held` addresses. `candidates` are the untracked
 *   curated ids, `requested` the ids the read asked for, `held` the candidates it answered above
 *   zero, `shown` the balances it returned, `added` what the scan tracked, `skipped` each
 *   candidate not added with the first of the scan's gates it fails (`notHeld`, `removed`,
 *   `grammar`, `notCurated`, `spam`, else `refused`, the store's refusal; read back from the
 *   extension's predicates in the scan's order), and `before`/`after` the stored token fields.
 * - `probe`: `curatedProbe` steps on one owner: `(scope, now, forced)` to `due`; a due probe
 *   records its run unless `ran` is false (a failed read records none).
 * - `privateRead`: `privateReadTokens(tracked, curated, limit)`.
 * - `privateHeld`: `trackPrivatelyHeldTokens` over a seeded store and `discovered` entries.
 */
import {
  isCuratedToken,
  isLikelySpam,
  knownTokensForNetwork,
} from "@bramble/portfolio/token-registry";
import {
  defaultWalletPreferences,
  PREFERENCES_STORE_KEY,
  type TokenConfig,
  type WalletPreferences,
  wasTokenRemoved,
} from "@bramble/settings/preferences";
import type { TokenBalance } from "@bramble/starknet/rpc";
import { type StarknetNetworkId, sameFelt } from "@bramble/wallet-model/networks";
import { withTokenId } from "@bramble/wallet-model/preferences";
import { STRK20_LIMITS } from "@bramble/wallet-protocol/strk20";
import {
  curatedProbe,
  privateReadTokens,
  trackHeldCuratedTokens,
  trackPrivatelyHeldTokens,
  untrackedCuratedTokens,
} from "../apps/extension/src/background/portfolio/held-tokens";
import { readAccountPortfolio } from "../apps/extension/src/background/portfolio/portfolio-balances";
import { buildTokenRecord } from "../apps/extension/src/background/portfolio/token-ops";
import { curated, padded, seeded, tokenFields } from "./mobile-parity-tokens-upkeep-shared";

const USDC = withTokenId(
  defaultWalletPreferences().tokens.find((t) => t.symbol === "USDC") as TokenConfig,
);
const USDC_E = curated("USDC.e");
const DAI = curated("DAI");
const USDT = curated("USDT");
const WBTC = curated("WBTC");
const ETH = curated("ETH");
const SPAM = padded("0xbadbadbad");
const DEFAULTS = defaultWalletPreferences().tokens;
const key = (token: TokenConfig): string =>
  `${token.networkId}:0x${BigInt(token.address).toString(16)}`;
/** `count` made-up tokens a user added on SN_MAIN. */
const added = (count: number): TokenConfig[] =>
  Array.from({ length: count }, (_, n) =>
    withTokenId({
      address: padded(`0x${(0x1000 + n).toString(16)}`),
      decimals: 18,
      name: `Added ${n}`,
      networkId: "SN_MAIN",
      symbol: `ADD${n}`,
    }),
  );

const registryRows = () =>
  (["SN_MAIN", "SN_SEPOLIA"] as const).map((networkId) => ({
    block: "heldRegistry",
    networkId,
    tokens: knownTokensForNetwork(networkId).map((token) => {
      const record = buildTokenRecord(token.address, networkId, token);
      return {
        curated: record !== null && isCuratedToken(record),
        id: token.id,
        record,
        spam: record !== null && isLikelySpam(record),
      };
    }),
  }));

type HeldCase = {
  readonly name: string;
  readonly networkId?: StarknetNetworkId;
  readonly seed: Partial<WalletPreferences>;
} & (
  | { readonly balances: Readonly<Record<string, string>> }
  | { readonly held: readonly string[] }
);

const HELD_CASES: readonly HeldCase[] = [
  {
    balances: {
      [DAI.address]: "1",
      [ETH.address]: "5",
      [USDC_E.address]: "2500000",
      [WBTC.address]: "0",
    },
    name: "held curated tokens are tracked, a zero balance is not",
    seed: {},
  },
  {
    balances: { [USDC.address]: "7", [USDT.address]: "3" },
    name: "a removed token stays off the list",
    seed: { removedTokens: [key(USDC)], tokens: DEFAULTS.filter((t) => t.id !== USDC.id) },
  },
  {
    balances: { [USDC_E.address]: "9" },
    name: "a hidden curated token is no candidate and stays hidden",
    seed: { hiddenTokens: [USDC_E.id], tokens: [...DEFAULTS, USDC_E] },
  },
  {
    balances: { [USDT.address]: "9" },
    name: "a dapp-added curated token is no candidate and stays the dapp's",
    seed: { dappTokenIds: [USDT.id], tokens: [...DEFAULTS, USDT] },
  },
  {
    balances: { [USDC.address]: "1", [USDC_E.address]: "1" },
    name: "at the added-token cap only a token the wallet seeds is tracked",
    seed: { tokens: [...DEFAULTS.filter((t) => t.id !== USDC.id), ...added(50)] },
  },
  {
    balances: Object.fromEntries(knownTokensForNetwork("SN_MAIN").map((t) => [t.address, "1"])),
    name: "every curated token held",
    seed: {},
  },
  {
    balances: { [USDC_E.address]: "1" },
    name: "a removal on another network does not count",
    seed: { removedTokens: [`SN_SEPOLIA:0x${BigInt(USDC_E.address).toString(16)}`] },
  },
  {
    balances: { [ETH.address]: "1" },
    name: "Sepolia has no curated tokens",
    networkId: "SN_SEPOLIA",
    seed: {},
  },
  { held: [], name: "nothing held writes nothing", seed: {} },
  {
    held: [
      USDC_E.address.toUpperCase(),
      `0x${BigInt(DAI.address).toString(16)}`,
      SPAM,
      ETH.address,
    ],
    name: "held addresses in any spelling; an uncurated one is ignored",
    seed: {},
  },
];

const skipReason = (
  preferences: WalletPreferences,
  networkId: StarknetNetworkId,
  held: readonly string[],
  token: TokenConfig,
): string => {
  if (!held.some((address) => sameFelt(address, token.address))) return "notHeld";
  if (wasTokenRemoved(preferences, networkId, token.address)) return "removed";
  const record = buildTokenRecord(token.address, networkId, token);
  if (!record) return "grammar";
  if (!isCuratedToken(record)) return "notCurated";
  return isLikelySpam(record) ? "spam" : "refused";
};

const runHeld = async (c: HeldCase) => {
  const networkId = c.networkId ?? "SN_MAIN";
  const { kv, preferencesStore } = await seeded(c.seed);
  const before = tokenFields(await kv.get(PREFERENCES_STORE_KEY));
  const preferences = await preferencesStore.read();
  const candidates = untrackedCuratedTokens(preferences, networkId);
  let requested: string[] = [];
  let answered: readonly TokenBalance[] = [];
  let held: readonly string[];
  let addedIds: readonly string[];
  let shown: readonly string[] | undefined;
  if ("held" in c) {
    held = c.held;
    addedIds = (await trackHeldCuratedTokens(preferencesStore, networkId, c.held)).map((t) => t.id);
  } else {
    const balances = c.balances;
    const runtimeRpc = {
      getTokenBalances: async ({ tokens }: { readonly tokens: readonly TokenConfig[] }) => {
        requested = tokens.map((t) => t.id);
        answered = tokens.flatMap((token): TokenBalance[] => {
          const balance = Object.entries(balances).find(([a]) => sameFelt(a, token.address))?.[1];
          return balance === undefined ? [] : [{ ...token, balance, formatted: balance }];
        });
        return answered;
      },
    };
    const trackedBefore = new Set(preferences.tokens.map((t) => t.id));
    const read = await readAccountPortfolio(
      { preferencesStore, runtimeRpc: runtimeRpc as never },
      {
        accountAddress: "0x1",
        forced: false,
        networkId,
        now: 0,
        preferences,
        rpcUrls: ["https://parity.invalid/rpc"],
        scope: "1:SN_MAIN:0x1",
      },
      null,
    );
    held = candidates
      .filter((t) => answered.some((b) => b.id === t.id && BigInt(b.balance) > 0n))
      .map((t) => t.address);
    shown = read.map((b) => b.id);
    addedIds = shown.filter((id) => !trackedBefore.has(id));
  }
  return {
    after: tokenFields(await kv.get(PREFERENCES_STORE_KEY)),
    before,
    block: "held",
    ...("held" in c ? { held } : { balances: c.balances, held, requested, shown }),
    added: addedIds,
    candidates: candidates.map((t) => t.id),
    name: c.name,
    networkId,
    skipped: candidates
      .filter((t) => !addedIds.includes(t.id))
      .map((t) => ({ id: t.id, reason: skipReason(preferences, networkId, held, t) })),
  };
};

type ProbeStep = {
  readonly forced?: boolean;
  readonly now: number;
  readonly ran?: boolean;
  readonly scope?: string;
};

const MIN = 60_000;
const scopes = (count: number, at: (n: number) => number): ProbeStep[] =>
  Array.from({ length: count }, (_, n) => ({ now: at(n), scope: `s${n}` }));

const PROBE_CASES: readonly (readonly [string, readonly ProbeStep[]])[] = [
  [
    "ten minutes between probes",
    [{ now: 0 }, { now: 10 * MIN - 1 }, { now: 10 * MIN }, { now: 20 * MIN - 1 }],
  ],
  [
    "a forced refresh after a minute",
    [
      { now: 0 },
      { forced: true, now: MIN - 1 },
      { forced: true, now: MIN },
      { forced: true, now: 2 * MIN - 1 },
      { now: 11 * MIN },
    ],
  ],
  ["an unforced read at a minute is not due", [{ now: 0 }, { now: MIN }]],
  [
    "a clock that goes backwards",
    [
      { now: 100 * MIN },
      { now: 50 * MIN },
      { forced: true, now: 50 * MIN },
      { now: 110 * MIN - 1 },
      { now: 110 * MIN },
    ],
  ],
  ["a failed read records no probe", [{ now: 0, ran: false }, { now: 1 }, { now: 2 }]],
  [
    "scopes are independent",
    [
      { now: 0, scope: "a" },
      { now: 1, scope: "b" },
      { now: 2, scope: "a" },
    ],
  ],
  [
    "65 scopes evict the oldest",
    [...scopes(65, (n) => n), { now: 100, scope: "s1" }, { now: 101, scope: "s0" }],
  ],
  [
    "a scope probed again becomes the newest",
    [
      ...scopes(64, (n) => n),
      { now: 10 * MIN, scope: "s0" },
      { now: 10 * MIN + 1, scope: "s64" },
      { now: 10 * MIN + 2, scope: "s0" },
      { now: 10 * MIN + 3, scope: "s1" },
    ],
  ],
];

const probeRows = () =>
  PROBE_CASES.map(([name, steps]) => {
    const owner = {};
    return {
      block: "probe",
      name,
      steps: steps.map((step) => {
        const scope = step.scope ?? "scope";
        const forced = step.forced ?? false;
        const probe = curatedProbe(owner, scope, step.now, forced);
        if (probe.due && step.ran !== false) probe.ran();
        return {
          due: probe.due,
          forced,
          now: step.now,
          ran: probe.due && step.ran !== false,
          scope,
        };
      }),
    };
  });

const privateReadRows = () => {
  const tracked = DEFAULTS.filter((t) => t.networkId === "SN_MAIN");
  const untracked = untrackedCuratedTokens({ tokens: tracked }, "SN_MAIN");
  return [STRK20_LIMITS.balances, 10, 5, 3, 2, 0].map((limit) => ({
    block: "privateRead",
    curated: untracked.map((t) => t.address),
    limit,
    out: privateReadTokens(tracked, untracked, limit),
    tracked: tracked.map((t) => t.address),
  }));
};

const PRIVATE_CASES: readonly (readonly [
  string,
  Partial<WalletPreferences>,
  readonly { balance: string; token: string }[],
])[] = [
  [
    "held, zero and negative curated balances",
    {},
    [
      { balance: "5", token: USDC_E.address },
      { balance: "0", token: DAI.address },
      { balance: "-1", token: WBTC.address },
      { balance: "0x10", token: USDT.address.toUpperCase() },
    ],
  ],
  [
    "a tracked or uncurated token is never added",
    {},
    [
      { balance: "5", token: ETH.address },
      { balance: "5", token: SPAM },
    ],
  ],
  [
    "a removed curated token stays off the list",
    { removedTokens: [key(USDC_E)] },
    [{ balance: "5", token: USDC_E.address }],
  ],
  ["a balance that is not an integer", {}, [{ balance: "1.5", token: USDC_E.address }]],
];

const privateHeldRows = async () => {
  const out = [];
  for (const [name, seed, discovered] of PRIVATE_CASES) {
    const { kv, preferencesStore } = await seeded(seed);
    const before = tokenFields(await kv.get(PREFERENCES_STORE_KEY));
    const preferences = await preferencesStore.read();
    const tracked = preferences.tokens.filter((t) => t.networkId === "SN_MAIN");
    const untracked = untrackedCuratedTokens(preferences, "SN_MAIN");
    let result: unknown;
    try {
      const after = await trackPrivatelyHeldTokens(
        preferencesStore,
        "SN_MAIN",
        tracked,
        untracked,
        discovered,
      );
      result = after.map((t) => t.id);
    } catch (error) {
      result = { error: (error as Error).name };
    }
    out.push({
      after: tokenFields(await kv.get(PREFERENCES_STORE_KEY)),
      before,
      block: "privateHeld",
      discovered,
      name,
      out: result,
    });
  }
  return out;
};

/** Every held-token row, in block order. */
export const heldRows = async (): Promise<readonly object[]> => {
  const held = [];
  for (const c of HELD_CASES) held.push(await runHeld(c));
  return [
    ...registryRows(),
    ...held,
    ...probeRows(),
    ...privateReadRows(),
    ...(await privateHeldRows()),
  ];
};
