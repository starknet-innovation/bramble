/** Explicit account-deployment fee review and submission. */

import type { WalletPreferencesStore } from "@bramble/settings/preferences";
import { IndeterminateRpcWriteError } from "@bramble/starknet/provider";
import type { FeeEstimate, StarkHashSigner } from "@bramble/starknet/rpc";
import { failedSubmissionDeployment } from "@bramble/starknet/rpc-submit";
import type { ActivityLog } from "@bramble/transactions/activity";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import type { StarknetNetworkId } from "@bramble/wallet-model/networks";
import { STARKNET_NETWORKS } from "@bramble/wallet-model/networks";
import { submissionUnknownResponse } from "@bramble/wallet-protocol/submission-unknown";
import type { RuntimeRpc } from "../runtime/runtime-rpc";
import { networkRpcUrls } from "../runtime/runtime-state";
import type { RuntimeResponse } from "../runtime/runtime-types";
import { recordSubmittedActivity } from "../transactions/activity-recording";
import { requiredFeeReview } from "../transactions/fee-review";

type AccountDeploymentDeps = {
  readonly activity: ActivityLog;
  readonly preferencesStore: WalletPreferencesStore;
  readonly runtimeRpc: RuntimeRpc;
};

/** The Activity summary every account deployment is recorded under. */
export const DEPLOY_ACTIVITY_SUMMARY = "Deploy account contract";

/**
 * Records an account deployment in Activity: the explicit deploy, or the one a
 * send from an undeployed account ran first (mc-wallet 712). The hash is the
 * accepted DEPLOY_ACCOUNT; the reconciler settles its status as for any row.
 */
const recordAccountDeployment = (
  activity: ActivityLog,
  input: {
    readonly accountId: string;
    readonly hash: string;
    readonly networkId: StarknetNetworkId;
  },
): Promise<void> =>
  recordSubmittedActivity(activity, {
    accountId: input.accountId,
    hash: input.hash,
    kind: "deploy",
    networkId: input.networkId,
    summary: DEPLOY_ACTIVITY_SUMMARY,
  });

/**
 * Records the deployment a send from an undeployed account ran first: `source`
 * is the accepted deployment's hash on success, or the submission's failure,
 * which names the accepted deployment when the invoke after it failed or lost
 * its reply (its fee is spent either way). Resolves at once when no deployment
 * was accepted.
 */
export const recordAutoDeployment = (
  activity: ActivityLog,
  account: AccountRef,
  source: unknown,
): Promise<void> => {
  const hash = typeof source === "string" ? source : failedSubmissionDeployment(source);
  return hash === undefined
    ? Promise.resolve()
    : recordAccountDeployment(activity, {
        accountId: account.id,
        hash,
        networkId: account.networkId,
      });
};

/**
 * How a failed explicit deployment answers. A lost reply, or one naming
 * another hash (`IndeterminateRpcWriteError`), may still land: the hash the
 * vault signed, reported before anything was sent, is recorded in Activity,
 * where the reconciler settles it, and returned with the submission-unknown
 * answer. Recording replaces a row with the same hash, so a retry that signs
 * the same deployment leaves one row. Any other failure sent nothing and is
 * rethrown.
 */
export const failedAccountDeployment = async (
  activity: ActivityLog,
  account: AccountRef,
  error: unknown,
  signedHash: string | undefined,
): Promise<RuntimeResponse> => {
  if (!(error instanceof IndeterminateRpcWriteError)) throw error;
  if (signedHash !== undefined) {
    await recordAccountDeployment(activity, {
      accountId: account.id,
      hash: signedHash,
      networkId: account.networkId,
    });
  }
  return submissionUnknownResponse(error.message, signedHash);
};

// An account already deployed is refused by name before anything is estimated or
// signed: estimating a deployment for it fails, and that failure read as
// "Couldn't estimate the network fee", which is not why (mc-wallet 712). A
// failed status read is not a verdict, so the deploy path decides as before.
const alreadyDeployed = (
  deps: AccountDeploymentDeps,
  account: AccountRef,
  rpcUrls: readonly string[],
): Promise<boolean> =>
  deps.runtimeRpc
    .getDeploymentStatus({ accountAddress: account.address, rpcUrls })
    .then((deployed) => deployed === true)
    .catch(() => false);

/**
 * Reviews first, then submits only under the fee echoed by the confirmation.
 * An account the node already reports deployed is refused with
 * "account already deployed" before anything is estimated or signed. A lost
 * reply answers submission-unknown with the signed hash, recorded in Activity
 * ({@link failedAccountDeployment}).
 */
export const submitReviewedAccountDeployment = async (
  deps: AccountDeploymentDeps,
  input: {
    readonly account: AccountRef;
    readonly isAuthorized: () => boolean;
    readonly networkId: StarknetNetworkId;
    readonly reviewedFee?: FeeEstimate;
    readonly signHash: StarkHashSigner;
  },
): Promise<RuntimeResponse> => {
  const rpcUrls = networkRpcUrls(
    STARKNET_NETWORKS[input.networkId],
    await deps.preferencesStore.read(),
  );
  if (await alreadyDeployed(deps, input.account, rpcUrls)) {
    return { error: "account already deployed" };
  }
  if (!input.reviewedFee) {
    return requiredFeeReview(() => {
      if (!deps.runtimeRpc.estimateAccountDeploymentFee) {
        return Promise.reject(new Error("deployment fee estimation unavailable"));
      }
      return deps.runtimeRpc.estimateAccountDeploymentFee({
        account: input.account,
        rpcUrls,
        signHash: input.signHash,
      });
    });
  }
  let signedHash: string | undefined;
  let result: Awaited<ReturnType<RuntimeRpc["submitAccountDeployment"]>>;
  try {
    result = await deps.runtimeRpc.submitAccountDeployment({
      account: input.account,
      isAuthorized: input.isAuthorized,
      // Before it is sent, so a lost reply still names the deployment.
      onSigned: async (signed) => {
        signedHash = signed.transactionHash;
      },
      reviewedFee: input.reviewedFee,
      rpcUrls,
      signHash: input.signHash,
    });
  } catch (error) {
    return failedAccountDeployment(deps.activity, input.account, error, signedHash);
  }
  await recordAccountDeployment(deps.activity, {
    accountId: input.account.id,
    hash: result.transactionHash,
    networkId: input.networkId,
  });
  return { ok: true, transactionHash: result.transactionHash };
};
