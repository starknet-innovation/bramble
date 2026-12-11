/** Separate invoke/deployment fee review for wallet-funded direct transfers. */

import {
  isDeployFirstAccount,
  UndeployedBraavosError,
  UndeployedPqAccountError,
} from "@bramble/starknet/deployment";
import { type FeeEstimate, sumFeeEstimates } from "@bramble/starknet/fee-bounds";
import { networkRejectionMessage, nodeRejectionReason } from "@bramble/starknet/node-rejection";
import type { FeeSpeed } from "@bramble/starknet/rpc-submit";
import { isDeployableBraavos } from "@bramble/wallet-model/account-families";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import type { Strk20Proof } from "@bramble/wallet-protocol/strk20";
import type { Call } from "starknet";
import { PqSigningRefusal } from "../accounts/pq-activation-lock";
import type { RuntimeRpc } from "../runtime/runtime-rpc";

/**
 * Exact fee components required before an invoke may auto-deploy its account.
 * A failed component is null and blocks submission rather than being guessed.
 */
export type WalletFundedFeeReview = {
  readonly deploymentFee: FeeEstimate | null;
  readonly deploymentFeeEstimateFailed: boolean;
  readonly fee: FeeEstimate | null;
  readonly feeEstimateFailed: boolean;
  readonly requiresDeployment: boolean;
  readonly totalFee: FeeEstimate | null;
};

/**
 * The two estimates behind any invoke review whose deployment status is known:
 * the invoke itself and, for an undeployed account, its deployment, in
 * parallel. Nothing is broadcast. A failed component is null for the caller to
 * offer a retry; the platform's typed Braavos deploy-first refusal is rethrown
 * so the caller can answer it. Shared by the Send review and the dapp invoke
 * review so both price the same transaction the same way.
 */
export const estimateInvokeAndDeployment = async (
  runtimeRpc: RuntimeRpc,
  input: {
    readonly account: AccountRef;
    readonly calls: readonly Call[];
    readonly deployed: boolean;
    readonly proof?: Strk20Proof;
    readonly rpcUrls: readonly string[];
    readonly signHash: Parameters<RuntimeRpc["estimateInvokeFee"]>[0]["signHash"];
    readonly speed?: FeeSpeed;
  },
): Promise<{
  readonly deploymentFee: FeeEstimate | null;
  readonly fee: FeeEstimate | null;
  /** The node's refusal, when estimation failed because the network said no. */
  readonly feeRejection?: string;
}> => {
  let feeRejection: string | undefined;
  const [fee, deploymentFee] = await Promise.all([
    runtimeRpc
      .estimateInvokeFee({
        account: input.account,
        calls: input.calls,
        ...(input.proof ? { proof: input.proof } : {}),
        rpcUrls: input.rpcUrls,
        signHash: input.signHash,
        ...(input.speed ? { speed: input.speed } : {}),
      })
      .catch((error: unknown) => {
        // The platform's own deploy-then-act refusal, should the two
        // deployment reads disagree; every other failure stays retryable.
        // A node's own refusal keeps its reason. A transport failure does not.
        if (error instanceof UndeployedBraavosError) throw error;
        // The signing policy's refusal (a turn-on pending, a lane a protected
        // account can't use, or "review again"): nothing was signed, and the
        // reader needs its words, not "fee unavailable".
        if (error instanceof PqSigningRefusal) throw error;
        const reason = nodeRejectionReason(error);
        if (reason) feeRejection = networkRejectionMessage(reason);
        return null;
      }),
    !input.deployed && runtimeRpc.estimateAccountDeploymentFee
      ? runtimeRpc
          .estimateAccountDeploymentFee({
            account: input.account,
            rpcUrls: input.rpcUrls,
            signHash: input.signHash,
          })
          .catch(() => null)
      : Promise.resolve(null),
  ]);
  return { deploymentFee, fee, ...(feeRejection ? { feeRejection } : {}) };
};

/**
 * Estimates the exact invoke and, when required, the counterfactual account
 * deployment. Nothing is broadcast; an unreadable deployment status or either
 * missing component fails the combined review closed.
 *
 * An undeployed Braavos account is the one exception that throws: it can only
 * deploy through its own reviewed step, so the review rejects with
 * {@link UndeployedBraavosError} (whose message says to deploy first) rather
 * than degrading to a retryable "fee unavailable" no retry can fix. That
 * refusal comes before either estimate on purpose: a Braavos deployment
 * estimate signs a query-version deploy with the account key (its constructor
 * validates even then), whereas the estimates that do run here sign nothing
 * private — Argent validates on a mock query authorization, other families skip
 * validation.
 */
export const reviewWalletFundedFees = async (
  runtimeRpc: RuntimeRpc,
  input: {
    readonly account: AccountRef;
    readonly calls: readonly Call[];
    readonly rpcUrls: readonly string[];
    readonly signHash: Parameters<RuntimeRpc["estimateInvokeFee"]>[0]["signHash"];
    readonly speed?: FeeSpeed;
  },
): Promise<WalletFundedFeeReview> => {
  const deployed = await runtimeRpc
    .getDeploymentStatus({ accountAddress: input.account.address, rpcUrls: input.rpcUrls })
    .catch(() => null);
  if (deployed === null) {
    return {
      deploymentFee: null,
      deploymentFeeEstimateFailed: true,
      fee: null,
      feeEstimateFailed: true,
      requiresDeployment: true,
      totalFee: null,
    };
  }
  // A created protected account's first deployment is signed post-quantum in
  // its own reviewed step (Settings → Deploy account), never folded in here.
  if (!deployed && isDeployFirstAccount(input.account)) {
    throw isDeployableBraavos(input.account)
      ? new UndeployedBraavosError()
      : new UndeployedPqAccountError();
  }
  const { deploymentFee, fee } = await estimateInvokeAndDeployment(runtimeRpc, {
    ...input,
    deployed,
  });
  const requiresDeployment = !deployed;
  const totalFee = requiresDeployment
    ? fee && deploymentFee
      ? sumFeeEstimates(fee, deploymentFee)
      : null
    : fee;
  return {
    deploymentFee,
    deploymentFeeEstimateFailed: requiresDeployment && deploymentFee === null,
    fee,
    feeEstimateFailed: fee === null,
    requiresDeployment,
    totalFee,
  };
};
