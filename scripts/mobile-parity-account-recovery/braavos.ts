/**
 * The Braavos blocks of the account-recovery fixture:
 *
 * - `braavosReview`: the background's `wallet.reviewBraavosRecovery` handler
 *   (`handleReviewBraavosRecovery`) for the phrase's Braavos account 0, over a chain per case;
 *   its validated estimate is signed for real over the query-version hash, recorded with the rest;
 * - `braavosSubmit`: that review, then `wallet.recoverBraavosAccount`
 *   (`handleRecoverBraavosAccount`) with the reviewed fee, over the chain as the case moves it.
 *
 * Every request is recorded in order with the reply fed. The 2FA signer, delays and clocks are
 * made up; the account, its key and every signature are the published phrase's.
 */
import { BRAAVOS_CURRENT_IMPLEMENTATION_CLASS_HASH } from "@bramble/wallet-model/account-families";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import {
  handleRecoverBraavosAccount,
  handleReviewBraavosRecovery,
} from "../../apps/extension/src/background/accounts/account-recovery";
import {
  bench,
  type Chain,
  estimateAt,
  NOW_SECONDS,
  onLedger,
  phraseAccount,
  plain,
  settled,
  type View,
  walletDeps,
} from "./node";

const hex = (value: number): string => `0x${value.toString(16)}`;

/** A delay other than the account's default, so a default is never mistaken for it. */
const DELAY = 172_800;

/** `get_signers`: the Stark keys, then `strong` secp256r1 signers of four felts each, no webauthn. */
export const signers = (stark: readonly string[], strong: number): View => [
  hex(stark.length),
  ...stark,
  hex(strong * 4),
  ...Array.from({ length: strong }, () => ["0x7", "0x8", "0x9", "0xa"]).flat(),
  "0x0",
];

/** A deployed Braavos account with one 2FA signer and no removal requested. */
export const braavosChain = (account: AccountRef, views: Record<string, View> = {}): Chain => ({
  classHash: BRAAVOS_CURRENT_IMPLEMENTATION_CLASS_HASH,
  views: {
    get_deferred_remove_signers: ["0x0", "0x0", "0x0"],
    get_execution_time_delay: [hex(DELAY)],
    get_signers: signers([account.publicKeyX], 1),
    ...views,
  },
});

/** An estimate whose spend exceeds the account's on-chain cap. */
const OVER_CAP = estimateAt("0x38d7ea4c68000");
const DEARER = estimateAt("0x165a0bc00");

type ReviewCase = {
  readonly name: string;
  readonly views?: Record<string, View>;
  readonly chain?: (account: AccountRef) => Chain;
  readonly ledger?: boolean;
  readonly family?: "argent";
};

const REVIEW_CASES: readonly ReviewCase[] = [
  { name: "one 2FA signer, nothing pending" },
  { name: "a zero delay reads as the default", views: { get_execution_time_delay: ["0x0"] } },
  {
    name: "a removal already pending",
    views: { get_deferred_remove_signers: [hex(NOW_SECONDS + 600), "0x0", "0x0"] },
  },
  {
    name: "a removal that has already taken effect",
    views: { get_deferred_remove_signers: [hex(NOW_SECONDS - 600), "0x0", "0x0"] },
  },
  {
    chain: (account) => braavosChain(account, { get_signers: signers([account.publicKeyX], 0) }),
    name: "no 2FA signer",
  },
  { name: "another first signer", views: { get_signers: signers(["0x1234"], 1) } },
  {
    chain: (account) => ({ ...braavosChain(account), classHash: "0x1234" }),
    name: "an unknown class",
  },
  { chain: (account) => ({ ...braavosChain(account), classHash: null }), name: "undeployed" },
  {
    chain: (account) => ({ ...braavosChain(account), estimate: OVER_CAP }),
    name: "a fee over the cap",
  },
  { ledger: true, name: "a Ledger account" },
  { family: "argent", name: "not a Braavos account" },
];

const accountFor = async (item: { readonly ledger?: boolean; readonly family?: "argent" }) => {
  const held = await phraseAccount(item.family ?? "braavos");
  return item.ledger ? { account: onLedger(held.account), privateKey: null } : held;
};

/** Every Braavos review case, in order. */
export const computeBraavosReviews = async (): Promise<readonly object[]> => {
  const out = [];
  for (const item of REVIEW_CASES) {
    const { account, privateKey } = await accountFor(item);
    const chain = item.chain ? item.chain(account) : braavosChain(account, item.views);
    const b = await bench(account, privateKey, chain);
    const { deps } = await walletDeps(b, account);
    const outcome = await settled(() =>
      handleReviewBraavosRecovery(deps, { type: "wallet.reviewBraavosRecovery" }),
    );
    out.push({
      account: plain(account),
      name: item.name,
      requests: b.take(),
      signatures: plain(b.signatures()),
      ...outcome,
    });
  }
  return out;
};

type SubmitCase = {
  readonly name: string;
  readonly submit?: (reviewed: Chain) => Chain;
  readonly message?: (message: Record<string, unknown>) => Record<string, unknown>;
};

const SUBMIT_CASES: readonly SubmitCase[] = [
  { name: "request the removal" },
  {
    name: "the fee rose past the reviewed maximum",
    submit: (chain) => ({ ...chain, estimate: DEARER }),
  },
  {
    name: "a removal requested elsewhere since the review",
    submit: (chain) => ({
      ...chain,
      views: {
        ...chain.views,
        get_deferred_remove_signers: [hex(NOW_SECONDS + 600), "0x0", "0x0"],
      },
    }),
  },
  {
    message: (message) => ({ ...message, accountId: "SN_SEPOLIA:0x1234" }),
    name: "the active account changed",
  },
];

/** Every Braavos submit case, in order: its review, then the submission. */
export const computeBraavosSubmits = async (): Promise<readonly object[]> => {
  const out = [];
  for (const item of SUBMIT_CASES) {
    const { account, privateKey } = await phraseAccount("braavos");
    const reviewed = braavosChain(account);
    const b = await bench(account, privateKey, reviewed);
    const { activity, deps } = await walletDeps(b, account);
    const review = (await handleReviewBraavosRecovery(deps, {
      type: "wallet.reviewBraavosRecovery",
    })) as Record<string, unknown>;
    const reviewRequests = b.take();
    b.setChain(item.submit ? item.submit(reviewed) : reviewed);
    const base: Record<string, unknown> = {
      accountId: account.id,
      reviewedFee: review["fee"],
      type: "wallet.recoverBraavosAccount",
    };
    const message = item.message ? item.message(base) : base;
    const outcome = await settled(() => handleRecoverBraavosAccount(deps, message));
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
