/**
 * Post-quantum signing for every runtime RPC call that signs for an own
 * account (issue 1140): the one chokepoint between a lane and the chain.
 *
 * Every method of the runtime RPC is wrapped generically: a call whose input
 * carries an `account` and a `signHash` resolves the account's signing policy
 * (`./pq-guard`) before anything is estimated or signed.
 *
 * - "pq": a method that can carry a post-quantum signer ({@link PQ_SIGNING_METHODS})
 *   gets it, so the transaction is priced with its validation gas and signed
 *   `[1, scheme, (r, s)?, ...pq]`; any other method is refused. It never
 *   signs Stark-only.
 * - "blocked": a turn-on is pending or starting; refused with its copy.
 * - "stark": unchanged, with no chain read. Its signer re-checks the
 *   account's turn-on generation at the signing boundary, so an operation in
 *   flight when a turn-on starts aborts. If the call then fails and the chain
 *   shows the account protected with this phrase's key, the signer is
 *   recorded and the caller is asked to review again; nothing is resubmitted
 *   at a fee the reader did not see.
 *
 * The vault backs every branch: it refuses a bare `[r, s]` for any account
 * with a signer or a pending turn-on. Nested RPC surfaces (multisig, STRK20)
 * are not wrapped; a protected account's key reaching them is refused there.
 */
import { WalletError } from "@bramble/core/errors";
import { isRecord } from "@bramble/core/json";
import { isAccountValidationRefusal } from "@bramble/starknet/account-validation-refusal";
import type { StarkHashSigner } from "@bramble/starknet/provider";
import type { InvokeInput } from "@bramble/starknet/rpc-submit";
import { systemClock } from "@bramble/transactions/activity";
import type { GaslessSigning } from "@bramble/transactions/gasless-account";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import { pqAccountClassHash } from "@bramble/wallet-model/post-quantum";
import { type AccountHashSignerDeps, accountHashSigner } from "../ledger/account-hash-signer";
import type { RuntimeRpc } from "../runtime/runtime-rpc";
import {
  captureSessionAuthorization,
  type PassiveUnlockSession,
  type SessionAuthorization,
} from "../runtime/session";
import { assertOrdinarySigner, PQ_ACTIVATION_LOCKS, PqSigningRefusal } from "./pq-activation-lock";
import {
  canBeProtected,
  type GuardedAccount,
  PQ_REVIEW_AGAIN,
  type PqGuardDeps,
  reconcileOnce,
  requireSignable,
  signingPolicy,
} from "./pq-guard";
import type { WalletStatusReader } from "./wallet-reader";

/** Refusal for a lane that cannot carry a post-quantum signer. */
export const PQ_LANE_UNAVAILABLE = "This action isn't available with quantum protection.";

/**
 * The runtime RPC methods that carry a post-quantum signer through to the
 * signature. Every other signing method is refused for a protected account.
 */
export const PQ_SIGNING_METHODS: ReadonlySet<string> = new Set([
  "estimateInvokeFee",
  "submitErc20Transfer",
  "submitInvokeTransaction",
]);

/** How often, at most, an own account is reconciled in the background. */
const RECONCILE_INTERVAL_MS = 10 * 60_000;

/** The policy's collaborators plus the vault's account signer. */
export type PqSigningDeps = Omit<PqGuardDeps, "wallet"> & {
  /** How long a refused call waits on the reconcile; production default otherwise. */
  readonly reconcileTimeoutMs?: number;
  readonly wallet: PqGuardDeps["wallet"] & Pick<WalletStatusReader, "signAccountHash">;
};

type SigningInput = {
  readonly account: GuardedAccount & Pick<AccountRef, "id">;
  readonly pq?: InvokeInput["pq"];
  readonly signHash: InvokeInput["signHash"];
};

const isSigningInput = (value: unknown): value is SigningInput =>
  isRecord(value) &&
  isRecord(value["account"]) &&
  typeof value["account"]["id"] === "string" &&
  isRecord(value["account"]["derivation"]) &&
  typeof value["signHash"] === "function";

// The full signer, bound to the unlock the call started under: a lock or a
// re-unlock before or during the vault's signature refuses it, so a
// signature from a replaced session is never handed on for broadcast.
const fullSigner = (
  deps: PqSigningDeps,
  accountId: string,
  authorization: SessionAuthorization,
  vaultPassphrase: string,
): ((messageHash: string) => Promise<readonly string[]>) => {
  const signAccountHash = deps.wallet.signAccountHash;
  if (!signAccountHash)
    throw new WalletError("Quantum protection isn't available for this account");
  const requireCurrent = (): void => {
    if (!authorization.isCurrent()) throw new WalletError("wallet locked");
  };
  return async (messageHash) => {
    requireCurrent();
    const signature = await signAccountHash({ accountId, messageHash, vaultPassphrase });
    requireCurrent();
    return signature;
  };
};

// The Stark signer, aborted if a turn-on started or a signer was recorded
// since the policy was read.
const generationChecked = (
  deps: PqSigningDeps,
  input: SigningInput,
  generation: number,
): InvokeInput["signHash"] => {
  const locks = deps.locks ?? PQ_ACTIVATION_LOCKS;
  const current = () => assertOrdinarySigner(locks, input.account.id, generation);
  const checked: InvokeInput["signHash"] = async (messageHash) => {
    current();
    const signature = await input.signHash(messageHash);
    current();
    return signature;
  };
  return checked;
};

const lastReconcile = new Map<string, number>();

// Best effort, never awaited: an own account upgraded elsewhere gets its
// signer recorded before the network has to refuse a Stark signature.
const reconcileInBackground = (
  deps: PqSigningDeps,
  account: GuardedAccount,
  passphrase: string,
) => {
  if (!canBeProtected(account) || pqAccountClassHash(account.networkId) === null) return;
  const now = (deps.now ?? systemClock)();
  const last = lastReconcile.get(account.id);
  if (last !== undefined && now - last < RECONCILE_INTERVAL_MS) return;
  lastReconcile.set(account.id, now);
  void reconcileOnce(deps, account, passphrase);
};

const signedCall = async <T>(
  name: string,
  call: (input: SigningInput) => Promise<T>,
  input: SigningInput,
  deps: PqSigningDeps,
  session: PassiveUnlockSession,
): Promise<T> => {
  const authorization = captureSessionAuthorization(session);
  const vaultPassphrase = session.peekPassphrase();
  const locks = deps.locks ?? PQ_ACTIVATION_LOCKS;
  // Locked: the signer itself refuses. The turn-on holding the account's lock
  // signs its own [upgrade, initialize_pq] Stark-only, as it must.
  if (vaultPassphrase === null || input.pq || locks.isExempt(input.account.id, input.signHash)) {
    return call(input);
  }
  const policy = requireSignable(await signingPolicy(deps, input.account, vaultPassphrase));
  if (policy.kind === "pq") {
    if (!PQ_SIGNING_METHODS.has(name)) throw new PqSigningRefusal(PQ_LANE_UNAVAILABLE);
    return call({
      ...input,
      pq: {
        scheme: policy.signer.scheme,
        signAccountHash: fullSigner(deps, input.account.id, authorization, vaultPassphrase),
      },
    });
  }
  reconcileInBackground(deps, input.account, vaultPassphrase);
  try {
    return await call({ ...input, signHash: generationChecked(deps, input, policy.generation) });
  } catch (error) {
    // Only the account refusing its signature is worth a reconcile; every
    // other error (an indeterminate write and its hash above all) is kept.
    if (
      isAccountValidationRefusal(error) &&
      (await reconcileOnce(deps, input.account, vaultPassphrase, deps.reconcileTimeoutMs))
    ) {
      throw new PqSigningRefusal(PQ_REVIEW_AGAIN);
    }
    throw error;
  }
};

/**
 * The runtime RPC with every own-account signing call settled by the signing
 * policy; see the module comment. Methods whose input is not a signing input
 * (reads, nested surfaces) are forwarded untouched, synchronously if they were.
 */
export const withPostQuantumSigning = (
  rpc: RuntimeRpc,
  deps: Omit<PqSigningDeps, "runtimeRpc">,
  session: PassiveUnlockSession,
): RuntimeRpc => {
  const policyDeps: PqSigningDeps = { ...deps, runtimeRpc: rpc };
  const wrapped: Record<string, unknown> = { ...rpc };
  for (const [name, method] of Object.entries(rpc)) {
    if (typeof method !== "function") continue;
    const forward = method as (...args: unknown[]) => unknown;
    wrapped[name] = (input: unknown, ...rest: unknown[]) =>
      isSigningInput(input)
        ? signedCall(
            name,
            async (next) => forward.call(rpc, next, ...rest),
            input,
            policyDeps,
            session,
          )
        : forward.call(rpc, input, ...rest);
  }
  return wrapped as RuntimeRpc;
};

/**
 * The full account signer of a protected account, or null for an account
 * that signs Stark. Off-chain signatures a dapp or relayer checks against the
 * account (SNIP-12 typed data, SNIP-9 outside execution) use it in place of
 * the bare `[r, s]`. Throws the policy's refusal while a turn-on is pending.
 * A null answer also starts the rate-limited background reconcile, so a
 * signer recorded from the chain applies to the next signature.
 * With `isAuthorized` (the unlock session the caller captured), the signer
 * throws "wallet locked" before and after the vault signs once that session
 * is gone, so a lock mid-approval never hands a signature back.
 */
export const protectedAccountSigner = async (
  deps: PqSigningDeps,
  account: GuardedAccount & Pick<AccountRef, "id">,
  vaultPassphrase: string,
  isAuthorized: () => boolean = () => true,
): Promise<((messageHash: string) => Promise<readonly string[]>) | null> => {
  const policy = requireSignable(await signingPolicy(deps, account, vaultPassphrase));
  if (policy.kind !== "pq") {
    // No refusal reaches an off-chain signature, so an account upgraded on
    // another device is found here instead, without delaying this signature.
    reconcileInBackground(deps, account, vaultPassphrase);
    return null;
  }
  const signAccountHash = deps.wallet.signAccountHash;
  if (!signAccountHash)
    throw new WalletError("Quantum protection isn't available for this account");
  const requireCurrent = (): void => {
    if (!isAuthorized()) throw new WalletError("wallet locked");
  };
  return async (messageHash) => {
    requireCurrent();
    const signature = await signAccountHash({
      accountId: account.id,
      messageHash,
      vaultPassphrase,
    });
    requireCurrent();
    return signature;
  };
};

/**
 * How a gasless fee may be paid for `account` right now (issue 1140): "pq"
 * signs with the full signer under a raised fee cap, "blocked" (a turn-on
 * pending or unconfirmed) offers no gasless fee, "stark" is unchanged.
 */
export const gaslessSigningOf = async (
  deps: PqGuardDeps,
  account: GuardedAccount,
  vaultPassphrase: string,
): Promise<GaslessSigning> => (await signingPolicy(deps, account, vaultPassphrase)).kind;

/**
 * What a dapp invoke's fee review builds on demand for `account`: its hash
 * signer and its gasless signing. Neither runs until the review asks.
 */
export const invokeReviewSigners = (
  deps: AccountHashSignerDeps & PqGuardDeps,
  account: AccountRef,
  vaultPassphrase: string,
): {
  readonly gaslessSigning: () => Promise<GaslessSigning>;
  readonly signer: () => StarkHashSigner;
} => ({
  gaslessSigning: () => gaslessSigningOf(deps, account, vaultPassphrase),
  signer: () => accountHashSigner(deps, account, vaultPassphrase),
});
