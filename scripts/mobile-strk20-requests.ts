/**
 * How the extension answers a site's STRK20 requests (wallet-core audit A19), from the extension's
 * own code, for the mobile core's port. Every answer runs the whole path a page request takes: the
 * provider bridge (`toRuntimeMessage`; a `null` there is the content script's
 * `invalidRequestPayload()`), the real background message handler over the shared STRK20 harness
 * (`tests/support/strk20-background.ts`: a connected software account on Sepolia with the bundled
 * pool, an anonymizer, funds, and a stubbed SDK and node), and the content script's mapping of the
 * background's result to the wire (`toProviderPayload`, whose errors go through `errorForMessage`).
 *
 * An answer is `{ background, wire }`: the background's own result (null when the bridge refused
 * the params) and the error object the site gets. A request answered at once carries it at the top
 * level; a held one carries `queued` (the approval kind), for the close-only notice its `notice`
 * reason (`null` is the not-set-up line) and `line` (the card's text as the side panel renders it,
 * `approvalCard`), and `close` / `expiry`: the answer once the user closes it or it expires.
 * Three blocks:
 *
 * - `read`: one `wallet_strk20InvokeTransaction` params case per line, from an account this wallet
 *   has registered: `request`, `readStrk20ActionRequest`'s kind for `params.actions` (null when it
 *   refuses); `refusal`, `strk20BatchRefusal`'s key and `STRK20_BATCH_REFUSALS` text for a proved
 *   batch (null when none applies); then the answer (`close` for a notice only). A queued card
 *   still has to prove and settle: queued says only that nothing refused it before the user saw it.
 * - `register`: the spec register (`[{"type":"register"}]` on `wallet_strk20InvokeTransaction`)
 *   and the legacy `mc_strk20Register`, with the account unregistered, registered by this wallet,
 *   and registered by another wallet (the pool holds a viewing key this wallet would not register).
 * - `notice`: each notice reason, from a request that reaches it.
 *
 * `bun run mobile:parity` writes it; `bun run check` fails on drift. Every address and amount is
 * made up.
 */

import { escapeHtml } from "@bramble/core/html";
import { isRecord, type Json } from "@bramble/core/json";
import { defaultWalletPreferences } from "@bramble/settings/preferences";
import {
  canonicalShadowAccountScope,
  MAX_SHADOW_ACCOUNT_SCOPES,
} from "@bramble/vault/shadow-account-scopes";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import { STARKNET_NETWORKS } from "@bramble/wallet-model/networks";
import { type ProviderMethod, toRuntimeMessage } from "@bramble/wallet-protocol/bridge";
import {
  PRIVACY_OTHER_WALLET_ACTION,
  PRIVATE_REQUEST_FAILED_NOTICE,
  PRIVATE_SERVICES_UNAVAILABLE_NOTICE,
  SHADOW_ACCOUNT_RECORD_LIMIT_NOTICE,
} from "@bramble/wallet-protocol/privacy-blocker";
import { toProviderPayload } from "@bramble/wallet-protocol/results";
import { invalidRequestPayload } from "@bramble/wallet-protocol/rpc-errors";
import { readStrk20ActionRequest } from "@bramble/wallet-protocol/strk20";
import { STRK20_BATCH_REFUSALS, strk20BatchRefusal } from "@bramble/wallet-protocol/strk20-batch";
import {
  APPROVAL_TTL_MS,
  createApprovalQueue,
} from "../apps/extension/src/background/approvals/approvals";
import { clearStrk20PoolKeyCache } from "../apps/extension/src/background/privacy/strk20-registration-owner";
import { readPendingApprovals } from "../packages/presentation/wallet-ui/src/popup/responses/approvals-responses";
import type { WalletStatus } from "../packages/presentation/wallet-ui/src/popup/responses/responses";
import { approvalCard } from "../packages/presentation/wallet-ui/src/sidepanel/journeys/approvals/approval-cards";
import { account } from "../tests/support/background-wallet-stub";
import { flushHeld } from "../tests/support/held";
import {
  buildStrk20Handler,
  STRK20_CONTENT_SENDER,
  STRK20_EXTENSION_SENDER,
  STRK20_ORIGIN,
  STRK20_RECIPIENT,
  STRK20_TEST_ANONYMIZER,
  STRK20_TOKEN,
  type Strk20HarnessOptions,
} from "../tests/support/strk20-background";

/** Repository-relative path of the committed fixture the Rust tests read. */
export const STRK20_REQUESTS_PARITY_FIXTURE_PATH =
  "mobile/core/tests/fixtures/extension-strk20-requests.jsonl";

const INVOKE: ProviderMethod = "wallet_strk20InvokeTransaction";
const REQUEST_ID = "00000000-0000-4000-8000-000000000000";
const START = 1_700_000_000_000;

// Actions, in the wire's own spelling.
const deposit = (amount = "0x64") => ({ amount, token: STRK20_TOKEN, type: "deposit" });
const transfer = (amount = "0x64") => ({
  amount,
  recipient: STRK20_RECIPIENT,
  token: STRK20_TOKEN,
  type: "transfer",
});
const open = () => transfer("OPEN");
const withdraw = () => ({
  amount: "0x64",
  recipient: STRK20_RECIPIENT,
  token: STRK20_TOKEN,
  type: "withdraw",
});
const invoke = (calldata: readonly string[] = ["0x1"]) => ({
  calldata: [...calldata],
  contract: STRK20_RECIPIENT,
  type: "invoke",
});
const shadow = (fields: { entryPoint?: string; nonce?: string } = {}) => ({
  calls: [
    { calldata: [], contract_address: STRK20_RECIPIENT, entry_point: fields.entryPoint ?? "swap" },
  ],
  collect_policy: { type: "all" },
  dapp_name: "Market",
  nonce: fields.nonce ?? "0x1",
  type: "shadow_account_invoke",
});
const REGISTER = { type: "register" };
// The spec's `${openNoteIds[N]}` calldata placeholder.
const note = (index: number): string => `${"$"}{openNoteIds[${index}]}`;

const READ_CASES: readonly { readonly name: string; readonly params: Json }[] = [
  // One per refusal rule, in STRK20_BATCH_REFUSALS order.
  {
    name: "a 0x entry point on a shadow call",
    params: {
      actions: [
        shadow({ entryPoint: "0x15d40a3d6ca2ac30f4031e42be28da9b056fef9bb7357ac5e85627ee876e5ad" }),
      ],
    },
  },
  { name: "two invokes", params: { actions: [invoke(), invoke()] } },
  { name: "an invoke and a shadow invoke", params: { actions: [invoke(), shadow()] } },
  {
    name: "a deposit and an OPEN transfer beside a shadow invoke",
    params: { actions: [deposit(), open(), shadow()] },
  },
  { name: "an OPEN transfer after the invoke", params: { actions: [invoke(), open()] } },
  {
    name: "two OPEN transfers of one token into a shadow invoke",
    params: { actions: [open(), open(), shadow()] },
  },
  { name: "an OPEN transfer with no invoke", params: { actions: [open()] } },
  {
    name: "a shadow nonce of 2^64 - 1",
    params: { actions: [shadow({ nonce: "0xffffffffffffffff" })] },
  },
  // Valid batches: nothing refuses them before the user sees them.
  { name: "a deposit alone", params: { actions: [deposit()] } },
  { name: "a deposit and an invoke", params: { actions: [deposit(), invoke()] } },
  { name: "a transfer alone", params: { actions: [transfer()] } },
  { name: "a withdrawal alone", params: { actions: [withdraw()] } },
  {
    name: "a deposit beside a shadow invoke with no OPEN transfer",
    params: { actions: [deposit(), shadow()] },
  },
  { name: "a zero deposit", params: { actions: [deposit("0x0")] } },
  {
    name: "a deposit above u128",
    params: { actions: [deposit("0x100000000000000000000000000000000")] },
  },
  {
    name: "an open note index past the batch's OPEN transfers",
    params: { actions: [open(), invoke([note(5)])] },
  },
  {
    name: "a shadow nonce of 2^64 - 2",
    params: { actions: [shadow({ nonce: "0xfffffffffffffffe" })] },
  },
  // Contrast: an ordinary invoke batch and an ordinary shadow batch.
  { name: "an invoke alone", params: { actions: [invoke()] } },
  {
    name: "an OPEN transfer filled by an invoke",
    params: { actions: [open(), invoke([note(0), `${"$"}{poolAddress}`])] },
  },
  { name: "an OPEN transfer settled by a shadow invoke", params: { actions: [open(), shadow()] } },
  {
    name: "a plain invoke carrying an entry point",
    params: { actions: [{ ...invoke(), entry_point: "0x1" }] },
  },
  // Register.
  { name: "register alone", params: { actions: [REGISTER] } },
  { name: "register twice", params: { actions: [REGISTER, REGISTER] } },
  { name: "register beside a deposit", params: { actions: [REGISTER, deposit()] } },
  { name: "register with an extra key", params: { actions: [{ ...REGISTER, pool: "0x1" }] } },
  { name: "register with an api_version", params: { actions: [REGISTER], api_version: "0.10" } },
  // Schema.
  { name: "no actions key", params: {} },
  { name: "an empty action list", params: { actions: [] } },
  { name: "an unknown action type", params: { actions: [{ type: "swap" }] } },
  { name: "actions not a list", params: { actions: REGISTER } },
  { name: "an unknown params key", params: { actions: [invoke()], fee: "0x1" } },
  { name: "params not an object", params: [[invoke()]] },
];

const defaults = defaultWalletPreferences();
const mainnetConfig = defaults.strk20Networks?.SN_MAIN;
if (!mainnetConfig) throw new Error("missing bundled Mainnet STRK20 config");
// Sepolia with the pool and no anonymizer: a shadow request has nowhere to go.
const { shadowAccountAnonymizerAddress: _anonymizer, ...withoutAnonymizer } = mainnetConfig;
const noAnonymizer = {
  ...defaults,
  activeNetworkId: "SN_SEPOLIA" as const,
  strk20Networks: { ...defaults.strk20Networks, SN_SEPOLIA: withoutAnonymizer },
};
// Sepolia with no private services at all.
const noServices = { ...defaults, activeNetworkId: "SN_SEPOLIA" as const };
// The harness's account, held on a Ledger.
const ledgerAccount: AccountRef = {
  ...account,
  derivation: {
    accountIndex: 0,
    eip2645application: "LedgerW",
    kind: "ledger",
    path: "m/2645'/1195502025'/1470455285'/0'/0'/0",
  },
};
// A full shadow-account record table, none of it the request's scope.
const fullTable = () => ({
  value: Array.from({ length: MAX_SHADOW_ACCOUNT_SCOPES }, (_, index) => {
    const scope = canonicalShadowAccountScope({
      accountId: account.id,
      anonymizer: STRK20_TEST_ANONYMIZER,
      chainId: STARKNET_NETWORKS.SN_SEPOLIA.chainId,
      label: `Site ${index}`,
      nonces: ["0x1"],
      origin: STRK20_ORIGIN,
      poolAddress: mainnetConfig.poolAddress,
    });
    if (!scope) throw new Error("bad record scope");
    return scope;
  }),
});

// The harness wallet would register viewing public key 0x1; the pool's key decides the rest.
const UNREGISTERED: Strk20HarnessOptions = { poolPublicKey: "0x0", registered: false };
const OWN: Strk20HarnessOptions = { poolPublicKey: "0x1" };
const FOREIGN: Strk20HarnessOptions = { poolPublicKey: "0x2" };

const STATUS: WalletStatus = {
  accountCount: 1,
  accounts: [account],
  activeAccountId: account.id,
  hasVault: true,
  locked: false,
  network: "Starknet Sepolia",
  networkId: "SN_SEPOLIA",
  networks: [{ id: "SN_SEPOLIA", name: "Starknet Sepolia" }],
  ready: true,
};
const NOTICE_LINES = [
  PRIVACY_OTHER_WALLET_ACTION,
  SHADOW_ACCOUNT_RECORD_LIMIT_NOTICE,
  PRIVATE_REQUEST_FAILED_NOTICE,
  PRIVATE_SERVICES_UNAVAILABLE_NOTICE,
];

type Ending = "close" | "expiry" | "none";

/**
 * Sends one page request down the whole path. Answered at once: `{ wire }`. Held: the approval's
 * kind and notice, the notice's rendered line, and, per `ending`, the wire error once the user
 * closes it or it expires.
 */
const run = async (
  method: ProviderMethod,
  params: Json | undefined,
  options: Strk20HarnessOptions,
  ending: Ending,
): Promise<Record<string, unknown>> => {
  const message = toRuntimeMessage(
    { id: REQUEST_ID, method, ...(params === undefined ? {} : { params }) },
    STRK20_ORIGIN,
  );
  if (!message) return { background: null, wire: invalidRequestPayload() };
  clearStrk20PoolKeyCache();
  const clock = { now: START };
  const handler = buildStrk20Handler({
    ...options,
    approvals: createApprovalQueue({ now: () => clock.now }),
  });
  let answer: { readonly result: unknown } | null = null;
  const held = handler(message, STRK20_CONTENT_SENDER).then((result) => {
    answer = { result };
    return result;
  });
  const answered = (background: unknown) => ({
    background,
    wire: toProviderPayload(background, method).error ?? null,
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await flushHeld();
    const listed = await handler({ type: "wallet.pendingApprovals" }, STRK20_EXTENSION_SENDER);
    const pending = readPendingApprovals(listed);
    if (pending === null) throw new Error("unreadable approval queue");
    const approval = pending[0];
    if (approval) {
      if (pending.length !== 1) throw new Error("more than one approval queued");
      const line =
        approval.kind === "strk20-unavailable"
          ? NOTICE_LINES.find((text) => approvalCard(approval, STATUS).includes(escapeHtml(text)))
          : undefined;
      if (approval.kind === "strk20-unavailable" && line === undefined) {
        throw new Error("notice line not found");
      }
      const shown = {
        queued: approval.kind,
        notice: approval.kind === "strk20-unavailable" ? (approval.notice ?? null) : undefined,
        line,
      };
      if (ending === "none") return shown;
      if (answer !== null) throw new Error("answered while held");
      if (ending === "close") {
        await handler({ id: approval.id, type: "wallet.denyOrigin" }, STRK20_EXTENSION_SENDER);
      } else {
        clock.now += APPROVAL_TTL_MS + 1;
        await handler({ type: "wallet.pendingApprovals" }, STRK20_EXTENSION_SENDER);
      }
      return { ...shown, [ending]: answered(await held) };
    }
    if (answer !== null) return answered((answer as { readonly result: unknown }).result);
  }
  throw new Error("request neither answered nor held");
};

/** Held requests: the queued approval, then its answer on Close and on expiry. */
const heldBoth = async (
  method: ProviderMethod,
  params: Json | undefined,
  options: Strk20HarnessOptions,
): Promise<Record<string, unknown>> => {
  const closed = await run(method, params, options, "close");
  if (!("queued" in closed)) return closed;
  const expired = await run(method, params, options, "expiry");
  return { ...closed, expiry: expired["expiry"] };
};

const readLine = async (entry: (typeof READ_CASES)[number]) => {
  const actions = isRecord(entry.params) ? entry.params["actions"] : undefined;
  const request = readStrk20ActionRequest(actions);
  const key = request?.kind === "actions" ? strk20BatchRefusal(request.actions) : null;
  const shown = await run(INVOKE, entry.params, OWN, "none");
  const notice = shown["queued"] === "strk20-unavailable";
  return {
    block: "read",
    name: entry.name,
    params: entry.params,
    request: request?.kind ?? null,
    refusal: key === null ? null : { key, text: STRK20_BATCH_REFUSALS[key] },
    ...shown,
    ...(notice ? { close: (await run(INVOKE, entry.params, OWN, "close"))["close"] } : {}),
  };
};

const REGISTER_STATES = [
  { options: UNREGISTERED, state: "unregistered" },
  { options: OWN, state: "registered by this wallet" },
  { options: FOREIGN, state: "registered by another wallet" },
] as const;
const REGISTER_METHODS: readonly { readonly method: ProviderMethod; readonly params?: Json }[] = [
  { method: INVOKE, params: { actions: [REGISTER] } },
  { method: "mc_strk20Register" },
];

const NOTICE_CASES: readonly {
  readonly name: string;
  readonly method: ProviderMethod;
  readonly params?: Json;
  readonly options: Strk20HarnessOptions;
}[] = [
  {
    name: "a shadow invoke on a network with no anonymizer",
    method: INVOKE,
    options: { preferences: noAnonymizer },
    params: { actions: [open(), shadow()] },
  },
  {
    name: "the spec register on a network with no private services",
    method: INVOKE,
    options: { preferences: noServices, ...UNREGISTERED },
    params: { actions: [REGISTER] },
  },
  {
    name: "the spec register from a Ledger account",
    method: INVOKE,
    options: { accounts: [ledgerAccount], ...UNREGISTERED },
    params: { actions: [REGISTER] },
  },
  {
    name: "an invoke batch on an account another wallet registered",
    method: INVOKE,
    options: FOREIGN,
    params: { actions: [deposit(), invoke()] },
  },
  {
    name: "a shadow invoke past the record table",
    method: INVOKE,
    options: { shadowAccountScopes: fullTable() },
    params: { actions: [open(), shadow()] },
  },
];

const computeRows = async (): Promise<readonly Record<string, unknown>[]> => {
  const out: Record<string, unknown>[] = [];
  for (const entry of READ_CASES) out.push(await readLine(entry));
  for (const { method, params } of REGISTER_METHODS) {
    for (const { options, state } of REGISTER_STATES) {
      out.push({ block: "register", method, state, ...(await heldBoth(method, params, options)) });
    }
  }
  for (const { method, name, options, params } of NOTICE_CASES) {
    out.push({
      block: "notice",
      method,
      name,
      params,
      ...(await heldBoth(method, params, options)),
    });
  }
  return out;
};

/** The fixture's exact bytes: one JSON line per case. */
export const renderStrk20RequestsParity = async (): Promise<string> =>
  (await computeRows()).map((line) => `${JSON.stringify(line)}\n`).join("");
