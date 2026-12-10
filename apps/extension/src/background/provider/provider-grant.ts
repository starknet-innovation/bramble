/**
 * Grant resolution for dapp requests: maps an origin's grant to its account on
 * the active network, failing closed on a locked wallet or a revoked grant.
 * Split from provider-ops.ts on the size budget; single source for the dapp
 * handlers and the held-approval executor so the fail-closed ordering never
 * drifts between them.
 */

import type { WalletPreferences, WalletPreferencesStore } from "@bramble/settings/preferences";
import type { ActivityLog } from "@bramble/transactions/activity";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import type { Call } from "starknet";
import { invokeReviewSigners } from "../accounts/post-quantum-signing";
import type { PqGuardDeps } from "../accounts/pq-guard";
import type { WalletStatusReader } from "../accounts/wallet-reader";
import type { ApprovalContext } from "../approvals/approval-context";
import type { ApprovalPayload, ApprovalQueue } from "../approvals/approvals";
import type { InvokeFeeReviewTarget } from "../approvals/invoke-fee-review";
import { promptReconnectForStaleGrant } from "../approvals/reconnect-prompt";
import type { AccountHashSignerDeps } from "../ledger/account-hash-signer";
import { vaultAccountAddresses } from "../runtime/runtime-state";
import { captureSessionAuthorization, type PassiveUnlockSession } from "../runtime/session";
import {
  type TrustedRecipientDeps,
  type TrustedRecipientSources,
  withTrustedRecipients,
} from "../transactions/trusted-recipients";

/**
 * The active-network account resolved for an origin's live connection grant,
 * together with the passphrase and preferences read while resolving it. The
 * preferences carry the address-poisoning trust inputs (the user's own
 * accounts and paid recipients, audit #163) so every dapp route that judges a
 * recipient uses the same trusted set as the wallet's own sends.
 */
export type ResolvedOriginAccount = {
  readonly account: AccountRef;
  readonly passphrase: string;
  readonly preferences: WalletPreferences & TrustedRecipientSources;
};

/**
 * Dependencies needed to resolve an origin's active-network account. Both the
 * dapp handlers and the held-approval executor satisfy this shape.
 */
type GrantResolverDeps = {
  /** Read only for the address-poisoning trust inputs (paid recipients). */
  readonly activity: Pick<ActivityLog, "list">;
  /**
   * Optional: fresh dapp requests queue a reconnect prompt through it when a
   * formerly granted origin no longer resolves. The held-approval executor
   * omits it (and pins `expected`), so post-consent execution never prompts.
   */
  readonly approvals?: ApprovalQueue;
  /** Optional: watched shared accounts also count as the user's own. */
  readonly multisigStore?: TrustedRecipientDeps["multisigStore"];
  readonly preferencesStore: WalletPreferencesStore;
  readonly session: PassiveUnlockSession;
  readonly wallet: WalletStatusReader;
};

// A presented multisig owns the origin for this request, so the vault account
// must not sign or estimate in its place.
const presentedMultisigBlocksSingleSigner = (
  preferences: { readonly activeNetworkId: string; readonly selectedMultisigId?: string },
  expected: ApprovalContext | undefined,
): boolean =>
  preferences.selectedMultisigId?.startsWith(`${preferences.activeNetworkId}:`) === true &&
  (expected === undefined || expected.accountId === preferences.selectedMultisigId);

/**
 * Resolves the account an origin's grant currently maps to on the active
 * network, or an error response the caller returns directly. A locked wallet
 * or a revoked grant fails safely; a fresh request (no pinned context) from a
 * formerly granted origin also queues a reconnect prompt beside the refusal.
 * Single source for the dapp handlers and the held-invoke executor so the
 * fail-closed ordering never drifts between them. Peek, never renew: an origin
 * that keeps calling must not be able to hold the wallet unlocked past its
 * inactivity limit.
 */
export const resolveOriginAccount = async (
  deps: GrantResolverDeps,
  origin: string,
  expected?: ApprovalContext,
): Promise<ResolvedOriginAccount | { readonly error: string }> => {
  const passphrase = deps.session.peekPassphrase();
  const authorized = captureSessionAuthorization(deps.session);
  if (!passphrase) {
    return { error: "wallet locked" };
  }
  const preferences = await deps.preferencesStore.read();
  if (!authorized.isCurrent()) return { error: "wallet locked" };
  if (presentedMultisigBlocksSingleSigner(preferences, expected)) {
    return { error: "origin not connected" };
  }
  if (expected && preferences.activeNetworkId !== expected.networkId) {
    return { error: "approval context changed" };
  }
  const granted = await deps.wallet.getGrantedAccounts(origin, passphrase);
  if (!authorized.isCurrent()) return { error: "wallet locked" };
  const account = expected
    ? granted.find(
        (stored) =>
          stored.id === expected.accountId &&
          stored.networkId === expected.networkId &&
          stored.networkId === preferences.activeNetworkId,
      )
    : granted.find((stored) => stored.networkId === preferences.activeNetworkId);
  if (!account) {
    // A fresh dapp request (no pinned context) from a formerly granted origin
    // surfaces a reconnect prompt beside the refusal, so the user sees WHY the
    // dapp is stuck instead of an eternal spinner. Held-approval execution
    // (expected context pinned) keeps the plain fail-closed refusal.
    if (!expected && deps.approvals) {
      promptReconnectForStaleGrant(deps.approvals, granted, origin);
    }
    return { error: "origin not connected" };
  }
  const trusted = await withTrustedRecipients(
    deps,
    preferences,
    await vaultAccountAddresses(deps.wallet, passphrase),
  );
  if (!authorized.isCurrent()) return { error: "wallet locked" };
  return { account, passphrase, preferences: trusted };
};

// Builds the fee-review target from a resolved grant. The signer is constructed
// here, where the vault credential already lives, so the estimator never
// receives one — and it is passed as a thunk so that construction happens inside
// the estimator's own failure handling rather than at the call site.

/**
 * What a dapp invoke's fee review needs for `resolved`: the calls, and the
 * account's signer and gasless signing policy, both built only on demand. The
 * credential stays inside the thunks.
 */
export const invokeFeeReviewTarget = (
  deps: AccountHashSignerDeps & PqGuardDeps,
  resolved: ResolvedOriginAccount,
  calls: readonly Call[],
  proof?: ApprovalPayload["proof"],
): InvokeFeeReviewTarget => ({
  account: resolved.account,
  calls,
  preferences: resolved.preferences,
  ...(proof ? { proof } : {}),
  ...invokeReviewSigners(deps, resolved.account, resolved.passphrase),
});
