/**
 * Messages signed for relay (wallet-core audit A18), from the extension's own code, for the mobile
 * core's port (`dapp::outside_execution_terms`, `activity::relay_signatures`,
 * `activity::relay_status`). One JSON object per line, by `block`:
 *
 * - `terms`: `outsideExecutionTerms(typedData)`, or null. The typed data is starknet.js's
 *   `outsideExecution.getTypedData` (v1 and v2) or hand-changed from it.
 * - `record`: steps over one log (`createRelaySignatureLog` over a memory store, the clock
 *   injected). `record` is `recordRelaySignature` with the account's family, `update` is
 *   `updateStatuses`, `list` is `list`, `seed` writes the stored array as given. A `record` step
 *   without `typedData` signed the `terms` block's "v2" document. `stored` is the whole stored
 *   array after the step (left out where it would only repeat), `listed` what the step returned.
 * - `refresh`, `rows`: see `mobile-parity-relay-status.ts`.
 *
 * Every address, hash and site is made up; no key signs anything here. `bun run mobile:parity`
 * writes it; `bun run check` fails on drift.
 */

import type { Json } from "@bramble/core/json";
import { outsideExecutionTerms } from "@bramble/transactions/outside-execution-terms";
import { createRelaySignatureLog } from "@bramble/transactions/relay-signatures";
import { type Call, OutsideExecutionVersion, outsideExecution } from "starknet";
import { recordRelaySignature } from "../apps/extension/src/background/transactions/relay-record";
import { renderRelayStatusParity } from "./mobile-parity-relay-status";

/** Repository-relative path of the committed fixture the Rust tests read. */
export const RELAY_SIGNATURES_PARITY_FIXTURE_PATH =
  "mobile/core/tests/fixtures/extension-relay-signatures.jsonl";

const ADDRESS = "0x49d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7";
const SEPOLIA_ID = `SN_SEPOLIA:${ADDRESS}`;
const TRANSFER: Call = {
  calldata: ["0x5", "0x2a", "0x0"],
  contractAddress: "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d",
  entrypoint: "transfer",
};
const ANY_CALLER = "0x414e595f43414c4c4552";
const DEADLINE = "0x6553f100"; // 1_700_000_000 seconds

type Document = Record<string, unknown> & { message: Record<string, unknown> };

/** starknet.js's outside execution for `calls` on Sepolia: v2 unless `v1`. */
export const outside = (
  nonce: string,
  {
    before = DEADLINE,
    calls = [TRANSFER],
    v1 = false,
  }: { before?: string; calls?: readonly Call[]; v1?: boolean } = {},
): Document =>
  outsideExecution.getTypedData(
    "SN_SEPOLIA",
    { caller: ANY_CALLER, execute_after: "0x1", execute_before: before },
    nonce,
    [...calls],
    v1 ? OutsideExecutionVersion.V1 : OutsideExecutionVersion.V2,
  ) as unknown as Document;

/** `outside`, its message's fields overridden (or removed where `undefined`). */
const edited = (document: Document, message: Record<string, unknown>): Document => {
  const next = { ...document.message, ...message };
  for (const [key, value] of Object.entries(message)) if (value === undefined) delete next[key];
  return { ...document, message: next };
};

const v1 = outside("0x7", { v1: true });
const v2 = outside("0x7");

const TERMS: readonly (readonly [string, unknown])[] = [
  ["v1", v1],
  ["v2", v2],
  ["v2, two calls", outside("0x8", { calls: [TRANSFER, TRANSFER] })],
  ["v2, no calls", outside("0x9", { calls: [] })],
  ["another domain", { ...v2, domain: { ...(v2["domain"] as object), name: "Other" } }],
  ["no domain name", { ...v2, domain: { version: "2", chainId: "SN_SEPOLIA", revision: "2" } }],
  ["not an outside execution", { ...v2, primaryType: "Mail" }],
  ["not an object", "OutsideExecution"],
  ["both call lists", edited(v2, { calls: [] })],
  ["calls not a list", edited(v2, { Calls: {} })],
  ["a call without calldata", edited(v2, { Calls: [{ To: "0x1", Selector: "transfer" }] })],
  ["no nonce", edited(v2, { Nonce: undefined })],
  ["no caller", edited(v2, { Caller: undefined })],
  ["no deadline", edited(v2, { "Execute Before": undefined })],
  ["v1 without its own nonce", edited(v1, { nonce: undefined, Nonce: "0x7" })],
  ["v2 deadline past 2^53", edited(v2, { "Execute Before": "0x20000000000000" })],
  ["v2 deadline at 2^53 - 1", edited(v2, { "Execute Before": "0x1fffffffffffff" })],
  ["v1 deadline past 2^53", outside("0x7", { before: "0x20000000000000", v1: true })],
  ["v2 decimal nonce", edited(v2, { Nonce: "42" })],
  ["v2 number nonce", edited(v2, { Nonce: 42 })],
  ["v2 shortstring nonce", edited(v2, { Nonce: "abc" })],
  ["v1 shortstring nonce", edited(v1, { nonce: "abc" })],
  ["v2 padded nonce", edited(v2, { Nonce: "0x0007" })],
  ["v2 nonce not a felt", edited(v2, { Nonce: { a: 1 } })],
  ["v2 decimal deadline", edited(v2, { "Execute Before": "1700000000" })],
  ["v2 caller a shortstring", edited(v2, { Caller: "ANY_CALLER" })],
  ["v2 nonce a boolean", edited(v2, { Nonce: true })],
];

type Family = "argent" | "argent-multisig" | "braavos" | "openzeppelin";
type Fee = { readonly amount: string; readonly decimals: number; readonly token: string };

type Step =
  | {
      readonly op: "record";
      readonly now: number;
      readonly family?: Family;
      readonly accountId?: string;
      readonly networkId?: string;
      readonly messageHash: string;
      readonly origin?: string;
      readonly typedData?: unknown;
      readonly userFee?: Fee;
      readonly quiet?: boolean;
    }
  | {
      readonly op: "update";
      readonly accountId?: string;
      readonly networkId?: string;
      readonly reads: readonly (readonly [string, string])[];
      readonly checkedAt: number;
    }
  | { readonly op: "list"; readonly accountId?: string; readonly networkId?: string }
  | { readonly op: "seed"; readonly value: Json };

const ACCOUNT = (n: number): string => `SN_SEPOLIA:0x${n.toString(16)}`;
const SITE = "https://app.example";
const VALID_ROW = {
  accountId: SEPOLIA_ID,
  callCount: 1,
  checkable: true,
  executeBefore: 1_700_000_000,
  messageHash: "0x111",
  networkId: "SN_SEPOLIA",
  nonce: "0x7",
  origin: SITE,
  revision: "2",
  signedAt: 5,
  status: "signed",
};

const RECORD: readonly (readonly [string, readonly Step[]])[] = [
  [
    "each family, one tick",
    [
      { op: "record", now: 10, family: "argent", accountId: ACCOUNT(1), messageHash: "0xa1" },
      { op: "record", now: 10, family: "openzeppelin", accountId: ACCOUNT(2), messageHash: "0xa2" },
      { op: "record", now: 10, family: "braavos", accountId: ACCOUNT(3), messageHash: "0xa3" },
      {
        op: "record",
        now: 10,
        family: "argent-multisig",
        accountId: ACCOUNT(4),
        messageHash: "0xa4",
      },
      { op: "list", accountId: ACCOUNT(2) },
    ],
  ],
  [
    "v1, a deadline past 2^53, a long origin and a fee",
    [
      {
        op: "record",
        now: 20,
        messageHash: "0xb1",
        origin: `https://${"a".repeat(90)}.example.com`,
        typedData: outside("0x7", { before: "0x20000000000000", v1: true }),
      },
      {
        op: "record",
        now: 21,
        messageHash: "0xb2",
        origin: "Bramble",
        userFee: { amount: "123456", decimals: 6, token: "USDC" },
      },
    ],
  ],
  [
    "statuses move only forward, and a re-sign keeps them",
    [
      { op: "record", now: 100, messageHash: "0xc1" },
      { op: "record", now: 101, messageHash: "0xc2", accountId: ACCOUNT(9) },
      { op: "update", reads: [["0xc1", "signed"]], checkedAt: 150 },
      { op: "update", reads: [["0x0c1", "expired"]], checkedAt: 160 },
      { op: "update", reads: [["0xc1", "signed"]], checkedAt: 170 },
      { op: "record", now: 180, messageHash: "0x00c1", origin: "https://other.example" },
      {
        op: "update",
        reads: [
          ["0xc1", "nonce-used"],
          ["0xc2", "nonce-used"],
        ],
        checkedAt: 190,
      },
      {
        op: "update",
        reads: [
          ["0xc1", "expired"],
          ["0xdead", "nonce-used"],
        ],
        checkedAt: 200,
      },
      { op: "record", now: 210, messageHash: "0xc1", typedData: outside("0x8") },
      { op: "list" },
      { op: "list", accountId: ACCOUNT(9) },
      { op: "list", networkId: "SN_MAIN", accountId: `SN_MAIN:${ADDRESS}` },
    ],
  ],
  [
    "the same hash on another account or network is another row",
    [
      { op: "record", now: 1, messageHash: "0xd1" },
      { op: "record", now: 2, messageHash: "0xd1", accountId: ACCOUNT(5) },
      {
        op: "record",
        now: 3,
        messageHash: "0xd1",
        accountId: `SN_MAIN:${ADDRESS}`,
        networkId: "SN_MAIN",
      },
      { op: "update", reads: [["0xd1", "nonce-used"]], checkedAt: 4 },
    ],
  ],
  [
    "input the log drops",
    [
      { op: "record", now: 1, messageHash: "0xe0" },
      { op: "record", now: 2, messageHash: "0xe1", typedData: { ...v2, primaryType: "Mail" } },
      { op: "record", now: 3, messageHash: "0xe2", networkId: "SN_MAIN" },
      { op: "record", now: 4, messageHash: "0xE3" },
      { op: "record", now: 5, messageHash: "0xe4", origin: "" },
      {
        op: "record",
        now: 6,
        messageHash: "0xe5",
        userFee: { amount: "0", decimals: 6, token: "USDC" },
      },
      {
        op: "record",
        now: 7,
        messageHash: "0xe6",
        userFee: { amount: "1", decimals: 37, token: "USDC" },
      },
      {
        op: "record",
        now: 8,
        messageHash: "0xe7",
        userFee: { amount: "1", decimals: 6, token: "US DC" },
      },
      {
        op: "record",
        now: 9,
        messageHash: "0xe8",
        userFee: { amount: "01", decimals: 6, token: "USDC" },
      },
      { op: "record", now: 10, messageHash: "0xe9", accountId: "SN_SEPOLIA:0x0A" },
      {
        op: "record",
        now: 11,
        messageHash: "0xea",
        typedData: edited(v2, { Nonce: `0x${"f".repeat(64)}` }),
      },
      { op: "record", now: 13, messageHash: "0xec", typedData: outside("0x7", { calls: [] }) },
      { op: "record", now: 8_640_000_000_000_001, messageHash: "0xed" },
    ],
  ],
  [
    "a stored array the log reads",
    [
      {
        op: "seed",
        value: [
          VALID_ROW,
          { ...VALID_ROW, messageHash: "0x112", origin: "" },
          { ...VALID_ROW, messageHash: "0x113", extra: 1 },
          { ...VALID_ROW, messageHash: "0x114", status: "relayed" },
          { ...VALID_ROW, messageHash: "0x115", revision: 2 },
          { ...VALID_ROW, messageHash: "0x116", checkedAt: 9, signedAt: 7 },
          { ...VALID_ROW, messageHash: "0x117", executeBefore: -1 },
          { ...VALID_ROW, messageHash: "0x118", callCount: 1.5 },
          { ...VALID_ROW, messageHash: "0x11f", callCount: 1001 },
          { ...VALID_ROW, messageHash: "0x110", callCount: 1000 },
          { ...VALID_ROW, messageHash: "0x119", nonce: "0X7" },
          {
            ...VALID_ROW,
            messageHash: "0x11a",
            userFee: { amount: "5", decimals: 18, token: "ETH" },
          },
          { ...VALID_ROW, messageHash: "0x11b", userFee: { amount: "5", decimals: 18 } },
          { ...VALID_ROW, messageHash: "0x11c", accountId: `SN_MAIN:${ADDRESS}` },
          { ...VALID_ROW, messageHash: "0x11d", checkable: "yes" },
          { ...VALID_ROW, messageHash: "0x11e", signedAt: 8_640_000_000_000_001 },
          "0x111",
          null,
        ],
      },
      { op: "list" },
      { op: "record", now: 6, messageHash: "0x120" },
      { op: "seed", value: { rows: [VALID_ROW] } },
      { op: "list" },
      { op: "record", now: 7, messageHash: "0x121" },
    ],
  ],
  [
    "the newest 100 stay",
    [
      ...Array.from(
        { length: 102 },
        (_, n): Step => ({
          op: "record",
          now: 1000 + (n === 101 ? 0 : n),
          messageHash: `0x${(0x1000 + n).toString(16)}`,
          quiet: n < 102,
        }),
      ),
      { op: "record", now: 999, messageHash: "0x999" },
    ],
  ],
];

const memoryStore = () => {
  const values = new Map<string, unknown>();
  return {
    get: async (key: string) => structuredClone(values.get(key)),
    remove: async (key: string) => void values.delete(key),
    set: async (key: string, value: Json) => void values.set(key, structuredClone(value)),
    stored: (): unknown => values.get("bramble:relay-signatures") ?? null,
  };
};

const scopeOf = (step: { readonly accountId?: string; readonly networkId?: string }) => ({
  accountId: step.accountId ?? SEPOLIA_ID,
  networkId: (step.networkId ?? (step.accountId?.split(":")[0] || "SN_SEPOLIA")) as "SN_SEPOLIA",
});

/** Each record case's steps, every one with what it left. */
const recordCase = async (name: string, steps: readonly Step[]): Promise<object> => {
  const store = memoryStore();
  let clock = 0;
  const log = createRelaySignatureLog({ now: () => clock, store });
  const out: object[] = [];
  for (const step of steps) {
    if (step.op === "seed") {
      await store.set("bramble:relay-signatures", step.value);
      out.push({ op: "seed", value: step.value });
      continue;
    }
    if (step.op === "list") {
      const scope = scopeOf(step);
      out.push({ ...step, ...scope, listed: await log.list(scope) });
      continue;
    }
    if (step.op === "update") {
      const scope = scopeOf(step);
      const listed = await log.updateStatuses(
        scope,
        new Map(step.reads as readonly [string, "signed"][]),
        step.checkedAt,
      );
      out.push({ ...step, ...scope, listed, stored: store.stored() });
      continue;
    }
    clock = step.now;
    const { accountId, networkId } = scopeOf(step);
    const input = {
      accountId,
      family: step.family ?? "argent",
      messageHash: step.messageHash,
      networkId: step.networkId ?? networkId,
      origin: step.origin ?? SITE,
      typedData: step.typedData ?? v2,
      ...(step.userFee ? { userFee: step.userFee } : {}),
    };
    await recordRelaySignature(log, {
      account: {
        accountContractType: input.family,
        id: input.accountId,
        networkId: input.networkId as "SN_SEPOLIA",
      },
      messageHash: input.messageHash,
      origin: input.origin,
      typedData: input.typedData,
      ...(step.userFee ? { userFee: step.userFee } : {}),
    });
    const { typedData, ...shown } = input;
    out.push({
      op: "record",
      now: step.now,
      ...shown,
      ...(step.typedData === undefined ? {} : { typedData }),
      ...(step.quiet ? {} : { stored: store.stored() }),
    });
  }
  return { block: "record", name, steps: out };
};

const computeRows = async (): Promise<readonly object[]> => {
  const rows: object[] = TERMS.map(([name, typedData]) => ({
    block: "terms",
    name,
    terms: outsideExecutionTerms(typedData),
    typedData,
  }));
  for (const [name, steps] of RECORD) rows.push(await recordCase(name, steps));
  return rows;
};

/** The fixture text, one JSON object per line. */
export const renderRelaySignaturesParity = async (): Promise<string> =>
  [...(await computeRows()), ...(await renderRelayStatusParity())]
    .map((row) => `${JSON.stringify(row)}\n`)
    .join("");
