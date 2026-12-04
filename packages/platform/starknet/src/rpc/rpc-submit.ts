/**
 * Non-retriable Starknet invoke submission through a Krusty-backed account.
 */

import { WalletError } from "@bramble/core/errors";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import { STARKNET_NETWORKS } from "@bramble/wallet-model/networks";
import type { PqScheme } from "@bramble/wallet-model/post-quantum";
import type { Strk20Proof } from "@bramble/wallet-protocol/strk20";
import { type Account, type Call, num, type RpcProvider } from "starknet";
import { type PqAccountHashSigner, pqStarknetAccount } from "../accounts/post-quantum-account";
import {
  ensureAccountDeployed,
  isCompatibleAccountDeployed,
  refuseUndeployedBraavos,
} from "../transactions/deployment";
import {
  authorizedSpendFor,
  exceedsReviewedFee,
  type FeeEstimate,
  type FeeSpeed,
  scaleFeeBounds,
} from "./fee-bounds";
import { estimateExactInvokeFee } from "./invoke-fee";
import {
  argentQueryAccount,
  IndeterminateRpcWriteError,
  krustyAccount,
  matchingAcceptedRpcWriteHash,
  type StarkHashSigner,
  withRpcWrite,
} from "./provider";

/**
 * Fee speed control: standard signs the bounds the node's estimate implies,
 * fast scales them up for faster inclusion. Defined in `./fee-bounds`, where
 * the scale itself lives, and re-exported here because this is the surface
 * callers already import their submission types from.
 */
export type { FeeSpeed };

/**
 * Inputs for submitting one or more invoke calls.
 */
export type InvokeInput = {
  readonly account: AccountRef;
  readonly calls: readonly Call[];
  /** Live authorization checked immediately before each on-chain mutation. */
  readonly isAuthorized?: () => boolean;
  /** Optional SNIP-36 proof (a STRK20 pool proof or a dapp's app proof) sent with the invoke. */
  readonly proof?: Strk20Proof;
  /**
   * The fee estimate this submission was reviewed against — the exact figure a
   * user was shown before consenting, which for a `fast` review is the figure
   * that lane's scaled bounds imply and not the node's headline quote.
   * This is mandatory and turns that figure into a ceiling:
   * {@link submitInvokeTransaction} re-estimates, refuses when the spend the
   * bounds it is about to sign would authorise has outrun
   * {@link REVIEWED_FEE_HEADROOM}, and then signs exactly those bounds.
   *
   * If absent, the submit boundary fails closed before touching the network.
   */
  readonly reviewedFee?: FeeEstimate;
  /** Separately reviewed ceiling for an automatic account deployment. */
  readonly reviewedDeploymentFee?: FeeEstimate;
  readonly rpcUrls: readonly string[];
  readonly signHash: StarkHashSigner;
  /**
   * A protected account's post-quantum signer (issue 1140). When present the
   * transaction is signed by `signAccountHash` (the full
   * `[1, scheme, (r, s)?, ...pq]` array, never `signHash`) and its fee
   * includes the post-quantum validation gas.
   */
  readonly pq?: {
    readonly scheme: PqScheme;
    readonly signAccountHash: PqAccountHashSigner;
  };
  readonly speed?: FeeSpeed;
  /**
   * Journal hook for callers that must be able to resolve a send whose answer
   * is lost. When present, the invoke's nonce is pinned before signing, and
   * this is awaited with the signed transaction hash, that nonce, and the
   * sender each time the invoke is signed and before it is sent — so
   * whatever it persists already names the exact transaction by the time it
   * can reach the network. A rejection here aborts the submission before
   * anything is sent: a `WalletError` surfaces unchanged, anything else as
   * {@link INVOKE_NOT_JOURNALED}, and neither puts the endpoint on cooldown.
   * Deployment signatures are not journaled; only the invoke's are.
   */
  readonly onSigned?: (signed: SignedInvoke) => Promise<void>;
};

/**
 * The public identity of a signed invoke, reported to
 * {@link InvokeInput.onSigned} before it is sent: enough to look the
 * transaction up later, and to prove it can no longer land once the sender's
 * nonce has moved past `nonce` without it. It carries only public identifiers.
 */
export type SignedInvoke = {
  readonly nonce: string;
  readonly senderAddress: string;
  readonly transactionHash: string;
};

/**
 * Generic invoke submission result.
 */
export type InvokeSubmission = {
  readonly calls: readonly Call[];
  /**
   * The DEPLOY_ACCOUNT this submission sent first, set only when the account
   * was undeployed and its deployment was accepted before the invoke went out,
   * so the caller can record it in Activity (mc-wallet 712).
   */
  readonly deploymentTransactionHash?: string;
  readonly transactionHash: string;
};

/**
 * Refusal shown when a submission would sign for more than the user reviewed.
 * Exported so the surfaces that present it, and the tests that pin it, name the
 * same string rather than three approximations of it.
 */
export const REVIEWED_FEE_EXCEEDED =
  "The network fee for this transaction rose above the amount you reviewed. Nothing was submitted — review it again.";

/**
 * Determinate refusal when an invoke's journal could not record it before
 * sending. Nothing was sent, so the caller may release any state it holds.
 */
export const INVOKE_NOT_JOURNALED =
  "The transaction could not be recorded before sending. Nothing was submitted — try again.";

/**
 * Refusal shared by invoke callers missing an exact user-reviewed fee ceiling;
 * the submit boundary throws this before signing or broadcasting.
 */
export const REVIEWED_FEE_REQUIRED =
  "The network fee was not reviewed. Nothing was submitted — review the transaction again.";

// Settles the resource bounds this submission will sign. A reviewed fee is
// mandatory. The estimate is taken HERE and the
// bounds are passed explicitly even at standard speed. That is the point of the
// exercise: a ceiling checked against one estimate while starknet.js quietly
// signs bounds from a second one it took itself would bind nothing. One
// estimate, scaled for the chosen speed, checked in the scaled form, and then
// signed — checking before the scaling would compare a figure this lane has
// already decided not to sign.
const settledResourceBounds = async (
  estimatingAccount: Account,
  account: AccountRef,
  calls: readonly Call[],
  proof: Strk20Proof | undefined,
  deployed: boolean,
  speed: FeeSpeed,
  reviewedFee: FeeEstimate | undefined,
  skipValidate: boolean,
  pqScheme?: PqScheme,
): Promise<unknown> => {
  if (!reviewedFee) {
    throw new WalletError(REVIEWED_FEE_REQUIRED);
  }
  const estimate = await estimateExactInvokeFee(
    estimatingAccount,
    account,
    calls,
    proof,
    deployed,
    skipValidate,
    pqScheme,
  );
  const authorized = authorizedSpendFor(estimate, speed);
  if (!authorized || exceedsReviewedFee(reviewedFee, authorized)) {
    throw new WalletError(REVIEWED_FEE_EXCEEDED);
  }
  return speed === "fast" ? scaleFeeBounds(estimate.resourceBounds) : estimate.resourceBounds;
};

const invokeEstimatingAccount = (
  provider: RpcProvider,
  account: AccountRef,
  submittingAccount: Account,
): { readonly account: Account; readonly skipValidate: boolean } =>
  account.accountContractType === "argent"
    ? { account: argentQueryAccount(provider, account), skipValidate: false }
    : { account: submittingAccount, skipValidate: true };

const assertAuthorized = (isAuthorized: (() => boolean) | undefined): void => {
  if (isAuthorized?.() === false) {
    throw new WalletError("wallet locked");
  }
};

// Journal state for one submission. `pin` reads the nonce the invoke will be
// signed with — pinned rather than left to starknet.js, which reads the same
// nonce but silently signs with 0 when that read fails — and `arm` opens the
// journal only for the invoke itself, after estimation and any deployment have
// signed, so what `record` persists names the transaction that is sent.
const invokeJournal = (onSigned: InvokeInput["onSigned"], senderAddress: string) => {
  let pinned: string | undefined;
  let armed: string | undefined;
  return {
    arm: (): void => {
      armed = pinned;
    },
    pin: async (signer: Account): Promise<{ readonly nonce?: string }> => {
      if (!onSigned) {
        return {};
      }
      pinned = num.toHex(await signer.getNonce());
      return { nonce: pinned };
    },
    record: async (transactionHash: string): Promise<void> => {
      if (!onSigned || armed === undefined) {
        return;
      }
      await onSigned({ nonce: armed, senderAddress, transactionHash }).catch((error: unknown) => {
        // A local journal failure is not the endpoint's fault: keep it
        // determinate so it neither reads as transport ambiguity nor cools
        // down a healthy RPC.
        throw error instanceof WalletError ? error : new WalletError(INVOKE_NOT_JOURNALED);
      });
    },
  };
};

// Names the deployment a send ran first, so the caller can record it.
const withDeployment = (
  deployment: { readonly transactionHash: string } | null,
  submission: InvokeSubmission,
): InvokeSubmission =>
  deployment
    ? { ...submission, deploymentTransactionHash: deployment.transactionHash }
    : submission;

// The accepted deployment each post-deployment failure carries, keyed by the
// error object itself, so a caller can record the deployment whose fee is spent.
const failedSubmissionDeployments = new WeakMap<object, string>();

/**
 * The accepted DEPLOY_ACCOUNT a failed {@link submitInvokeTransaction} sent
 * before its invoke failed or lost its reply, or undefined when it deployed
 * nothing. Only an error this module raised after an accepted deployment
 * carries one, so a caller can record that deployment, and the fee it paid,
 * whatever happened to the invoke (mc-wallet 712 review).
 */
export const failedSubmissionDeployment = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null ? failedSubmissionDeployments.get(error) : undefined;

/**
 * Marks `failure` as raised after the accepted deployment `deploymentHash`, for
 * {@link failedSubmissionDeployment}, and returns it. For a submit path of its
 * own (a declaration) that deploys first; only call it once that deployment
 * was accepted.
 */
export const markDeploymentFailure = <E extends object>(failure: E, deploymentHash: string): E => {
  failedSubmissionDeployments.set(failure, deploymentHash);
  return failure;
};

/**
 * The failure of an invoke sent after an accepted automatic deployment. It
 * names the deployment, whose fee is spent, and carries its hash for
 * {@link failedSubmissionDeployment}. A lost invoke reply stays indeterminate,
 * so callers never offer a blind retry of a transaction that may already be on
 * chain (audit #173). Exported for callers' tests; production code reaches it
 * only through {@link submitInvokeTransaction}.
 */
export const postDeploymentFailure = (deploymentHash: string, error: unknown): WalletError => {
  const message = `Account deployment ${deploymentHash} completed, but the following transaction could not be confirmed. Check on-chain state before retrying.`;
  const failure =
    error instanceof IndeterminateRpcWriteError
      ? new IndeterminateRpcWriteError(message)
      : new WalletError(message);
  return markDeploymentFailure(failure, deploymentHash);
};

/**
 * Signs and submits generic Starknet invoke calls exactly once after selecting
 * a chain-matching RPC endpoint. Once submission starts, transport ambiguity
 * is returned to the caller and never replayed against a fallback endpoint.
 *
 * With `reviewedFee`, the figure the user consented to is a ceiling. The
 * submission-time estimate is turned into the bounds this speed would sign, the
 * spend those bounds authorise is compared against the reviewed figure, and the
 * send is refused — before anything is signed or broadcast — when it has risen
 * past {@link REVIEWED_FEE_HEADROOM} or when the bounds cannot be read well
 * enough to state what they authorise. The bounds then signed are the exact
 * bounds that were checked, on both the standard and the `fast` lane, so the
 * ceiling holds over the transaction that actually goes out and the signed
 * authority never exceeds the reviewed figure by more than the headroom.
 *
 * A missing reviewed fee is refused before endpoint selection. If automatic
 * deployment is needed, invoke bounds are settled first against an ordered
 * deploy-then-invoke simulation, so no fee refusal can occur after deployment.
 * Any later failure reports the accepted deployment hash rather than hiding a
 * durable side effect behind a generic transfer failure.
 */
// The account that signs this invoke: the vault's full post-quantum signer for
// a protected account, the Stark signer otherwise. `onSigned` runs after each
// signature, before anything is sent.
const signingAccount = (
  provider: RpcProvider,
  account: AccountRef,
  pq: InvokeInput["pq"],
  signHash: StarkHashSigner,
  onSigned: (messageHash: string) => Promise<void>,
): Account => {
  const after = async <T>(messageHash: string, signature: T): Promise<T> => {
    await onSigned(messageHash);
    return signature;
  };
  return pq
    ? pqStarknetAccount(provider, account.address, account.publicKeyX, async (messageHash) =>
        after(messageHash, await pq.signAccountHash(messageHash)),
      )
    : krustyAccount(provider, account, async (messageHash) =>
        after(messageHash, await signHash(messageHash)),
      );
};

export const submitInvokeTransaction = async (
  {
    account,
    calls,
    isAuthorized,
    proof,
    reviewedDeploymentFee,
    reviewedFee,
    rpcUrls,
    signHash,
    speed = "standard",
    onSigned,
    pq,
  }: InvokeInput,
  makeProvider?: (nodeUrl: string) => RpcProvider,
): Promise<InvokeSubmission> => {
  if (calls.length === 0) {
    throw new WalletError("No calls to submit");
  }
  if (!reviewedFee) {
    throw new WalletError(REVIEWED_FEE_REQUIRED);
  }
  return withRpcWrite(
    rpcUrls,
    STARKNET_NETWORKS[account.networkId].chainId,
    async (provider) => {
      const capturedTransactionHashes: string[] = [];
      const journal = invokeJournal(onSigned, account.address);
      const starknetAccount = signingAccount(
        provider,
        account,
        pq,
        signHash,
        async (messageHash) => {
          capturedTransactionHashes.push(messageHash);
          await journal.record(messageHash);
        },
      );
      const estimating = invokeEstimatingAccount(provider, account, starknetAccount);
      const deployed = await isCompatibleAccountDeployed(provider, account);
      refuseUndeployedBraavos(account, deployed);
      const resourceBounds = await settledResourceBounds(
        estimating.account,
        account,
        calls,
        proof,
        deployed,
        speed,
        reviewedFee,
        estimating.skipValidate,
        pq?.scheme,
      );
      const deployment = deployed
        ? null
        : await ensureAccountDeployed(
            provider,
            starknetAccount,
            account,
            reviewedDeploymentFee,
            () => capturedTransactionHashes[0],
            isAuthorized,
          );
      const invokeHashIndex = capturedTransactionHashes.length;
      try {
        // The nonce read runs inside the deployment-aware handler: if it fails
        // right after a fresh deployment, the user must still learn that the
        // deployment (and its fee) went through (mc-wallet #474 item 3).
        const details = {
          ...(await journal.pin(starknetAccount)),
          ...(resourceBounds === null ? {} : { resourceBounds }),
          ...(proof ? { proof: proof.data, proofFacts: [...proof.proof_facts] } : {}),
          tip: "0x0",
        };
        assertAuthorized(isAuthorized);
        journal.arm();
        const result = await starknetAccount.execute(
          [...calls],
          details as Parameters<Account["execute"]>[1],
        );
        return withDeployment(deployment, {
          calls,
          transactionHash: matchingAcceptedRpcWriteHash(
            result.transaction_hash,
            capturedTransactionHashes[invokeHashIndex],
          ),
        });
      } catch (error) {
        throw deployment ? postDeploymentFailure(deployment.transactionHash, error) : error;
      }
    },
    makeProvider,
  );
};
