/**
 * The Ready (Argent) blocks of the account-recovery fixture:
 *
 * - `escape`: `readEscapeState` over the account's escape, security period and backup guardian as
 *   the node answers them, with the state it reads or the refusal it throws;
 * - `argentReview`: the background's `wallet.reviewArgentRecovery` handler
 *   (`handleReviewArgentRecovery`) for the phrase's Ready account 0, over a chain per case;
 * - `argentSubmit`: that review, then `wallet.recoverArgentAccount` (`handleRecoverArgentAccount`)
 *   with what the review returned (or a changed step or acknowledgement), over the chain as the
 *   case moves it, with the hash signed, the write and the activity row.
 *
 * Every request is recorded in order with the reply fed. The guardian, escape times and clocks are
 * made up; the account, its key and every signature are the published phrase's.
 */

import type { AccountRef } from "@bramble/wallet-model/accounts";
import {
  handleRecoverArgentAccount,
  handleReviewArgentRecovery,
} from "../../apps/extension/src/background/accounts/account-recovery";
import { readEscapeState } from "../../packages/platform/starknet/src/transactions/argent-escape-state";
import {
  bench,
  type Chain,
  CONTRACT_ERROR,
  estimateAt,
  NOW_SECONDS,
  onLedger,
  phraseAccount,
  plain,
  settled,
  type View,
  walletDeps,
} from "./node";

const hex = (value: number | bigint): string => `0x${value.toString(16)}`;

const GUARDIAN = "0x9a4d";
/** A security period other than the account's default, so a default is never mistaken for it. */
const PERIOD = 86_400;
const READY_AT = NOW_SECONDS - 3_600;

/** `get_escape_and_status` felts: ready_at, type, the new signer's Option, status. */
export const escapes = {
  guardianChange: (readyAt: number, status: number): View => [
    hex(readyAt),
    "0x1",
    "0x0",
    "0x6a7d",
    "0x1",
    hex(status),
  ],
  none: ["0x0", "0x0", "0x1", "0x0"] as View,
  ownerEscape: (readyAt: number, status: number): View => [
    hex(readyAt),
    "0x2",
    "0x0",
    "0x5eed",
    "0x1",
    hex(status),
  ],
  removal: (readyAt: number, status: number): View => [hex(readyAt), "0x1", "0x1", hex(status)],
};

/** A deployed Ready account with a guardian and no escape, as `account` holds it. */
export const readyChain = (account: AccountRef, views: Record<string, View> = {}): Chain => ({
  classHash: account.classHash,
  views: {
    get_escape_and_status: escapes.none,
    get_escape_security_period: [hex(PERIOD)],
    get_guardian: [GUARDIAN],
    get_guardian_backup: ["0x0"],
    get_last_owner_escape_attempt: ["0x0"],
    get_last_owner_trigger_escape_attempt: ["0x0"],
    get_owner: [account.publicKeyX],
    get_owner_type: ["0x0"],
    ...views,
  },
});

/** An estimate whose spend exceeds both accounts' on-chain caps. */
const OVER_CAP = estimateAt("0x38d7ea4c68000");
const DEARER = estimateAt("0x165a0bc00");
const TOO_RECENT_REVERT = {
  error: {
    code: 41,
    data: { execution_error: "argent/last-escape-too-recent" },
    message: "Transaction execution error",
  },
};

// The escape block: each case's three answers, read at `latest`.
const ESCAPE_CASES: readonly {
  readonly name: string;
  readonly escape: View;
  readonly period?: View;
  readonly backup?: View;
}[] = [
  { escape: escapes.none, name: "no escape" },
  { escape: escapes.none, name: "a zero period reads as the default", period: ["0x0"] },
  { escape: [], name: "an empty escape is none" },
  { escape: escapes.removal(READY_AT, 1), name: "a removal in its waiting period" },
  { escape: escapes.removal(READY_AT, 2), name: "a removal ready to complete" },
  { escape: escapes.removal(READY_AT, 3), name: "an expired removal" },
  { escape: escapes.removal(0, 1), name: "a zero ready_at is none" },
  { escape: escapes.ownerEscape(READY_AT, 1), name: "a pending owner escape" },
  { escape: escapes.ownerEscape(READY_AT, 2), name: "a ready owner escape" },
  { escape: escapes.ownerEscape(READY_AT, 3), name: "an expired owner escape is inert" },
  { escape: escapes.guardianChange(READY_AT, 2), name: "a ready guardian change" },
  { escape: escapes.guardianChange(READY_AT, 3), name: "an expired guardian change is inert" },
  { escape: [hex(READY_AT), "0x1", "0x1", "0x4"], name: "an unknown status" },
  { escape: [hex(READY_AT), "0x3", "0x1", "0x1"], name: "an unknown escape type" },
  { escape: [hex(READY_AT), "0x1", "0x1", "0x0", "0x1"], name: "a removal of the wrong length" },
  { escape: [hex(READY_AT), "0x1", "0x0", "0x1"], name: "a change of the wrong length" },
  { backup: ["0x7b"], escape: escapes.none, name: "a backup guardian" },
  { backup: { error: CONTRACT_ERROR }, escape: escapes.none, name: "a failed backup read" },
  { backup: [], escape: escapes.none, name: "an empty backup read" },
];

/** Every escape case, in order. */
export const computeEscapes = async (): Promise<readonly object[]> => {
  const { account, privateKey } = await phraseAccount("argent");
  const out = [];
  for (const item of ESCAPE_CASES) {
    const views = {
      get_escape_and_status: item.escape,
      get_escape_security_period: item.period ?? [hex(PERIOD)],
      get_guardian_backup: item.backup ?? ["0x0"],
    };
    const b = await bench(account, privateKey, readyChain(account, views));
    const outcome = await readEscapeState(
      b.makeProvider("https://capture.invalid/rpc"),
      account.address,
    )
      .then((state) => ({ state: plain(state) }))
      .catch((error: unknown) => ({
        error: error instanceof Error ? error.message : String(error),
      }));
    out.push({ name: item.name, ...views, ...outcome });
  }
  return out;
};

type ReviewCase = {
  readonly name: string;
  readonly views?: Record<string, View>;
  readonly chain?: (account: AccountRef) => Chain;
  readonly ledger?: boolean;
  readonly family?: "braavos";
};

const REVIEW_CASES: readonly ReviewCase[] = [
  { name: "no escape: start" },
  {
    name: "an expired removal: start again",
    views: { get_escape_and_status: escapes.removal(READY_AT, 3) },
  },
  {
    name: "a ready removal: complete",
    views: { get_escape_and_status: escapes.removal(READY_AT, 2) },
  },
  {
    name: "a removal in its waiting period",
    views: { get_escape_and_status: escapes.removal(READY_AT, 1) },
  },
  {
    name: "starting replaces a pending owner escape",
    views: { get_escape_and_status: escapes.ownerEscape(READY_AT, 1) },
  },
  {
    name: "starting replaces a ready guardian change",
    views: { get_escape_and_status: escapes.guardianChange(READY_AT, 2) },
  },
  { name: "a zero period reads as the default", views: { get_escape_security_period: ["0x0"] } },
  { name: "a backup guardian", views: { get_guardian_backup: ["0x7b"] } },
  {
    name: "an unreadable backup guardian",
    views: { get_guardian_backup: { error: CONTRACT_ERROR } },
  },
  {
    name: "a start within 12 hours of the last",
    views: { get_last_owner_trigger_escape_attempt: [hex(NOW_SECONDS - 600)] },
  },
  {
    name: "a completion within 12 hours of the last",
    views: {
      get_escape_and_status: escapes.removal(READY_AT, 2),
      get_last_owner_escape_attempt: [hex(NOW_SECONDS - 43_200)],
    },
  },
  {
    name: "an unreadable escape clock",
    views: { get_last_owner_trigger_escape_attempt: { error: CONTRACT_ERROR } },
  },
  { name: "no guardian", views: { get_guardian: ["0x0"] } },
  { name: "another owner", views: { get_owner: ["0x1234"] } },
  { name: "an owner that is not a Stark key", views: { get_owner_type: ["0x1"] } },
  {
    chain: (account) => ({ ...readyChain(account), classHash: "0x1234" }),
    name: "an unknown class",
  },
  { chain: (account) => ({ ...readyChain(account), classHash: null }), name: "undeployed" },
  {
    chain: (account) => ({ ...readyChain(account), estimate: OVER_CAP }),
    name: "a fee over the cap",
  },
  {
    chain: (account) => ({ ...readyChain(account), estimate: TOO_RECENT_REVERT }),
    name: "the estimate reverts on the escape limit",
  },
  { ledger: true, name: "a Ledger account" },
  { family: "braavos", name: "not a Ready account" },
];

const chainFor = (item: ReviewCase, account: AccountRef): Chain =>
  item.chain ? item.chain(account) : readyChain(account, item.views);

const accountFor = async (item: { readonly ledger?: boolean; readonly family?: "braavos" }) => {
  const held = await phraseAccount(item.family ?? "argent");
  return item.ledger ? { account: onLedger(held.account), privateKey: null } : held;
};

/** Every Ready review case, in order. */
export const computeArgentReviews = async (): Promise<readonly object[]> => {
  const out = [];
  for (const item of REVIEW_CASES) {
    const { account, privateKey } = await accountFor(item);
    const chain = chainFor(item, account);
    const b = await bench(account, privateKey, chain);
    const { deps } = await walletDeps(b, account);
    const outcome = await settled(() =>
      handleReviewArgentRecovery(deps, { type: "wallet.reviewArgentRecovery" }),
    );
    out.push({ account: plain(account), name: item.name, requests: b.take(), ...outcome });
  }
  return out;
};

type SubmitCase = {
  readonly name: string;
  readonly review?: Record<string, View>;
  /** The chain at submit, from the reviewed one. */
  readonly submit?: (reviewed: Chain) => Chain;
  /** Changes the message the panel sends. */
  readonly message?: (message: Record<string, unknown>) => Record<string, unknown>;
};

const withViews = (chain: Chain, views: Record<string, View>): Chain => ({
  ...chain,
  views: { ...chain.views, ...views },
});

const SUBMIT_CASES: readonly SubmitCase[] = [
  { name: "start" },
  { name: "complete", review: { get_escape_and_status: escapes.removal(READY_AT, 2) } },
  {
    name: "start, acknowledging the owner escape it replaces",
    review: { get_escape_and_status: escapes.ownerEscape(READY_AT, 1) },
  },
  {
    name: "the escape became ready since the review",
    submit: (chain) => withViews(chain, { get_escape_and_status: escapes.removal(READY_AT, 2) }),
  },
  {
    name: "another owner escape since the review",
    review: { get_escape_and_status: escapes.ownerEscape(READY_AT, 1) },
    submit: (chain) =>
      withViews(chain, { get_escape_and_status: escapes.ownerEscape(READY_AT + 60, 1) }),
  },
  {
    message: ({ replaceEscape: _ack, ...message }) => message,
    name: "a guardian change not acknowledged",
    review: { get_escape_and_status: escapes.guardianChange(READY_AT, 1) },
  },
  {
    message: (message) => ({
      ...message,
      replaceEscape: { kind: "guardian-change", readyAt: READY_AT },
    }),
    name: "an owner escape acknowledged as a guardian change",
    review: { get_escape_and_status: escapes.ownerEscape(READY_AT, 1) },
  },
  {
    name: "the fee rose past the reviewed maximum",
    submit: (chain) => ({ ...chain, estimate: DEARER }),
  },
  { name: "a fee over the cap at submit", submit: (chain) => ({ ...chain, estimate: OVER_CAP }) },
  {
    name: "a removal started elsewhere since the review",
    submit: (chain) => withViews(chain, { get_escape_and_status: escapes.removal(READY_AT, 1) }),
  },
  {
    message: (message) => ({ ...message, accountId: "SN_SEPOLIA:0x1234" }),
    name: "the active account changed",
  },
];

/** Every Ready submit case, in order: its review, then the submission. */
export const computeArgentSubmits = async (): Promise<readonly object[]> => {
  const out = [];
  for (const item of SUBMIT_CASES) {
    const { account, privateKey } = await phraseAccount("argent");
    const reviewed = readyChain(account, item.review);
    const b = await bench(account, privateKey, reviewed);
    const { activity, deps } = await walletDeps(b, account);
    const review = (await handleReviewArgentRecovery(deps, {
      type: "wallet.reviewArgentRecovery",
    })) as Record<string, unknown>;
    const reviewRequests = b.take();
    b.setChain(item.submit ? item.submit(reviewed) : reviewed);
    const base: Record<string, unknown> = {
      accountId: account.id,
      reviewedFee: review["fee"],
      step: review["step"],
      type: "wallet.recoverArgentAccount",
      ...(review["replaces"] ? { replaceEscape: review["replaces"] } : {}),
    };
    const message = item.message ? item.message(base) : base;
    const outcome = await settled(() => handleRecoverArgentAccount(deps, message));
    out.push({
      account: plain(account),
      activityAfter: plain(await activity.list()),
      message,
      name: item.name,
      review: plain(review),
      reviewRequests,
      signatures: plain(b.signatures()),
      submitRequests: b.take(),
      ...outcome,
    });
  }
  return out;
};
