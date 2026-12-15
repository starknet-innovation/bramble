/**
 * The Shadow accounts view's balance read and sweep (#443, PR 5), recorded for wallet-core's port.
 * Every line runs the real background message handler (`wallet.strk20ShadowAccountBalances`,
 * `wallet.strk20PrepareShadowSweep`, `wallet.strk20Execute`) over the stub wallet's recorded scopes,
 * with the production `get_shadow_accounts` read (`strk20ShadowAccountReads`, the pinned SDK's
 * partial commitment) and the production RPC balance read (`getTokenBalances`), both through
 * `createRpcProvider` against a scripted JSON-RPC node. Each line carries every request body in
 * order with the reply it got, and the handler's answer.
 *
 * The rest of the STRK20 service is the shared harness double (`makeStrk20Service`: registered,
 * a relay quote whose fee is 0x1 of `STRK20_TOKEN` from the private balance). A sweep line also
 * carries the batch the quote was asked for, the scopes after the review (a scan-window nonce is
 * recorded), and, when the review exists, the batch submitted on Confirm (the label bound to its
 * origin) and the activity row written.
 *
 * The account is the stub's address (`0xabcabcdef`) on Mainnet, where wallet-core allows shadow
 * accounts, with the bundled Mainnet routing and `STRK20_MAINNET_SHADOW_ACCOUNT_ANONYMIZER` (the
 * "other" anonymizer is `0x99`: the harness's test anonymizer is the Mainnet one); its viewing key
 * is the parity phrase's account 0 key. `Date.now` is
 * fixed, `fetch` refuses everything but the scripted node. `bun run mobile:parity` writes it;
 * `bun run check` fails on drift.
 */

import { STRK20_MAINNET_SHADOW_ACCOUNT_ANONYMIZER } from "@bramble/privacy/config";
import type { PrivacySdkRuntime } from "@bramble/privacy/official-sdk-runtime";
import { createOfficialStrk20Service } from "@bramble/privacy/official-sdk-service";
import type { Strk20Service } from "@bramble/privacy/service";
import { defaultWalletPreferences, type WalletPreferences } from "@bramble/settings/preferences";
import { resetRpcEndpointCooldownsForTests } from "@bramble/starknet/provider";
import { getTokenBalances } from "@bramble/starknet/rpc";
import { memoryActivityLog } from "@bramble/transactions/activity";
import type { ShadowAccountScopeRef } from "@bramble/vault/shadow-account-scopes";
import { canonicalFelt, STARKNET_NETWORKS, UINT128_LIMIT } from "@bramble/wallet-model/networks";
import { hash } from "starknet";
import { strk20ShadowAccountScope } from "../apps/extension/src/background/privacy/strk20-shadow-account";
import { createMessageHandler } from "../apps/extension/src/background/routing/messages";
import { unavailablePreferencesStore } from "../apps/extension/src/background/runtime/runtime-state";
import { createUnlockSession } from "../apps/extension/src/background/runtime/session";
import {
  account,
  createWallet,
  testExtension,
  vaultPassphrase,
} from "../tests/support/background-wallet-stub";
import { makeRuntimeRpc } from "../tests/support/runtime-rpc-stub";
import {
  executeStrk20Preparation,
  makeStrk20Service,
  STRK20_EXTENSION_SENDER as panel,
} from "../tests/support/strk20-background";
import { parityPrivacyAccount } from "./mobile-privacy-wire";
import { hex, sdkSource } from "./mobile-strk20-primitives";

/** Repository-relative path of the committed transcript, one JSON line per case. */
export const STRK20_SHADOW_OPS_PATH =
  "mobile/core/tests/fixtures/extension-strk20-shadow-ops.jsonl";

const CLOCK_MS = 1_700_000_000_000;
const RPC_URL = "https://capture.invalid/rpc";
const ORIGIN = "https://example.com";
const LABEL = "Market";
const U64_MAX = (1n << 64n) - 1n;

const defaults = defaultWalletPreferences();
const mainnet = defaults.strk20Networks?.SN_MAIN;
if (!mainnet) throw new Error("missing bundled Mainnet STRK20 config");
const anonymizer = canonicalFelt(STRK20_MAINNET_SHADOW_ACCOUNT_ANONYMIZER) ?? "";
const mainnetAccount = {
  ...account,
  id: `SN_MAIN:${account.address}`,
  networkId: "SN_MAIN" as const,
};
const mainnetToken = (symbol: string) => {
  const token = defaults.tokens.find((t) => t.networkId === "SN_MAIN" && t.symbol === symbol);
  if (!token) throw new Error(`Mainnet ${symbol} missing`);
  return token;
};
const STRK = mainnetToken("STRK");
const ETH = mainnetToken("ETH");
// Held by shadow accounts but never tracked, so never read.
const UNTRACKED = "0x7e57";
// A second tracked token at STRK's address. The preferences store never holds this (it keeps one
// record per address and collapses duplicates on load); the case pins the sweep's own refusal.
const STRK_TWIN = { ...STRK, id: "custom:strk-twin", symbol: "STRK2" };

const preferencesWith = (tokens = [STRK, ETH]): WalletPreferences => ({
  ...defaults,
  activeNetworkId: "SN_MAIN",
  rpcOverrides: { SN_MAIN: RPC_URL },
  strk20Networks: {
    ...defaults.strk20Networks,
    SN_MAIN: { ...mainnet, shadowAccountAnonymizerAddress: anonymizer },
  },
  tokens,
});

const scope = (nonces: readonly string[], under = anonymizer): ShadowAccountScopeRef => ({
  accountId: mainnetAccount.id,
  anonymizer: under,
  chainId: STARKNET_NETWORKS.SN_MAIN.chainId,
  label: LABEL,
  nonces: [...nonces],
  origin: ORIGIN,
  poolAddress: canonicalFelt(mainnet.poolAddress) ?? "",
});

/** The scripted chain: which nonces are deployed, what each shadow address holds. */
type Chain = {
  readonly deployed?: readonly bigint[];
  readonly holdings?: Readonly<Record<string, Readonly<Record<string, bigint>>>>;
  /** Replaces the anonymizer's answer for every window. */
  readonly anonymizerReply?: (start: bigint, end: bigint) => unknown;
  /** Replaces a balance reply, by shadow address. */
  readonly balanceReply?: Readonly<Record<string, unknown>>;
};
const shadowAddress = (nonce: bigint): string => `0x5ad0${nonce.toString(16).padStart(4, "0")}`;
const ok = (result: unknown) => ({ result });
const GET_SHADOW_ACCOUNTS = hash.getSelectorFromName("get_shadow_accounts");
const BALANCE_OF = hash.getSelectorFromName("balanceOf");

// An anonymizer answer of the right length whose entries come from `entry`.
const entriesOf = (entry: (start: bigint, i: number) => string[]) => (start: bigint, end: bigint) =>
  ok([
    hex(end - start),
    ...Array.from({ length: Number(end - start) }, (_, i) => entry(start, i)).flat(),
  ]);

const answer = (chain: Chain, call: { contract: string; entry: string; data: string[] }) => {
  if (call.entry === GET_SHADOW_ACCOUNTS && call.contract === anonymizer) {
    const [start, end] = [BigInt(call.data[1] ?? "0"), BigInt(call.data[2] ?? "0")];
    const listed = entriesOf((first, i) => {
      const nonce = first + BigInt(i);
      return [hex(nonce), shadowAddress(nonce), chain.deployed?.includes(nonce) ? "0x1" : "0x0"];
    });
    return (chain.anonymizerReply ?? listed)(start, end);
  }
  if (call.entry === BALANCE_OF) {
    const holder = canonicalFelt(call.data[0] ?? "") ?? "";
    const custom = chain.balanceReply?.[holder];
    if (custom !== undefined) return custom;
    const held = Object.entries(chain.holdings?.[holder] ?? {});
    const amount = held.find(([token]) => canonicalFelt(token) === call.contract)?.[1] ?? 0n;
    return ok([hex(amount % UINT128_LIMIT), hex(amount / UINT128_LIMIT)]);
  }
  return { error: { code: 21, message: "Invalid message selector" } };
};

type Exchange = { readonly body: string; readonly reply: string; readonly status: number };

/** Runs `work` against the scripted node, recording every request and reply. */
const onNode = async <T>(chain: Chain, work: () => Promise<T>) => {
  const rpc: Exchange[] = [];
  const saved = { fetch: globalThis.fetch, now: Date.now };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? init.body : "";
    if (url !== RPC_URL) throw new Error(`shadow ops harness: no network (${url})`);
    const request = JSON.parse(body) as {
      id: unknown;
      method: string;
      params: {
        request: { contract_address: string; entry_point_selector: string; calldata: string[] };
      };
    };
    const call = request.params.request;
    const reply = JSON.stringify({
      id: request.id,
      jsonrpc: "2.0",
      ...(request.method === "starknet_call"
        ? (answer(chain, {
            contract: canonicalFelt(call.contract_address) ?? "",
            data: call.calldata,
            entry: call.entry_point_selector,
          }) as object)
        : { error: { code: -32601, message: "Method not found" } }),
    });
    rpc.push({ body, reply, status: 200 });
    return new Response(reply, { headers: { "Content-Type": "application/json" }, status: 200 });
  }) as typeof fetch;
  Date.now = () => CLOCK_MS;
  resetRpcEndpointCooldownsForTests();
  try {
    return { rpc, value: await work() };
  } finally {
    globalThis.fetch = saved.fetch;
    Date.now = saved.now;
  }
};

// `PRIVACY_SDK_BUNDLE`, loaded on first use: fast tests import this module without the SDK.
let pinned: Promise<{ sdk: PrivacySdkRuntime; viewingKey: string }> | undefined;
const loadPinned = () => {
  pinned ??= (async () => ({
    sdk: await sdkSource<PrivacySdkRuntime>("../dist/browser/starknet-sdk.js"),
    viewingKey: (await parityPrivacyAccount(0)).viewingKey,
  }))();
  return pinned;
};

type Harness = {
  readonly scopes?: readonly ShadowAccountScopeRef[];
  readonly tokens?: readonly (typeof STRK)[];
  readonly privateBalance?: string;
};
const harness = async (options: Harness) => {
  const { sdk, viewingKey } = await loadPinned();
  const pauses: { attempt: number; retryAfterMs: number | null }[] = [];
  const quoted: unknown[] = [];
  const submitted: unknown[] = [];
  const store = { value: options.scopes ?? [scope(["0x1"])] };
  const official = createOfficialStrk20Service({
    pauseForServiceRetry: async (attempt, retryAfterMs) => {
      pauses.push({ attempt, retryAfterMs: retryAfterMs ?? null });
    },
    sdk,
  });
  const base = makeStrk20Service(
    options.privateBalance === undefined ? {} : { balance: options.privateBalance },
  );
  const strk20: Strk20Service = {
    ...base,
    async quoteActions(input) {
      quoted.push(input.actions);
      return base.quoteActions(input);
    },
    ...(official.shadowAccounts ? { shadowAccounts: official.shadowAccounts } : {}),
    async submitActions(input) {
      submitted.push(input.actions);
      return base.submitActions(input);
    },
  };
  const activity = memoryActivityLog(() => CLOCK_MS);
  const session = createUnlockSession();
  session.unlock(vaultPassphrase);
  const preferences = preferencesWith(options.tokens ? [...options.tokens] : undefined);
  const handler = createMessageHandler(
    {
      ...createWallet({
        accounts: [mainnetAccount],
        activeAccountId: () => mainnetAccount.id,
        shadowAccountScopes: store,
      }),
      async deriveStrk20ViewingKey() {
        return viewingKey;
      },
    },
    testExtension,
    {
      activity,
      now: () => CLOCK_MS,
      preferencesStore: {
        ...unavailablePreferencesStore,
        async read() {
          return preferences;
        },
      },
      runtimeRpc: makeRuntimeRpc({ getTokenBalances, strk20 }),
      session,
    },
  );
  return { activity, handler, pauses, preferences, quoted, store, submitted };
};

const tokensOf = (preferences: WalletPreferences) =>
  preferences.tokens.map(({ address, decimals, id, symbol }) => ({
    address,
    decimals,
    id,
    symbol,
  }));

/** Balance-read cases: `wallet.strk20ShadowAccountBalances` for the site and label. */
const READS: readonly {
  readonly id: string;
  readonly chain: Chain;
  readonly scopes?: readonly ShadowAccountScopeRef[];
  readonly message?: Record<string, unknown>;
}[] = [
  { id: "recorded-plus-scan-empty", chain: {} },
  {
    id: "recorded-beyond-scan-window",
    chain: { deployed: [0n, 40n], holdings: { [shadowAddress(40n)]: { [STRK.address]: 5n } } },
    scopes: [scope(["0x1", "0x28", "0x400"])],
  },
  {
    id: "undeployed-holding-tracked-tokens",
    chain: {
      deployed: [1n],
      holdings: {
        [shadowAddress(3n)]: { [STRK.address]: 1_500_000_000_000_000_000n },
        [shadowAddress(7n)]: { [ETH.address]: 1n, [STRK.address]: UINT128_LIMIT + 2n },
      },
    },
  },
  {
    id: "untracked-only-holdings",
    chain: {
      holdings: {
        [shadowAddress(1n)]: { [UNTRACKED]: 9n },
        [shadowAddress(4n)]: { [UNTRACKED]: 9n },
      },
    },
  },
  { id: "nonce-at-u64-max-unlisted", chain: {}, scopes: [scope(["0x1", hex(U64_MAX)])] },
  { id: "nonce-above-u64-unlisted", chain: {}, scopes: [scope(["0x1", hex(1n << 64n)])] },
  { id: "last-listable-nonce", chain: {}, scopes: [scope([hex(U64_MAX - 1n)])] },
  { id: "scope-under-other-anonymizer", chain: {}, scopes: [scope(["0x1"], "0x99")] },
  {
    id: "scope-under-both-anonymizers",
    chain: {},
    scopes: [scope(["0x1"], "0x99"), scope(["0x2"])],
  },
  { id: "scope-not-recorded", chain: {}, scopes: [] },
  {
    id: "anonymizer-wrong-length",
    chain: { anonymizerReply: (start, end) => ok([hex(end - start + 1n)]) },
  },
  {
    id: "anonymizer-wrong-nonce",
    chain: {
      anonymizerReply: entriesOf((start, i) => [
        hex(start + BigInt(i) + 1n),
        shadowAddress(BigInt(i)),
        "0x0",
      ]),
    },
  },
  {
    id: "anonymizer-bad-deployed-flag",
    chain: {
      anonymizerReply: entriesOf((start, i) => [
        hex(start + BigInt(i)),
        shadowAddress(BigInt(i)),
        "0x2",
      ]),
    },
  },
  {
    id: "anonymizer-zero-address",
    chain: { anonymizerReply: entriesOf((start, i) => [hex(start + BigInt(i)), "0x0", "0x0"]) },
  },
  {
    id: "anonymizer-rpc-error",
    chain: { anonymizerReply: () => ({ error: { code: 40, message: "Contract error" } }) },
  },
  {
    id: "balance-reply-malformed",
    chain: { balanceReply: { [shadowAddress(2n)]: ok(["0x1"]) } },
  },
  {
    id: "balance-reply-rpc-error",
    chain: {
      balanceReply: { [shadowAddress(0n)]: { error: { code: 40, message: "Contract error" } } },
    },
  },
  {
    id: "malformed-request-http-origin",
    chain: {},
    message: {
      label: LABEL,
      origin: "http://example.com",
      type: "wallet.strk20ShadowAccountBalances",
    },
  },
  {
    id: "malformed-request-extra-key",
    chain: {},
    message: { extra: 1, label: LABEL, origin: ORIGIN, type: "wallet.strk20ShadowAccountBalances" },
  },
];

const runRead = async (entry: (typeof READS)[number]) => {
  const run = await harness({ ...(entry.scopes ? { scopes: entry.scopes } : {}) });
  const message = entry.message ?? {
    label: LABEL,
    origin: ORIGIN,
    type: "wallet.strk20ShadowAccountBalances",
  };
  const { rpc, value } = await onNode(entry.chain, () => run.handler(message, panel));
  return {
    id: entry.id,
    kind: "read",
    message,
    pauses: run.pauses,
    response: value,
    rpc,
    scopes: run.store.value,
  };
};

const SWEEPS: readonly {
  readonly id: string;
  readonly chain: Chain;
  readonly nonce: string;
  readonly tokens?: readonly (typeof STRK)[];
  readonly privateBalance?: string;
  readonly scopes?: readonly ShadowAccountScopeRef[];
}[] = [
  {
    id: "one-token",
    nonce: "0x1",
    chain: { holdings: { [shadowAddress(1n)]: { [STRK.address]: 5n } } },
  },
  {
    id: "several-tokens-scan-window-nonce",
    nonce: "0x3",
    chain: {
      deployed: [3n],
      holdings: { [shadowAddress(3n)]: { [ETH.address]: 2n, [STRK.address]: 5n, [UNTRACKED]: 1n } },
    },
  },
  {
    id: "two-tracked-tokens-share-an-address",
    nonce: "0x1",
    tokens: [STRK, STRK_TWIN, ETH],
    chain: { holdings: { [shadowAddress(1n)]: { [STRK.address]: 5n } } },
  },
  {
    id: "untracked-only",
    nonce: "0x1",
    chain: { holdings: { [shadowAddress(1n)]: { [UNTRACKED]: 5n } } },
  },
  {
    id: "insufficient-private-balance",
    nonce: "0x1",
    privateBalance: "0x0",
    chain: { holdings: { [shadowAddress(1n)]: { [STRK.address]: 5n } } },
  },
  { id: "nonce-outside-scan-and-record", nonce: "0x10", chain: {} },
  // Recorded, but the anonymizer's view cannot list it: nothing is read, so nothing is held.
  {
    id: "recorded-nonce-at-u64-max",
    nonce: hex(U64_MAX),
    scopes: [scope([hex(U64_MAX)])],
    chain: {},
  },
  { id: "scope-under-other-anonymizer", nonce: "0x1", scopes: [scope(["0x1"], "0x99")], chain: {} },
];

const runSweep = async (entry: (typeof SWEEPS)[number]) => {
  const run = await harness({
    ...(entry.scopes ? { scopes: entry.scopes } : {}),
    ...(entry.tokens ? { tokens: entry.tokens } : {}),
    ...(entry.privateBalance ? { privateBalance: entry.privateBalance } : {}),
  });
  const message = {
    label: LABEL,
    nonce: entry.nonce,
    origin: ORIGIN,
    type: "wallet.strk20PrepareShadowSweep",
  };
  const { rpc, value: response } = await onNode(entry.chain, () => run.handler(message, panel));
  const scopesAfterReview = run.store.value;
  const preparation = (response as { strk20Preparation?: { id?: string } }).strk20Preparation;
  const executed = preparation?.id
    ? await onNode(entry.chain, () => executeStrk20Preparation(run.handler, preparation.id))
    : null;
  return {
    activity: await run.activity.list(),
    executed: executed?.value ?? null,
    id: entry.id,
    kind: "sweep",
    message,
    privateBalance: entry.privateBalance ?? "0x64",
    quoted: run.quoted,
    response,
    rpc,
    scopes: entry.scopes ?? [scope(["0x1"])],
    scopesAfterReview,
    submitted: run.submitted,
    tokens: tokensOf(run.preferences),
  };
};

/** Renders the transcript: a header, then one line per read and sweep case. */
export const renderStrk20ShadowOps = async (): Promise<string> => {
  const header = {
    account: {
      address: mainnetAccount.address,
      id: mainnetAccount.id,
      networkId: mainnetAccount.networkId,
    },
    anonymizer,
    chainId: STARKNET_NETWORKS.SN_MAIN.chainId,
    dappName: await strk20ShadowAccountScope(ORIGIN, LABEL),
    kind: "header",
    label: LABEL,
    origin: ORIGIN,
    poolAddress: canonicalFelt(mainnet.poolAddress),
    rpcUrl: RPC_URL,
    shadowAddress: "0x5ad0 followed by the nonce in 4 hex digits (scripted anonymizer)",
    tokens: tokensOf(preferencesWith()),
    untrackedToken: UNTRACKED,
    viewingKey: (await loadPinned()).viewingKey,
  };
  const lines: unknown[] = [header];
  for (const entry of READS) lines.push(await runRead(entry));
  for (const entry of SWEEPS) lines.push(await runSweep(entry));
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
};
