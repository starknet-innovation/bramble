/**
 * The reviewed half of a dapp invoke: which account an origin's grant currently
 * maps to, and what fee that account would pay for the calls it is being asked
 * to sign.
 *
 * Split out of `./provider-ops` because it answers a different question from
 * message dispatch, and because both the request handler and the held-approval
 * executor need the same answer. The fee produced here is not decoration: it is
 * shown on the approval card and then carried into submission as the ceiling the
 * transaction may sign under (MCW-V09-119), so "what the card said" and "what
 * gets enforced" are the same value from one place.
 *
 * Nothing here signs or broadcasts. Estimation runs with account validation
 * skipped, so a review can never open a Ledger prompt before the user approves,
 * and every failure degrades to a retryable state rather than a guess.
 */

import type { PriceService } from "@bramble/portfolio/prices";
import type { WalletPreferences } from "@bramble/settings/preferences";
import { UndeployedBraavosError } from "@bramble/starknet/deployment";
import { type FeeEstimate, sumFeeEstimates } from "@bramble/starknet/fee-bounds";
import type { StarkHashSigner } from "@bramble/starknet/provider";
import { resolveFeeAffordability } from "@bramble/transactions/fee-funds";
import type { GaslessSigning } from "@bramble/transactions/gasless-account";
import { gaslessStrkAffordability } from "@bramble/transactions/gasless-request";
import { isDeployableBraavos } from "@bramble/wallet-model/account-families";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import { STARKNET_NETWORKS } from "@bramble/wallet-model/networks";
import type { Strk20Proof } from "@bramble/wallet-protocol/strk20";
import type { Call } from "starknet";
import { PqSigningRefusal } from "../accounts/pq-activation-lock";
import { isPoolShapedBatch } from "../privacy/strk20-account-context";
import type { RuntimeRpc } from "../runtime/runtime-rpc";
import { networkRpcUrls } from "../runtime/runtime-state";
import { readStrkBalance } from "../transactions/fee-guard";
import { reviewGaslessOffers } from "../transactions/gasless-review";
import { estimateInvokeAndDeployment } from "../transactions/transfer-fee-review";
import type { InvokeFeeReview } from "./approvals";

/**
 * Dependencies needed to estimate the fee for a queued dapp invoke.
 */
export type InvokeFeeReviewDeps = {
  readonly prices?: PriceService;
  readonly runtimeRpc: RuntimeRpc;
};

/**
 * What a fee is being estimated FOR: the account that would pay it, the calls
 * it would pay for, the preferences that decide which endpoints to ask, and a
 * ready signer.
 *
 * The signer arrives already built rather than as the vault credential it was
 * built from. That is deliberate: estimating a fee is not an operation that
 * needs vault access, and a module that is never handed a credential cannot
 * leak, log, or widen the reach of one — which is also why this file stays
 * outside the secret-material boundary list in `scripts/check-file-standards`.
 */
export type InvokeFeeReviewTarget = {
  readonly account: AccountRef;
  readonly calls: readonly Call[];
  /**
   * The account's gasless signing policy (issue 1140), on demand like the
   * signer. A failure offers no gasless fee.
   */
  readonly gaslessSigning: () => Promise<GaslessSigning>;
  readonly preferences: WalletPreferences;
  readonly proof?: Strk20Proof;
  /**
   * Builds the signer, on demand. A thunk and not a value for two reasons:
   * building one can throw (a keyless Ledger account with no panel queue
   * wired), and that is an estimate failure the card can offer a retry for, not
   * a crash in the message handler; and an undeployed Braavos account never
   * estimates at all, so it must never pay for a signer it will not use.
   */
  readonly signer: () => StarkHashSigner;
};

/**
 * The queued state of a fee that has been requested but not yet answered. The
 * approval button stays disabled while this is what the card is showing.
 */
export const PENDING_INVOKE_FEE: InvokeFeeReview = {
  fee: null,
  feeAffordability: "unknown",
  feeEstimateFailed: false,
  feeEstimatePending: true,
  requiresDeployment: false,
};

/**
 * The state of a fee the wallet could not obtain. Distinct from pending so the
 * card can offer a retry instead of a dead "unavailable" string — and distinct
 * from a real estimate, so nothing downstream mistakes it for a reviewed
 * ceiling.
 */
export const FAILED_INVOKE_FEE: InvokeFeeReview = {
  fee: null,
  feeAffordability: "unknown",
  feeEstimateFailed: true,
  feeEstimatePending: false,
  requiresDeployment: false,
};

/**
 * The review of an invoke that an undeployed account cannot send with its own
 * deployment — a Braavos account, which deploys only through its own reviewed
 * step, or a proof-bearing invoke — so the card says to deploy first instead of
 * offering a fee or a retry, and Approve stays disabled (there is no fee to bind).
 */
const DEPLOY_FIRST_INVOKE_FEE: InvokeFeeReview = {
  deployFirst: true,
  fee: null,
  feeAffordability: "unknown",
  feeEstimateFailed: false,
  feeEstimatePending: false,
  requiresDeployment: true,
};

const gaslessOffersFor = async (
  deps: InvokeFeeReviewDeps,
  input: {
    readonly account: InvokeFeeReviewTarget["account"];
    readonly calls: InvokeFeeReviewTarget["calls"];
    readonly fee: InvokeFeeReview["fee"];
    readonly feeAffordability: InvokeFeeReview["feeAffordability"];
    readonly gaslessSigning: InvokeFeeReviewTarget["gaslessSigning"];
    readonly preferences: InvokeFeeReviewTarget["preferences"];
    readonly proof?: InvokeFeeReviewTarget["proof"];
  },
): Promise<NonNullable<InvokeFeeReview["gaslessFees"]>> => {
  const prices = deps.prices;
  // A proof is not representable on the gasless relay. Pool batches are the
  // same refusal: they belong on the STRK20 lane.
  if (
    prices === undefined ||
    input.proof !== undefined ||
    isPoolShapedBatch(input.calls, input.preferences, input.account.networkId)
  ) {
    return [];
  }
  const signing = await input.gaslessSigning().catch(() => "blocked" as const);
  return reviewGaslessOffers({
    account: input.account,
    calls: [...input.calls],
    preferences: input.preferences,
    prices,
    runtimeRpc: deps.runtimeRpc,
    signing,
    strkAffordability: input.feeAffordability,
    strkFee: input.fee,
  }).catch(() => []);
};

const reviewedGaslessFees = async (
  deps: InvokeFeeReviewDeps,
  review: InvokeFeeReviewTarget,
  balance: string | null,
  fee: FeeEstimate | null,
): Promise<{ readonly gaslessFees: NonNullable<InvokeFeeReview["gaslessFees"]> } | undefined> => {
  const gaslessFees = await gaslessOffersFor(deps, {
    account: review.account,
    calls: review.calls,
    fee,
    feeAffordability: gaslessStrkAffordability(review.calls, balance, fee),
    gaslessSigning: review.gaslessSigning,
    preferences: review.preferences,
    ...(review.proof ? { proof: review.proof } : {}),
  });
  return gaslessFees.length > 0 ? { gaslessFees } : undefined;
};

type PricedComponents = {
  readonly deployed: boolean;
  readonly deploymentFee: FeeEstimate | null;
  readonly fee: FeeEstimate | null;
  readonly feeRejection?: string;
};

// The fee components for this invoke, or the finished review when there is
// nothing to price: an unreadable deployment status or an unbuildable signer
// (retry), or an undeployed account that must deploy first.
const priceComponents = async (
  deps: InvokeFeeReviewDeps,
  review: InvokeFeeReviewTarget,
  rpcUrls: readonly string[],
): Promise<PricedComponents | InvokeFeeReview> => {
  const { account } = review;
  // An unreadable deployment status fails closed to a retry, as the Send review
  // does: guessing "deployed" would quote an invoke-only figure for an account
  // that may need deploying, and guessing "undeployed" would quote a deployment
  // it may not need.
  const deployed = await deps.runtimeRpc
    .getDeploymentStatus({ accountAddress: account.address, rpcUrls })
    .catch(() => null);
  if (deployed === null) return FAILED_INVOKE_FEE;
  if (!deployed && (isDeployableBraavos(account) || review.proof !== undefined)) {
    return DEPLOY_FIRST_INVOKE_FEE;
  }
  let signHash: StarkHashSigner;
  try {
    signHash = review.signer();
  } catch (error) {
    return refusedInvokeFee(error) ?? FAILED_INVOKE_FEE;
  }
  try {
    const components = await estimateInvokeAndDeployment(deps.runtimeRpc, {
      account,
      calls: review.calls,
      deployed,
      ...(review.proof ? { proof: review.proof } : {}),
      rpcUrls,
      signHash,
    });
    return { ...components, deployed };
  } catch (error) {
    if (error instanceof UndeployedBraavosError) return DEPLOY_FIRST_INVOKE_FEE;
    const refused = refusedInvokeFee(error);
    if (refused) return refused;
    throw error;
  }
};

/**
 * A signing-policy refusal (issue 1140: a turn-on pending, a lane a protected
 * account can't use, or "review again") keeps its words on the card. The
 * review stays retryable, since a pending turn-on clears on its own.
 */
const refusedInvokeFee = (error: unknown): InvokeFeeReview | null =>
  error instanceof PqSigningRefusal
    ? { ...FAILED_INVOKE_FEE, feeEstimateDetail: error.message }
    : null;

/**
 * Estimates the fee for a queued dapp invoke with the Send review's estimates
 * (`estimateInvokeAndDeployment`), so both journeys price a transaction the
 * same way. Nothing is broadcast; the estimates sign nothing private (Argent
 * validates on a mock query authorization, other families skip validation).
 * Any failure — an unreadable deployment status, transport, RPC, or signer
 * construction — degrades to a retryable "estimate failed" state rather than
 * throwing, so a queued approval never dies of a fee it could not price and
 * never binds a total it could not complete. An undeployed account reviews both
 * its invoke and its deployment, and approval binds their sum. Two undeployed
 * cases are answered deploy-first instead: a deployable Braavos account (by
 * account state, or by the platform's typed refusal), and any proof-bearing
 * invoke, since a proof cannot ride the deploy-then-invoke submission.
 */
export const estimateInvokeApprovalFee = async (
  deps: InvokeFeeReviewDeps,
  review: InvokeFeeReviewTarget,
): Promise<InvokeFeeReview> => {
  const { account, preferences } = review;
  const rpcUrls = networkRpcUrls(STARKNET_NETWORKS[account.networkId], preferences);
  const priced = await priceComponents(deps, review, rpcUrls);
  if (!("deployed" in priced)) return priced;
  const { deployed, deploymentFee, fee, feeRejection } = priced;
  const total = deployed ? fee : fee && deploymentFee && sumFeeEstimates(fee, deploymentFee);
  // Fee-affordability guard (issue 191): compare the reviewed total against the
  // account's STRK balance via the shared predicate. Warn-only and fail-open —
  // an unreadable balance yields "unknown" and never blocks the approval.
  const balance = total ? await readStrkBalance(deps, account, preferences) : null;
  const feeAffordability = resolveFeeAffordability({ balance, fee: total ?? null });
  // STRK the calls spend counts toward the shortfall the offer uses. The card's
  // own verdict stays fee-only. Proofs and pool batches are omitted inside the
  // helper. The relay cannot deploy an account, so an undeployed one gets none.
  const gasless = deployed ? await reviewedGaslessFees(deps, review, balance, fee) : undefined;
  return {
    ...(deployed ? {} : { deploymentFee, deploymentFeeEstimateFailed: deploymentFee === null }),
    fee,
    feeAffordability,
    ...(fee === null && feeRejection ? { feeEstimateDetail: feeRejection } : {}),
    feeEstimateFailed: fee === null,
    feeEstimatePending: false,
    ...gasless,
    requiresDeployment: !deployed,
  };
};
