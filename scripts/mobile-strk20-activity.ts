/**
 * Records the STRK20 activity rows the extension's background stores, and its
 * pending-registration answers, for wallet-core #262 (bramble#1131). Every row
 * goes through the real message handler: prepare, `wallet.strk20Execute`, then
 * the row `recordSubmittedActivity` wrote. Pending answers call the extension's
 * `hasPendingRegistration` on rows its own activity log holds. No network.
 */
import { approveCalls, RELAY_PAYS_POOL_FEE } from "@bramble/privacy/official-sdk-values";
import type { Strk20Service, Strk20SubmissionPlan } from "@bramble/privacy/service";
import { defaultWalletPreferences, type WalletPreferences } from "@bramble/settings/preferences";
import { type ActivityStatus, memoryActivityLog } from "@bramble/transactions/activity";
import type { ShadowAccountScopeRef } from "@bramble/vault/shadow-account-scopes";
import { canonicalFelt, STARKNET_NETWORKS } from "@bramble/wallet-model/networks";
import { OutsideExecutionVersion, outsideExecution } from "starknet";
import {
  hasPendingRegistration,
  STRK20_REGISTRATION_SUMMARY,
  strk20FirstShieldSummary,
} from "../apps/extension/src/background/privacy/strk20-activity";
import { createMessageHandler } from "../apps/extension/src/background/routing/messages";
import { unavailablePreferencesStore } from "../apps/extension/src/background/runtime/runtime-state";
import { createUnlockSession } from "../apps/extension/src/background/runtime/session";
import {
  account,
  createWallet,
  testExtension,
  vaultPassphrase,
} from "../tests/support/background-wallet-stub";
import {
  flushHeld,
  latestApprovalId,
  reviewedApprovalFee,
  waitForPendingApprovals,
} from "../tests/support/held";
import { makeRuntimeRpc } from "../tests/support/runtime-rpc-stub";
import {
  awaitStrk20Job,
  buildStrk20Handler,
  executeStrk20Preparation,
  makeStrk20Service,
  prepareStrk20Deposit,
  STRK20_CONTENT_SENDER,
  STRK20_EXTENSION_SENDER,
  STRK20_ORIGIN,
  STRK20_RECIPIENT,
  STRK20_TEST_ANONYMIZER,
  STRK20_TOKEN,
} from "../tests/support/strk20-background";
import { makeStrk20WalletService } from "../tests/support/strk20-wallet-service";

/** The transcript replayed by wallet-core's STRK20 activity port. */
export const STRK20_ACTIVITY_PATH = "mobile/core/tests/fixtures/extension-strk20-activity.jsonl";

const SUBMITTED_AT = 1_700_000_000_000;
const POOL = "0x123";
const AMOUNT = "1.5";
const AMOUNT_RAW = "0x14d1120d7b160000";
const RELAY = { url: "https://gateway.test/api/sponsored-shield/sepolia" };
// Unpadded and upper case: pins how the recipient is compared and recorded.
const RECIPIENT_SPELLED = `0x${STRK20_RECIPIENT.slice(3).toUpperCase()}`;
const ACCOUNT_SPELLED = `0x${account.address.slice(2).toUpperCase()}`;

const preferences = (): WalletPreferences => ({
  ...defaultWalletPreferences(),
  activeNetworkId: "SN_SEPOLIA",
  strk20Networks: {
    SN_SEPOLIA: {
      discoveryUrl: "https://discovery.example/strk20",
      poolAddress: POOL,
      proverUrl: "https://prover.example/strk20",
    },
  },
});

const token = preferences().tokens.find(
  (candidate) => candidate.networkId === "SN_SEPOLIA" && candidate.address === STRK20_TOKEN,
);
if (!token) throw new Error("Sepolia token fixture missing");

const RELAY_PLAN: Strk20SubmissionPlan = {
  feeAction: { amount: "0x2a", recipient: STRK20_RECIPIENT, token: STRK20_TOKEN, type: "withdraw" },
  mode: "private-relay",
};
const ACCOUNT_PLAN: Strk20SubmissionPlan = { mode: "account", poolFeeFri: "0x1" };

// The sponsor's yes to exactly the deposit approval of AMOUNT_RAW.
const sponsoredQuote = {
  fee: { estimated_fee_in_strk: "0x10", suggested_max_fee_in_strk: "0x20" },
  parameters: { fee_mode: { mode: "sponsored" }, version: "0x1" },
  type: "invoke_and_apply_action",
  typed_data: outsideExecution.getTypedData(
    STARKNET_NETWORKS.SN_SEPOLIA.chainId,
    { caller: "0x99", execute_after: "0x1", execute_before: "0x2710" },
    "0x5",
    [
      ...approveCalls(
        [{ amount: AMOUNT_RAW, token: STRK20_TOKEN, type: "deposit" }],
        POOL,
        RELAY_PAYS_POOL_FEE,
      ),
    ],
    OutsideExecutionVersion.V2,
  ),
};
const sponsorAnswers = async (): Promise<Response> =>
  Response.json({ id: "bramble-strk20", jsonrpc: "2.0", result: sponsoredQuote });

type WalletCase = {
  readonly name: string;
  readonly kind: "deposit" | "register" | "transfer" | "withdraw";
  readonly recipient?: string;
  /** Whether the account is registered before the operation. */
  readonly registered: boolean;
  /** The relay sponsor answers yes (a deposit) — else it is switched off. */
  readonly sponsor?: true;
  /** The route the pool quote offers a private spend. */
  readonly quote?: "account" | "private-relay";
};

const MESSAGE = {
  deposit: "wallet.strk20PrepareDeposit",
  register: "wallet.strk20PrepareRegistration",
  transfer: "wallet.strk20PrepareTransfer",
  withdraw: "wallet.strk20PrepareWithdraw",
} as const;

type Review = { readonly strk20Preparation?: { readonly id: string; readonly route: string } };

const runWalletCase = async (spec: WalletCase): Promise<Record<string, unknown>> => {
  const activity = memoryActivityLog(() => SUBMITTED_AT);
  const registered = { value: spec.registered };
  const base = makeStrk20WalletService({
    registered,
    registrations: { value: 0 },
    submissions: [],
  });
  const strk20: Strk20Service = {
    ...base,
    // 10 of the token, private, so every spend of AMOUNT is affordable.
    async privateBalances({ tokens }) {
      return tokens.map((entry) => ({ balance: "0x8ac7230489e80000", token: entry }));
    },
    async quoteActions(input) {
      if (spec.kind === "transfer" || spec.kind === "withdraw") {
        return spec.quote === "account" ? ACCOUNT_PLAN : RELAY_PLAN;
      }
      return base.quoteActions(input);
    },
    async submitActions(input) {
      await base.submitActions(input);
      return { transactionHash: "0x444" };
    },
    async submitSponsoredShield() {
      return { transactionHash: "0x333" };
    },
  };
  const handler = buildStrk20Handler({
    activity,
    preferences: preferences(),
    publicBalance: "2000000000000000000",
    ...(spec.sponsor
      ? {
          sponsoredShield: {
            http: sponsorAnswers,
            networks: { SN_SEPOLIA: RELAY },
            nowSeconds: () => 100,
          },
        }
      : {}),
    strk20,
  });
  const message =
    spec.kind === "register"
      ? { type: MESSAGE.register }
      : { amount: AMOUNT, recipient: spec.recipient, tokenId: token.id, type: MESSAGE[spec.kind] };
  const review = (await prepareStrk20Deposit(handler, message)) as Review & {
    readonly error?: string;
  };
  const prepared = review.strk20Preparation;
  const result = prepared ? await executeStrk20Preparation(handler, prepared.id) : review;
  return {
    case: "row",
    name: spec.name,
    inputs: {
      account: account.address,
      activates: spec.kind === "deposit" && !spec.registered,
      amount: spec.kind === "register" ? null : AMOUNT,
      kind: spec.kind,
      quote: spec.quote ?? null,
      recipient: spec.recipient ?? null,
      sponsorship: spec.sponsor === true,
      token: { address: token.address, symbol: token.symbol },
    },
    route: prepared?.route ?? null,
    result,
    rows: await activity.list(),
  };
};

const WALLET_CASES: readonly WalletCase[] = [
  { kind: "register", name: "register", registered: false },
  {
    kind: "deposit",
    name: "first shield, self-paid",
    recipient: account.address,
    registered: false,
  },
  {
    kind: "deposit",
    name: "first shield, sponsored",
    recipient: account.address,
    registered: false,
    sponsor: true,
  },
  {
    kind: "deposit",
    name: "shield to self, self-paid",
    recipient: account.address,
    registered: true,
  },
  {
    kind: "deposit",
    name: "shield to self, sponsored",
    recipient: account.address,
    registered: true,
    sponsor: true,
  },
  {
    kind: "deposit",
    name: "shield to another, self-paid",
    recipient: STRK20_RECIPIENT,
    registered: true,
  },
  {
    kind: "deposit",
    name: "shield to another, sponsor offered",
    recipient: STRK20_RECIPIENT,
    registered: true,
    sponsor: true,
  },
  {
    kind: "deposit",
    name: "shield to self, own address spelled unpadded upper case",
    recipient: ACCOUNT_SPELLED,
    registered: true,
  },
  {
    kind: "deposit",
    name: "shield to another, spelled unpadded upper case",
    recipient: RECIPIENT_SPELLED,
    registered: true,
  },
  {
    kind: "transfer",
    name: "private send, relayed",
    quote: "private-relay",
    recipient: STRK20_RECIPIENT,
    registered: true,
  },
  {
    kind: "transfer",
    name: "private send, account route quoted",
    quote: "account",
    recipient: STRK20_RECIPIENT,
    registered: true,
  },
  {
    kind: "transfer",
    name: "private send, spelled unpadded upper case",
    quote: "private-relay",
    recipient: RECIPIENT_SPELLED,
    registered: true,
  },
  {
    kind: "withdraw",
    name: "unshield to self, relayed",
    quote: "private-relay",
    recipient: account.address,
    registered: true,
  },
  {
    kind: "withdraw",
    name: "unshield to self, account route quoted",
    quote: "account",
    recipient: account.address,
    registered: true,
  },
  {
    kind: "withdraw",
    name: "unshield to another, relayed",
    quote: "private-relay",
    recipient: STRK20_RECIPIENT,
    registered: true,
  },
  {
    kind: "withdraw",
    name: "unshield to another, account route quoted",
    quote: "account",
    recipient: STRK20_RECIPIENT,
    registered: true,
  },
  {
    kind: "withdraw",
    name: "unshield to another, spelled unpadded upper case",
    quote: "private-relay",
    recipient: RECIPIENT_SPELLED,
    registered: true,
  },
];

// The shadow-account sweep, through its own handler: it needs a recorded scope
// and the bundled pool config with the test anonymizer.
const runShadowSweep = async (): Promise<Record<string, unknown>> => {
  const defaults = defaultWalletPreferences();
  const mainnet = defaults.strk20Networks?.SN_MAIN;
  if (!mainnet) throw new Error("missing bundled Mainnet STRK20 config");
  const prefs = {
    ...defaults,
    activeNetworkId: "SN_SEPOLIA" as const,
    strk20Networks: {
      ...defaults.strk20Networks,
      SN_SEPOLIA: { ...mainnet, shadowAccountAnonymizerAddress: STRK20_TEST_ANONYMIZER },
    },
  };
  const scope: ShadowAccountScopeRef = {
    accountId: account.id,
    anonymizer: canonicalFelt(STRK20_TEST_ANONYMIZER) ?? "",
    chainId: STARKNET_NETWORKS.SN_SEPOLIA.chainId,
    label: "Market",
    nonces: ["0x1"],
    origin: STRK20_ORIGIN,
    poolAddress: canonicalFelt(mainnet.poolAddress) ?? "",
  };
  const activity = memoryActivityLog(() => SUBMITTED_AT);
  const session = createUnlockSession();
  session.unlock(vaultPassphrase);
  const handler = createMessageHandler(
    {
      ...createWallet({ shadowAccountScopes: { value: [scope] } }),
      async deriveStrk20ViewingKey() {
        return "0x55";
      },
    },
    testExtension,
    {
      activity,
      preferencesStore: { ...unavailablePreferencesStore, read: async () => prefs },
      runtimeRpc: makeRuntimeRpc({
        async getTokenBalances({ tokens }) {
          return tokens.map((entry) => ({ ...entry, balance: "5", formatted: "" }));
        },
        strk20: makeStrk20Service(),
      }),
      session,
    },
  );
  const message = {
    label: "Market",
    nonce: "0x1",
    origin: STRK20_ORIGIN,
    type: "wallet.strk20PrepareShadowSweep",
  };
  const review = (await awaitStrk20Job(
    (next, to) => handler(next, to),
    await handler(message, STRK20_EXTENSION_SENDER),
  )) as Review;
  const prepared = review.strk20Preparation;
  const result = prepared ? await executeStrk20Preparation(handler, prepared.id) : review;
  return {
    case: "row",
    name: "shadow sweep",
    inputs: {
      account: account.address,
      kind: "shadow-sweep",
      label: "Market",
      nonce: "0x1",
      origin: STRK20_ORIGIN,
    },
    route: prepared?.route ?? null,
    result,
    rows: await activity.list(),
  };
};

// A dapp's `wallet.strk20Register`: disclosure consent, then the exact-call fee
// approval (`strk20-approval-staging.ts`) whose invoke records the row.
const runDappRegistration = async (): Promise<Record<string, unknown>> => {
  const activity = memoryActivityLog(() => SUBMITTED_AT);
  const handler = buildStrk20Handler({ activity, registered: false });
  const held = handler(
    { origin: STRK20_ORIGIN, type: "wallet.strk20Register" },
    STRK20_CONTENT_SENDER,
  );
  await flushHeld();
  await waitForPendingApprovals(handler, STRK20_EXTENSION_SENDER);
  const consent = await latestApprovalId(handler, STRK20_EXTENSION_SENDER);
  await handler({ id: consent, type: "wallet.approveOrigin" }, STRK20_EXTENSION_SENDER);
  const next = await waitForPendingApprovals<{ readonly id: string; readonly kind?: string }>(
    handler,
    STRK20_EXTENSION_SENDER,
  );
  const invoke = next.find((approval) => approval.kind === "invoke");
  if (!invoke) throw new Error("registration fee approval missing");
  const reviewedFee = await reviewedApprovalFee(handler, STRK20_EXTENSION_SENDER, invoke.id);
  await handler(
    { id: invoke.id, reviewedFee, type: "wallet.approveOrigin" },
    STRK20_EXTENSION_SENDER,
  );
  return {
    case: "row",
    name: "dapp-staged registration",
    inputs: { account: account.address, kind: "register", origin: STRK20_ORIGIN },
    route: "public-account",
    result: await held,
    rows: await activity.list(),
  };
};

const WINDOW_MS = 30 * 60_000;
const NOW = SUBMITTED_AT + 60_000;

type PendingCase = {
  readonly name: string;
  readonly summary?: string;
  readonly status?: ActivityStatus;
  readonly accountId?: string;
  readonly networkId?: "SN_MAIN" | "SN_SEPOLIA";
  readonly now?: number;
};

const PENDING_CASES: readonly PendingCase[] = [
  { name: "exact registration summary" },
  { name: "first-shield prefix", summary: strk20FirstShieldSummary(`${AMOUNT} ${token.symbol}`) },
  { name: "a plain shield is not a registration", summary: `Shield ${AMOUNT} ${token.symbol}` },
  { name: "status pending", status: "pending" },
  { name: "status accepted", status: "accepted" },
  { name: "status rejected", status: "rejected" },
  { name: "status reverted", status: "reverted" },
  { accountId: "SN_SEPOLIA:0x1", name: "other account id" },
  { name: "other network", networkId: "SN_MAIN" },
  { name: "submittedAt 30 min - 1 ms ago", now: SUBMITTED_AT + WINDOW_MS - 1 },
  { name: "submittedAt exactly 30 min ago", now: SUBMITTED_AT + WINDOW_MS },
  { name: "submittedAt 30 min + 1 ms ago", now: SUBMITTED_AT + WINDOW_MS + 1 },
];

const runPendingCase = async (spec: PendingCase): Promise<Record<string, unknown>> => {
  const log = memoryActivityLog(() => SUBMITTED_AT);
  const scope = {
    accountId: spec.accountId ?? account.id,
    networkId: spec.networkId ?? "SN_SEPOLIA",
  };
  await log.record({
    ...scope,
    hash: "0x111",
    kind: "invoke",
    summary: spec.summary ?? STRK20_REGISTRATION_SUMMARY,
  });
  if (spec.status && spec.status !== "pending") {
    await log.updateStatuses({ "0x111": { status: spec.status } }, scope);
  }
  const now = spec.now ?? NOW;
  const query = { accountContext: { account: { id: account.id, networkId: account.networkId } } };
  return {
    case: "pending",
    name: spec.name,
    entries: await log.list(),
    account: query.accountContext.account,
    now,
    pending: await hasPendingRegistration({ activity: log, now: () => now }, query),
  };
};

/** One JSON line per case, rows first, then pending-registration answers. */
export const renderStrk20Activity = async (): Promise<string> => {
  const lines: Record<string, unknown>[] = [];
  for (const spec of WALLET_CASES) lines.push(await runWalletCase(spec));
  lines.push(await runShadowSweep());
  lines.push(await runDappRegistration());
  for (const spec of PENDING_CASES) lines.push(await runPendingCase(spec));
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
};
