/**
 * First deployment of a protected account created with quantum protection on
 * (issue 1140). Its address is the post-quantum class's, so the OpenZeppelin
 * deploy would refuse it on the address check; it deploys through
 * `@bramble/starknet/pq-deployment` instead, signed by the vault's full
 * account signer (Stark and post-quantum halves).
 *
 * Same contract as the ordinary deploy: review first, then submit only under
 * the reviewed fee, and never sign once the session that reviewed it has
 * changed. An account the node already reports deployed is refused by name.
 */
import { WalletError } from "@bramble/core/errors";
import type { WalletPreferencesStore } from "@bramble/settings/preferences";
import type { FeeEstimate } from "@bramble/starknet/fee-bounds";
import {
  estimatePqDeploymentFee,
  type PqDeployableAccount,
  submitPqDeployment,
} from "@bramble/starknet/pq-deployment";
import type { ActivityLog } from "@bramble/transactions/activity";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import { STARKNET_NETWORKS } from "@bramble/wallet-model/networks";
import type { PqSignerRef } from "@bramble/wallet-model/post-quantum";
import type { RuntimeRpc } from "../runtime/runtime-rpc";
import { networkRpcUrls } from "../runtime/runtime-state";
import type { RuntimeResponse } from "../runtime/runtime-types";
import { recordSubmittedActivity } from "../transactions/activity-recording";
import { requiredFeeReview } from "../transactions/fee-review";
import { DEPLOY_ACTIVITY_SUMMARY, failedAccountDeployment } from "./deployment-ops";
import type { WalletStatusReader } from "./wallet-reader";

/** The deployment functions, injectable so tests never reach a node. */
export type PqDeploymentRpc = {
  readonly estimate: typeof estimatePqDeploymentFee;
  readonly submit: typeof submitPqDeployment;
};

const DEFAULT_RPC: PqDeploymentRpc = {
  estimate: estimatePqDeploymentFee,
  submit: submitPqDeployment,
};

/** The vault reads the protected-account deploy needs. */
type PqDeployWallet = Pick<WalletStatusReader, "readPqSigners" | "signAccountHash">;

/** What the protected-account deploy reads; `DeployAccountDeps` satisfies it. */
export type PqDeployDeps = {
  readonly activity: ActivityLog;
  readonly pqDeploymentRpc?: PqDeploymentRpc;
  readonly preferencesStore: WalletPreferencesStore;
  readonly runtimeRpc: Pick<RuntimeRpc, "getDeploymentStatus">;
  readonly wallet: PqDeployWallet;
};

/**
 * The signer of an account created protected, or null for every other account
 * (including one protected later by an in-place upgrade, which is already
 * deployed). A failed read is null: the ordinary deploy then refuses the
 * address on its own check.
 */
export const createdPqSigner = async (
  wallet: PqDeployWallet,
  accountId: string,
  vaultPassphrase: string,
): Promise<PqSignerRef | null> => {
  const signers = await wallet.readPqSigners?.(vaultPassphrase).catch(() => null);
  const signer = signers?.[accountId];
  return signer?.origin === "created" ? signer : null;
};

/**
 * Reviews (no `reviewedFee`) or submits the first deployment of a created
 * protected account. A lost reply answers submission-unknown with the signed
 * hash, recorded in Activity, as for the ordinary deploy.
 */
export const submitReviewedPqDeployment = async (
  deps: PqDeployDeps,
  input: {
    readonly account: AccountRef;
    readonly isAuthorized: () => boolean;
    readonly reviewedFee?: FeeEstimate;
    readonly signer: PqSignerRef;
    readonly vaultPassphrase: string;
  },
): Promise<RuntimeResponse> => {
  const { account, isAuthorized, signer } = input;
  const signAccountHash = deps.wallet.signAccountHash;
  if (!signAccountHash) return { error: "Quantum protection isn't available for this account" };
  const rpc = deps.pqDeploymentRpc ?? DEFAULT_RPC;
  const rpcUrls = networkRpcUrls(
    STARKNET_NETWORKS[account.networkId],
    await deps.preferencesStore.read(),
  );
  const deployed = await deps.runtimeRpc
    .getDeploymentStatus({ accountAddress: account.address, rpcUrls })
    .catch(() => false);
  if (deployed === true) return { error: "account already deployed" };
  const deployable: PqDeployableAccount = {
    account,
    mode: signer.mode,
    pqClassHash: account.classHash,
    pqPublicKey: signer.publicKey,
    scheme: signer.scheme,
  };
  const sign = async (messageHash: string): Promise<readonly string[]> => {
    if (!isAuthorized()) throw new WalletError("wallet locked");
    const signature = await signAccountHash({
      accountId: account.id,
      messageHash,
      vaultPassphrase: input.vaultPassphrase,
    });
    // Signing takes seconds: a lock or re-unlock meanwhile voids the
    // signature here, before starknet.js sends it.
    if (!isAuthorized()) throw new WalletError("wallet locked");
    return signature;
  };
  if (!input.reviewedFee) {
    return requiredFeeReview(() => rpc.estimate(deployable, rpcUrls, sign));
  }
  let signedHash: string | undefined;
  let hash: string;
  try {
    hash = await rpc.submit(
      {
        ...deployable,
        isAuthorized,
        // Before it is sent, so a lost reply still names the deployment.
        onSigned: async (signed) => {
          signedHash = signed.transactionHash;
        },
        reviewedFee: input.reviewedFee,
        signAccountHash: sign,
      },
      rpcUrls,
    );
  } catch (error) {
    return failedAccountDeployment(deps.activity, account, error, signedHash);
  }
  await recordSubmittedActivity(deps.activity, {
    accountId: account.id,
    hash,
    kind: "deploy",
    networkId: account.networkId,
    summary: DEPLOY_ACTIVITY_SUMMARY,
  });
  return { ok: true, transactionHash: hash };
};
