/**
 * Which signer an own account signs with (issue 1140): the one signing
 * policy every own-account signature resolves through.
 *
 * - Nothing recorded and no turn-on pending: Stark, with NO chain read, as
 *   before quantum protection existed. A protected account the vault has not
 *   recorded yet (upgraded on another device) is caught when the network
 *   refuses the Stark signature: {@link reconcileProtected} records its
 *   signer, and the caller asks for a fresh review.
 * - A recorded signer and no turn-on pending: that signer, no chain read.
 * - A turn-on pending, or starting: nothing signs until it is settled. It
 *   settles only on what the chain shows: protected with the pending key
 *   (the signer is recorded), or the turn-on reverted or rejected (dropped).
 *   Age alone never settles it, but an old one the node positively does not
 *   know (and the account is unprotected) is dropped, since it can never
 *   land; a late landing is recorded by the reconcile and a Stark signature
 *   it voids is refused on chain. Other old ones ask to try again later.
 *
 * The vault backs this: it refuses a bare `[r, s]` for any account with a
 * signer or a pending turn-on, whatever path asks. Settlement writes are
 * compare-and-set on the pending hash, and a conflict re-reads and decides
 * again. Independent of the `pq.accounts` flag, which gates UI only.
 */
import type { WalletPreferencesStore } from "@bramble/settings/preferences";
import { type PqOnChainState, readPqObservation } from "@bramble/starknet/post-quantum-account";
import { withRpcFallback } from "@bramble/starknet/provider";
import { systemClock } from "@bramble/transactions/activity";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import { STARKNET_NETWORKS, sameFelt } from "@bramble/wallet-model/networks";
import {
  LEGACY_SEPOLIA_PQ_CLASS,
  type PqSignerRef,
  pqAccountClassHash,
  samePqPublicKey,
} from "@bramble/wallet-model/post-quantum";
import type { RuntimeRpc } from "../runtime/runtime-rpc";
import { networkRpcUrls } from "../runtime/runtime-state";
import {
  PQ_ACTIVATION_LOCKS,
  PQ_REVIEW_AGAIN,
  PQ_TURNING_ON,
  type PqActivationLocks,
  PqSigningRefusal,
} from "./pq-activation-lock";
import type { WalletStatusReader } from "./wallet-reader";

export { PQ_REVIEW_AGAIN, PQ_TURNING_ON };

/** After this long unsettled, a pending turn-on asks to be checked later. */
export const PQ_PENDING_TTL_MS = 30 * 60_000;
/** Refusal when the chain cannot be read to settle a pending turn-on. */
export const PQ_UNCONFIRMED = "Couldn't confirm this account's quantum protection. Try again.";
/** Refusal for a turn-on that stayed unsettled past {@link PQ_PENDING_TTL_MS}. */
export const PQ_NOT_CONFIRMED_YET = "Quantum protection isn't confirmed yet. Try again later.";

/** What the chain says about an account: its state and the key it holds. */
export type QuantumChainRead = (
  rpcUrls: readonly string[],
  address: string,
  pqClassHash: string,
) => Promise<{ readonly key: readonly string[]; readonly state: PqOnChainState }>;

/**
 * The production chain read: class, scheme, mode and (if protected) key, all
 * at one pinned block, with endpoint failover.
 */
export const readQuantumChain: QuantumChainRead = (rpcUrls, address, pqClassHash) =>
  withRpcFallback(rpcUrls, (provider) => readPqObservation(provider, address, pqClassHash));

/** Collaborators of {@link signingPolicy}; `chain`, `locks` and `now` default to production. */
export type PqGuardDeps = {
  readonly chain?: QuantumChainRead;
  readonly locks?: PqActivationLocks;
  readonly now?: () => number;
  readonly preferencesStore: Pick<WalletPreferencesStore, "read">;
  /** Absent in narrow callers: a pending turn-on then stays blocked. */
  readonly runtimeRpc?: Pick<RuntimeRpc, "getTransactionStatuses">;
  readonly wallet: Pick<WalletStatusReader, "clearPqPending" | "readPqState" | "recordPqSigner">;
};

/** An own account as the policy reads it. */
export type GuardedAccount = Pick<
  AccountRef,
  "accountContractType" | "address" | "classHash" | "derivation" | "id" | "networkId"
>;

/** How an own account signs right now. */
export type SigningPolicy =
  | { readonly kind: "stark"; readonly generation: number }
  | { readonly kind: "pq"; readonly signer: PqSignerRef }
  | { readonly kind: "blocked"; readonly reason: string };

/** Whether this wallet can protect `account` at all (own OpenZeppelin ladder). */
export const canBeProtected = (account: GuardedAccount): boolean =>
  account.accountContractType === "openzeppelin" && account.derivation.kind === "starknet-bip44";

const rpcUrlsFor = async (deps: PqGuardDeps, account: GuardedAccount) =>
  networkRpcUrls(STARKNET_NETWORKS[account.networkId], await deps.preferencesStore.read());

const originOf = (account: GuardedAccount, pqClass: string): PqSignerRef["origin"] =>
  sameFelt(account.classHash, pqClass) ||
  (account.networkId === "SN_SEPOLIA" && sameFelt(account.classHash, LEGACY_SEPOLIA_PQ_CLASS))
    ? "created"
    : "upgraded";

type Pending = { readonly since: number; readonly transactionHash: string } & Pick<
  PqSignerRef,
  "mode" | "publicKey" | "scheme"
>;

// The chain shows the account protected: records the pending turn-on's signer
// when the chain holds exactly its scheme, mode and key, then decides again.
const settleProtected = async (
  deps: PqGuardDeps,
  account: GuardedAccount,
  vaultPassphrase: string,
  pending: Pending,
  chain: {
    readonly key: readonly string[];
    readonly pqClass: string;
    readonly state: Extract<PqOnChainState, { status: "protected" }>;
  },
): Promise<"retry" | SigningPolicy> => {
  const { key, pqClass, state } = chain;
  const matches =
    state.scheme === pending.scheme &&
    state.mode === pending.mode &&
    samePqPublicKey(key, pending.publicKey);
  if (!matches) return { kind: "blocked", reason: PQ_UNCONFIRMED };
  const recorded = await deps.wallet.recordPqSigner?.({
    accountId: account.id,
    pendingHash: pending.transactionHash,
    signer: {
      mode: state.mode,
      origin: originOf(account, pqClass),
      publicKey: key,
      scheme: state.scheme,
    },
    vaultPassphrase,
  });
  // Ordinary signing in flight for this account aborts from here on.
  if (recorded) (deps.locks ?? PQ_ACTIVATION_LOCKS).advance(account.id);
  return "retry";
};

// Settles one pending turn-on against the chain. "retry" after a write that
// changed nothing (compare-and-set lost to a newer record) or that settled it.
const settle = async (
  deps: PqGuardDeps,
  account: GuardedAccount,
  vaultPassphrase: string,
  pending: Pending,
): Promise<"retry" | SigningPolicy> => {
  const pqClass = pqAccountClassHash(account.networkId);
  if (pqClass === null) return { kind: "blocked", reason: PQ_UNCONFIRMED };
  const rpcUrls = await rpcUrlsFor(deps, account);
  const chain = await (deps.chain ?? readQuantumChain)(rpcUrls, account.address, pqClass).catch(
    () => null,
  );
  if (chain === null) return { kind: "blocked", reason: PQ_UNCONFIRMED };
  const { state } = chain;
  if (state.status === "protected") {
    return settleProtected(deps, account, vaultPassphrase, pending, {
      key: chain.key,
      pqClass,
      state,
    });
  }
  const statuses = await deps.runtimeRpc
    ?.getTransactionStatuses({ hashes: [pending.transactionHash], rpcUrls })
    .catch(() => null);
  const report = statuses?.[pending.transactionHash];
  const status = report?.status;
  const old = (deps.now ?? systemClock)() - pending.since > PQ_PENDING_TTL_MS;
  // A turn-on the chain never took (a broadcast lost before the node got it,
  // or dropped after) must not lock the account for good: unprotected, and
  // the hash positively not found by the node long after it was signed.
  const vanished = old && report?.found === false;
  if (status === "rejected" || status === "reverted" || vanished) {
    await deps.wallet.clearPqPending?.({
      accountId: account.id,
      transactionHash: pending.transactionHash,
      vaultPassphrase,
    });
    return "retry";
  }
  return { kind: "blocked", reason: old ? PQ_NOT_CONFIRMED_YET : PQ_TURNING_ON };
};

const MAX_DECISIONS = 3;

/**
 * The signing policy of `account` right now; see the module comment. Reads
 * the vault once per decision and the chain only to settle a pending
 * turn-on. Never throws for a refusal: it answers "blocked" with reader copy.
 */
export const signingPolicy = async (
  deps: PqGuardDeps,
  account: GuardedAccount,
  vaultPassphrase: string,
): Promise<SigningPolicy> => {
  const locks = deps.locks ?? PQ_ACTIVATION_LOCKS;
  const readState = deps.wallet.readPqState;
  if (!canBeProtected(account) || !readState) {
    return { generation: locks.generation(account.id), kind: "stark" };
  }
  for (let decision = 0; decision < MAX_DECISIONS; decision += 1) {
    const decided = await decideOnce(deps, locks, account, vaultPassphrase, readState);
    if (decided !== "retry") return decided;
  }
  return { kind: "blocked", reason: PQ_UNCONFIRMED };
};

// One decision from one vault snapshot; "retry" after a settlement write.
const decideOnce = async (
  deps: PqGuardDeps,
  locks: PqActivationLocks,
  account: GuardedAccount,
  vaultPassphrase: string,
  readState: NonNullable<PqGuardDeps["wallet"]["readPqState"]>,
): Promise<"retry" | SigningPolicy> => {
  const generation = locks.generation(account.id);
  if (locks.isActivating(account.id)) return { kind: "blocked", reason: PQ_TURNING_ON };
  const { pending, signer } = await readState({ accountId: account.id, vaultPassphrase });
  if (pending !== undefined) return settle(deps, account, vaultPassphrase, pending);
  return signer ? { kind: "pq", signer } : { generation, kind: "stark" };
};

/**
 * Records the signer of an own account the chain shows protected with this
 * phrase's key, when the vault has none yet. True only when the vault now
 * holds that signer. Best effort: any failure is false, never a throw.
 */
export const reconcileProtected = async (
  deps: PqGuardDeps,
  account: GuardedAccount,
  vaultPassphrase: string,
): Promise<boolean> => {
  const pqClass = pqAccountClassHash(account.networkId);
  if (pqClass === null || !canBeProtected(account) || !deps.wallet.recordPqSigner) return false;
  try {
    const rpcUrls = await rpcUrlsFor(deps, account);
    const { key, state } = await (deps.chain ?? readQuantumChain)(
      rpcUrls,
      account.address,
      pqClass,
    );
    if (state.status !== "protected") return false;
    const signer = {
      mode: state.mode,
      origin: originOf(account, pqClass),
      publicKey: key,
      scheme: state.scheme,
    };
    // The vault re-derives the key from the phrase and refuses any other.
    const recorded = await deps.wallet.recordPqSigner({
      accountId: account.id,
      signer,
      vaultPassphrase,
    });
    // Ordinary signatures in flight for this account abort from here on.
    if (recorded) (deps.locks ?? PQ_ACTIVATION_LOCKS).advance(account.id);
    return recorded;
  } catch {
    return false;
  }
};

// How long a caller waits on reconcileOnce before keeping its own error.
const PQ_RECONCILE_TIMEOUT_MS = 8_000;

const inFlight = new Map<string, Promise<boolean>>();

/**
 * {@link reconcileProtected}, shared and bounded: concurrent callers for one
 * account await one reconcile, and a caller stops waiting after `timeoutMs`
 * (false; the shared reconcile still finishes and records what it found).
 * Never throws.
 */
export const reconcileOnce = (
  deps: PqGuardDeps,
  account: GuardedAccount,
  vaultPassphrase: string,
  timeoutMs: number = PQ_RECONCILE_TIMEOUT_MS,
): Promise<boolean> => {
  let shared = inFlight.get(account.id);
  if (shared === undefined) {
    shared = reconcileProtected(deps, account, vaultPassphrase).finally(() => {
      inFlight.delete(account.id);
    });
    inFlight.set(account.id, shared);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const elapsed = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  return Promise.race([shared, elapsed]).finally(() => clearTimeout(timer));
};

/** Throws the policy's refusal; returns the policy otherwise. */
export const requireSignable = (
  policy: SigningPolicy,
): Exclude<SigningPolicy, { kind: "blocked" }> => {
  if (policy.kind === "blocked") throw new PqSigningRefusal(policy.reason);
  return policy;
};
