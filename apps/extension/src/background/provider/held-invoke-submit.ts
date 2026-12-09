/**
 * Chooses the STRK invoke, the STRK20 pool lane, or a gasless fee the user
 * picked. The gasless lane does not fall back to STRK.
 */

import { WalletError } from "@bramble/core/errors";
import type { MultisigStore } from "@bramble/multisig/repository";
import type { PriceService } from "@bramble/portfolio/prices";
import type { WalletPreferences, WalletPreferencesStore } from "@bramble/settings/preferences";
import type { StarkHashSigner } from "@bramble/starknet/provider";
import type { FeeEstimate } from "@bramble/starknet/rpc";
import type { ActivityLog } from "@bramble/transactions/activity";
import type { AllowanceStore } from "@bramble/transactions/allowance-store";
import type { GaslessFeeOffer } from "@bramble/transactions/gasless-request";
import type { RelaySignatureLog } from "@bramble/transactions/relay-signatures";
import { UNDEPLOYED_BRAAVOS_REFUSAL } from "@bramble/wallet-model/account-families";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import type { Call } from "starknet";
import type { WalletStatusReader } from "../accounts/wallet-reader";
import type { ApprovalContext } from "../approvals/approval-context";
import type { ApprovalPayload } from "../approvals/approvals";
import type { LedgerSignQueue } from "../ledger/ledger-sign-queue";
import type { MultisigOriginGrantStore } from "../provider/multisig-grants";
import type { RuntimeRpc } from "../runtime/runtime-rpc";
import type { PassiveUnlockSession } from "../runtime/session";
import { executeReviewedGasless } from "../transactions/gasless-review";
import { recordRequiredRelaySignature } from "../transactions/relay-record";

/**
 * Dependencies needed to execute a held invoke approval once the user signs off.
 */
export type InvokeExecuteDeps = {
  readonly activity: ActivityLog;
  readonly allowanceStore: AllowanceStore;
  /**
   * Panel round-trip queue for keyless Ledger accounts. Optional so partial test
   * stubs stay valid; a Ledger invoke with no queue wired fails closed.
   */
  readonly ledgerSignQueue?: LedgerSignQueue;
  /**
   * Watched shared accounts, read into the trusted set for the execution-time
   * lookalike check (Sherlock 140). Omitted, that check skips them.
   */
  readonly multisigGrants?: MultisigOriginGrantStore;
  readonly multisigStore?: Pick<MultisigStore, "listMultisigs" | "upsertIntent">;
  readonly preferencesStore: WalletPreferencesStore;
  /** Fiat prices for a gasless fee the user chose. Absent in narrow test doubles. */
  readonly prices?: PriceService;
  /**
   * Outside-execution rows. A gasless submit records its nonce here before
   * posting, and refuses to post when the row cannot be stored.
   */
  readonly relaySignatures?: Pick<RelaySignatureLog, "list" | "record">;
  readonly runtimeRpc: RuntimeRpc;
  /**
   * Non-renewing session view: the user's approval click already renewed the
   * window, so executing the held calls must not renew it for the dapp.
   */
  readonly session: PassiveUnlockSession;
  readonly wallet: WalletStatusReader;
};

/**
 * A user-approved invoke as execution receives it. The fees are the figures the
 * card bound; `reviewedThreshold` is the multisig threshold the card reviewed.
 */
export type ReviewedInvokeApproval = {
  readonly context?: ApprovalContext;
  readonly gaslessFee?: GaslessFeeOffer;
  readonly origin: string;
  readonly payload: ApprovalPayload;
  readonly reviewedFee?: FeeEstimate;
  /** The reviewed deployment half, when the account deploys before the calls. */
  readonly reviewedDeploymentFee?: FeeEstimate;
  readonly reviewedThreshold?: number;
};

/**
 * The reviewed figures, each the ceiling at its own submit boundary: the invoke
 * fee, and the deployment fee when the account deploys before the calls.
 */
export const reviewedCeiling = (approval: {
  readonly reviewedDeploymentFee?: FeeEstimate;
  readonly reviewedFee?: FeeEstimate;
}) => ({
  ...(approval.reviewedFee ? { reviewedFee: approval.reviewedFee } : {}),
  ...(approval.reviewedDeploymentFee
    ? { reviewedDeploymentFee: approval.reviewedDeploymentFee }
    : {}),
});

// A protected account's full signer, as the gasless lane takes it; nothing
// for an ordinary account. Throws while its turn-on is pending.
const protectedSignerField = async (context: {
  readonly protectedSigner?: () => Promise<
    ((messageHash: string) => Promise<readonly string[]>) | null
  >;
}): Promise<{ readonly signAccountHash?: (messageHash: string) => Promise<readonly string[]> }> => {
  const signAccountHash = (await context.protectedSigner?.()) ?? null;
  return signAccountHash === null ? {} : { signAccountHash };
};

/**
 * Submits the held calls on the lane the approval selected.
 */
export const submitHeldInvoke = async (input: {
  readonly account: AccountRef;
  readonly approval: {
    readonly gaslessFee?: GaslessFeeOffer;
    readonly payload: ApprovalPayload;
    readonly reviewedFee?: FeeEstimate;
  };
  readonly calls: readonly Call[];
  readonly ceiling: {
    readonly reviewedDeploymentFee?: FeeEstimate;
    readonly reviewedFee?: FeeEstimate;
  };
  readonly context: {
    /** A protected account's full signer, or null; see `strk20AccountContext`. */
    readonly protectedSigner?: () => Promise<
      ((messageHash: string) => Promise<readonly string[]>) | null
    >;
    readonly signHash: StarkHashSigner;
  };
  readonly deps: InvokeExecuteDeps;
  readonly poolProof: ApprovalPayload["proof"];
  /** Site the outside-execution row is attributed to. Wallet sends use Bramble. */
  readonly origin?: string;
  readonly preferences: WalletPreferences;
  readonly rememberHash: (hash: string) => void;
  readonly rpcUrls: readonly string[];
  readonly runtimeRpc: RuntimeRpc;
  readonly strk20: {
    readonly submitPrepared: (value: never) => Promise<{ readonly transactionHash: string }>;
  };
  readonly unlocked: () => boolean;
}): Promise<{
  readonly deploymentTransactionHash?: string;
  readonly transactionHash: string;
  readonly userFee?: {
    readonly amount: string;
    readonly token: string;
    readonly tokenAddress: string;
  };
}> => {
  const gaslessFee = input.approval.gaslessFee;
  // The gasless relay is given the calls only. A SNIP-36 proof, pool or not,
  // would be dropped, so a choice on a proof-bearing invoke is refused.
  if (gaslessFee && (input.poolProof !== undefined || input.approval.payload.proof !== undefined)) {
    throw new WalletError("Paying the network fee in another token is unavailable.");
  }
  // Only the public lane deploys an account before its calls. A reviewed
  // deployment on the pool or gasless lane would be dropped, so it is refused.
  if (input.ceiling.reviewedDeploymentFee && (input.poolProof || gaslessFee)) {
    throw new WalletError(UNDEPLOYED_BRAAVOS_REFUSAL);
  }
  if (input.poolProof) {
    return input.strk20.submitPrepared({
      ...input.context,
      calls: input.calls,
      proof: input.poolProof,
      ...input.ceiling,
    } as never);
  }
  const prices = input.deps.prices;
  if (gaslessFee && prices) {
    return executeReviewedGasless({
      account: input.account,
      ...(await protectedSignerField(input.context)),
      beforeExecute: async (signed) => {
        await recordRequiredRelaySignature(input.deps.relaySignatures, {
          account: {
            accountContractType: input.account.accountContractType,
            id: input.account.id,
            networkId: input.account.networkId,
          },
          messageHash: signed.messageHash,
          origin: input.origin ?? "Bramble",
          typedData: signed.typedData,
          userFee: {
            amount: signed.userFee.amount,
            decimals: gaslessFee.decimals,
            token: gaslessFee.label,
          },
        });
      },
      calls: input.calls,
      gaslessFee,
      isAuthorized: input.unlocked,
      preferences: input.preferences,
      prices,
      signHash: input.context.signHash,
      strkFee: input.approval.reviewedFee ?? null,
    });
  }
  return input.runtimeRpc.submitInvokeTransaction({
    account: input.account,
    calls: input.calls,
    ...input.ceiling,
    isAuthorized: input.unlocked,
    onSigned: async (signed) => {
      input.rememberHash(signed.transactionHash);
    },
    ...(input.approval.payload.proof ? { proof: input.approval.payload.proof } : {}),
    rpcUrls: input.rpcUrls,
    signHash: input.context.signHash,
  });
};
