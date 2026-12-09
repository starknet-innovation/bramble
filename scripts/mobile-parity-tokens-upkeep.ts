/**
 * Token upkeep (wallet-core audit A11), from the extension's own code, for the mobile core's port
 * of token removal and the curated held-token scan (issue 663). One JSON object per line, its
 * `block` naming the kind:
 *
 * - `remove`: a stored preferences document, then steps through the real paths (`remove` and
 *   `hide` through `handleTokenOps`'s `wallet.removeToken` and `wallet.setTokenHidden`,
 *   `removeDirect` through the store's `removeToken`, `add` through the store's `upsertToken` with
 *   a `user` or `dapp` source). `before` and each step's `after` are the document's token fields
 *   (`tokens`, `hiddenTokens`, `dappTokenIds`, `removedTokens`) exactly as stored, a field absent
 *   when the stored document has none; `out` is `ok` or the refusal's text.
 * - `removedQuery`: `wasTokenRemoved` over a removal list, an address in several spellings.
 * - `stored`: whether the store reads a document whose `removedTokens` is the given value.
 * - `heldRegistry`, `held`, `probe`, `privateRead`, `privateHeld`: see
 *   `mobile-parity-tokens-upkeep-held.ts`.
 *
 * Every other preferences field is left at the extension's defaults and not written here.
 * `bun run mobile:parity` writes it; `bun run check` fails on drift. Every token added by hand is
 * made up; curated ones are the extension's registry.
 */
import {
  createPreferencesStore,
  defaultWalletPreferences,
  PREFERENCES_STORE_KEY,
  type TokenConfig,
  type WalletPreferences,
  wasTokenRemoved,
} from "@bramble/settings/preferences";
import { createMemoryStore } from "@bramble/store/kv";
import { DEFAULT_TRACKED_TOKENS } from "@bramble/wallet-model/networks";
import { withTokenId } from "@bramble/wallet-model/preferences";
import { handleTokenOps } from "../apps/extension/src/background/portfolio/token-ops";
import { heldRows } from "./mobile-parity-tokens-upkeep-held";
import { curated, padded, seeded, tokenFields } from "./mobile-parity-tokens-upkeep-shared";

/** Repository-relative path of the committed fixture the Rust tests read. */
export const TOKENS_UPKEEP_PARITY_FIXTURE_PATH =
  "mobile/core/tests/fixtures/extension-tokens-upkeep.jsonl";

const tracked = (symbol: string): TokenConfig => {
  const token = DEFAULT_TRACKED_TOKENS.find(
    (t) => t.networkId === "SN_MAIN" && t.symbol === symbol,
  );
  if (!token) throw new Error(`no default ${symbol}`);
  return withTokenId(token);
};
const ETH = tracked("ETH");
const STRK = tracked("STRK");
const USDC = tracked("USDC");
const USDC_E = curated("USDC.e");
const DAI = curated("DAI");
const USDT = curated("USDT");
/** A token added by hand, its address with leading zeros. */
const CUSTOM = withTokenId({
  address: padded("0xabc"),
  decimals: 6,
  name: "Custom",
  networkId: "SN_MAIN",
  symbol: "CUST",
});
const DEFAULTS = defaultWalletPreferences().tokens;
const key = (token: TokenConfig): string =>
  `${token.networkId}:0x${BigInt(token.address).toString(16)}`;
/** `count` made-up removal keys, oldest first. */
const filler = (count: number): string[] =>
  Array.from({ length: count }, (_, n) => `SN_MAIN:0x${(0x1000 + n).toString(16)}`);
const plain = ({ id: _id, ...token }: TokenConfig): Omit<TokenConfig, "id"> => token;

type Step =
  | { readonly op: "remove" | "removeDirect"; readonly tokenId: string }
  | { readonly op: "hide"; readonly hidden: boolean; readonly tokenId: string }
  | {
      readonly op: "add";
      readonly source: "dapp" | "user";
      readonly token: Omit<TokenConfig, "id">;
    };

type RemoveCase = {
  readonly name: string;
  readonly seed: Partial<WalletPreferences>;
  /** Fields the seeded document leaves out, as an older build wrote it. */
  readonly omit?: readonly (keyof WalletPreferences)[];
  readonly steps: readonly Step[];
};

const remove = (tokenId: string): Step => ({ op: "remove", tokenId });
const add = (source: "dapp" | "user", token: TokenConfig): Step => ({
  op: "add",
  source,
  token: plain(token),
});

const REMOVE_CASES: readonly RemoveCase[] = [
  { name: "an empty id is refused by the handler", seed: {}, steps: [remove("")] },
  { name: "an id over 200 characters", seed: {}, steps: [remove("x".repeat(201))] },
  {
    name: "an empty id reaching the store",
    seed: {},
    steps: [{ op: "removeDirect", tokenId: "" }],
  },
  { name: "an unknown id", seed: {}, steps: [remove(USDC_E.id)] },
  { name: "built-in ETH and STRK are refused", seed: {}, steps: [remove(ETH.id), remove(STRK.id)] },
  { name: "USDC, tracked by default, is removable", seed: {}, steps: [remove(USDC.id)] },
  {
    name: "removing a hidden token clears its hidden flag",
    seed: { hiddenTokens: [CUSTOM.id, USDC.id], tokens: [...DEFAULTS, CUSTOM] },
    steps: [remove(CUSTOM.id)],
  },
  {
    name: "removing a dapp-added token",
    seed: { dappTokenIds: [USDT.id], tokens: [...DEFAULTS, USDT] },
    steps: [remove(USDT.id)],
  },
  {
    name: "the key drops leading zeros",
    seed: { tokens: [...DEFAULTS, CUSTOM, DAI] },
    steps: [remove(CUSTOM.id), remove(DAI.id)],
  },
  {
    name: "re-removing a key already listed moves it to the end",
    seed: { removedTokens: [key(CUSTOM), key(DAI)], tokens: [...DEFAULTS, CUSTOM] },
    steps: [remove(CUSTOM.id)],
  },
  {
    name: "the 64th removal keeps every key",
    seed: { removedTokens: filler(63), tokens: [...DEFAULTS, CUSTOM] },
    steps: [remove(CUSTOM.id)],
  },
  {
    name: "the 65th removal evicts the oldest",
    seed: { removedTokens: filler(64), tokens: [...DEFAULTS, CUSTOM] },
    steps: [remove(CUSTOM.id)],
  },
  {
    name: "a user add lifts the removal",
    seed: { tokens: [...DEFAULTS, USDC_E] },
    steps: [remove(USDC_E.id), add("user", USDC_E)],
  },
  {
    name: "a dapp add lifts the removal",
    seed: { tokens: [...DEFAULTS, USDC_E] },
    steps: [remove(USDC_E.id), add("dapp", USDC_E)],
  },
  {
    name: "a dapp add of an address already tracked writes nothing",
    seed: { removedTokens: [key(USDC_E)], tokens: [...DEFAULTS, USDC_E] },
    steps: [add("dapp", USDC_E), add("user", USDC_E)],
  },
  {
    name: "hiding and showing leave removedTokens alone",
    seed: { removedTokens: [key(DAI)], tokens: [...DEFAULTS, CUSTOM] },
    steps: [
      { hidden: true, op: "hide", tokenId: CUSTOM.id },
      { hidden: false, op: "hide", tokenId: CUSTOM.id },
    ],
  },
  {
    name: "a document without removedTokens gains it on the first removal",
    omit: ["removedTokens", "hiddenTokens", "dappTokenIds"],
    seed: { tokens: [...DEFAULTS, CUSTOM] },
    steps: [remove(CUSTOM.id)],
  },
  {
    name: "an add to a document without removedTokens does not write one",
    omit: ["removedTokens"],
    seed: { tokens: DEFAULTS },
    steps: [add("user", CUSTOM), add("dapp", USDC_E)],
  },
];

const run = async (
  preferencesStore: ReturnType<typeof createPreferencesStore>,
  step: Step,
): Promise<unknown> => {
  if (step.op === "add") return await preferencesStore.upsertToken(step.token, step.source);
  if (step.op === "removeDirect") return await preferencesStore.removeToken(step);
  const message =
    step.op === "hide"
      ? { hidden: step.hidden, tokenId: step.tokenId, type: "wallet.setTokenHidden" }
      : { tokenId: step.tokenId, type: "wallet.removeToken" };
  return await handleTokenOps(
    { preferencesStore, runtimeRpc: {}, session: {}, wallet: {} } as never,
    message.type,
    message,
  );
};

const runRemove = async (c: RemoveCase) => {
  const { kv, preferencesStore } = await seeded(c.seed, c.omit);
  const before = tokenFields(await kv.get(PREFERENCES_STORE_KEY));
  const steps = [];
  for (const step of c.steps) {
    let out: unknown;
    try {
      const response = (await run(preferencesStore, step)) as { error?: string };
      out = response.error === undefined ? "ok" : { error: response.error };
    } catch (error) {
      out = { error: (error as Error).message };
    }
    steps.push({ ...step, after: tokenFields(await kv.get(PREFERENCES_STORE_KEY)), out });
  }
  return { block: "remove", name: c.name, before, steps };
};

const DAI_PADDED = DAI.address;
const QUERY_SPELLINGS = [
  ["SN_MAIN", DAI_PADDED],
  ["SN_MAIN", `0x${BigInt(DAI_PADDED).toString(16)}`],
  ["SN_MAIN", DAI_PADDED.toUpperCase()],
  ["SN_MAIN", DAI_PADDED.toUpperCase().replace("0X", "0x")],
  ["SN_MAIN", BigInt(DAI_PADDED).toString()],
  ["SN_SEPOLIA", DAI_PADDED],
  ["SN_MAIN", "nope"],
  ["SN_MAIN", USDC_E.address],
] as const;

const removedQueries = () =>
  [[key(DAI), "SN_MAIN:nope"], undefined].map((removedTokens) => ({
    block: "removedQuery",
    queries: QUERY_SPELLINGS.map(([networkId, address]) => ({
      address,
      networkId,
      out: wasTokenRemoved(
        removedTokens === undefined ? {} : { removedTokens },
        networkId,
        address,
      ),
    })),
    removedTokens: removedTokens ?? null,
  }));

const STORED_VALUES: readonly unknown[] = [
  [],
  [key(DAI)],
  ["anything at all"],
  [key(DAI), key(DAI)],
  [""],
  ["x".repeat(201)],
  [1],
  key(DAI),
  null,
];

const storedRows = async () => {
  const out = [];
  for (const removedTokens of STORED_VALUES) {
    const kv = createMemoryStore();
    await kv.set(PREFERENCES_STORE_KEY, {
      ...defaultWalletPreferences(),
      removedTokens,
    } as never);
    let read: unknown;
    try {
      await createPreferencesStore({ store: kv }).read();
      read = "ok";
    } catch (error) {
      read = { error: (error as Error).message };
    }
    out.push({ block: "stored", out: read, removedTokens });
  }
  return out;
};

const computeRows = async (): Promise<readonly object[]> => {
  const out: object[] = [];
  for (const c of REMOVE_CASES) out.push(await runRemove(c));
  out.push(...removedQueries(), ...(await storedRows()), ...(await heldRows()));
  return out;
};

/** The fixture text, one JSON object per line. */
export const renderTokensUpkeepParity = async (): Promise<string> =>
  (await computeRows()).map((line) => `${JSON.stringify(line)}\n`).join("");
