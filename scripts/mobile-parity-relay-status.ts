/**
 * The refresh and row blocks of `extension-relay-signatures.jsonl` (wallet-core audit A18):
 *
 * - `refresh`: `refreshRelaySignatures` over a seeded log (`seed`, the stored array) for the
 *   account at `address`, at `now`, with a provider stub that answers `block` (or throws) and each
 *   nonce from `calls` (or throws) and logs every call in order (`log`: the method, block id,
 *   contract, entrypoint and calldata). `rows` is what it returned, `stored` the array after.
 * - `rows`: the Activity row's words for a record (`relay-rows.ts`): the status word, the
 *   expansion's note, the signed and deadline times, the fee and the call count. They are read
 *   with the extension's own catalog and formatters, and each is checked present in the row's
 *   rendered HTML.
 *
 * A stub's `{ throws: "node" }` is starknet.js's `RpcError` (a node's JSON-RPC error);
 * `{ throws: "transport" }` a failed POST, which cools the endpoint down, so later reads in the
 * same refresh are not made. Cooldowns are cleared between cases.
 */

import { escapeHtml } from "@bramble/core/html";
import type { Json } from "@bramble/core/json";
import { resetRpcEndpointCooldownsForTests } from "@bramble/starknet/provider";
import { formatTokenAmount } from "@bramble/starknet/rpc";
import {
  createRelaySignatureLog,
  type RelaySignature,
} from "@bramble/transactions/relay-signatures";
import { RpcError, type RpcProvider } from "starknet";
import { refreshRelaySignatures } from "../apps/extension/src/background/transactions/relay-status";
import { t } from "../packages/presentation/wallet-ui/src/i18n/messages";
import { relayRow } from "../packages/presentation/wallet-ui/src/sidepanel/journeys/portfolio/relay-rows";
import {
  formatUtcClock,
  formatUtcDate,
} from "../packages/presentation/wallet-ui/src/sidepanel/shared/timestamp";

const ADDRESS = "0x49d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7";
const ACCOUNT_ID = `SN_SEPOLIA:${ADDRESS}`;
const DEADLINE = 1_800_000_000;
const AFTER = (DEADLINE + 10) * 1000;
const BEFORE = (DEADLINE - 600) * 1000;
// A node's JSON-RPC error, and a failed POST (which cools the endpoint down for the refresh).
const THROW = { throws: "node" } as const;
const DROP = { throws: "transport" } as const;

type Reply = Json | typeof THROW | typeof DROP;

// `undefined` removes a field.
type Fields = { readonly [K in keyof RelaySignature]?: RelaySignature[K] | undefined };

const row = (n: number, fields: Fields = {}): RelaySignature =>
  Object.fromEntries(
    Object.entries({
      accountId: ACCOUNT_ID,
      callCount: 1,
      checkable: true,
      executeBefore: DEADLINE,
      messageHash: `0x${(0xa00 + n).toString(16)}`,
      networkId: "SN_SEPOLIA",
      nonce: `0x${(0x100 + n).toString(16)}`,
      origin: "https://app.example",
      revision: "2",
      signedAt: 1_000 + n,
      status: "signed",
      ...fields,
    }).filter(([, value]) => value !== undefined),
  ) as RelaySignature;

const BLOCK = { block_number: 77, timestamp: DEADLINE };

type Case = {
  readonly name: string;
  readonly now: number;
  readonly seed: readonly RelaySignature[];
  readonly block?: Reply;
  readonly calls?: Readonly<Record<string, Reply>>;
};

const nonceOf = (n: number): string => row(n).nonce;

const CASES: readonly Case[] = [
  { name: "a used nonce", now: BEFORE, seed: [row(1)], calls: { [nonceOf(1)]: ["0x0"] } },
  {
    name: "an unused nonce before the deadline",
    now: BEFORE,
    seed: [row(1)],
    calls: { [nonceOf(1)]: ["0x1"] },
  },
  {
    name: "unused at a block past the deadline",
    now: AFTER,
    seed: [row(1)],
    block: BLOCK,
    calls: { [nonceOf(1)]: ["0x1"] },
  },
  {
    name: "used at a block past the deadline",
    now: AFTER,
    seed: [row(1)],
    block: BLOCK,
    calls: { [nonceOf(1)]: ["0x0"] },
  },
  {
    name: "the chain's clock behind the deadline",
    now: AFTER,
    seed: [row(1)],
    block: { block_number: 77, timestamp: DEADLINE - 1 },
    calls: { [nonceOf(1)]: ["0x1"] },
  },
  {
    name: "the deadline this very second",
    now: DEADLINE * 1000,
    seed: [row(1)],
    block: BLOCK,
    calls: { [nonceOf(1)]: ["0x1"] },
  },
  {
    name: "the block read fails",
    now: AFTER,
    seed: [row(1)],
    block: THROW,
    calls: { [nonceOf(1)]: ["0x1"] },
  },
  {
    name: "the block read's POST fails",
    now: AFTER,
    seed: [row(1), row(2)],
    block: DROP,
    calls: { [nonceOf(1)]: ["0x1"], [nonceOf(2)]: ["0x0"] },
  },
  {
    name: "a block without a number",
    now: AFTER,
    seed: [row(1)],
    block: { timestamp: DEADLINE + 5 },
    calls: { [nonceOf(1)]: ["0x1"] },
  },
  {
    name: "a block with a string timestamp",
    now: AFTER,
    seed: [row(1)],
    block: { block_number: 77, timestamp: "1800000000" },
    calls: { [nonceOf(1)]: ["0x1"] },
  },
  {
    name: "one expiring row and one not",
    now: AFTER,
    seed: [
      row(1),
      row(2, { executeBefore: DEADLINE + 3600 }),
      row(3, { executeBefore: undefined }),
    ],
    block: BLOCK,
    calls: { [nonceOf(1)]: ["0x1"], [nonceOf(2)]: ["0x1"], [nonceOf(3)]: ["0x0"] },
  },
  {
    name: "answers that prove nothing",
    now: BEFORE,
    seed: [row(1), row(2), row(3), row(4)],
    calls: {
      [nonceOf(1)]: ["0x1", "0x2"],
      [nonceOf(2)]: ["zz"],
      [nonceOf(3)]: THROW,
      [nonceOf(4)]: [],
    },
  },
  {
    name: "a nonce read's POST fails",
    now: BEFORE,
    seed: [row(1), row(2)],
    calls: { [nonceOf(1)]: DROP, [nonceOf(2)]: ["0x0"] },
  },
  {
    name: "a reply that is not a list",
    now: BEFORE,
    seed: [row(1)],
    calls: {
      [nonceOf(1)]: { result: ["0x0"] },
    },
  },
  {
    name: "other spellings of a bool",
    now: BEFORE,
    seed: [row(1), row(2), row(3), row(4)],
    calls: {
      [nonceOf(1)]: ["0x01"],
      [nonceOf(2)]: ["0x000"],
      [nonceOf(3)]: ["0x2"],
      [nonceOf(4)]: "0x0",
    },
  },
  {
    name: "four reads, never-read rows first, then the oldest read",
    now: BEFORE,
    seed: [
      row(1, { checkedAt: BEFORE - 70_000 }),
      row(2, { checkedAt: BEFORE - 90_000 }),
      row(3),
      row(4, { checkedAt: BEFORE - 60_000 }),
      row(5),
      row(6, { checkedAt: BEFORE - 80_000 }),
    ],
    calls: Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [nonceOf(n), ["0x1"]])),
  },
  {
    name: "rows read in the last minute, and a clock gone back",
    now: BEFORE,
    seed: [
      row(1, { checkedAt: BEFORE - 59_999 }),
      row(2, { checkedAt: BEFORE + 1 }),
      row(3, { checkedAt: BEFORE }),
    ],
    calls: { [nonceOf(2)]: ["0x0"] },
  },
  {
    name: "nothing due",
    now: AFTER,
    seed: [
      row(1, { checkedAt: AFTER - 1_000 }),
      row(2, { checkable: false }),
      row(3, { status: "nonce-used", checkedAt: 5 }),
      row(4, { status: "expired" }),
    ],
  },
  {
    name: "untracked, final and other scopes are skipped",
    now: AFTER,
    seed: [
      row(1, { checkable: false }),
      row(2, { status: "expired" }),
      row(3),
      row(4, { accountId: "SN_SEPOLIA:0x5", executeBefore: undefined }),
      row(5, { accountId: `SN_MAIN:${ADDRESS}`, networkId: "SN_MAIN" }),
    ],
    block: BLOCK,
    calls: { [nonceOf(3)]: ["0x1"] },
  },
  { name: "an empty log", now: AFTER, seed: [] },
];

type Logged = Record<string, unknown>;

const answer = async (reply: Reply | undefined, method: string): Promise<unknown> => {
  if (reply === undefined) throw new Error(`unexpected ${method}`);
  if (typeof reply === "object" && reply !== null && "throws" in reply) {
    throw reply.throws === "node"
      ? new RpcError({ code: 40, message: "Contract error" } as never, method, {})
      : new Error("fetch failed");
  }
  return reply;
};

const stub = (target: Case, log: Logged[]): RpcProvider =>
  ({
    callContract: async (
      call: { contractAddress: string; entrypoint: string; calldata: readonly string[] },
      blockId: unknown,
    ) => {
      log.push({ method: "callContract", blockId, ...call });
      return answer(target.calls?.[call.calldata[0] ?? ""], "starknet_call");
    },
    getBlockWithTxHashes: async (blockId: unknown) => {
      log.push({ method: "getBlockWithTxHashes", blockId });
      return answer(target.block, "starknet_getBlockWithTxHashes");
    },
  }) as unknown as RpcProvider;

const refreshCase = async (target: Case): Promise<object> => {
  resetRpcEndpointCooldownsForTests();
  const values = new Map<string, unknown>([["bramble:relay-signatures", target.seed]]);
  const store = {
    get: async (key: string) => structuredClone(values.get(key)),
    remove: async (key: string) => void values.delete(key),
    set: async (key: string, value: Json) => void values.set(key, structuredClone(value)),
  };
  const log: Logged[] = [];
  const rows = await refreshRelaySignatures(
    {
      log: createRelaySignatureLog({ now: () => 0, store }),
      rpcProviderFor: () => stub(target, log),
    },
    {
      address: ADDRESS,
      rpcUrls: ["https://rpc.example"],
      scope: { accountId: ACCOUNT_ID, networkId: "SN_SEPOLIA" },
    },
    target.now,
  );
  return {
    address: ADDRESS,
    accountId: ACCOUNT_ID,
    block: "refresh",
    blockReply: target.block ?? null,
    callReplies: target.calls ?? {},
    log,
    name: target.name,
    now: target.now,
    rows,
    seed: target.seed,
    stored: values.get("bramble:relay-signatures"),
  };
};

const when = (epochMs: number): string =>
  [formatUtcDate(epochMs), formatUtcClock(epochMs)].filter((part) => part !== null).join(", ");

// The words `relay-rows.ts` picks, by the same tests it makes; each is checked in its HTML.
const texts = (relay: RelaySignature) => {
  const status =
    relay.status === "nonce-used"
      ? t("portfolio.relay.nonceUsed")
      : relay.status === "expired"
        ? t("portfolio.relay.expired")
        : relay.checkable
          ? t("portfolio.relay.notSeen")
          : t("portfolio.relay.notTracked");
  const note =
    relay.status === "nonce-used"
      ? t("portfolio.relay.nonceUsedNote")
      : relay.status === "expired"
        ? t("portfolio.relay.expiredNote")
        : !relay.checkable
          ? t("portfolio.relay.uncheckableNote")
          : relay.executeBefore === undefined
            ? t("portfolio.relay.pendingNote")
            : t("portfolio.relay.pendingUntilNote");
  const fee = relay.userFee
    ? `${formatTokenAmount(BigInt(relay.userFee.amount), relay.userFee.decimals)} ${relay.userFee.token}`
    : "";
  const words = {
    calls: String(relay.callCount),
    fee,
    note,
    signed: when(relay.signedAt),
    status,
    validUntil: relay.executeBefore === undefined ? "" : when(relay.executeBefore * 1000),
  };
  const html = relayRow(relay);
  for (const word of Object.values(words)) {
    if (word !== "" && !html.includes(escapeHtml(word))) {
      throw new Error(`relay row lacks ${word}`);
    }
  }
  return words;
};

const ROWS: readonly RelaySignature[] = [
  row(1, { signedAt: 1_733_000_000_000 }),
  row(2, { executeBefore: undefined, signedAt: 0 }),
  row(3, { checkable: false }),
  row(4, { status: "nonce-used", checkedAt: 9 }),
  row(5, { status: "expired", checkable: false }),
  row(6, { userFee: { amount: "1234567", decimals: 6, token: "USDC" }, callCount: 12 }),
  row(7, { userFee: { amount: "5", decimals: 18, token: "ETH" } }),
  row(8, { userFee: { amount: "120000000000000000000", decimals: 18, token: "STRK" } }),
  row(9, { executeBefore: 0 }),
  row(10, { executeBefore: 9_007_199_254_740 }),
];

/** The refresh and row blocks. */
export const renderRelayStatusParity = async (): Promise<readonly object[]> => {
  const out: object[] = [];
  for (const target of CASES) out.push(await refreshCase(target));
  for (const relay of ROWS) out.push({ block: "rows", record: relay, texts: texts(relay) });
  return out;
};
